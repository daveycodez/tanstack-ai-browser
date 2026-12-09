/**
 * Tool calls by prompt, where the browser has no tool use of its own
 * (Chrome's default Gemini Nano, Edge's Aion-1.1-Instruct). The system prompt
 * lists the tools as JSON and says how a call is written, as JSON in a
 * ```tool_call fence, and nothing about when to call one; earlier calls go
 * back as JSON lines in that fence, results in a ```tool_result fence. The adapter reads calls out of the streamed text; `chat()` checks
 * them against the tools.
 */
import { validateJsonSchema } from "@tanstack/ai"
import type { ModelMessage, Tool } from "@tanstack/ai"

/** A tool call read from the model's text. */
export type ParsedToolCall = { name: string; arguments: unknown }

/** Where a call starts and ends: the fence the prompt asks for, then other ways small models write one. */
type Delimiter = { start: string; end: string }
const DELIMITERS: Array<Delimiter> = [
  { start: "```tool_call", end: "```" },
  { start: "```tool-call", end: "```" },
  { start: "```tool_code", end: "```" },
  { start: "<tool_call>", end: "</tool_call>" },
  { start: "<|tool_call>", end: "<tool_call|>" },
  { start: "<|tool_call_start|>", end: "<|tool_call_end|>" }
]
/** A Python-style call, `[name(...)]`. */
const PYTHON_CALL = /\[(\w+)\(/

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value)

/** A tool's input schema, as far as a Python call's positional arguments and a copy of the schema's own keywords need it. */
type Schema = {
  properties?: Record<string, unknown>
  required?: Array<string>
  additionalProperties?: unknown
  patternProperties?: Record<string, unknown>
}

/**
 * A call's arguments without the keys its tool's schema rules out by itself,
 * at every level the schema closes with `additionalProperties: false`:
 *
 * - An object that declares no keys (no `properties`, no `patternProperties`)
 *   loses every key: `{}` is its only valid input. Gemini Nano (Chrome) made
 *   up `{"cardName":"Brainstorm","cardQuantity":1}` for a tool that takes no
 *   arguments, and kept, the card went back in its history and its next turn
 *   talked about a card that was never added.
 * - An object that declares keys loses only a key it doesn't declare whose
 *   name and value copy one of that object's own schema keywords, as
 *   `"required": ["edits"]` does. Gemini Nano copied the schema's
 *   `"required": ["edits"]` into an `edit_cards` call beside the right
 *   `edits`, and the schema's check then refused the whole call. Any other
 *   key it doesn't declare stays, for that check to refuse and report to the
 *   model: a misspelled `baord` dropped would be a valid call that adds the
 *   card to the default board.
 *
 * A schema that doesn't close keeps every key. Read into: `properties`,
 * `patternProperties`, an `additionalProperties` schema, `items`,
 * `prefixItems`, a tuple's `additionalItems` and `allOf`, which every value
 * must pass. Not `anyOf`, `oneOf` or `$ref`: which branch a value takes isn't
 * known here. `dropped` says whether a key went.
 */
export function declaredArguments(
  tool: Pick<Tool, "inputSchema"> | undefined,
  args: unknown
): { args: unknown; dropped: boolean } {
  let dropped = false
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
    const patterns = patternsOf(schema)
    const closed = schema.additionalProperties === false
    // Closed with no keys declared: `{}` is the only valid input.
    const none =
      closed && Object.keys(properties).length === 0 && patterns.length === 0
    // Entries, then `Object.fromEntries`: every key stays an own property ("__proto__" assigned to `{}` would set
    // the prototype, and the key would be lost).
    const kept: Array<[string, unknown]> = []
    for (const [key, item] of Object.entries(value)) {
      const matched = patterns.filter(({ pattern }) => pattern.test(key))
      const named = Object.hasOwn(properties, key)
      if (!named && matched.length === 0) {
        if (
          none ||
          (closed && Object.hasOwn(schema, key) && sameJson(schema[key], item))
        ) {
          dropped = true
          continue
        }
        kept.push([key, allowed(schema.additionalProperties, item)])
        continue
      }
      const subs = [
        ...(named ? [properties[key]] : []),
        ...matched.map(({ sub }) => sub)
      ]
      kept.push([key, subs.reduce<unknown>((v, sub) => allowed(sub, v), item)])
    }
    return Object.fromEntries(kept)
  }
  const kept = allowed(tool?.inputSchema, args)
  return dropped ? { args: kept, dropped } : { args, dropped }
}

/** A key as a JSON Pointer token, URI-encoded, as the schema check writes an issue's location. */
const pointerToken = (key: string) =>
  encodeURI(key.replaceAll("~", "~0").replaceAll("/", "~1"))

