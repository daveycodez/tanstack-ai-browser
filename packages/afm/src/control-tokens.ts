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
  /** Whether a token is one the notes leaked: theirs, not the conversation's. */
  leaked: (token: string) => boolean
  /** Whether the notes show a value wrapped as a drafted call's delimiters (see `delimited`). */
  shown: (forms: Array<string>) => boolean
  /** Whether there are notes to show it: without them, only a wrapper on both sides comes off. */
  drafted: boolean
}

/** Where a string value is in a call's arguments: under a key, or an item of an array. */
type Place = { key?: string; item: boolean }

/**
 * How the notes write `inner` wrapped in `<ctrl{n}>` as a drafted call's string, the
 * framework's call format: after its key (`name:<ctrl46>apple<ctrl46>`), or as an
 * array's item (`[<ctrl46>apple<ctrl46>,`).
 */
function delimited(n: string, inner: string, place: Place): Array<string> {
  const wrapped = `<ctrl${n}>${inner}<ctrl${n}>`
  return [
    ...(place.key === undefined
      ? []
      : [`${place.key}:`, `${place.key}: `, `"${place.key}":`].map(
          (before) => before + wrapped
        )),
    ...(place.item ? ["[", ",", ", "].map((before) => before + wrapped) : [])
  ]
}

/**
 * A string value without the control tokens the notes leaked. A wrapper comes
 * off only where the notes draft the same text with it as a call's delimiters
 * (see `delimited`): a leaked token, on both sides or one (as the iPhone copied
 * "ctrl46alice@example.com" and "ctrl46Meeting moved ctrl46"), or a token of the
 * conversation's own on both sides around text `keep.values` keeps (a path the
 * user asked for, with a token of theirs in it). Text `keep.values` keeps is
 * returned as it is; tokens the conversation supplied stay everywhere else.
 */
function cleaned(value: string, keep: Keep, place: Place): string {
  const withoutLeaked = (text: string) =>
    text.replace(TOKEN, (token) => (keep.leaked(token) ? "" : token))
  const markers = new Set([...value.matchAll(/ctrl(\d+)/g)].map((m) => m[1]))
  for (const n of markers) {
    const leaked = keep.leaked(`<ctrl${n}>`)
    const open = new RegExp(`^(?:<ctrl${n}>|ctrl${n})`)
    const close = new RegExp(`(?:<ctrl${n}>|ctrl${n})$`)
    const opens = open.test(value)
    const closes = close.test(value)
    const oneSide = leaked && keep.drafted
    if (oneSide ? !opens && !closes : !opens || !closes) continue
    const inner = value.replace(open, "").replace(close, "")
    for (const text of new Set([inner, inner.trim()])) {
      if (!text || !keep.shown(delimited(n, text, place))) continue
      if (keep.values(text)) return text
      if (leaked) return withoutLeaked(text)
    }
  }
  return withoutLeaked(value)
}

function walk(value: unknown, keep: Keep, place: Place): unknown {
  if (typeof value === "string")
    return keep.values(value) ? value : cleaned(value, keep, place)
  if (Array.isArray(value))
    return value.map((item) => walk(item, keep, { ...place, item: true }))
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        walk(item, keep, { key, item: false })
      ])
    )
  return value
}

/**
 * A call's arguments (JSON) without the control tokens a turn's notes leaked:
 * the tokens in `turn.notes` that `turn.tokens` (the conversation's own) doesn't
 * hold, a wrapper only where the notes draft it around the value (see
 * `cleaned`), and nothing of a value `kept` keeps. Without notes, every token
 * the conversation doesn't hold counts as leaked and every wrapper as drafted.
 * Arguments that have none, or that aren't JSON, are returned as the model
 * wrote them.
 */
export function argumentsWithoutControlTokens(
  json: string,
  kept: (value: string) => boolean = () => false,
  turn: { tokens?: ReadonlySet<string>; notes?: string } = {}
): string {
  const { tokens = new Set<string>(), notes } = turn
  if (!json.includes("ctrl")) return json
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    return json
  }
  const written = notes === undefined ? undefined : controlTokensIn(notes)
  const keep: Keep = {
    values: kept,
    leaked: (token) =>
      !tokens.has(token) && (written === undefined || written.has(token)),
    shown: (forms) =>
      notes === undefined || forms.some((form) => notes.includes(form)),
    drafted: notes !== undefined
  }
  // Arguments nested deeper than the call stack are passed on as the model wrote them.
  let repaired: unknown
  try {
    repaired = walk(parsed, keep, { item: false })
  } catch {
    return json
  }
  return JSON.stringify(repaired) === JSON.stringify(parsed)
    ? json
    : JSON.stringify(repaired)
}
