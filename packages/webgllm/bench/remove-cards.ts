/**
 * DeckGen's removeCards agent call through the adapter (`webgllmText`),
 * as the app sends it: its system prompt and two tools, "remove all the
 * cards from my deck", a tool call required, reasoning "minimal". A run is
 * OK only with at least one call, each to a tool the tool choice allows, each
 * input fitting its tool's schema; it prints `FAIL:` otherwise, `ERROR:` for
 * an error. `ALL DONE` ends the page.
 *
 * webgllm 0.3.17 failed it with "schema-mismatch": LFM3 wrote
 * `"quantity": 0,` against the schema's `minimum: 1` (see README.md).
 *
 * `?runs=10`, `&choice=name` to require removeCardsByName (the call that
 * failed), `&model=` for another model (LFM3 1.7B's GGUF by default).
 */
import { chat } from "@tanstack/ai"
import { webgllmText } from "../src/index.js"

const out = document.getElementById("out")!
const log = (text: string) => {
  out.textContent += `${text}\n`
  fetch("/log", { method: "POST", body: text }).catch(() => undefined)
}

const board = {
  type: "string",
  enum: ["deck", "mainboard", "sideboard", "maybeboard", "commandzone"]
}
const tools = [
  {
    name: "removeCardsByName",
    description: "",
    inputSchema: {
      type: "object",
      properties: {
        cards: {
          type: "array",
          items: {
            type: "object",
            properties: {
              cardName: { type: "string" },
              quantity: { type: "integer", minimum: 1 },
              board
            },
            required: ["cardName", "quantity", "board"],
            additionalProperties: false
          }
        }
      },
      required: ["cards"],
      additionalProperties: false
    }
  },
  {
    name: "removeCardsByDescription",
    description: "",
    inputSchema: {
      type: "object",
      properties: { cardDescription: { type: "string" }, board },
      additionalProperties: false
    }
  }
]
const system =
  "If the user asks you to remove cards by name, use removeCardsByName\n\nIf the user asks you to remove cards by what they are or what they do, use removeCardsByDescription, with the player's words exactly as the player wrote them as the cardDescription"

const params = new URL(location.href).searchParams
const runs = Number(params.get("runs") ?? 10)
const model = params.get("model") ?? "LiquidAI/LFM3-1.7B-GGUF"
const toolChoice =
  params.get("choice") === "name"
    ? { type: "tool" as const, name: "removeCardsByName" }
    : "required"
const adapter = webgllmText(model, { contextLength: 8192 })

type Call = { name: string; input: unknown }

/**
 * What's wrong with `value` against `schema`, or undefined: the JSON Schema
 * these tools use (type, properties, required, additionalProperties false,
 * items, enum, minimum). Any other keyword throws, so a schema this doesn't
 * read can never pass unchecked.
 */
function invalid(
  schema: Record<string, any>,
  value: unknown,
  at = "input"
): string | undefined {
  const known = new Set([
    "type",
    "properties",
    "required",
    "additionalProperties",
    "items",
    "enum",
    "minimum",
    "description"
  ])
  for (const key of Object.keys(schema))
    if (!known.has(key))
      throw new Error(`The bench can't check "${key}" (at ${at}).`)
  const type = schema.type as string | undefined
  if (type === "object") {
    if (value === null || typeof value !== "object" || Array.isArray(value))
      return `${at} isn't an object`
    const object = value as Record<string, unknown>
    for (const key of schema.required ?? [])
      if (!(key in object)) return `${at}.${key} is missing`
    for (const [key, item] of Object.entries(object)) {
      const property = schema.properties?.[key]
      if (!property) {
        if (schema.additionalProperties === false)
          return `${at}.${key} isn't a property`
        continue
      }
      const problem = invalid(property, item, `${at}.${key}`)
      if (problem) return problem
    }
  } else if (type === "array") {
    if (!Array.isArray(value)) return `${at} isn't an array`
    for (const [index, item] of value.entries()) {
      const problem = schema.items
        ? invalid(schema.items, item, `${at}[${index}]`)
        : undefined
      if (problem) return problem
    }
  } else if (type === "integer") {
    if (!Number.isInteger(value)) return `${at} isn't an integer`
  } else if (type === "string") {
    if (typeof value !== "string") return `${at} isn't a string`
  } else if (type !== undefined)
    throw new Error(`The bench can't check type "${type}" (at ${at}).`)
  if (schema.enum && !schema.enum.includes(value))
    return `${at} isn't one of ${JSON.stringify(schema.enum)}`
  if (
    schema.minimum !== undefined &&
    typeof value === "number" &&
    value < schema.minimum
  )
    return `${at} is below its minimum ${schema.minimum}`
  return undefined
}

/** Why a run's calls don't do what was asked, or undefined: at least one call, each to an allowed tool, each input fitting its tool's schema. */
function wrong(calls: Array<Call>): string | undefined {
  if (calls.length === 0) return "no tool call"
  const allowed =
    typeof toolChoice === "string"
      ? tools.map((tool) => tool.name)
      : [toolChoice.name]
  for (const call of calls) {
    if (!allowed.includes(call.name))
      return `${call.name} called, where only ${allowed.join(" or ")} may be`
    const problem = invalid(
      tools.find((tool) => tool.name === call.name)!.inputSchema as Record<
        string,
        any
      >,
      call.input
    )
    if (problem) return `${call.name}: ${problem}`
  }
  return undefined
}

const shown = (calls: Array<Call>) =>
  calls.map((call) => `${call.name}(${JSON.stringify(call.input)})`).join(" ")

let failed = 0
for (let run = 1; run <= runs; run++) {
  const started = performance.now()
  const seconds = () => ((performance.now() - started) / 1000).toFixed(1)
  try {
    const names = new Map<string, string>()
    const calls: Array<Call> = []
    let text = ""
    const stream = chat({
      adapter,
      threadId: `remove-cards-${run}`,
      messages: [
        { role: "user", content: "remove all the cards from my deck" }
      ],
      systemPrompts: [system],
      tools,
      toolChoice,
      reasoning: "minimal",
      agentLoopStrategy: () => false
    } as never) as AsyncIterable<Record<string, any>>
    for await (const chunk of stream) {
      if (chunk.type === "RUN_ERROR")
        throw new Error(
          chunk.message ?? chunk.error?.message ?? JSON.stringify(chunk)
        )
      if (chunk.type === "TEXT_MESSAGE_CONTENT") text += chunk.delta
      if (chunk.type === "TOOL_CALL_START")
        names.set(chunk.toolCallId, chunk.toolCallName ?? chunk.toolName)
      if (chunk.type === "TOOL_CALL_END")
        calls.push({
          name: names.get(chunk.toolCallId) ?? "",
          input:
            typeof chunk.input === "string"
              ? JSON.parse(chunk.input)
              : chunk.input
        })
    }
    const problem = wrong(calls)
    if (problem) {
      failed++
      log(
        `RUN ${run} FAIL: ${seconds()}s ${problem}: ${shown(calls) || JSON.stringify(text)}`
      )
    } else log(`RUN ${run} OK ${seconds()}s ${shown(calls)}`)
  } catch (error) {
    failed++
    log(
      `RUN ${run} ERROR: ${seconds()}s ${error instanceof Error ? error.message : String(error)}`
    )
  }
}
log(`ALL DONE ${runs - failed}/${runs} ok`)
