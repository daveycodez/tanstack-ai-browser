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
const OPENING = "<ctrl42>"
const CLOSING = "<ctrl43>"

export function callTextFilter() {
  /** The whole text pushed: whether a call stands alone is read from all of it. */
  let whole = ""
  /** Text from the opening token on, or the end of a chunk that may be the start of one. */
  let held = ""
  /** Where in `whole` the held call text starts. */
  let from = 0
  let inCall = false
  return {
    push(text: string): string {
      whole += text
      if (inCall) {
        held += text
        return ""
      }
      const all = held + text
      const at = all.indexOf(OPENING)
      if (at >= 0) {
        inCall = true
        held = all.slice(at)
        from = whole.length - all.length + at
        return all.slice(0, at)
      }
      // The end of the text may be the opening token's start: it waits for the next chunk.
      let keep = Math.min(OPENING.length - 1, all.length)
      while (keep > 0 && !OPENING.startsWith(all.slice(all.length - keep)))
        keep--
      held = all.slice(all.length - keep)
      return all.slice(0, all.length - keep)
    },
    /** Whether text is held back, until `end` says whether it was a call. */
    get holding(): boolean {
      return held !== ""
    },
    /**
     * The calls the reply writes out (see `writtenCalls`), for a response ML
     * Kit read none from. Their text leaves what's held, and what's left is
     * the reply's text, which `end` then gives whatever it's told.
     */
    readCalls(tools: ReadonlySet<string>): Array<WrittenCall> {
      if (!inCall) return []
      const read = writtenCalls(whole, tools, from)
      if (read.calls.length > 0) {
        held = read.text
        inCall = false
      }
      return read.calls
    },
    end(calledTools: boolean): string {
      const rest = calledTools && inCall ? "" : held
      held = whole = ""
      from = 0
      inCall = false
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

/** Whether `i` starts a line, after up to three spaces (four are indented code). */
function startsLine(text: string, i: number): boolean {
  let j = i
  while (j > 0 && i - j < 3 && text[j - 1] === " ") j--
  return j === 0 || text[j - 1] === "\n"
}

/** Where `i` is a line's end: a line feed, CR LF, or the text's end. */
const lineEnds = (text: string, i: number) =>
  i === text.length || text[i] === "\n" || text.startsWith("\r\n", i)

/**
 * Markup that can make the text after it code, or hide it: a backtick (a code
 * span, or a fence), a run of tildes that can open a fence, an HTML element
 * whose content is shown as written, an HTML comment.
 */
const CODE = /`|~~~|<!--|<(?:pre|code|xmp|samp|kbd|tt|textarea|script|style)\b/i

/**
 * The calls a reply writes out in Gemini Nano's own format,
 * `<ctrl42>call:NAME{…}<ctrl43>`, in the order written, and its text from
 * `from` on without them.
 *
 * A reply's text may show a call on purpose: an example in a code span or a
 * fence, a call in a sentence ("Do not run … yet"). So its calls are made
 * only where every block it writes is one that stands alone: a line (after
 * up to three spaces) that is nothing but blocks, back to back or apart by
 * spaces, each naming one of `tools` with its arguments read whole (strings
 * between control tokens or in double quotes). One block that isn't (an
 * example, another tool, a block that doesn't read) and the reply makes no
 * call: what it wrote isn't plainly a sequence of calls, and making part of
 * one would do part of what was asked.
 *
 * Nor does a reply with code markup outside its blocks before its last one
 * (see `CODE`). Markdown is not parsed: where a fence opens and closes
 * depends on its container (a list item's indent, a quote), and a boundary
 * misjudged either way would leave an example outside its fence. So any
 * markup that could put a call in code means none is made.
 *
 * Every block is read as one unit (see `blockEnd`): a block written inside
 * another's string is the other's. A block that doesn't end (the reply stops
 * in it, or it's malformed) means no call. Without calls, the text is
 * returned as written; with them, the text around them is trimmed where they
 * were taken out.
 */
export function writtenCalls(
  text: string,
  tools: ReadonlySet<string>,
  from = 0
): { text: string; calls: Array<WrittenCall> } {
  const none = { text: text.slice(from), calls: [] }
  const calls: Array<WrittenCall> = []
  /** The text outside the blocks, each piece up to a line of calls. */
  const pieces: Array<string> = []
  let kept = 0
  for (let i = text.indexOf(OPENING, from); i !== -1;) {
    if (!startsLine(text, i)) return none
    let j = i
    for (;;) {
      const end = blockEnd(text, j)
      if (end === -1) return none
      const call = callIn(text, j, end, tools)
      if (!call) return none
      calls.push(call)
      j = end
      let k = j
      while (text[k] === " " || text[k] === "\t") k++
      if (text.startsWith(OPENING, k)) {
        j = k
        continue
      }
      if (!lineEnds(text, k)) return none
      break
    }
    pieces.push(text.slice(kept, i))
    kept = j
    i = text.indexOf(OPENING, j)
  }
  if (calls.length === 0 || pieces.some((piece) => CODE.test(piece)))
    return none
  // The text from `from` on, outside the calls: the whitespace beside a call goes with it.
  const rest = [
    pieces[0]?.slice(from) ?? "",
    ...pieces.slice(1),
    text.slice(kept)
  ]
    .map((piece) => piece.trim())
    .filter(Boolean)
  return { text: rest.join("\n"), calls }
}
