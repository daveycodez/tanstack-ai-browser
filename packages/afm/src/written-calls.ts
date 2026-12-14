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
 *   (also in a ```bash fence, with no "Call"), and at times the whole call
 *   between one more pair of the same token:
 *   `<ctrl46>lookupCards{name:<ctrl46>Thoughtseize<ctrl46>}<ctrl46>`;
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
 * tool's input) turns away. One exception: a call on a line of its own to a
 * tool that takes no arguments is made with none, whatever the model wrote in
 * it (see `bare`).
 *
 * The reply is read with one cursor: text inside a value (a call written in a
 * note's body) is part of that value, never a call of its own, and a value
 * the reply leaves unfinished is text to its end. A string in double quotes
 * is one value too: what it quotes is text, an escape split across stream
 * pieces included. Markdown code is read as Markdown reads it: a fence opens
 * with three or more backticks or tildes at a line's start and closes only on
 * a line of at least as many of the same character, and a run of backticks
 * mid-line is a code span, closed by a run of the same length.
 *
 * Only a call that stands alone is made, in the forms the iPhone writes: on
 * its own line (at the line's start, not indented as code, nothing after it),
 * or as a fence whose whole body is calls, one to a line. A call in a sentence or in a
 * code span (`add_label{…}` in an explanation), in an indented code block, or
 * in a fence with anything else is an example, and stays text.
 */
import { validateJsonSchema } from "@tanstack/ai"
import type { Tool } from "@tanstack/ai"

/**
 * The optional key a tool that takes no arguments gets before iOS/macOS 27 (see the AFM adapter's `keyedParameters`). There, AFM 2
 * Core writes a call to a tool whose arguments have no properties as an object it can't close (`{"}}]`), and the
 * framework fails to decode it (iPad, 13 of 13 runs). It writes a key all the same, so the tool is given one. Of the
 * keys tried with DeckGen's prompt ("call lookupCards with its name"), "" failed 6 of 6 (`{"Thoughtseize"}`: the name
 * with no key); "input" and "name" each decoded 6 of 6, and "Hi" called no tool with either (6 of 6). For "undo the
 * last change", "name" called undo 4 of 5 and "input" 2 of 5.
 */
export const NO_ARGUMENTS_KEY = "name"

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
export function closing(text: string, from: number): number {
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
          // An own key whatever its name: assigned, `__proto__` would set the object's prototype and be no key.
          Object.defineProperty(object, name, {
            value: item.value,
            enumerable: true,
            writable: true,
            configurable: true
          })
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

/**
 * Each different call of `calls` once, in order, or undefined when one isn't a call to a tool in `tools` with input it
 * takes: a batch is made whole or not at all, since a call can be about the one before it (an undo after an add).
 * Calls are alike with their arguments' keys in any order; a list in another order is another call.
 */
export function distinctCalls(
  calls: ReadonlyArray<{ name: string; arguments: string }>,
  tools: ReadonlyArray<Tool>
): Array<WrittenCall> | undefined {
  const offered = new Map(tools.map((tool) => [tool.name, tool]))
  const distinct = new Map<string, WrittenCall>()
  for (const { name, arguments: json } of calls) {
    const args = parseJson(json)?.value
    if (!isRecord(args)) return undefined
    const call = { name, arguments: args }
    if (!fits(call, offered)) return undefined
    const key = JSON.stringify([name, sorted(args)])
    if (!distinct.has(key)) distinct.set(key, call)
  }
  return [...distinct.values()]
}

/** A JSON value to compare: an object as its entries, sorted by key. */
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted)
  if (!isRecord(value)) return value
  const keys = Object.keys(value).sort()
  // In an object, so it isn't taken for a list of the same entries.
  return { entries: keys.map((key) => [key, sorted(value[key])]) }
}

/** Whether a call names one of `tools` and its arguments pass that tool's input schema, as `chat()` checks them. */
function fits(call: WrittenCall, tools: ReadonlyMap<string, Tool>): boolean {
  const tool = tools.get(call.name)
  if (!tool) return false
  const schema = tool.inputSchema ?? { type: "object", properties: {} }
  return !validateJsonSchema(schema, call.arguments).issues
}