/**
 * Where a call's arguments fail its tool's schema (`validateJsonSchema`, the
 * check `chat()` makes) only for a property it requires that's missing, or a
 * key it doesn't allow that another of the step's tools (`others`) declares,
 * at the arguments' top level: the properties the check finds nothing wrong
 * with. Such a call would only be refused: the rest is asked for again, held to the schema with these pinned
 * (`pinnedTool`, adapter.ts). Gemini Nano (Chrome), its thinking off, wrote
 * `lookup_mtg_cards_by_name` with `{}` for "what does thoughtseize do?",
 * though the schema required `card_names`, and wrote an `add_cards_to_deck`
 * call with the right `cards` and another tool's `from` and `to`, which its
 * schema doesn't allow.
 *
 * Undefined where they pass, and where `chat()` should have the call as
 * written, for its own input repair and its check, which sends the model what
 * it can't repair. Arguments that aren't an object keep nothing to pin: asked
 * again for an array of cards where the tool wanted `{ cards }`, the model
 * wrote other cards. A key no tool declares is unexplained (`baord` for
 * `board`): dropped, the call would go to the default board. The repair is
 * deterministic: "1" for an integer becomes 1 (asked again, the
 * model wrote 4 for that count), and a `null` for an optional property goes
 * (asked again, the model wrote an `action` the call left out). An issue with
 * a property's value (one card's `quantity`, or too few cards) would leave
 * the whole property to the ask, which replaced the cards the call named.
 */
export function soundArguments(
  tool: Pick<Tool, "inputSchema">,
  args: unknown,
  others: ReadonlyArray<Pick<Tool, "inputSchema">> = []
): Record<string, unknown> | undefined {
  const checked = validateJsonSchema(
    (tool.inputSchema ?? { type: "object", properties: {} }) as never,
    args
  )
  if (!checked.issues) return undefined
  if (!isObject(args)) return undefined
  const at = checked.issues.map((issue) => issue.message)
  // A key another tool declares: the model mixed two tools' arguments.
  const borrowed = new Set(
    Object.keys(args).filter((key) =>
      others.some((other) =>
        Object.hasOwn(
          (other.inputSchema as Schema | undefined)?.properties ?? {},
          key
        )
      )
    )
  )
  const askable = (message: string) =>
    message.startsWith("#: Instance does not have required property ") ||
    [...borrowed].some(
      (key) =>
        message === `#/${pointerToken(key)}: False boolean schema.` ||
        message ===
          `#: Property ${JSON.stringify(key)} does not match additional properties schema.`
    )
  if (!at.every(askable)) return undefined
  return Object.fromEntries(
    Object.entries(args).filter(([key]) => {
      const location = `#/${pointerToken(key)}`
      return !at.some(
        (message) =>
          message.startsWith(`${location}:`) ||
          message.startsWith(`${location}/`)
      )
    })
  )
}

/**
 * The tool as asked to fill in a call it already began: its schema whole,
 * every rule and reference as it was, with the values the call has pinned
 * (an `allOf` entry holding each to a `const` of its value). The model writes
 * the rest and can't change these: asked for the whole call again, it
 * rewrote a supplied `deck` as well as the missing `count`.
 * Narrowed to the missing properties alone, the schema broke a reference to
 * a supplied property's schema, took the wrong branch of a condition on a
 * supplied value, and lost the tool's `patternProperties`. Gemini Nano
 * (Chrome 158) kept a pinned string in 4 of 4 answers where unpinned it wrote
 * another, and pinned arrays and objects as given.
 */
export function pinnedTool<T extends Pick<Tool, "inputSchema">>(
  tool: T,
  args: unknown
): T {
  if (!isObject(args) || Object.keys(args).length === 0) return tool
  const schema = (tool.inputSchema ?? {
    type: "object",
    properties: {}
  }) as Record<string, unknown>
  const pins = {
    properties: Object.fromEntries(
      Object.entries(args).map(([key, value]) => [key, { const: value }])
    ),
    required: Object.keys(args)
  }
  return {
    ...tool,
    inputSchema: {
      ...schema,
      allOf: [...(Array.isArray(schema.allOf) ? schema.allOf : []), pins]
    }
  }
}

/**
 * A call's arguments as the ask wrote them (`asked`, held to `pinnedTool`),
 * the properties the call had sound (`kept`, `soundArguments`) as they were.
 * Undefined unless the whole result passes the tool's schema, checked as
 * `chat()` checks a tool's input (`validateJsonSchema`).
 */
export function filledArguments(
  tool: Pick<Tool, "inputSchema">,
  kept: Record<string, unknown>,
  asked: unknown
): Record<string, unknown> | undefined {
  if (!isObject(asked)) return undefined
  const filled = { ...asked, ...kept }
  const checked = validateJsonSchema(
    (tool.inputSchema ?? { type: "object", properties: {} }) as never,
    filled
  )
  return checked.issues ? undefined : filled
}

