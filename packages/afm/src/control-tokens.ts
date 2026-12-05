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
  /** Whether the notes draft `inner` wrapped in `<ctrl{n}>` as the call's string at `path` (see `drafted`). */
  shown: (n: string, inner: string, path: Path) => boolean
  /** The token numbers a value may start or end with (see `argumentsWithoutControlTokens`). */
  markers: (value: string) => Iterable<string>
  /** Whether there are notes to show it: without them, only a wrapper on both sides comes off. */
  drafted: boolean
}

/** Where a value is in a call's arguments: its keys and array positions, from the top. */
type Path = ReadonlyArray<string>

const samePath = (a: Path, b: Path) =>
  a.length === b.length && a.every((part, index) => part === b[index])

/** A string a drafted call holds: where, in which token, and its text. */
type Drafted = { path: Path; n: string; inner: string }

/** A call the notes draft: its tool and the strings it holds. */
/** A drafted value that isn't a token-delimited string, with its JSON type: `id:1`, `done:true`, `id:"001"`. */
type Scalar = { path: Path; value: string | number | boolean | null }

/** A call the notes draft: its tool, the strings it holds, and its other values. */
type DraftedCall = {
  tool: string
  strings: Array<Drafted>
  scalars: Array<Scalar>
}

/**
 * The calls the notes draft in the framework's call format,
 * `add_to_cart{items:[{name:<ctrl46>apple<ctrl46>}]}`: keys quoted or not, a
 * string between a token and the same token, objects, arrays and other values.
 * A call is read as far as it can be.
 */
function drafted(notes: string): Array<DraftedCall> {
  const found: Array<DraftedCall> = []
  // Every drafted call, of any tool, read in turn: a call's start inside one read already (an example in
  // its string) isn't another call.
  const start = /(?<![\w.-])([\w.-]+)\s*\{/g
  for (let match = start.exec(notes); match; match = start.exec(notes)) {
    const strings: Array<Drafted> = []
    const scalars: Array<Scalar> = []
    let at = match.index + match[0].length
    const spaces = () => {
      while (at < notes.length && /\s/.test(notes[at])) at += 1
    }
    const fail = () => {
      throw new Error("not the call format")
    }
    const value = (path: Path): void => {
      spaces()
      const token = /^<ctrl(\d+)>/.exec(notes.slice(at, at + 16))
      if (token) {
        // It ends at the same token where the call goes on after it: a string may hold that token too.
        let end = notes.indexOf(token[0], at + token[0].length)
        while (
          end !== -1 &&
          !/^\s*(?:[,}\]]|$)/.test(notes.slice(end + token[0].length))
        )
          end = notes.indexOf(token[0], end + token[0].length)
        if (end === -1) {
          // A string the notes never close holds the rest of them: nothing after its start is another call.
          at = notes.length
          fail()
        }
        strings.push({
          path,
          n: token[1],
          inner: notes.slice(at + token[0].length, end)
        })
        at = end + token[0].length
      } else if (notes[at] === "{") {
        at += 1
        object(path)
      } else if (notes[at] === "[") {
        at += 1
        spaces()
        if (notes[at] === "]") {
          at += 1
          return
        }
        for (let index = 0; ; index += 1) {
          value([...path, String(index)])
          spaces()
          if (notes[at] === ",") at += 1
          else if (notes[at] === "]") {
            at += 1
            return
          } else fail()
        }
      } else if (notes[at] === '"') {
        // A quoted value, read through its closing quote: commas and braces in it are its own.
        const begin = at
        at += 1
        while (at < notes.length && notes[at] !== '"')
          at += notes[at] === "\\" ? 2 : 1
        if (at >= notes.length) fail()
        at += 1
        const quoted = notes.slice(begin, at)
        let text = quoted.slice(1, -1)
        try {
          text = JSON.parse(quoted) as string
        } catch {
          // Not JSON's escapes: as written.
        }
        scalars.push({ path, value: text })
      } else {
        // Another value: a number, true, a word.
        const begin = at
        while (at < notes.length && !/[,}\]]/.test(notes[at])) at += 1
        const text = notes.slice(begin, at).trim()
        let value: Scalar["value"] = text
        try {
          const read = JSON.parse(text) as unknown
          if (read === null || typeof read !== "object")
            value = read as Scalar["value"]
        } catch {
          // A bare word: text.
        }
        if (text) scalars.push({ path, value })
      }
    }
    const object = (path: Path): void => {
      spaces()
      if (notes[at] === "}") {
        at += 1
        return
      }
      for (;;) {
        spaces()
        let key: string
        if (notes[at] === '"') {
          const end = notes.indexOf('"', at + 1)
          if (end === -1) {
            at = notes.length
            fail()
          }
          key = notes.slice(at + 1, end)
          at = end + 1
        } else {
          const word = /^[^\s:,{}[\]"]+/.exec(notes.slice(at))
          if (!word) fail()
          key = (word as RegExpExecArray)[0]
          at += key.length
        }
        spaces()
        if (notes[at] !== ":") fail()
        at += 1
        value([...path, key])
        spaces()
        if (notes[at] === ",") at += 1
        else if (notes[at] === "}") {
          at += 1
          return
        } else fail()
      }
    }
    try {
      object([])
    } catch {
      // What was read before stays.
    }
    found.push({ tool: match[1], strings, scalars })
    start.lastIndex = Math.max(start.lastIndex, at)
  }
  return found
}