/** Where the string in double quotes whose body starts at `from` closes, or -1 where it doesn't yet. */
export function quoteEnd(text: string, from: number): number {
  let i = from
  while (i < text.length && text[i] !== '"') i += text[i] === "\\" ? 2 : 1
  return i < text.length ? i : -1
}

/** How many of `char` (a backtick or a tilde) run from `i`. */
export function run(text: string, i: number, char: string): number {
  let n = 0
  while (text[i + n] === char) n++
  return n
}

/**
 * How `text` goes on at `i` after something on a line: "end" where its line ends there (a line feed, CR LF
 * as Markdown reads it too, or the text's end), "open" where a CR at the end of unfinished text could still
 * become one, else undefined.
 */
export function lineEnds(
  text: string,
  i: number,
  final: boolean
): "end" | "open" | undefined {
  if (i === text.length) return final ? "end" : "open"
  if (text[i] === "\n" || text.startsWith("\r\n", i)) return "end"
  if (text[i] === "\r" && i + 1 === text.length) return final ? "end" : "open"
  return undefined
}

/** Whether `i` starts a line, after up to three spaces, as a Markdown fence does. */
export function startsLine(text: string, i: number): boolean {
  let j = i
  while (j > 0 && i - j < 3 && text[j - 1] === " ") j--
  return j === 0 || text[j - 1] === "\n"
}

/**
 * Where the code span whose body starts at `from` closes: the next run of
 * exactly `size` backticks. -1 where it doesn't yet (a run at the end of
 * unfinished text could still grow).
 */
export function spanEnd(
  text: string,
  from: number,
  size: number,
  final: boolean
): number {
  let i = from
  while (i < text.length) {
    if (text[i] !== "`") {
      i++
      continue
    }
    const length = run(text, i, "`")
    if (i + length === text.length && !final) return -1
    if (length === size) return i
    i += length
  }
  return -1
}