/** Whether two JSON values are equal: objects whatever their keys' order, arrays in order. */
function sameJson(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b))
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, i) => sameJson(item, b[i]))
    )
  if (isObject(a) || isObject(b)) {
    if (!isObject(a) || !isObject(b)) return false
    const keys = Object.keys(a)
    return (
      keys.length === Object.keys(b).length &&
      keys.every((key) => Object.hasOwn(b, key) && sameJson(a[key], b[key]))
    )
  }
  return a === b
}

/** A tool's parameter names in Python signature order: the required ones, then the rest. */
function parametersOf(tool: Pick<Tool, "inputSchema">): Array<string> {
  const schema = (tool.inputSchema ?? {}) as Schema
  const required = new Set(schema.required ?? [])
  return Object.keys(schema.properties ?? {}).sort(
    (a, b) => Number(required.has(b)) - Number(required.has(a))
  )
}

/**
 * The tools and their format, and nothing else: the tools as JSON, one a
 * line (name, description and schema, as given), how a call is written (one a reply:
 * the adapter reads the first) and that its result comes back. When to call a
 * tool, and how to answer, are the caller's system prompt's to say, as with
 * a model whose chat template lists its tools.
 *
 * The call's example names no parameters: shown `{"param1": "value1"}`,
 * Gemini Nano (Chrome) copied it, `{"param1":"mainboard"}` for a tool with no
 * inputs, which failed the tool's schema. Its arguments are `{}`, valid JSON
 * as a copied call must be (`{...}` would be read as text), and the words
 * before it say `{}` is for a tool with no parameters.
 *
 * Results get a sentence and no example. Shown a sample ```tool_result fence
 * after the call's, Gemini Nano (Chrome 158) wrote that fence itself, with a
 * result it made up, in place of the call: 16 replies of 20 to a question a
 * tool answers, asked after a greeting (17 of 20 with the sample above the
 * call's format, so not for being read last). With the sentence, none of 20
 * was that fence and 19 were the call. The sentence is worded for two things
 * the sample also did:
 *
 * - It says a result comes back, a call at a time. Told nothing of results,
 *   Gemini Nano stopped chaining calls: asked for the weather where the user
 *   is, it called the weather tool with "my location" as the city (8 runs of
 *   10), where it otherwise asks for the location first (17 of 20 with the
 *   sample, 16 of 20 with the sentence). Told only "The tool’s result comes
 *   back in the next message.", it got the location and then made up the
 *   weather (14 of 20).
 * - It spells the fence as the example opens, ```tool_call, as the sample's
 *   sentence spelled its own. With the fence only named (`tool_call`), Aion
 *   (Edge 159) wrote its calls in a ```json fence, as `{"tool_call": {…}}`,
 *   which isn't a call as the reader reads one (10 of 10).
 *
 * The call comes first in its reply. Told only to write the call in a fence,
 * Gemini Nano often wrote a sentence or the whole answer before it, from
 * memory; that text then sits in the conversation before the tool's result,
 * and in the three-turn chats above, a follow-up after such a turn went
 * right in 1 run of 7, against 18 of 22 after a call alone. Told the call
 * starts the reply, it called the lookup with nothing before it in 30 of 30
 * (18 of 23 without), and answered a greeting in words as often (36 of 40,
 * against 36). "Start your reply with" the call instead had it call a tool to
 * answer a greeting (9 of 40 on Gemini Nano, and Aion every time).
 */
/** Keywords whose values are data, not schemas. */
export const DATA_KEYWORDS = new Set(["const", "enum", "default", "examples"])
/** Keywords whose values map names to schemas: a name there (`"const"`, say) is no keyword. */
export const NAMED_SCHEMAS = new Set([
  "properties",
  "patternProperties",
  "$defs",
  "definitions",
  "dependentSchemas"
])

/**
 * A schema as the prompt shows it: without `additionalProperties: false`, at
 * any depth. Only in schemas: a literal value (`const`, `enum`, `default`,
 * `examples`) is shown as it is, or the prompt would show an argument the
 * schema rejects.
 */
function shownSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(shownSchema)
  if (!isObject(schema)) return schema
  return Object.fromEntries(
    Object.entries(schema)
      .filter(
        ([key, value]) => !(key === "additionalProperties" && value === false)
      )
      .map(([key, value]) => [
        key,
        DATA_KEYWORDS.has(key)
          ? value
          : NAMED_SCHEMAS.has(key) && isObject(value)
            ? Object.fromEntries(
                Object.entries(value).map(([name, sub]) => [
                  name,
                  shownSchema(sub)
                ])
              )
            : shownSchema(value)
      ])
  )
}