/**
 * A string value without the control tokens the notes leaked. A wrapper comes
 * off only where the notes draft the same text with it in a call to the same
 * tool, at the same place in its arguments (see `drafted`): a leaked token, on
 * both sides or one (as the iPhone copied "ctrl46alice@example.com" and
 * "ctrl46Meeting moved ctrl46"), or a token of the conversation's own on both
 * sides around text `keep.values` keeps (a path the user asked for, with a
 * token of theirs in it). Text `keep.values` keeps is returned as it is;
 * tokens the conversation supplied stay everywhere else. With notes, a value no
 * draft shows stays as written, a leaked `<ctrl46>` in it too: the evidence for
 * taking a token out is the draft of this call.
 */
function cleaned(value: string, keep: Keep, path: Path): string {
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
      // An empty string only where notes draft it so: `title:<ctrl46><ctrl46>`.
      if ((!text && !keep.drafted) || !keep.shown(n, text, path)) continue
      if (keep.values(text)) return text
      if (leaked) return withoutLeaked(text)
    }
  }
  return keep.drafted ? value : withoutLeaked(value)
}

function walk(value: unknown, keep: Keep, path: Path): unknown {
  if (typeof value === "string")
    return keep.values(value) ? value : cleaned(value, keep, path)
  if (Array.isArray(value))
    return value.map((item, index) =>
      walk(item, keep, [...path, String(index)])
    )
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        walk(item, keep, [...path, key])
      ])
    )
  return value
}

/**
 * A call's arguments (JSON) without the control tokens a turn's notes leaked:
 * the tokens in `turn.notes` (each step's, read apart: a string one never closes
 * doesn't take in the next) that `turn.tokens` (the conversation's own) doesn't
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
  turn: {
    tokens?: ReadonlySet<string>
    notes?: string | ReadonlyArray<string>
    tool?: string
    /** The drafted strings to check wrappers against, in place of every draft of `tool` in the notes. */
    drafts?: ReadonlyArray<Drafted>
  } = {}
): string {
  const { tokens = new Set<string>(), tool } = turn
  const notes =
    turn.notes === undefined
      ? undefined
      : typeof turn.notes === "string"
        ? [turn.notes]
        : turn.notes
  if (!json.includes("ctrl")) return json
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    return json
  }
  const written =
    notes === undefined ? undefined : controlTokensIn(notes.join("\n"))
  const strings =
    turn.drafts ??
    (notes === undefined
      ? []
      : notes
          .flatMap(drafted)
          .filter((call) => tool === undefined || call.tool === tool)
          .flatMap((call) => call.strings))
  const numbers = (found: Iterable<string>) =>
    [...found].map((token) => token.slice(5, -1))
  const keep: Keep = {
    values: kept,
    leaked: (token) =>
      !tokens.has(token) && (written === undefined || written.has(token)),
    shown: (n, inner, path) =>
      notes === undefined ||
      strings.some(
        (draft) =>
          draft.n === n && draft.inner === inner && samePath(draft.path, path)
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
    repaired = walk(parsed, keep, [])
  } catch {
    return json
  }
  return JSON.stringify(repaired) === JSON.stringify(parsed)
    ? json
    : JSON.stringify(repaired)
}

/**
 * A batch of calls' arguments without the control tokens the step's notes
 * leaked (see `argumentsWithoutControlTokens`), each drafted call the evidence
 * for at most one call. A draft is a call's where the call is written as it,
 * or where repairing the call with it leaves every value the draft writes as
 * drafted: its strings, and its other values with their types (a record's
 * `id:1`, not `id:"001"`), so a draft whose subject is another doesn't repair
 * the call's recipient. Drafts are given to calls across the whole batch, as
 * many calls as can have one, and a call is repaired only where every such
 * assignment repairs it with the same draft: a draft another call could take
 * as well repairs neither, and a call that two different drafts would repair
 * stays as the model wrote it. So `save{name:<ctrl46>report<ctrl46>}` drafted once, with
 * the calls `report` and `ctrl46reportctrl46`, leaves the second as written.
 */
