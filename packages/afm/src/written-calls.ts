/**
 * Tool calls the model wrote out as text, read back as calls.
 *
 * AFM 3 Core (an iPhone on iOS 27) at times writes the call it means to make
 * into its reply as text instead of making it, and the framework, which only
 * sees a call that opens with the model's call token, takes the reply for
 * text: no tool runs. Through DeckGen's thread suite at reasoning None
 * (r2055t, 18 tools), 6 of 38 first turns wrote one, in two forms:
 *
 * - its own call format, its strings between control tokens:
 *   `Call remove_cards_from_deck_by_name{cards:[{board:<ctrl46>deck<ctrl46>,card_name:<ctrl46>Searing Blood<ctrl46>,quantity:1}]}`
 *   (also in a ```bash fence, with no "Call");
 * - JSON in a ```json fence: `{"tool_calls": [{"name": "lookup_similar_cards", "arguments": {…}}]}`.
 *
 * The same requests on a Mac (AFM 3 Core Advanced) and an iPad (AFM 2 Core)
 * made real calls.
 *
 * A reply's text is often a call shown on purpose: an example the user asked
 * for, a call quoted or negated ("Do not call refresh{} yet"). So the one
 * signal taken is the model's own call format with its strings between
 * control tokens (`<ctrl46>…<ctrl46>`), which only its call grammar writes:
 * tokens the conversation doesn't hold, since text the user or a tool wrote
 * with them can be echoed.
 * JSON (`{"tool_calls": […]}` included), the format with ordinary quoted
 * strings (`add_label{label:"Draft"}`), and a call with no strings to delimit
 * (`Call refresh{}`) stay text: nothing in them tells an example from a call.
 * So does a call to a tool the step doesn't offer, or one whose arguments
 * TanStack AI's own validator (`validateJsonSchema`, as `chat()` checks a
 * tool's input) turns away.
 *
 * The reply is read with one cursor: text inside a value (a call written in a
 * note's body) is part of that value, never a call of its own, and a value
 * the reply leaves unfinished is text to its end. A string in double quotes
 * is one value too: what it quotes is text. A code fence is a call only where
 * its whole body is one call; any other fence (a JSON example, a string that
 * mentions a call) is display-only, and nothing in it is read again. A fence
 * closes on a run of at least as many backticks as opened it, so a shorter
 * fence inside it stays part of what it shows.
 */
import { validateJsonSchema } from "@tanstack/ai"
import type { Tool } from "@tanstack/ai"

export type WrittenCall = { name: string; arguments: Record<string, unknown> }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const parseJson = (text: string): { value: unknown } | undefined => {
  try {
    return { value: JSON.parse(text) as unknown }
  } catch {
    return undefined
  }
}