function toolInstructions(tools: ReadonlyArray<Tool>) {
  // An empty description says nothing: the key is left out. So is `additionalProperties: false`: the adapter holds
  // calls to the tool's own schema itself (`declaredArguments`, `responseConstraint`).
  const definitions = tools.map((tool) => ({
    name: tool.name,
    ...(tool.description && { description: tool.description }),
    parameters: shownSchema(
      tool.inputSchema ?? { type: "object", properties: {} }
    )
  }))
  // A tool a line, without indentation: the same list in about a fifth fewer characters. The call's first
  // characters are the fence: told the reply "starts with the call", Gemini Nano (Chrome 158, its thinking off)
  // still wrote words first before 24 of 25 calls, with a caller's prompt asking for warm short replies; told its
  // very first characters are the fence and the user's reply comes after the result, before 6 of 28.
  return `# Tools
${definitions.map((definition) => JSON.stringify(definition)).join("\n")}

When a reply calls a tool, its very first characters are the \`tool_call\` fence: nothing comes before the call, and the reply to the user comes only after the tool’s result. Use the tool’s name and supply the arguments its schema requires. For a tool with no parameters, use an empty object:

\`\`\`tool_call
{"name": "tool_name", "arguments": {}}
\`\`\`

Call one tool at a time, in a \`\`\`tool_call fence that starts the reply: each tool’s result comes back in the next message.`
}

/**
 * The system prompt: the tools and their format, then the caller's; unchanged
 * without tools. The caller's prompt is the last thing read before the
 * conversation. With it first, Gemini Nano (Chrome 158) read a follow-up
 * that leaves its subject to the conversation ("can you add one?", after it
 * looked a card up) on its own and asked which one, against the caller's
 * prompt telling it never to ask and what the subject is: of 30 three-turn
 * chats (a greeting, a question it looked up, the follow-up), 2 went right
 * through, against 19 with the tools first.
 */
export function toolSystemPrompt(
  system: string,
  tools: ReadonlyArray<Tool>
): string {
  if (tools.length === 0) return system
  const instructions = toolInstructions(tools)
  return system.trim() ? `${instructions}\n\n${system.trim()}` : instructions
}

/**
 * The key of `callDecision`'s answer: its name is the question the model
 * reads.
 */
export const DECIDES = "reply_or_call_a_tool"

/**
 * Whether a reply calls a tool, asked before it's streamed: "reply" or "call
 * a tool", the model shown the schema. Which tool is the call's own choice
 * (held to the tools' calls). Gemini Nano (Chrome 158) asked for a tool's name
 * or "none" named a tool nearly every time, "Hi" included; asked yes or no
 * ("needs_a_tool_call"), it called a tool for "Hi" too.
 */
export const callDecision = {
  type: "object",
  properties: {
    [DECIDES]: { type: "string", enum: ["reply", "call a tool"] }
  },
  required: [DECIDES],
  additionalProperties: false
} as const

/**
 * Earlier tool calls in the conversation: JSON lines in a ```tool_call fence,
 * without their ids, as the results and the tools block's example are: shown
 * them, Gemini Nano (Chrome) wrote an `"id"` into a call of its own, which a
 * schema without other keys refused. A step reads one call; where a history
 * calls one tool more than once in a message, its result lines name the
 * call's arguments (`toolResultLine`).
 */
export function toolCallFence(
  calls: NonNullable<ModelMessage["toolCalls"]>
): string {
  const lines = calls.map((call) => {
    let args: unknown
    try {
      args = JSON.parse(call.function.arguments || "{}")
    } catch {
      args = call.function.arguments
    }
    return JSON.stringify({ name: call.function.name, arguments: args })
  })
  return `\`\`\`tool_call\n${lines.join("\n")}\n\`\`\``
}

/**
 * A tool's result, a line of the ```tool_result fence: the JSON output (or
 * text, or the error), and the call's `args` where given (its tool was called
 * more than once in a message: without ids, they tell its result from the
 * others'), with its `position` in the message where another call has the same arguments.
 */
export function toolResultLine(
  name: string,
  content: string,
  error?: string,
  args?: unknown,
  position?: number
): string {
  let result: unknown = error ?? content
  if (error === undefined) {
    try {
      result = JSON.parse(content)
    } catch {
      // Plain text.
    }
  }
  return JSON.stringify({
    name,
    ...(position !== undefined && { call: position }),
    ...(args !== undefined && { arguments: args }),
    result: result ?? null,
    error: error !== undefined
  })
}

/** A step's tool results: a line each in one ```tool_result fence. */
export const toolResultFence = (lines: ReadonlyArray<string>) =>
  `\`\`\`tool_result\n${lines.join("\n")}\n\`\`\``

/** Each tool's parameter names in signature order, for a Python call's positional arguments. */
type ParameterNames = (tool: string) => ReadonlyArray<string> | undefined

