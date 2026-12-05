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
  /** Whether the notes draft `inner` wrapped in `<ctrl{n}>` as the call's string at `place` (see `drafts`). */
  shown: (n: string, inner: string, place: Place) => boolean
  /** The token numbers a value may start or end with (see `argumentsWithoutControlTokens`). */
  markers: (value: string) => Iterable<string>
  /** Whether there are notes to show it: without them, only a wrapper on both sides comes off. */
  drafted: boolean
}

/** Where a string value is in a call's arguments: under a key, or an item of an array. */
type Place = { key?: string; item: boolean }

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/**
 * The calls to `tool` the notes draft in the framework's call format, each its
 * text between its braces (`add_to_cart{…}`): braces count only outside its
 * strings, which a token opens and the same token closes. With no tool named,
 * the notes whole.
 */
function drafts(notes: string, tool: string | undefined): Array<string> {
  if (tool === undefined) return [notes]
  const found: Array<string> = []
  const start = new RegExp(`(?<![\\w.])${escaped(tool)}\\s*\\{`, "g")
  for (const match of notes.matchAll(start)) {
    const from = match.index + match[0].length
    let depth = 1
    let at = from
    let string: string | undefined
    while (at < notes.length && depth > 0) {
      const token = /^<ctrl\d+>/.exec(notes.slice(at, at + 12))?.[0]
      if (token) {
        string =
          string === undefined ? token : string === token ? undefined : string
        at += token.length
        continue
      }
      if (string === undefined) {
        if (notes[at] === "{") depth += 1
        else if (notes[at] === "}") depth -= 1
      }
      at += 1
    }
    found.push(notes.slice(from, depth === 0 ? at - 1 : at))
  }
  return found
}

/**
 * Whether `draft` holds `wrapped` as a drafted call's string at `place`: after
 * its whole key and a colon, spaces around it and the key quoted or not
 * (`name:<ctrl46>apple<ctrl46>`, `"name": <ctrl46>apple<ctrl46>`), or as an
 * array's item (`[<ctrl46>apple<ctrl46>,`).
 */
function holdsAt(draft: string, wrapped: string, place: Place): boolean {
  const keyed =
    place.key === undefined
      ? undefined
      : new RegExp(`(?:^|[{,\\[\\s])"?${escaped(place.key)}"?\\s*:\\s*$`)
  for (
    let at = draft.indexOf(wrapped);
    at !== -1;
    at = draft.indexOf(wrapped, at + 1)
  ) {
    const before = draft.slice(0, at)
    if (keyed?.test(before)) return true
    if (place.item && /[[,]\s*$/.test(before)) return true
  }
  return false
}

/**
 * A string value without the control tokens the notes leaked. A wrapper comes
 * off only where the notes draft the same text with it in the same call, at
 * the same key (see `drafts`, `holdsAt`): a leaked token, on both sides or one
 * (as the iPhone copied "ctrl46alice@example.com" and "ctrl46Meeting moved
 * ctrl46"), or a token of the conversation's own on both sides around text
 * `keep.values` keeps (a path the user asked for, with a token of theirs in
 * it). Text `keep.values` keeps is returned as it is; tokens the conversation
 * supplied stay everywhere else.
 */
function cleaned(value: string, keep: Keep, place: Place): string {
  const withoutLeaked = (text: string) =>
    text.replace(TOKEN, (token) => (keep.leaked(token) ? "" : token))
  for (const n of keep.markers(value)) {
    const leaked = keep.leaked(`<ctrl${n}>`)
    const open = new RegExp(`^(?:<ctrl${n}>|ctrl${n})`)
    const close = new RegExp(`(?:<ctrl${n}>|ctrl${n})$`)
    const opens = open.test(value)
    const closes = close.test(value)
    const oneSide = leaked && keep.drafted
    if (oneSide ? !opens && !closes : !opens || !closes) continue
    const inner = value.replace(open, "").replace(close, "")
    for (const text of new Set([inner, inner.trim()])) {
      if (!text || !keep.shown(n, text, place)) continue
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
 * hold, a wrapper only where the notes draft it around the value in a call to
 * `turn.tool` (see `cleaned`), and nothing of a value `kept` keeps. A value's
 * marker is a token number the notes hold, so "ctrl462026-12-04" is token 46 and
 * a date. Without notes, every token the conversation doesn't hold counts as
 * leaked and every wrapper as drafted. Arguments that have none, or that aren't
 * JSON, are returned as the model wrote them.
 */
export function argumentsWithoutControlTokens(
  json: string,
  kept: (value: string) => boolean = () => false,
  turn: { tokens?: ReadonlySet<string>; notes?: string; tool?: string } = {}
): string {
  const { tokens = new Set<string>(), notes, tool } = turn
  if (!json.includes("ctrl")) return json
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    return json
  }
  const written = notes === undefined ? undefined : controlTokensIn(notes)
  const calls = notes === undefined ? [] : drafts(notes, tool)
  const numbers = (found: Iterable<string>) =>
    [...found].map((token) => token.slice(5, -1))
  const keep: Keep = {
    values: kept,
    leaked: (token) =>
      !tokens.has(token) && (written === undefined || written.has(token)),
    shown: (n, inner, place) =>
      notes === undefined ||
      calls.some((draft) =>
        holdsAt(draft, `<ctrl${n}>${inner}<ctrl${n}>`, place)
      ),
    markers: (value) =>
      written === undefined
        ? // Without notes: each run of digits after "ctrl", read as long or as short as it may be.
          new Set(
            [...value.matchAll(/ctrl(\d+)/g)].flatMap((m) =>
              [...m[1]].map((_, i) => m[1].slice(0, m[1].length - i))
            )
          )
        : new Set([...numbers(written), ...numbers(controlTokensIn(value))]),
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