/** Where the bracket opened at `from` closes (strings in double quotes or control tokens skipped), or -1 where it doesn't yet. */
function closing(text: string, from: number): number {
  let depth = 0
  for (let i = from; i < text.length; i++) {
    const char = text[i]
    if (char === '"') {
      i++
      while (i < text.length && text[i] !== '"') i += text[i] === "\\" ? 2 : 1
      if (i >= text.length) return -1
    } else if (char === "<") {
      const token = /^<ctrl\d+>/.exec(text.slice(i))?.[0]
      if (token) {
        const end = text.indexOf(token, i + token.length)
        if (end === -1) return -1
        i = end + token.length - 1
      }
    } else if (char === "{" || char === "[") depth++
    else if (char === "}" || char === "]") {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

type Read = { value: unknown; end: number; tokens: number }

/**
 * A value in the model's own call format, read from `at` to its end: its
 * value, where it ends, and how many of its strings were between control
 * tokens the conversation doesn't hold (`supplied`: a token the user or a
 * tool wrote can be echoed). Undefined where it isn't one (a key or string
 * that doesn't decode included).
 */
function readValue(
  text: string,
  at: number,
  supplied: ReadonlySet<string>
): Read | undefined {
  let tokens = 0
  const skip = (i: number) => {
    while (i < text.length && /\s/.test(text[i] as string)) i++
    return i
  }
  const value = (i: number): { value: unknown; end: number } | undefined => {
    i = skip(i)
    const char = text[i]
    if (char === "{" || char === "[") {
      const close = char === "{" ? "}" : "]"
      const object: Record<string, unknown> = {}
      const array: Array<unknown> = []
      i = skip(i + 1)
      if (text[i] === close)
        return { value: char === "{" ? object : array, end: i + 1 }
      for (;;) {
        if (char === "{") {
          i = skip(i)
          const key = /^(?:("(?:[^"\\]|\\.)*")|([A-Za-z_][\w-]*))\s*:/.exec(
            text.slice(i)
          )
          if (!key) return undefined
          const name = key[1] !== undefined ? parseJson(key[1])?.value : key[2]
          if (typeof name !== "string") return undefined
          const item = value(i + key[0].length)
          if (!item) return undefined
          object[name] = item.value
          i = item.end
        } else {
          const item = value(i)
          if (!item) return undefined
          array.push(item.value)
          i = item.end
        }
        i = skip(i)
        if (text[i] === ",") {
          i++
          continue
        }
        if (text[i] === close)
          return { value: char === "{" ? object : array, end: i + 1 }
        return undefined
      }
    }
    // A string between two of the same control token, as the model writes one: <ctrl46>…<ctrl46>.
    const token = /^<ctrl\d+>/.exec(text.slice(i))?.[0]
    if (token) {
      const end = text.indexOf(token, i + token.length)
      if (end === -1) return undefined
      if (!supplied.has(token)) tokens++
      return {
        value: text.slice(i + token.length, end),
        end: end + token.length
      }
    }
    const literal =
      /^(?:"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/.exec(
        text.slice(i)
      )?.[0]
    if (literal === undefined) return undefined
    const parsed = parseJson(literal)
    if (!parsed) return undefined
    return { value: parsed.value, end: i + literal.length }
  }
  const read = value(at)
  return read && { ...read, tokens }
}

/** Whether a call names one of `tools` and its arguments pass that tool's input schema, as `chat()` checks them. */
function fits(call: WrittenCall, tools: ReadonlyMap<string, Tool>): boolean {
  const tool = tools.get(call.name)
  if (!tool) return false
  const schema = tool.inputSchema ?? { type: "object", properties: {} }
  return !validateJsonSchema(schema, call.arguments).issues
}

/** Where the string in double quotes whose body starts at `from` closes, or -1 where it doesn't yet. */
function quoteEnd(text: string, from: number): number {
  let i = from
  while (i < text.length && text[i] !== '"') i += text[i] === "\\" ? 2 : 1
  return i < text.length ? i : -1
}

/** How many backticks run from `i`. */
function backticks(text: string, i: number): number {
  let n = 0
  while (text[i + n] === "`") n++
  return n
}

/**
 * A reply as it streams, with the calls it writes out as text kept off the
 * screen. Text streams as it comes, but for what could be the start of a
 * written call: a code fence, a brace or bracket, a tool's name (or "Call")
 * before one, a word at the end that could still become one, and the
 * whitespace before them. That waits until it's known: where it isn't a call,
 * it's shown as it was; where it is, the call ends the reply there. What the
 * model wrote after a written call is its guess at the call's result, written
 * before the tool ran, and is never shown.
 *
 * `push` takes the whole reply so far and gives the text to show now, and the
 * calls once a written call is complete; `end` gives what's left at the
 * reply's end. `from` is where the reply starts in the text (what an earlier
 * step of the same response already read). `supplied` are the control tokens
 * the conversation holds itself (the user's, a tool's): text the model echoes
 * with them isn't a call.
 */
export class WrittenCallStream {
  private shown: number
  /** Whether the text shown so far ends inside a string in double quotes, which holds no call. */
  private quoted = false
  private readonly tools: ReadonlyMap<string, Tool>
  private readonly openers: ReadonlyArray<string>

  private readonly supplied: ReadonlySet<string>

  constructor(
    tools: ReadonlyArray<Tool>,
    from = 0,
    supplied: ReadonlySet<string> = new Set()
  ) {
    this.shown = from
    this.supplied = supplied
    this.tools = new Map(tools.map((tool) => [tool.name, tool]))
    this.openers = [...this.tools.keys(), "call"]
  }

  push(text: string): { text: string; calls: Array<WrittenCall> } {
    return this.scan(text, false)
  }

  end(text: string): { text: string; calls: Array<WrittenCall> } {
    return this.scan(text, true)
  }

  /**
   * The call a fence's body is, where the whole body is one call in the
   * model's own format (```bash\nupdate_deck_settings{…}\n```, or after
   * "call:"). Any other body is display-only: nothing in it is a call.
   */
  private fencedCall(body: string): Array<WrittenCall> {
    const text = body.trim()
    const call = this.callAt(text, 0)
    if (!call) return []
    const read = readValue(text, call.brace, this.supplied)
    return read &&
      read.end === text.length &&
      read.tokens > 0 &&
      isRecord(read.value)
      ? [{ name: call.name, arguments: read.value }]
      : []
  }

  /** The model's own call that could start at `i`, a tool's name (with "Call" before it) at a word's start: the tool, and where its arguments' brace opens. */
  private callAt(
    text: string,
    i: number
  ): { name: string; brace: number } | undefined {
    if (i > 0 && /[\w-]/.test(text[i - 1] as string)) return undefined
    const own = /(?:call\b[:\s]*)?([A-Za-z_][\w-]*)\s*\{/iy
    own.lastIndex = i
    const match = own.exec(text)
    return match && this.tools.has(match[1] as string)
      ? { name: match[1] as string, brace: i + match[0].length - 1 }
      : undefined
  }

  /**
   * Where the fence opened by `size` backticks, whose body starts at `from`,
   * closes: a run of at least as many backticks, as Markdown closes one (a
   * shorter run is part of the example the fence shows). Undefined where it
   * doesn't yet. A value in the body (`{…}` or `[…]`, a call's arguments or
   * plain JSON) and a string in double quotes are each one unit: backticks in
   * them (a note or an example that documents code) don't close the fence.
   * One that never closes leaves the fence open, and at the reply's end it's
   * text.
   */
  private fenceEnd(
    text: string,
    from: number,
    size: number
  ): { at: number; size: number } | undefined {
    let i = from
    while (i < text.length) {
      if (text[i] === "`") {
        const run = backticks(text, i)
        if (run >= size) return { at: i, size: run }
        // A shorter run at the end could still grow into the close.
        if (i + run === text.length) return undefined
        i += run
        continue
      }
      if (text[i] === '"') {
        const close = quoteEnd(text, i + 1)
        if (close === -1) return undefined
        i = close + 1
        continue
      }
      if (text[i] === "{" || text[i] === "[") {
        const close = closing(text, i)
        if (close === -1) return undefined
        i = close + 1
        continue
      }
      i++
    }
    return undefined
  }

  private scan(
    text: string,
    final: boolean
  ): { text: string; calls: Array<WrittenCall> } {
    const start = Math.min(this.shown, text.length)
    const show = (to: number, calls: Array<WrittenCall> = []) => {
      const piece = text.slice(start, Math.max(start, to))
      this.shown = Math.max(start, to)
      // Before a call, the whitespace and an inline code span's opening backtick (`name{…}`) go with it.
      return {
        text:
          calls.length > 0
            ? piece
                .trimEnd()
                .replace(/(?<!`)`$/, "")
                .trimEnd()
            : piece,
        calls
      }
    }
    // Where text held from `i` on starts: an inline code span's opening backtick and the whitespace before it
    // wait with it.
    const back = (i: number) => {
      if (i - 1 >= start && text[i - 1] === "`" && text[i - 2] !== "`") i--
      while (i > start && /\s/.test(text[i - 1] as string)) i--
      return i
    }
    const found = (calls: Array<WrittenCall>) =>
      calls.length > 0 && calls.every((call) => fits(call, this.tools))
    if (this.tools.size === 0) return show(text.length)
    let i = start
    // Text that goes on a string in double quotes from an earlier piece: nothing in it is a call.
    if (this.quoted) {
      const close = quoteEnd(text, start)
      if (close === -1) return show(text.length)
      this.quoted = false
      i = close + 1
    }
    while (i < text.length) {
      if (text[i] === "`") {
        const size = backticks(text, i)
        // A run at the end could still grow (into a fence, or a longer one).
        if (i + size === text.length && !final) return show(back(i))
        if (size < 3) {
          i += size
          continue
        }
        // The body starts after the fence's language line (or at once, in a fence on one line).
        const line = text.indexOf("\n", i + size)
        const same = this.fenceEnd(text, i + size, size)
        const body =
          line !== -1 && (!same || line < same.at) ? line + 1 : i + size
        const close = body === i + size ? same : this.fenceEnd(text, body, size)
        if (!close) return final ? show(text.length) : show(back(i))
        const calls = this.fencedCall(text.slice(body, close.at))
        if (found(calls)) return show(i, calls)
        // Display-only: the fence is passed whole, nothing in it read again.
        i = close.at + close.size
        continue
      }
      // A string in double quotes is one value: what it quotes, a call included, is text. Its text streams as
      // it comes.
      if (text[i] === '"') {
        const close = quoteEnd(text, i + 1)
        if (close === -1) {
          this.quoted = true
          return show(text.length)
        }
        i = close + 1
        continue
      }
      // The model's own call: a tool's name (with "Call" before it) and its arguments' brace, at a word's start.
      const call = this.callAt(text, i)
      if (call) {
        const { name, brace } = call
        // Unfinished: it waits, and at the reply's end it's text to the end, nothing in it read as a call.
        if (closing(text, brace) === -1)
          return final ? show(text.length) : show(back(i))
        const read = readValue(text, brace, this.supplied)
        if (read) {
          // The signal that it's a call: its strings between control tokens.
          const calls =
            isRecord(read.value) && read.tokens > 0
              ? [{ name, arguments: read.value }]
              : []
          if (found(calls)) return show(i, calls)
          i = read.end
          continue
        }
      }
      const char = text[i]
      if (char === "{" || char === "[") {
        const close = closing(text, i)
        if (close === -1) return final ? show(text.length) : show(back(i))
        // Whatever the value holds is its own: nothing inside it is read as a call.
        i = close + 1
        continue
      }
      i++
    }
    if (final) return show(text.length)
    // A word at the end that could still become a tool's name or "Call" (or a fence's first backticks, or
    // whitespace) waits.
    const tail =
      /\s*(?:\bcall\b[:\s]*)?([A-Za-z_][\w-]*)?\s*$|\s*`{1,2}$/i.exec(
        text.slice(start)
      )
    if (tail && tail[0].length > 0) {
      const word = (tail[1] ?? "").toLowerCase()
      const waits =
        tail[0].trimStart().startsWith("`") ||
        word.length === 0 ||
        this.openers.some((name) => name.toLowerCase().startsWith(word)) ||
        /\bcall\b/i.test(tail[0])
      if (waits) return show(back(start + tail.index))
    }
    return show(text.length)
  }
}

/**
 * The tool call a whole reply writes out as text, where it's unmistakably a
 * call and fits (see the module's notes): the first one. None for a reply
 * that wrote none.
 */
export function writtenCalls(
  text: string,
  tools: ReadonlyArray<Tool>,
  supplied: ReadonlySet<string> = new Set()
): Array<WrittenCall> {
  return new WrittenCallStream(tools, 0, supplied).end(text).calls
}