/**
 * The brackets JSON text leaves open, as the closers it lacks (innermost
 * first), past quoted text as `closing` reads it; undefined if it ends inside
 * a string, closes a bracket it didn't open, or lacks none.
 */
function missingClosers(text: string) {
  const pairs: Record<string, string> = { "[": "]", "{": "}" }
  const stack: Array<string> = []
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === "\\") i++
      else if (c === '"') quoted = false
    } else if (c === '"') quoted = true
    else if (pairs[c]) stack.push(pairs[c])
    else if (c === "]" || c === "}") {
      if (stack.pop() !== c) return undefined
    }
  }
  return quoted || stack.length === 0 ? undefined : stack.reverse().join("")
}

/**
 * A call held to a `responseConstraint` (`schema`) that stopped short of only
 * its own last `}`, with it added; undefined unless it ends with a value it
 * finished (`}` or `]`), that `}` is all it lacks and the closed call fits
 * the schema. Gemini Nano (Chrome) leaves off a nested call's last `}` (see
 * `parseJson`), and the constraint doesn't let the reply end there, so it
 * writes whitespace instead until it's stopped (see runaway.ts):
 * `{"name":"addCardsByName","arguments":{"cards":[{…}]}` and then spaces, in
 * 6 of 10 calls to a tool whose arguments hold an array of objects, with one
 * tool or two (Chrome 156, Dec 2026). Arguments still open aren't closed:
 * they may have gone on (`,"board":"sideboard"`), and the call, closed, would
 * be one the model never wrote.
 */
export function closedCall(text: string, schema: object): string | undefined {
  const body = text.trimEnd()
  if (!body.endsWith("}") && !body.endsWith("]")) return undefined
  if (missingClosers(body) !== "}") return undefined
  const closed = `${body}}`
  let value: unknown
  try {
    value = JSON.parse(closed)
  } catch {
    return undefined
  }
  return validateJsonSchema(schema as never, value).issues ? undefined : closed
}

/**
 * A body of JSON lines, each a record: their values, or undefined if any
 * line that isn't blank isn't JSON as written. A body with any other line
 * (a call around its argument, `name (` or under a comment, or an object over
 * several lines) isn't read a line at a time: the JSON on one of its lines
 * would be read as the call, a call nested in another's arguments among them.
 */
function jsonLines(text: string): Array<unknown> | undefined {
  const values: Array<unknown> = []
  for (const line of text.split("\n")) {
    if (!line.trim()) continue
    const value = parseJson(line, false)
    if (!value.ok) return undefined
    values.push(value.value)
  }
  return values
}

/**
 * JSON text as a value; else, with `repair`, where it only lacks closing
 * brackets, the value with them added. Gemini Nano (Chrome) leaves off a
 * nested call's last `}`, as in
 * `{"name": "edit_deck", "arguments": {"add": [{"name": "Mountain", "copies": 3}]}`.
 * Nothing but closers is added: text that ends in a comma, a key or a string
 * was going on, and isn't repaired.
 */
function parseJson(
  text: string,
  repair: boolean
): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) as unknown }
  } catch {
    // Repaired below, if closers are all it lacks.
  }
  const closers = repair ? missingClosers(text) : undefined
  if (!closers) return { ok: false }
  try {
    return { ok: true, value: JSON.parse(text + closers) as unknown }
  } catch {
    return { ok: false }
  }
}

/**
 * The first tool call in a fence's body: a JSON object (or an array of them,
 * or one per line) with `name` and `arguments` (or `parameters`), the
 * arguments possibly a JSON string; the whole body's missing closing brackets
 * are added (`parseJson`) unless `repair` is false; a body of lines is read
 * a line at a time only when each line is JSON as written (`jsonLines`);
 * else, as the whole body, a Python call,
 * `name(key="v")` (maybe in `print(…)` or brackets; positional arguments take
 * the tool's parameters in the order its method lists them), or
 * `call:name{key:value}`.
 */
export function parseToolCall(
  body: string,
  parameterNames?: ParameterNames,
  repair = true
): ParsedToolCall | undefined {
  const text = body.trim()
  const candidates: Array<unknown> = []
  const whole = parseJson(text, repair)
  if (whole.ok)
    candidates.push(
      ...(Array.isArray(whole.value) ? whole.value : [whole.value])
    )
  else candidates.push(...(jsonLines(text) ?? []))
  for (const call of candidates) {
    if (!isObject(call) || typeof call.name !== "string" || !call.name) continue
    let args: unknown = call.arguments ?? call.parameters ?? {}
    if (typeof args === "string") {
      try {
        args = JSON.parse(args) as unknown
      } catch {
        // Left as the model wrote it.
      }
    }
    return { name: call.name, arguments: args }
  }
  // `call:name{key:value,…}`
  const colon = /^call:(\w+)\{([^}]*)\}$/.exec(text)
  if (colon) return { name: colon[1], arguments: parseColonArguments(colon[2]) }
  // Python style, `name(key="value")`, `print(name(…))` or `[name(…)]`
  const printed = /^print\(([\s\S]*)\)$/.exec(text)
  return parsePythonCall(printed ? printed[1].trim() : text, parameterNames)
}

