/**
 * Gemini Nano writes a tool call as text between two control tokens,
 * `<ctrl42>call:get_weather{city:<ctrl46>Paris<ctrl46>}<ctrl43>`, and ML Kit
 * streams that text (in the response, and at the end of the thinking) beside
 * the call it reads from it. The call is already an event of its own, so its
 * text is kept out of the reply.
 *
 * `push` returns the text that can go out: everything up to the opening
 * token, with what follows held back. `end` returns what was held if the
 * response made no call after all (the model wrote the token as plain text),
 * and nothing if it did.
 *
 * At times ML Kit reads no call from that text, and the response ends with
 * the call written out and none made: Gemini Nano 4 on a Pixel (DeckGen,
 * tools passed), for "remove all the cards from my deck", wrote
 * `<ctrl42>call:removeCardsByDescription{description: "*",board:<ctrl46>deck<ctrl46>}<ctrl43>`,
 * one string quoted and one between tokens. `readCalls` reads such calls
 * from the reply (see `writtenCalls`).
 */
import { validateJsonSchema } from "@tanstack/ai"
import type { Tool } from "@tanstack/ai"

import { heldAsCall } from "./messages.js"

const OPENING = "<ctrl42>"
const CLOSING = "<ctrl43>"
/** A reply's start that opens a call with a quote in place of its mark, and one that may still become it. */
const QUOTED_CALL = /^"\s*call:[^\s{<"]+\s*\{/
const MAYBE_QUOTED_CALL =
  /^"\s*(?:c(?:a(?:l(?:l(?::(?:[^\s{<"]+\s*)?)?)?)?)?)?$/

/**
 * `holdLeadingSpace`: whitespace before the first other text waits too, so a
 * reply that turns out to be nothing but calls (see `readCalls`) shows none
 * of it. Where it isn't, the whitespace goes out with the text after it, or
 * at the end. So does a reply that opens as a call with a quote in place of
 * its opening mark (`"call:NAME{…}<ctrl43>`, see `lenientRead`): it's held
 * whole, as a call's text is from its mark on.
 */
export function callTextFilter({
  holdLeadingSpace = false
}: { holdLeadingSpace?: boolean } = {}) {
  /** The whole text pushed: a reply's calls are read from all of it. */
  let whole = ""
  /** Text from the opening token on, or the end of a chunk that may be the start of one. */
  let held = ""
  let inCall = false
  /** Leading whitespace waiting (with `holdLeadingSpace`), until other text is shown. */
  let lead = ""
  /** Whether text other than whitespace has been shown. */
  let started = false
  const pass = (text: string): string => {
    if (inCall) {
      held += text
      return ""
    }
    const all = held + text
    const at = all.indexOf(OPENING)
    if (at >= 0) {
      inCall = true
      held = all.slice(at)
      return all.slice(0, at)
    }
    // The end of the text may be the opening token's start: it waits for the next chunk.
    let keep = Math.min(OPENING.length - 1, all.length)
    while (keep > 0 && !OPENING.startsWith(all.slice(all.length - keep))) keep--
    held = all.slice(all.length - keep)
    return all.slice(0, all.length - keep)
  }
  return {
    push(text: string): string {
      whole += text
      const out = pass(text)
      if (!holdLeadingSpace || started) return out
      lead += out
      const head = lead.trimStart()
      if (!head) return ""
      // A reply that opens as a call with a quote in place of its mark (`"call:NAME{`) is held as a call's
      // text is, and one that may still become one waits.
      if (QUOTED_CALL.test(head)) {
        inCall = true
        held = lead + held
        lead = ""
        return ""
      }
      if (MAYBE_QUOTED_CALL.test(head)) return ""
      started = true
      const shown = lead
      lead = ""
      return shown
    },
    /** Whether text is held back, until `end` says whether it was a call. */
    get holding(): boolean {
      return held !== "" || lead !== ""
    },
    /**
     * The calls the reply writes out (see `writtenCalls`), for a response ML
     * Kit read none from. Where it makes them, the reply is nothing but them,
     * and nothing is held to show.
     */
    readCalls(tools: ReadonlyArray<Tool>): Array<WrittenCall> {
      if (!inCall) return []
      const calls = writtenCalls(whole, tools)
      if (calls.length > 0) {
        held = lead = ""
        inCall = false
      }
      return calls
    },
    end(calledTools: boolean): string {
      const rest = calledTools && inCall ? "" : lead + held
      held = whole = lead = ""
      inCall = started = false
      return rest
    }
  }
}