export function callsWithoutControlTokens(
  calls: ReadonlyArray<{ name: string; arguments: string }>,
  kept: (value: string) => boolean,
  turn: { tokens?: ReadonlySet<string>; notes: ReadonlyArray<string> }
): Array<string> {
  const repair = (call: { arguments: string }, drafts: Array<Drafted>) =>
    argumentsWithoutControlTokens(call.arguments, kept, { ...turn, drafts })
  const bare = calls.map((call) => repair(call, []))
  // Drafts with the same tool and strings, in whatever order the notes write the keys, are one kind,
  // of as many calls as the notes draft it.
  const kinds = new Map<string, { draft: DraftedCall; left: number }>()
  for (const draft of turn.notes.flatMap(drafted)) {
    if (!draft.strings.length && !draft.scalars.length) continue
    const key = JSON.stringify([
      draft.tool,
      draft.strings.map((string) => JSON.stringify(string)).sort(),
      draft.scalars.map((scalar) => JSON.stringify(scalar)).sort()
    ])
    const kind = kinds.get(key)
    if (kind) kind.left += 1
    else kinds.set(key, { draft, left: 1 })
  }
  const parse = (json: string) => {
    try {
      return JSON.parse(json) as unknown
    } catch {
      return undefined
    }
  }
  const parsed = calls.map((call) => parse(call.arguments))
  const at = (value: unknown, path: Path) =>
    path.reduce<unknown>(
      (inside, part) =>
        inside && typeof inside === "object"
          ? (inside as Record<string, unknown>)[part]
          : undefined,
      value
    )
  // Whether arguments hold every value a draft writes: its strings, and its other values with their
  // types (a record's id 1 isn't "001").
  const agrees = (draft: DraftedCall, args: unknown) =>
    draft.strings.every((string) => {
      const value = at(args, string.path)
      // A drafted string that holds a token of its own reaches the call without the leaked ones.
      return (
        value === string.inner ||
        value === withoutControlTokens(string.inner, turn.tokens)
      )
    }) &&
    draft.scalars.every((scalar) => at(args, scalar.path) === scalar.value)
  const list = [...kinds.values()]
  // Each call's drafts: one it's written as (clean), or one it's repaired to that its values then hold.
  const options = calls.map((call, index) =>
    list.flatMap((kind, k) => {
      if (kind.draft.tool !== call.name) return []
      if (agrees(kind.draft, parsed[index])) return [{ k, repairs: false }]
      if (!kind.draft.strings.length) return []
      const repaired = repair(call, kind.draft.strings)
      return repaired !== bare[index] && agrees(kind.draft, parse(repaired))
        ? [{ k, repairs: true }]
        : []
    })
  )
  // The batch's assignments of drafts to calls, each draft to as many calls as the notes draft it, that
  // give the most calls a draft. A call is repaired only where every one of them repairs it with the
  // same draft. Calls that share no draft are searched apart, so one group's size doesn't touch another's;
  // a group too large to search is passed on as the model wrote it.
  const group = calls.map((_, index) => index)
  const root = (index: number): number =>
    group[index] === index ? index : (group[index] = root(group[index]))
  const takenBy = new Map<number, number>()
  for (const [index, found] of options.entries())
    for (const { k } of found) {
      const other = takenBy.get(k)
      if (other === undefined) takenBy.set(k, index)
      else group[root(index)] = root(other)
    }
  const groups = new Map<number, Array<number>>()
  for (const [index, found] of options.entries())
    if (found.length) {
      const members = groups.get(root(index)) ?? []
      members.push(index)
      groups.set(root(index), members)
    }
  const repairWith = new Map<number, number>()
  const left = list.map((kind) => kind.left)
  for (const members of groups.values()) {
    const chosen = members.map(() => -1)
    let best = -1
    let outcomes: Array<Set<string>> = []
    let budget = 20000
    const search = (at: number, matched: number): void => {
      if ((budget -= 1) < 0) throw new Error("too many assignments")
      if (matched + members.length - at < best) return
      if (at === members.length) {
        if (matched > best) {
          best = matched
          outcomes = members.map(() => new Set())
        }
        chosen.forEach((option, place) => {
          const picked = options[members[place]][option]
          outcomes[place].add(
            picked?.repairs
              ? String(picked.k)
              : option === -1
                ? "none"
                : "clean"
          )
        })
        return
      }
      for (const [option, { k }] of options[members[at]].entries()) {
        if (!left[k]) continue
        left[k] -= 1
        chosen[at] = option
        search(at + 1, matched + 1)
        left[k] += 1
      }
      chosen[at] = -1
      search(at + 1, matched)
    }
    try {
      search(0, 0)
    } catch {
      continue
    }
    members.forEach((index, place) => {
      const [only, ...others] = outcomes[place]
      const k = Number(only)
      if (!others.length && Number.isInteger(k)) repairWith.set(index, k)
    })
  }
  return calls.map((call, index) => {
    const k = repairWith.get(index)
    return k === undefined ? bare[index] : repair(call, list[k].draft.strings)
  })
}