/** `key:value,…` pairs, values read as numbers, booleans or null where they are. */
function parseColonArguments(text: string): Record<string, unknown> {
  const args: Record<string, unknown> = {}
  for (const pair of text.split(",")) {
    const at = pair.indexOf(":")
    if (at <= 0) continue
    const key = pair.slice(0, at).trim()
    const raw = pair.slice(at + 1).trim()
    const number = Number(raw)
    args[key] =
      raw === "true"
        ? true
        : raw === "false"
          ? false
          : raw === "null"
            ? null
            : raw !== "" && !Number.isNaN(number)
              ? number
              : raw
  }
  return args
}

/** The index of the bracket that closes the one at `open`, past quoted text, or -1. */
function closing(text: string, open: number) {
  const pairs: Record<string, string> = { "(": ")", "[": "]", "{": "}" }
  const stack: Array<string> = []
  let quote = ""
  for (let i = open; i < text.length; i++) {
    const c = text[i]
    if (quote) {
      if (c === "\\") i++
      else if (c === quote) quote = ""
    } else if (c === '"' || c === "'") quote = c
    else if (pairs[c]) stack.push(pairs[c])
    else if (c === stack.at(-1)) {
      stack.pop()
      if (stack.length === 0) return i
    }
  }
  return -1
}

/** `text` split at its top-level commas (not inside quotes or brackets). */
function splitTopLevel(text: string) {
  const parts: Array<string> = []
  let depth = 0
  let quote = ""
  let from = 0
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quote) {
      if (c === "\\") i++
      else if (c === quote) quote = ""
    } else if (c === '"' || c === "'") quote = c
    else if ("([{".includes(c)) depth++
    else if (")]}".includes(c)) depth--
    else if (c === "," && depth === 0) {
      parts.push(text.slice(from, i))
      from = i + 1
    }
  }
  parts.push(text.slice(from))
  return parts.map((part) => part.trim()).filter(Boolean)
}

