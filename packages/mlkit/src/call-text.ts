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
 * from the held text (see `writtenCalls`).
 */
const OPENING = "<ctrl42>"
const CLOSING = "<ctrl43>"

export function callTextFilter() {
  /** Text from the opening token on, or the end of a chunk that may be the start of one. */
  let held = ""
  let inCall = false
  return {
    push(text: string): string {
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
     * The calls the held text writes out (see `writtenCalls`), for a response
     * ML Kit read none from. Their text leaves what's held, and what's left
     * is the reply's text, which `end` then gives whatever it's told.
     */
    readCalls(tools: ReadonlySet<string>): Array<WrittenCall> {
      if (!inCall) return []
      const read = writtenCalls(held, tools)
      if (read.calls.length > 0) {
        held = read.text
        inCall = false
      }
      return read.calls
    },
    end(calledTools: boolean): string {
      const rest = calledTools && inCall ? "" : held
      held = ""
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

/** The call written at `at` (a `<ctrl42>call:NAME{…}<ctrl43>` block naming one of `tools`), and where it ends. */
function callAt(
  text: string,
  at: number,
  tools: ReadonlySet<string>
): { call: WrittenCall; end: number } | undefined {
  const head = /<ctrl42>\s*call:([^\s{<]+)\s*(?=\{)/y
  head.lastIndex = at
  const match = head.exec(text)
  if (!match || !tools.has(match[1] as string)) return undefined
  const read = readValue(text, head.lastIndex)
  if (!read) return undefined
  const value = read.value
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return undefined
  let end = read.end
  while (end < text.length && /\s/.test(text[end] as string)) end++
  if (!text.startsWith(CLOSING, end)) return undefined
  return {
    call: {
      name: match[1] as string,
      arguments: value as WrittenCall["arguments"]
    },
    end: end + CLOSING.length
  }
}

/**
 * The calls a response writes out in Gemini Nano's own format,
 * `<ctrl42>call:NAME{…}<ctrl43>`, in the order written, and its text without
 * them. A block is a call where it names one of `tools` and its arguments
 * read whole, strings between control tokens or in double quotes; any other
 * block stays in the text as it was. The text left around the calls is
 * trimmed where they were taken out.
 */
export function writtenCalls(
  text: string,
  tools: ReadonlySet<string>
): { text: string; calls: Array<WrittenCall> } {
  const calls: Array<WrittenCall> = []
  const pieces: Array<string> = []
  let from = 0
  for (let i = text.indexOf(OPENING); i !== -1;) {
    const found = callAt(text, i, tools)
    if (found) {
      pieces.push(text.slice(from, i))
      calls.push(found.call)
      from = found.end
      i = text.indexOf(OPENING, found.end)
    } else i = text.indexOf(OPENING, i + OPENING.length)
  }
  if (calls.length === 0) return { text, calls }
  pieces.push(text.slice(from))
  // Each piece is next to a call taken out: the whitespace beside the call goes with it.
  const rest = pieces.map((piece) => piece.trim()).filter(Boolean)
  return { text: rest.join("\n"), calls }
}