export type WrittenCall = { name: string; arguments: Record<string, unknown> }

/**
 * A value in Gemini Nano's call format, read from `at`: an object or array, a
 * string between two of the same control token (`<ctrl46>deck<ctrl46>`) or
 * in double quotes, a number, true, false or null. Keys are bare or quoted.
 * Undefined where it isn't one.
 */
function readValue(
  text: string,
  at: number
): { value: unknown; end: number } | undefined {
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
      const done = (end: number) => ({
        value: char === "{" ? object : array,
        end
      })
      i = skip(i + 1)
      if (text[i] === close) return done(i + 1)
      for (;;) {
        if (char === "{") {
          i = skip(i)
          const key = /^(?:("(?:[^"\\]|\\.)*")|([A-Za-z_][\w-]*))\s*:/.exec(
            text.slice(i)
          )
          if (!key) return undefined
          const name = key[1] !== undefined ? json(key[1]) : key[2]
          // A key written twice gives one argument two values: which is meant is a guess.
          if (typeof name !== "string" || Object.hasOwn(object, name))
            return undefined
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
        if (text[i] === close) return done(i + 1)
        return undefined
      }
    }
    // A string between two of the same control token: <ctrl46>…<ctrl46>.
    const token = /^<ctrl\d+>/.exec(text.slice(i))?.[0]
    if (token) {
      const end = text.indexOf(token, i + token.length)
      if (end === -1) return undefined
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
    const parsed = json(literal)
    if (parsed === undefined) return undefined
    return { value: parsed, end: i + literal.length }
  }
  return value(at)
}

const json = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown
  } catch {
    return undefined
  }
}

/**
 * Where the block opened at `at` ends, after its closing token: its strings
 * (in double quotes, or between two of the same control token) and its
 * brackets are read as units, so a block written inside a string is part of
 * it. -1 where it doesn't end (the reply ends first), or where an opening or
 * closing token comes where it can't (inside brackets, or another block
 * opening in it): such a block isn't one to read anything from.
 */
function blockEnd(text: string, at: number): number {
  let depth = 0
  for (let i = at + OPENING.length; i < text.length;) {
    const char = text[i]
    if (char === '"') {
      i++
      while (i < text.length && text[i] !== '"') i += text[i] === "\\" ? 2 : 1
      if (i >= text.length) return -1
      i++
      continue
    }
    const token =
      char === "<" ? /^<ctrl\d+>/.exec(text.slice(i, i + 16))?.[0] : undefined
    if (token === CLOSING) return depth === 0 ? i + CLOSING.length : -1
    if (token === OPENING) return -1
    if (token) {
      const end = text.indexOf(token, i + token.length)
      if (end === -1) return -1
      i = end + token.length
      continue
    }
    if (char === "{" || char === "[") depth++
    else if (char === "}" || char === "]") {
      depth--
      if (depth < 0) return -1
    }
    i++
  }
  return -1
}