/** A Python literal (string, number, True/False/None, list, dict) as a value. */
function pythonValue(raw: string): unknown {
  const text = raw.trim()
  if (text === "True") return true
  if (text === "False") return false
  if (text === "None") return null
  if (/^(["']).*\1$/s.test(text))
    return text.slice(1, -1).replace(/\\(["'\\])/g, "$1")
  const json = text
    .replace(/'((?:[^'\\]|\\.)*)'/g, (_, inner: string) =>
      JSON.stringify(inner.replace(/\\'/g, "'"))
    )
    .replace(/\bTrue\b/g, "true")
    .replace(/\bFalse\b/g, "false")
    .replace(/\bNone\b/g, "null")
  try {
    return JSON.parse(json) as unknown
  } catch {
    return text
  }
}

/** `text` as one Python-style call: `name(key=value, …)`, maybe in brackets. */
function parsePythonCall(
  text: string,
  parameterNames?: ParameterNames
): ParsedToolCall | undefined {
  const match = /^(\[?\s*)(\w+)\(/.exec(text)
  if (!match) return undefined
  const open = match[0].length - 1
  const close = closing(text, open)
  if (close === -1 || text.slice(close + 1).trim() !== (match[1] ? "]" : ""))
    return undefined
  const args: Record<string, unknown> = {}
  const positional = parameterNames?.(match[2]) ?? []
  let index = 0
  for (const part of splitTopLevel(text.slice(open + 1, close))) {
    const keyword = /^(\w+)\s*=(?!=)/.exec(part)
    if (keyword) args[keyword[1]] = pythonValue(part.slice(keyword[0].length))
    else if (index < positional.length)
      args[positional[index++]] = pythonValue(part)
  }
  return { name: match[2], arguments: args }
}

/**
 * Where a fence's `end` closes it in `text`, past quoted text: the index of
 * `end` after `from` that isn't inside a JSON string, or -1. A JSON call's
 * string can hold the delimiter (`"</tool_call>"`, three backticks).
 */
function fenceClose(text: string, end: string, from: number) {
  let quoted = false
  for (let i = from; i < text.length; i++) {
    if (quoted) {
      if (text[i] === "\\") i++
      else if (text[i] === '"') quoted = false
    } else if (text[i] === '"') quoted = true
    else if (text.startsWith(end, i)) return i
  }
  return -1
}

/**
 * Where a Python-style call (`text` starts with `[name(`) ends: the index
 * after its `]`, past quoted text (an argument can hold `)]`). -1 while it
 * may still be coming; where its `)` isn't followed by `]`, the index after
 * the `)`: then it isn't a call.
 */
function pythonEnd(text: string, open: number) {
  const close = closing(text, open)
  if (close === -1) return -1
  let after = close + 1
  while (/\s/.test(text[after] ?? "")) after++
  if (after === text.length) return -1
  return text[after] === "]" ? after + 1 : close + 1
}

/** Characters at the end of `text` that could start a fence, or with `python` a Python-style call (`[`, then a name). */
function partialFenceStart(text: string, python: boolean) {
  const opened = python ? /\[\w*$/.exec(text) : null
  if (opened) return text.length - opened.index
  for (
    let size = Math.min(
      text.length,
      Math.max(...DELIMITERS.map((d) => d.start.length)) - 1
    );
    size > 0;
    size--
  ) {
    const end = text.slice(-size)
    if (DELIMITERS.some((d) => d.start.startsWith(end))) return size
  }
  return 0
}

/**
 * Reads a reply that's text, not a call (the ask whether to call said
 * "reply"): `push` each piece and get back the text that can be shown now. A
 * call's fence or delimiters (```tool_call, ```tool-call, ```tool_code,
 * `<tool_call>`, `<|tool_call>`, `<|tool_call_start|>`) end it, whatever they
 * hold, a tool that doesn't exist or JSON that doesn't parse too: `fenced`
 * says so (stop generating then), and nothing from them on is shown. Text
 * that could start one is held back until it can't; `end` gives what's held.
 * Other fences (```json too), `[name(…)]` and all other Markdown are text.
 */
export function replyReader() {
  let buffer = ""
  let fenced = false
  return {
    get fenced() {
      return fenced
    },
    push(piece: string): string {
      if (fenced) return ""
      buffer += piece
      const at = Math.min(
        ...DELIMITERS.map((d) => buffer.indexOf(d.start)).filter(
          (i) => i !== -1
        )
      )
      if (Number.isFinite(at)) {
        fenced = true
        const shown = buffer.slice(0, at)
        buffer = ""
        return shown
      }
      const keep = partialFenceStart(buffer, false)
      const shown = buffer.slice(0, buffer.length - keep)
      buffer = buffer.slice(buffer.length - keep)
      return shown
    },
    end(): string {
      const rest = buffer
      buffer = ""
      return rest
    }
  }
}

/**
 * A reply's text held off a call fence's start: its first character other
 * than whitespace is neither a backtick nor `<`, and the rest is free (a
 * `responseConstraint`). For a reply asked again after one the ask said was
 * text opened with a fence all the same.
 */
export const textStart = /\s*[^`<\s][\s\S]*/

/**
 * Reads a streamed reply: `push` each piece and get back the text that can
 * be shown now; text inside a ```tool_call fence (or another call's
 * delimiters: ```tool_code, `<tool_call>`, `<|tool_call>`,
 * `<|tool_call_start|>`, or a Python-style `[name(…)]`) is held back. The
 * first fence that closes with a call in it ends the reply (stop generating
 * then): `call` is the call, and `trailing` the text after it. A fence without
 * a call, a call to a tool not in `tools` (when given), and other code fences,
 * are text. `end` gives the rest: a fence still open when the reply ends is
 * the call if it holds a whole one (the model ended its reply there, so
 * nothing more was coming), else text.
 */
export function toolCallReader(
  tools?: ReadonlyArray<Pick<Tool, "name" | "inputSchema">>,
  { named = false }: { named?: boolean } = {}
) {
  const names = tools?.map((tool) => tool.name)
  const parameterNames: ParameterNames = (name) => {
    const tool = tools?.find((t) => t.name === name)
    return tool && parametersOf(tool)
  }
  let buffer = ""
  // The delimiter of the call being read; a Python-style call is read whole.
  let start: (Delimiter & { python?: boolean }) | undefined
  let call: ParsedToolCall | undefined
  // Text after the call, in the piece that closed it.
  let trailing = ""
  // The call as read isn't the model's text: `end` added a fence's closing brackets, or keys its schema rules out went.
  let repaired = false
  // With `named`, the fence of a call that names its tool but couldn't be read: its arguments are still to write.
  let unread: string | undefined
  // Text shown so far, other than whitespace.
  let said = false
  // With `named`, a closed fence that names its tool but couldn't be read, with nothing before it: held back until
  // the reply ends (a call, if nothing but whitespace came after it) or writes more (text, the fence and all).
  let held: { name: string; fence: string } | undefined

  /**
   * With `named`, the tool a JSON fence body names that doesn't parse but
   * opens with the name of one of `tools`: `{"name": "<tool>", …`. Only a
   * fence that is all the reply writes is that tool's call, its arguments
   * still to write (`unread`): a malformed fence in an explanation is text.
   */
  const namedOnly = (body: string): string | undefined => {
    if (!named || !names) return undefined
    const name = /^\{\s*"name"\s*:\s*"([^"\\]+)"\s*,/.exec(body.trim())?.[1]
    return name && names.includes(name) ? name : undefined
  }

  /** A call to one of `tools` (any, when not given), without keys its schema rules out (`declaredArguments`). */
  const known = (
    parsed: ParsedToolCall | undefined
  ): ParsedToolCall | undefined => {
    if (!parsed || (names && !names.includes(parsed.name))) return undefined
    const { args, dropped } = declaredArguments(
      tools?.find((t) => t.name === parsed.name),
      parsed.arguments
    )
    if (dropped) repaired = true
    return dropped ? { ...parsed, arguments: args } : parsed
  }

  const read = (): string => {
    let shown = ""
    while (!call) {
      if (held) {
        // More than whitespace after the held fence: it was text.
        if (!buffer.trim()) return shown
        shown += held.fence
        held = undefined
      }
      if (!start) {
        const python = PYTHON_CALL.exec(buffer)
        const found = [
          ...DELIMITERS.map((d) => ({ d, at: buffer.indexOf(d.start) })),
          ...(python
            ? [
                {
                  d: { start: python[0], end: ")]", python: true },
                  at: python.index
                }
              ]
            : [])
        ]
          .filter((f) => f.at !== -1)
          .sort((a, b) => a.at - b.at)[0]
        if (!found) {
          const keep = partialFenceStart(buffer, true)
          shown += buffer.slice(0, buffer.length - keep)
          buffer = buffer.slice(buffer.length - keep)
          return shown
        }
        shown += buffer.slice(0, found.at)
        buffer = buffer.slice(found.at)
        start = found.d
      }
      if (start.python) {
        const end = pythonEnd(buffer, start.start.length - 1)
        if (end === -1) return shown
        const fence = buffer.slice(0, end)
        call = known(parseToolCall(fence, parameterNames))
        buffer = buffer.slice(fence.length)
        start = undefined
        if (call) trailing = buffer
        else shown += fence
        continue
      }
      const close = fenceClose(buffer, start.end, start.start.length)
      if (close === -1) return shown
      const fence = buffer.slice(0, close + start.end.length)
      const body = fence.slice(start.start.length, close)
      const parsed = parseToolCall(body, parameterNames)
      call = parsed ? known(parsed) : undefined
      const name = parsed || said || shown.trim() ? undefined : namedOnly(body)
      buffer = buffer.slice(fence.length)
      start = undefined
      if (call) trailing = buffer
      else if (name) held = { name, fence }
      else shown += fence
    }
    return shown
  }

  return {
    get call() {
      return call
    },
    /** Text that came after the call: shown after it. */
    get trailing() {
      return trailing
    },
    /**
     * Whether the call isn't the model's own text, which a session holds:
     * `end` added closing brackets to a fence the reply left open, or keys
     * copying the tool's schema were dropped.
     */
    get repaired() {
      return repaired
    },
    /**
     * With `named`, the fence of a call that names one of `tools` but whose
     * body couldn't be read (Gemini Nano: a stray `]`, keys from another
     * tool): the call's arguments are still to write, and where they can't
     * be, the fence is text.
     */
    get unread() {
      return unread
    },
    push(piece: string): string {
      buffer += piece
      const shown = read()
      said ||= !!shown.trim()
      return shown
    },
    /**
     * The rest. `cut`: the adapter stopped the reply (at a token cap or
     * budget), so an open fence's missing brackets aren't added: cut off
     * mid-number, `"copies": 10` would be a call with `"copies": 1`.
     */
    end(cut = false): string {
      if (call) return ""
      if (held) {
        // The reply ended after the fence (read already: only whitespace came after it). Not where it was cut.
        const { name, fence } = held
        held = undefined
        if (!cut) {
          call = { name, arguments: {} }
          unread = fence
          trailing = buffer
          buffer = ""
          return ""
        }
        const rest = fence + buffer
        buffer = ""
        return rest
      }
      if (start && !start.python) {
        const body = buffer.slice(start.start.length)
        const whole = known(parseToolCall(body, parameterNames, false))
        const closed =
          whole || cut ? undefined : known(parseToolCall(body, parameterNames))
        // Not where the reply was cut: the call may not have been finished.
        const name =
          whole || cut || said || parseToolCall(body, parameterNames)
            ? undefined
            : namedOnly(body)
        if (name) unread = buffer
        const onlyNamed = name ? { name, arguments: {} } : undefined
        if (whole || closed || onlyNamed) {
          call = whole ?? closed ?? onlyNamed
          repaired ||= !!closed
          buffer = ""
          return ""
        }
      }
      const rest = buffer
      buffer = ""
      return rest
    }
  }
}