/** Where text that ends inside a string in double quotes, opened at `open`, can be shown to: all of it, but a backslash at the end whose escape comes in the next piece. */
function quotedTo(text: string, open: number, final: boolean): number {
  if (final) return text.length
  let slashes = 0
  while (
    text.length - slashes - 1 >= open &&
    text[text.length - slashes - 1] === "\\"
  )
    slashes++
  return slashes % 2 === 1 ? text.length - 1 : text.length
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
 * reply's end. The text is one step's own: a step that resumes after tool
 * results starts a new stream, its first character the start of a line. `supplied` are the control tokens
 * the conversation holds itself (the user's, a tool's): text the model echoes
 * with them isn't a call.
 */
export class WrittenCallStream {
  private shown = 0
  /** Whether the text shown so far ends inside a string in double quotes, which holds no call. */
  private quoted = false
  private readonly tools: ReadonlyMap<string, Tool>
  private readonly openers: ReadonlyArray<string>

  private readonly supplied: ReadonlySet<string>

  /**
   * Tools that take no arguments, given an optional key the model may write (`NO_ARGUMENTS_KEY`, the AFM adapter's
   * `keyedParameters`): in a fence, their calls are `{}` or that key with a string, and nothing else (see `call`). Any
   * other call to one is no call, and leaves its whole fence text: `undoLastChange{board:<ctrl46>sideboard<ctrl46>}` after an
   * add, in one fence, ran both tools when every key was dropped.
   */
  private readonly keyed: ReadonlySet<string>

  /**
   * Tools that take no arguments, whatever the OS. AFM 3 Core (an iPhone, iOS 27) wrote arguments into its calls to
   * them all the same (`updateDeckMetadata{name:<ctrl46>blue slayer<ctrl46>}`, an agent with a closed, empty schema),
   * and no tool ran. On a line of its own such a call is made with `{}`: it's the step's only call, so the model sees
   * its result before it makes another. Not in a fence, whose calls are all made, nor after a written call that
   * wasn't made (see `callBefore`): an undo that followed an add would undo something else.
   */
  private readonly bare: ReadonlySet<string>

  constructor(
    tools: ReadonlyArray<Tool>,
    supplied: ReadonlySet<string> = new Set(),
    keyed: ReadonlySet<string> = new Set(),
    bare: ReadonlySet<string> = new Set()
  ) {
    this.supplied = supplied
    this.keyed = keyed
    this.bare = bare
    this.tools = new Map(tools.map((tool) => [tool.name, tool]))
    this.openers = [...this.tools.keys(), "call"]
  }

  /**
   * A written call as `chat()` gets it, or undefined where it can't be one. A tool given that key gets no arguments:
   * its call is `{}` or the key with a string, and anything else (another key, or the key holding anything but a
   * string) is no call, whatever the tool's own schema allows. Its schema may be open (`{ properties: {} }`), or
   * none, and would take `{ board: "sideboard" }`.
   */
  private call(
    name: string,
    value: Record<string, unknown>
  ): WrittenCall | undefined {
    if (!this.keyed.has(name)) return { name, arguments: value }
    const keys = Object.keys(value)
    const keyOnly = keys.every((key) => key === NO_ARGUMENTS_KEY)
    if (
      !keyOnly ||
      (keys.length > 0 && typeof value[NO_ARGUMENTS_KEY] !== "string")
    )
      return undefined
    return { name, arguments: {} }
  }

  push(text: string): { text: string; calls: Array<WrittenCall> } {
    return this.scan(text, false)
  }

  end(text: string): { text: string; calls: Array<WrittenCall> } {
    return this.scan(text, true)
  }

  /**
   * The calls a fence's body is, where the whole body is calls in the model's
   * own format, each on a line of its own (```bash\nupdate_deck_settings{…}\n```,
   * or after "call:"), in the order written. AFM 3 Core (an iPhone, iOS 27)
   * wrote "add a force of will then remove it" as two such lines in one
   * ```bash fence. A body with anything else, a line of text or a call that
   * doesn't read whole, is display-only: nothing in it is a call.
   */
  private fencedCall(body: string): Array<WrittenCall> {
    const calls: Array<WrittenCall> = []
    const text = body.trim()
    let i = 0
    while (i < text.length) {
      const call = this.callAt(text, i)
      if (!call) return []
      const read = readValue(text, call.brace, this.supplied)
      if (!read || !isRecord(read.value)) return []
      const end = call.wrap
        ? text.startsWith(call.wrap, read.end) && read.end + call.wrap.length
        : read.end
      if (end === false || read.tokens + this.wrapTokens(call) === 0) return []
      // The next call starts a line of its own: only spaces, then a line break, after this one.
      const rest = /^[ \t]*(\r?\n\s*|$)/.exec(text.slice(end))
      if (!rest || (rest[1] === "" && end + rest[0].length < text.length))
        return []
      const made = this.call(call.name, read.value)
      if (!made) return []
      calls.push(made)
      i = end + rest[0].length
    }
    return calls
  }

  /**
   * The model's own call that could start at `i`, a tool's name (with "Call" before it) at a word's start: the
   * tool, where its arguments' brace opens, and the control token the whole call stands between, where it
   * does (`<ctrl46>name{…}<ctrl46>`).
   */
  private callAt(
    text: string,
    i: number
  ): { name: string; brace: number; wrap?: string } | undefined {
    if (i > 0 && /[\w-]/.test(text[i - 1] as string)) return undefined
    // The model's control tokens are lowercase, as the conversation's are read (see `supplied`): "Call" may be any case, a token not.
    const own =
      /(<ctrl\d+>)?(?:[Cc][Aa][Ll][Ll]\b[:\s]*)?([A-Za-z_][\w-]*)\s*\{/y
    own.lastIndex = i
    const match = own.exec(text)
    return match && this.tools.has(match[2] as string)
      ? {
          name: match[2] as string,
          brace: i + match[0].length - 1,
          ...(match[1] ? { wrap: match[1] } : {})
        }
      : undefined
  }

  /**
   * Whether the reply before `i` may hold a call that wasn't made, before one to `name`. An offered tool's name is
   * the sign, whatever follows it, but for a plain word (`undo`) and `name`'s own (the reply saying what it calls),
   * which need something like arguments after them. So does the name of a tool not offered: one only code has
   * (`addCard`, `add_card`) is in prose too (`macOS`, a deck named `blue_slayer`). What only a call holds is a sign
   * itself: a control token (the conversation's own included), or a brace that opens anything but a symbol
   * (`{name:"Opt"}`, `{Opt}`, `{}`, JSON; `{2}{U}` and `{W/U}` are text).
   */
  private callBefore(text: string, i: number, name: string): boolean {
    const before = text.slice(0, i)
    for (const tool of this.tools.keys()) {
      const word = tool.replace(/[^\w-]/g, "\\$&")
      const named = `(?<![\\w-])${word}(?![\\w-])`
      const plain = /^[A-Za-z]?[a-z]*$/.test(tool) || tool === name
      if (new RegExp(plain ? `${named}\\s*[({[<:=]` : named, "i").test(before))
        return true
    }
    return [
      // A name only code has, with arguments after it, or a colon where it starts the line (`blue_slayer` alone is text).
      /(?<![\w-])(?:[a-z]{2,}\w*[A-Z]\w*|\w*[A-Za-z0-9]_[A-Za-z0-9]\w*)\s*[({[<=]/,
      /^\W*(?:[a-z]{2,}\w*[A-Z]\w*|\w*[A-Za-z0-9]_[A-Za-z0-9]\w*)\s*:/m,
      /<ctrl\d+>/,
      /\{(?!\s*(?:[A-Z0-9/]+|[a-z])\s*\})/,
      // A plain word with its arguments: against the brace, after "call", in named, quoted or no arguments, or a line of its own.
      /[\w-]\{/,
      /\bcall\b[:\s]*[\w-]+\s*[({]/i,
      /[\w-]\s*\(\s*(?:\)|["'{[]|[\w-]+\s*[=:])/,
      /^\W*[\w-]+[ \t]*\([^)\n]*\)\W*$/m
    ].some((sign) => sign.test(before))
  }

  /** The control tokens a call stands between that the conversation doesn't hold: the same signal as its strings'. */
  private wrapTokens(call: { wrap?: string }): number {
    return call.wrap && !this.supplied.has(call.wrap) ? 1 : 0
  }

  /**
   * Where the fence opened by `size` of `char` (backticks or tildes), whose
   * body starts at `from`, closes: a line that is a run of at least as many
   * of the same character (after up to three spaces, and with nothing after
   * it), as Markdown closes one. The fence's end is where that line ends.
   * Undefined where it doesn't yet. A value in the body (`{…}` or `[…]`, a
   * call's arguments or plain JSON) and a string in double quotes are each
   * one unit: a closing line inside them (a note or an example that documents
   * code) doesn't close the fence. One that never closes leaves the fence
   * open, and at the reply's end it's text.
   */
  private fenceEnd(
    text: string,
    from: number,
    char: string,
    size: number,
    final: boolean
  ): { at: number; end: number } | undefined {
    const closer = new RegExp(
      ` {0,3}${char}{${size},}[ \\t]*(?:\\r?\\n|\\r?$)`,
      "y"
    )
    let i = from
    while (i < text.length) {
      if (i === from || text[i - 1] === "\n") {
        closer.lastIndex = i
        const line = closer.exec(text)
        if (line) {
          // A closing line at the end of unfinished text could still go on.
          if (!line[0].endsWith("\n") && !final) return undefined
          return { at: i, end: i + line[0].length }
        }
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
      // Before a call, the whitespace goes with it.
      return { text: calls.length > 0 ? piece.trimEnd() : piece, calls }
    }
    // The end of the last thing read whole (a code span, a fence, a quoted string, a value): text held from here
    // on is read again with the next piece, and nothing before it is.
    let floor = start
    // Where text held from `i` on starts: the whitespace before it waits with it.
    const back = (i: number) => {
      i = Math.max(i, floor)
      while (i > floor && /\s/.test(text[i - 1] as string)) i--
      return i
    }
    const found = (calls: Array<WrittenCall>) =>
      calls.length > 0 && calls.every((call) => fits(call, this.tools))
    if (this.tools.size === 0) return show(text.length)
    let i = start
    // Text that goes on a string in double quotes from an earlier piece: nothing in it is a call.
    if (this.quoted) {
      const close = quoteEnd(text, start)
      if (close === -1) return show(quotedTo(text, start, final))
      this.quoted = false
      i = floor = close + 1
    }
    while (i < text.length) {
      const mark = text[i] as string
      if (mark === "`" || mark === "~") {
        const size = run(text, i, mark)
        // A run at the end could still grow (into a fence, or a longer one).
        if (i + size === text.length && !final) return show(back(i))
        const line = text.indexOf("\n", i + size)
        const info = text.slice(i + size, line === -1 ? text.length : line)
        // A fence: three or more at a line's start, its body from the next line. (A backtick fence's info
        // string holds no backtick.)
        if (
          size >= 3 &&
          startsLine(text, i) &&
          !(mark === "`" && info.includes("`"))
        ) {
          if (line === -1) return final ? show(text.length) : show(back(i))
          const close = this.fenceEnd(text, line + 1, mark, size, final)
          if (!close) return final ? show(text.length) : show(back(i))
          const calls = this.fencedCall(text.slice(line + 1, close.at))
          if (found(calls)) return show(i, calls)
          // Display-only: the fence is passed whole, nothing in it read again.
          i = floor = close.end
          continue
        }
        // A code span, to the next run of as many backticks: display-only, an example in a sentence.
        if (mark === "`") {
          const close = spanEnd(text, i + size, size, final)
          if (close === -1) return final ? show(text.length) : show(back(i))
          i = floor = close + size
          continue
        }
        i += size
        continue
      }
      // A string in double quotes is one value: what it quotes, a call included, is text. Its text streams as
      // it comes.
      if (text[i] === '"') {
        const close = quoteEnd(text, i + 1)
        if (close === -1) {
          this.quoted = true
          return show(quotedTo(text, i + 1, final))
        }
        i = floor = close + 1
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
        // A call between control tokens ends with the same token, else it isn't one; still to come, it waits.
        const rest = text.slice(read?.end ?? 0)
        const wrapped =
          !call.wrap || (read !== undefined && rest.startsWith(call.wrap))
        if (
          read &&
          call.wrap &&
          !wrapped &&
          !final &&
          call.wrap.startsWith(rest)
        )
          return show(back(i))
        if (read && !wrapped) {
          i = floor = read.end
          continue
        }
        if (read) {
          // A call stands alone, as the model writes one: at a line's start (not indented as code), and
          // nothing after it on its line. One in a sentence is an example.
          let after = read.end + (call.wrap?.length ?? 0)
          while (text[after] === " " || text[after] === "\t") after++
          const ends = lineEnds(text, after, final)
          if (ends === "open") return show(back(i))
          const alone = startsLine(text, i) && ends === "end"
          // The signal that it's a call: its strings between control tokens.
          const calls =
            alone &&
            isRecord(read.value) &&
            read.tokens + this.wrapTokens(call) > 0
              ? [
                  this.bare.has(name) && !this.callBefore(text, i, name)
                    ? { name, arguments: {} }
                    : this.call(name, read.value)
                ].filter((c): c is WrittenCall => c !== undefined)
              : []
          if (found(calls)) return show(i, calls)
          i = floor = read.end
          continue
        }
      }
      const char = text[i]
      if (char === "{" || char === "[") {
        const close = closing(text, i)
        if (close === -1) return final ? show(text.length) : show(back(i))
        // Whatever the value holds is its own: nothing inside it is read as a call.
        i = floor = close + 1
        continue
      }
      i++
    }
    if (final) return show(text.length)
    // A word at the end that could still become a tool's name or "Call" (or a fence's first backticks, a
    // control token the call could open with, or whitespace) waits.
    const tail =
      /\s*(?:<(?:c(?:t(?:r(?:l\d*>?)?)?)?)?)?(?:\b[Cc][Aa][Ll][Ll]\b[:\s]*)?([A-Za-z_][\w-]*)?\s*$|\s*`{1,2}$/.exec(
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
  return new WrittenCallStream(tools, supplied).end(text).calls
}
