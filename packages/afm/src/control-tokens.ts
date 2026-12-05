/**
 * Control tokens of a model's own call format, out of what the adapter passes
 * on.
 *
 * AFM 3 Core (an iPhone on iOS 27), asked for notes before its reply, at times
 * writes the call it means to make out in them, as text in its own call
 * format, string delimiters and all:
 * `add_to_cart{items:[{name:<ctrl46>apple<ctrl46>,quantity:2}]}`. The reply's
 * prompt hands the notes back (`thoughtsPrompt`), and the real call that
 * follows copied them into its arguments, the brackets gone: items named
 * "ctrl46applectrl46", a folder "ctrl46notesctrl46". Through the afm device
 * suite at reasoning minimal, the notes had them in 7 of 24 runs, and a call's
 * arguments in 1 of those 7. Letting the notes' response call tools didn't
 * stop it: with the framework free to take the call, the model still wrote it
 * out in the notes. AFM 3 Core Advanced (a Mac) never did either.
 *
 * So the tokens come out of the notes before they're shown or handed back,
 * and, in a turn whose notes held them, out of a call's string values before
 * the call is passed on. A conversation that holds the tokens itself (a user
 * asking about the text `<ctrl46>`) keeps those tokens in the notes: there
 * they're the user's, not a leak. Other tokens still come out. A call's value the conversation holds as it is (a file
 * name the user typed, a tool's result passed on) is kept too.
 */

/** A control token as the framework writes it into text: `<ctrl46>`. */
const TOKEN = /<ctrl\d+>/g
/** The start of a token at a piece of text's end, which the next piece may finish. */
const PARTIAL = /<(?:c(?:t(?:r(?:l\d*)?)?)?)?$/
/** A string value wrapped in one token on each side, its brackets gone: "ctrl46applectrl46". */
const WRAPPED = /^ctrl(\d+)([\s\S]*)ctrl\1$/
/** The same, its brackets kept: "<ctrl46>apple<ctrl46>". */
const BRACKETED = /^<ctrl(\d+)>([\s\S]*)<ctrl\1>$/

/** The control tokens in `text`. */
export const controlTokensIn = (text: string): ReadonlySet<string> =>
  new Set(text.match(TOKEN) ?? [])

/** `text` without control tokens, but for the ones in `kept`. */
export const withoutControlTokens = (
  text: string,
  kept: ReadonlySet<string> = new Set()
) => text.replace(TOKEN, (token) => (kept.has(token) ? token : ""))

/**
 * A stream's pieces without control tokens: `push` gives each piece's text to
 * pass on, holding back a token's start until the next piece finishes it or
 * shows it isn't one, and `flush` gives what's held at the end.
 */
export function controlTokenFilter(kept: ReadonlySet<string> = new Set()) {
  let held = ""
  return {
    push(piece: string) {
      const text = held + piece
      const at = text.search(PARTIAL)
      held = at === -1 ? "" : text.slice(at)
      return withoutControlTokens(at === -1 ? text : text.slice(0, at), kept)
    },
    flush() {
      const rest = held
      held = ""
      return rest
    }
  }
}

type Keep = {
  values: (text: string) => boolean
  tokens: ReadonlySet<string>
  /** The notes as the model wrote them, where a wrapper it copied shows: `<ctrl46>apple<ctrl46>`. */
  notes: string | undefined
  /** Whether the notes leaked tokens: else only a wrapper the notes show comes off. */
  leaked: boolean
}

/**
 * A string value without control tokens wrapped around it, or inside it but
 * for the ones in `keep.tokens`. A value whose wrapper the notes show around
 * text `keep.values` keeps (a path the user asked for) is that text, as it is.
 * Without leaked notes, nothing else comes off.
 */
function cleaned(value: string, keep: Keep): string {
  for (const wrapper of [WRAPPED, BRACKETED]) {
    const found = wrapper.exec(value)
    if (!found) continue
    const [, n, inner] = found
    const shown =
      keep.notes === undefined ||
      keep.notes.includes(`<ctrl${n}>${inner}<ctrl${n}>`)
    if (shown && keep.values(inner)) return inner
  }
  if (!keep.leaked) return value
  return withoutControlTokens(value.replace(WRAPPED, "$2"), keep.tokens)
}

function walk(value: unknown, keep: Keep): unknown {
  if (typeof value === "string")
    return keep.values(value) ? value : cleaned(value, keep)
  if (Array.isArray(value)) return value.map((item) => walk(item, keep))
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, walk(item, keep)])
    )
  return value
}

/**
 * A call's arguments (JSON) without control tokens in their string values,
 * but for the values `kept` keeps and the tokens in `tokens`. Given the turn's
 * `notes`, a wrapper comes off a value `kept` keeps only where they show it;
 * with `leaked` false, nothing else comes off. Arguments that have none, or
 * that aren't JSON, are returned as the model wrote them.
 */
export function argumentsWithoutControlTokens(
  json: string,
  kept: (value: string) => boolean = () => false,
  turn: {
    tokens?: ReadonlySet<string>
    notes?: string
    leaked?: boolean
  } = {}
): string {
  const { tokens = new Set<string>(), notes, leaked = true } = turn
  if (!json.includes("ctrl")) return json
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    return json
  }
  // Arguments nested deeper than the call stack are passed on as the model wrote them.
  let repaired: unknown
  try {
    repaired = walk(parsed, { values: kept, tokens, notes, leaked })
  } catch {
    return json
  }
  return JSON.stringify(repaired) === JSON.stringify(parsed)
    ? json
    : JSON.stringify(repaired)
}