/** The call the block from `at` to `end` is: `<ctrl42>call:NAME{…}<ctrl43>`, naming one of `tools`, read whole. */
function callIn(
  text: string,
  at: number,
  end: number,
  tools: ReadonlySet<string>
): WrittenCall | undefined {
  const head = /<ctrl42>\s*call:([^\s{<]+)\s*(?=\{)/y
  head.lastIndex = at
  const match = head.exec(text)
  if (!match || !tools.has(match[1] as string)) return undefined
  const read = readValue(text, head.lastIndex)
  if (!read) return undefined
  const value = read.value
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return undefined
  let close = read.end
  while (close < end && /\s/.test(text[close] as string)) close++
  if (close !== end - CLOSING.length) return undefined
  return {
    name: match[1] as string,
    arguments: value as WrittenCall["arguments"]
  }
}

/**
 * Whether a tool takes no parameters, as its schema says outright: an object
 * schema that declares no property and takes no others
 * (`{ type: "object", properties: {}, additionalProperties: false }`). One
 * with no schema, or that leaves `additionalProperties` out, takes any
 * object, and its code may read what it's given; one that holds anything else
 * (a property, even an optional one, `anyOf`, a `$ref`) takes that.
 */
function takesNothing(tool: Tool): boolean {
  const schema = tool.inputSchema as Record<string, unknown> | undefined
  if (typeof schema !== "object" || schema === null) return false
  const plain = new Set([
    "type",
    "properties",
    "required",
    "additionalProperties",
    "description",
    "title",
    "$schema",
    "$comment"
  ])
  const { type, properties, required, additionalProperties } = schema
  return (
    Object.keys(schema).every((key) => plain.has(key)) &&
    (type === undefined || type === "object") &&
    (properties === undefined ||
      (typeof properties === "object" &&
        properties !== null &&
        Object.keys(properties).length === 0)) &&
    (required === undefined ||
      (Array.isArray(required) && required.length === 0)) &&
    additionalProperties === false
  )
}

/** Whether a call's arguments pass its tool's input schema, as `chat()` checks them before running it. */
function fits(call: WrittenCall, tools: ReadonlyArray<Tool>): boolean {
  const tool = tools.find((offered) => offered.name === call.name)
  if (!tool) return false
  const schema = tool.inputSchema ?? { type: "object", properties: {} }
  return !validateJsonSchema(schema, call.arguments).issues
}

/**
 * The calls a reply writes out in Gemini Nano's own format,
 * `<ctrl42>call:NAME{…}<ctrl43>`, in the order written, where the reply is
 * nothing but them: blocks and whitespace, as the Pixel's was (the first
 * block on a line indented three spaces at most, since four or a tab make a
 * Markdown code block). Any other
 * text, before, between or after them, and the reply makes no call. A
 * reply's text may show a call on purpose (in quotes, in a code example,
 * after "Do not run the following:"), and telling an example from a call by
 * the words around it is guesswork. A reply that is only calls has no words
 * around them.
 *
 * Every block must name one of `tools`, read whole (strings between control
 * tokens or in double quotes), pass that tool's input schema, as `chat()`
 * checks it (`validateJsonSchema`), and be one ML Kit's conversation can
 * hold when the next step sends it back (`heldAsCall`: a null in a list
 * can't be, and the next step would fail after the tool ran). One that
 * doesn't, and none is made: `chat()` runs a turn's calls in order and turns away only the one
 * that fails, so "remove all the cards, then add Opt" with the add missing a
 * field would empty the deck and add nothing.
 *
 * Every block is read as one unit (see `blockEnd`): a block written inside
 * another's string is the other's.
 */
export function writtenCalls(
  text: string,
  tools: ReadonlyArray<Tool>
): Array<WrittenCall> {
  const names = new Set(tools.map((tool) => tool.name))
  const bare = new Set(tools.filter(takesNothing).map((tool) => tool.name))
  // A call to a tool that takes no parameters is made by its name alone where its block is whole, or the
  // reply ends inside its arguments (see `bareCall`), by either reading: what's written after the name
  // isn't its input, read or not.
  const calls =
    strictRead(text, names, bare) ?? lenientRead(text, names, bare) ?? []
  return calls.every(
    (call) => fits(call, tools) && heldAsCall(call.arguments, call.name)
  )
    ? calls
    : []
}

/** Where the first block on a line, at `i` after whitespace from `after`, is indented as code: four spaces, or a tab. */
function indented(text: string, after: number, i: number): boolean {
  const line = text.lastIndexOf("\n", i - 1) + 1
  return (after === 0 || line > after) && !/^ {0,3}$/.test(text.slice(line, i))
}

/**
 * A call at `at` to one of `bare`, the tools that take no parameters: that
 * tool by its name alone, whatever follows the name (it runs with nothing, so
 * that isn't read), where its block is whole: opened with `<ctrl42>`, ending
 * at its first `<ctrl43>`, with no other call opening before it, with its
 * mark or a quote (`"call:`), in a string or not. Or where the reply ends
 * inside its arguments (see `endsInArguments`), with no `<ctrl43>` after it:
 * the block is the reply's last, and nothing follows it. Undefined where the
 * text at `at` isn't such a call: its arguments are read then, as any call's
 * are, and its schema takes none, so a call written as `{}` alone is made. A
 * call to one of them opened with a quote isn't such a call either.
 */
function bareCall(
  text: string,
  at: number,
  bare: ReadonlySet<string>
): { name: string; end: number } | undefined {
  const named = /<ctrl42>\s*call:([^\s{<"]+)/y
  named.lastIndex = at
  const own = named.exec(text)
  if (!own || !bare.has(own[1] as string)) return undefined
  const end = text.indexOf(CLOSING, named.lastIndex)
  const block = text.slice(named.lastIndex, end === -1 ? undefined : end)
  if (block.includes(OPENING) || /"\s*call:/.test(block)) return undefined
  if (end !== -1) return { name: own[1] as string, end: end + CLOSING.length }
  // A reply can stop inside a call's block, its `<ctrl43>` never written: Gemini Nano 4 on a Pixel
  // (DeckGen, December 16, 2026), for "what does Thoughtseize do? and what are some similar cards to
  // it?", wrote only `<ctrl42>call:lookupCards{lookupCardsByName:{names:[<ctrl46>Thoughtseize<ctrl46>"]}`
  // to lookupCards, which takes nothing, one `}` and the closing mark missing and a stray quote in it.
  // Which tool it calls is known, and what it runs with too: nothing. A call to a tool that takes
  // parameters stays no call, since what it runs with is cut off.
  return endsInArguments(text, named.lastIndex)
    ? { name: own[1] as string, end: text.length }
    : undefined
}

/**
 * Whether the reply ends inside the arguments that open at `at`, just after a
 * call's name: their `{` follows, and the reply ends before it closes, or just
 * after (where the block's `<ctrl43>` would be). Where it closes and anything
 * follows, the block ended there with text after it: no call.
 *
 * Strings are read as units, opened by a quote or a mark only where a key or
 * value can start (after `{`, `[`, `,` or `:`): elsewhere it's stray, as the
 * Pixel's quote just after a closed string was. A malformed one may end two
 * ways, at its matching mark (`<ctrl46>…<ctrl46>`, `"…"`) or at the first
 * mark or quote (`<ctrl46>…"`), and the reply must end inside the arguments
 * by both: where one reading closes them before more text, that text may be
 * the reply's own.
 *
 * By both readings, what's read must be the start of arguments, each thing
 * where one can be: keys (a word, or a string) each followed by a colon and a
 * value; values that are strings, literals (a number, true, false or null)
 * or brackets; commas between them; brackets that match. Only a literal at
 * the reply's very end may be unfinished (`tr`, `1.`), as may a key (a word
 * whose colon hasn't come yet). Anything else, such as a sentence or a word
 * with its full stop (`<ctrl42>call:clearDeck{\nNo.`), in any language, is
 * the reply's own text, and the call isn't made.
 */
function endsInArguments(text: string, at: number): boolean {
  while (at < text.length && /\s/.test(text[at] as string)) at++
  if (text[at] !== "{") return false
  const tokenAt = (i: number) =>
    text[i] === "<" ? /^<ctrl\d+>/.exec(text.slice(i, i + 16))?.[0] : undefined
  return [true, false].every((matching) => {
    /** The brackets open, innermost last. */
    const open: Array<string> = []
    /** What can come next: a key (or the object's end), the colon after one, a value, or what follows one. */
    let wants: "key" | "colon" | "value" | "after" = "value"
    /** Whether what was read last is a string: a mark just after one is stray. */
    let quoted = false
    for (let i = at; i < text.length;) {
      const char = text[i] as string
      if (/\s/.test(char)) {
        i++
        continue
      }
      const mark = char === '"' ? '"' : tokenAt(i)
      if (mark && quoted && wants === "after") {
        // Stray, just after a string, as the Pixel's quote was.
        i += mark.length
        continue
      }
      quoted = false
      if (mark) {
        if (wants !== "key" && wants !== "value") return false
        // A string: it runs to its close, or to the reply's end.
        let k = i + mark.length
        for (;;) {
          if (k >= text.length) return true
          if (mark === '"' && text[k] === "\\") {
            k += 2
            continue
          }
          const close = text[k] === '"' ? '"' : tokenAt(k)
          if (close && (close === mark || !matching)) {
            i = k + close.length
            break
          }
          k += close?.length ?? 1
        }
        wants = wants === "key" ? "colon" : "after"
        quoted = true
        continue
      }
      const word = /[\w$.+-]+/y
      word.lastIndex = i
      const read = word.exec(text)?.[0]
      if (read) {
        // A key, or a literal value; at the reply's end, the start of one.
        const ends = i + read.length === text.length
        if (wants === "key") {
          if (!/^[A-Za-z_$][\w$-]*$/.test(read)) return false
          wants = "colon"
        } else if (wants === "value") {
          const whole = LITERAL.test(read)
          const begun =
            /^-?(?:\d+(?:\.\d*)?(?:[eE][+-]?\d*)?)?$/.test(read) ||
            ["true", "false", "null"].some((literal) =>
              literal.startsWith(read)
            )
          if (!whole && !(ends && begun)) return false
          wants = "after"
        } else return false
        i += read.length
        continue
      }
      const top = open.at(-1)
      if (char === "{" || char === "[") {
        if (wants !== "value") return false
        open.push(char)
        wants = char === "{" ? "key" : "value"
      } else if (char === "}" || char === "]") {
        const empty = wants === (char === "}" ? "key" : "value")
        if (top !== (char === "}" ? "{" : "[") || !(wants === "after" || empty))
          return false
        open.pop()
        wants = "after"
        if (open.length === 0) return text.slice(i + 1).trim() === ""
      } else if (char === ":" && wants === "colon") wants = "value"
      else if (char === "," && wants === "after")
        wants = top === "{" ? "key" : "value"
      else return false
      i++
    }
    return true
  })
}

/** A literal value written whole: a number, true, false or null. */
const LITERAL = /^(?:-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)$/

/** The reply's calls, each string between matching delimiters: undefined where it isn't only such calls. */
function strictRead(
  text: string,
  names: ReadonlySet<string>,
  bare: ReadonlySet<string>
): Array<WrittenCall> | undefined {
  const calls: Array<WrittenCall> = []
  let i = 0
  for (;;) {
    const after = i
    while (i < text.length && /\s/.test(text[i] as string)) i++
    if (i === text.length) return calls
    if (!text.startsWith(OPENING, i) || indented(text, after, i))
      return undefined
    const own = bareCall(text, i, bare)
    if (own) {
      calls.push({ name: own.name, arguments: {} })
      i = own.end
      continue
    }
    const end = blockEnd(text, i)
    if (end === -1) return undefined
    const call = callIn(text, i, end, names)
    if (!call) return undefined
    calls.push(call)
    i = end
  }
}

type Read<T> = { value: T; end: number }

/**
 * The reply's calls read leniently, where `strictRead` can't read them: as
 * Gemini Nano 4 wrote one on a Pixel (DeckGen),
 * `<ctrl42>call:editCards{removeCardsByName:{cards:[{quantity:1,name:<ctrl46>Force of Will<ctrl46>,board:<ctrl46>deck"}]}<ctrl43>`,
 * a string may close with the other delimiter (`<ctrl46>…"`, `"…<ctrl46>`),
 * and the brackets still open at a call's closing token close there. A
 * string still open there doesn't: the call was cut off in it.
 *
 * Every reading of the whole reply is tried, and the calls are made only
 * where there's one: where mismatched delimiters let the same text read two
 * ways (`a:<ctrl46>x",b:"y"` is a and b, or a holding all of it), it's no
 * call. Undefined there, and where there's none.
 */
function lenientRead(
  text: string,
  names: ReadonlySet<string>,
  bare: ReadonlySet<string>
): Array<WrittenCall> | undefined {
  let budget = 20000
  const tick = () => {
    if ((budget -= 1) < 0) throw new Error("too many readings")
  }
  // A quote in a string opened with a mark, with a comma, a closing bracket, the call's closing token, a
  // key or another string after it, could end the string: what follows it may be the call's next
  // arguments, or the list's next items. Every one a reading
  // meets must end its string in the reading made, and none may be in a string's text: where ending it
  // there reads no call (`name:<ctrl46>Opt",quantity:1 board:"x"`, a separator missing), reading what
  // follows as the string's text instead is a guess, and where both read, which is meant is one too.
  const ending = new Set<number>()
  const ended = new Set<number>()
  let heldInText = false
  // The strings of the reading under way, outermost first: the quote each ends at, if it's one of those,
  // and those it holds as text.
  const path: Array<{ end?: number; holds: ReadonlyArray<number> }> = []
  const skip = (i: number) => {
    while (i < text.length && /\s/.test(text[i] as string)) i++
    return i
  }
  const tokenAt = (i: number) =>
    text[i] === "<" ? /^<ctrl\d+>/.exec(text.slice(i, i + 16))?.[0] : undefined
  /** Whether a value can end at `i`: a comma, a closing bracket, or the call's closing token next. */
  const ends = (i: number) => {
    const j = skip(i)
    return /[,}\]]/.test(text[j] ?? "") || text.startsWith(CLOSING, j)
  }
  function* strings(i: number): Generator<Read<string>> {
    const open = text[i] === '"' ? '"' : tokenAt(i)
    if (!open || open === OPENING || open === CLOSING) return
    const body = i + open.length
    const holds: Array<number> = []
    for (let k = body; k < text.length;) {
      tick()
      if (open === '"' && text[k] === "\\") {
        k += 2
        continue
      }
      const token = tokenAt(k)
      // The call's own tokens are never in a string read this way: a string open at them was cut off.
      if (token === OPENING || token === CLOSING) return
      // A quote, or any string mark: `<ctrl46>…<ctrl46>`, `<ctrl46>…"`, `"…<ctrl46>`, `<ctrl46>…<ctrl47>`.
      const close: string | undefined = text[k] === '"' ? '"' : token
      // A quote that could end a string opened with a mark (see `ending`): one a value can end at, or one
      // a key or another string follows, its comma left out, where it can't end (`<ctrl46>Opt" quantity:1`,
      // `[<ctrl46>Opt" "Lightning Bolt"]`, `[<ctrl46>Opt" <ctrl46>Bolt<ctrl46>]`). A mark just after it,
      // with no space between, is its string's own close: `<ctrl46>Say "hi"<ctrl46>`.
      const quote =
        open !== '"' &&
        close === '"' &&
        (ends(k + 1) ||
          /^(?:\s*(?:"(?:[^"\\]|\\.)*"|[A-Za-z_][\w-]*)\s*:|\s*"|\s+<ctrl\d+>)/.test(
            text.slice(k + 1, k + 200)
          ))
      if (quote) ending.add(k)
      if (close && ends(k + close.length)) {
        const raw = text.slice(body, k)
        // A quoted string's escapes are JSON's, read as JSON reads them: one it can't read is no string.
        const decoded = open === '"' ? json(`"${raw}"`) : raw
        if (typeof decoded === "string") {
          path.push({ end: quote ? k : undefined, holds: [...holds] })
          yield { value: decoded, end: k + close.length }
          path.pop()
        }
      }
      if (quote) holds.push(k)
      // A string ends at its first mark, closed there or not at all; a quoted one at its first quote too. A
      // quote in a marked string may close it, or be its own: `<ctrl46>Say "hi"<ctrl46>`.
      if (close && (open === '"' || close !== '"')) return
      k += close?.length ?? 1
    }
  }
  /** A value from `i`; `outer` where it's the call's own arguments, whose brace alone may be left open. */
  function* value(i: number, outer = false): Generator<Read<unknown>> {
    tick()
    i = skip(i)
    if (text[i] === "{") yield* members(skip(i + 1), [], outer)
    else if (text[i] === "[") yield* items(skip(i + 1), [])
    else if (text[i] === '"' || tokenAt(i)) yield* strings(i)
    else {
      // Everything up to the next separator, read as JSON reads it: a number, true, false or null. One it
      // can't read (`01`, `1.`, a bare word) is no value, never one dropped or cut short.
      const literal = /^[^\s,:{}[\]"<]+/.exec(text.slice(i))?.[0]
      const read = literal === undefined ? undefined : json(literal)
      if (literal !== undefined && read !== undefined)
        yield { value: read, end: i + literal.length }
    }
  }
  const object = (entries: ReadonlyArray<[string, unknown]>) => {
    const made: Record<string, unknown> = {}
    for (const [key, item] of entries)
      Object.defineProperty(made, key, {
        value: item,
        enumerable: true,
        writable: true,
        configurable: true
      })
    return made
  }
  function* members(
    i: number,
    entries: ReadonlyArray<[string, unknown]>,
    outer: boolean
  ): Generator<Read<Record<string, unknown>>> {
    tick()
    if (text[i] === "}") return yield { value: object(entries), end: i + 1 }
    // The call's own brace, left open at its closing token after a whole value (which the call then
    // reads), as the Pixel's was. Never an object or list inside it, and never a call with nothing in it,
    // or one cut off after a comma: an unfinished call isn't made with what it has.
    if (outer && entries.length > 0 && text.startsWith(CLOSING, i))
      return yield { value: object(entries), end: i }
    if (entries.length > 0) {
      if (text[i] !== ",") return
      i = skip(i + 1)
    }
    const key = /^(?:("(?:[^"\\]|\\.)*")|([A-Za-z_][\w-]*))\s*:/.exec(
      text.slice(i)
    )
    if (!key) return
    const name = key[1] !== undefined ? json(key[1]) : key[2]
    // A key written twice gives one argument two values: which is meant is a guess.
    if (typeof name !== "string" || entries.some(([seen]) => seen === name))
      return
    for (const item of value(i + key[0].length))
      yield* members(skip(item.end), [...entries, [name, item.value]], outer)
  }
  function* items(
    i: number,
    list: ReadonlyArray<unknown>
  ): Generator<Read<Array<unknown>>> {
    tick()
    if (text[i] === "]") return yield { value: [...list], end: i + 1 }
    if (list.length > 0) {
      if (text[i] !== ",") return
      i = skip(i + 1)
    }
    for (const item of value(i))
      yield* items(skip(item.end), [...list, item.value])
  }
  function* reply(
    i: number,
    calls: ReadonlyArray<WrittenCall>
  ): Generator<Array<WrittenCall>> {
    tick()
    const after = i
    i = skip(i)
    if (i === text.length) return yield [...calls]
    if (indented(text, after, i)) return
    // A call to a tool that takes no parameters, from a whole block: its one reading.
    const own = bareCall(text, i, bare)
    if (own)
      return yield* reply(own.end, [
        ...calls,
        { name: own.name, arguments: {} }
      ])
    // The call opens with its mark, or a quote in its place: `"call:NAME{…}<ctrl43>`.
    const head = /(<ctrl42>|")\s*call:([^\s{<"]+)\s*(?=\{)/y
    head.lastIndex = i
    const match = head.exec(text)
    if (!match || !names.has(match[2] as string)) return
    for (const read of value(head.lastIndex, true)) {
      const close = skip(read.end)
      const args = read.value
      if (typeof args !== "object" || args === null || Array.isArray(args))
        continue
      // It closes with its mark, or a quote in its place, where it opened with its own mark: a call
      // with a quote for both is a call quoted in prose. A quote closing it is followed by whitespace,
      // the next call, or the reply's end.
      const end = text.startsWith(CLOSING, close)
        ? close + CLOSING.length
        : match[1] === OPENING && text[close] === '"'
          ? close + 1
          : -1
      if (end === -1) continue
      const next = skip(end)
      if (
        text[close] === '"' &&
        next < text.length &&
        !text.startsWith(OPENING, next) &&
        text[next] !== '"'
      )
        continue
      yield* reply(end, [
        ...calls,
        {
          name: match[2] as string,
          arguments: args as WrittenCall["arguments"]
        }
      ])
    }
  }
  try {
    let found: Array<WrittenCall> | undefined
    for (const calls of reply(0, [])) {
      if (found && JSON.stringify(found) !== JSON.stringify(calls))
        return undefined
      found = calls
      for (const string of path) {
        if (string.holds.length > 0) heldInText = true
        if (string.end !== undefined) ended.add(string.end)
      }
    }
    if (heldInText || [...ending].some((quote) => !ended.has(quote)))
      return undefined
    return found
  } catch {
    return undefined
  }
}
