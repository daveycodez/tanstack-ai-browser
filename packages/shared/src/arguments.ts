const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value)

/** A key without case, `_` or `-`: `card_name`, `Card-Name` and `cardName` are all `cardname`. */
const loose = (key: string) => key.toLowerCase().replace(/[_-]/g, "")

/** Levenshtein distance, stopping early once it is past `most`. */
function distance(a: string, b: string, most: number): number {
  if (Math.abs(a.length - b.length) > most) return most + 1
  let row = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++)
      next[j] = Math.min(
        row[j] + 1,
        next[j - 1] + 1,
        row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      )
    if (Math.min(...next) > most) return most + 1
    row = next
  }
  return row[b.length]
}

/**
 * Whether an undeclared key clearly means a declared property: the same
 * without case, `_` or `-` (`card_name` for `cardName`), or a small typo,
 * within an edit distance of 2 of a property name of 4 or more letters
 * (`baord` for `board`), compared without case, `_` or `-` too.
 */
const near = (key: string, property: string) => {
  const a = loose(key)
  const b = loose(property)
  return a === b || (property.length >= 4 && distance(a, b, 2) <= 2)
}

/**
 * A tool call's arguments as its input schema allows them, at every level the
 * schema closes with `additionalProperties: false`:
 *
 * 1. A declared key (in `properties`, or matching a `patternProperties`
 *    pattern) stays.
 * 2. An undeclared key that clearly means exactly one declared property
 *    (`near`) becomes that property, where the call doesn't set it already
 *    (by its own key or an earlier rename): `baord` becomes `board`, and
 *    `card_name` becomes `cardName`. A key near two properties is ambiguous
 *    and goes.
 * 3. Every other undeclared key goes: a key the model made up (Gemini Nano in
 *    Chrome and ML Kit, and AFM, wrote a card name and quantity into calls to
 *    tools that take none), or one that copies the schema's own keywords (Gemini
 *    Nano copied a schema's `"required": ["edits"]` into a call).
 *
 * A schema that doesn't close keeps every key. Read into: `properties`,
 * `patternProperties`, an `additionalProperties` schema, `items`,
 * `prefixItems`, a tuple's `additionalItems` and `allOf`, which every value
 * must pass. Not `anyOf`, `oneOf` or `$ref`: which branch a value takes isn't
 * known here. `repaired` says whether a key was renamed or went; where none
 * was, `args` is the value given.
 */
export function declaredArguments(
  schema: unknown,
  args: unknown
): { args: unknown; repaired: boolean } {
  let repaired = false
  const patternsOf = (schema: Record<string, unknown>) =>
    Object.entries(
      isObject(schema.patternProperties) ? schema.patternProperties : {}
    ).flatMap(([pattern, sub]) => {
      try {
        return [{ pattern: new RegExp(pattern, "u"), sub }]
      } catch {
        return []
      }
    })
  const allowed = (schema: unknown, value: unknown): unknown => {
    if (!isObject(schema)) return value
    if (Array.isArray(schema.allOf))
      value = schema.allOf.reduce<unknown>((v, sub) => allowed(sub, v), value)
    if (Array.isArray(value)) {
      const prefix: Array<unknown> = Array.isArray(schema.prefixItems)
        ? schema.prefixItems
        : Array.isArray(schema.items)
          ? schema.items
          : []
      // After the prefix: `items` beside `prefixItems`, `additionalItems` beside an array of `items` (a tuple).
      const rest =
        !Array.isArray(schema.prefixItems) && Array.isArray(schema.items)
          ? schema.additionalItems
          : schema.items
      return value.map((item, i) =>
        allowed(i < prefix.length ? prefix[i] : rest, item)
      )
    }
    if (!isObject(value)) return value
    const properties = isObject(schema.properties) ? schema.properties : {}
    const names = Object.keys(properties)
    const patterns = patternsOf(schema)
    const closed = schema.additionalProperties === false
    const declared = (key: string) =>
      Object.hasOwn(properties, key) ||
      patterns.some(({ pattern }) => pattern.test(key))
    // Properties the call sets: its own declared keys, then each rename's.
    const set = new Set(Object.keys(value).filter(declared))
    // Entries, then `Object.fromEntries`: every key stays an own property ("__proto__" assigned to `{}` would set
    // the prototype, and the key would be lost).
    const kept: Array<[string, unknown]> = []
    const keep = (key: string, item: unknown) => {
      const matched = patterns.filter(({ pattern }) => pattern.test(key))
      const subs = [
        ...(Object.hasOwn(properties, key) ? [properties[key]] : []),
        ...matched.map(({ sub }) => sub)
      ]
      kept.push([key, subs.reduce<unknown>((v, sub) => allowed(sub, v), item)])
    }
    for (const [key, item] of Object.entries(value)) {
      if (declared(key)) {
        keep(key, item)
        continue
      }
      if (!closed) {
        kept.push([key, allowed(schema.additionalProperties, item)])
        continue
      }
      repaired = true
      const targets = names.filter((name) => near(key, name))
      if (targets.length === 1 && !set.has(targets[0])) {
        set.add(targets[0])
        keep(targets[0], item)
      }
    }
    return Object.fromEntries(kept)
  }
  const kept = allowed(schema, args)
  return repaired ? { args: kept, repaired } : { args, repaired }
}
