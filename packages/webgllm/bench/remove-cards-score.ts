/**
 * The removeCards bench's tools and its scoring (remove-cards.ts), apart
 * from the page so the package's tests can check them
 * (src/remove-cards-bench.test.ts).
 */
import { validateJsonSchema } from "@tanstack/ai"

const board = {
  type: "string",
  enum: ["deck", "mainboard", "sideboard", "maybeboard", "commandzone"]
}
export const tools = [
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
/** The run's tool choice: any of the tools, or one by name. */
export type ToolChoice = "required" | { type: "tool"; name: string }

/** A call as the model wrote it: its arguments are the text of its TOOL_CALL_ARGS deltas, parsed once it ends. */
export type Call =
  { name: string; input: unknown } | { name: string; raw: string }

/** Why a run's calls don't do what was asked, or undefined: at least one call, each to an allowed tool, each input fitting its tool's schema (checked with TanStack AI's validateJsonSchema, as a tool's input is). */
export function wrong(
  calls: Array<Call>,
  toolChoice: ToolChoice
): string | undefined {
  if (calls.length === 0) return "no tool call"
  const allowed =
    typeof toolChoice === "string"
      ? tools.map((tool) => tool.name)
      : [toolChoice.name]
  for (const call of calls) {
    if (!allowed.includes(call.name))
      return `${call.name} called, where only ${allowed.join(" or ")} may be`
    if ("raw" in call)
      return `${call.name}: its arguments aren't JSON: ${JSON.stringify(call.raw)}`
    const result = validateJsonSchema(
      tools.find((tool) => tool.name === call.name)!.inputSchema,
      call.input
    )
    if (result.issues)
      return `${call.name}: ${result.issues.map((issue) => issue.message).join("; ")}`
  }
  return undefined
}

export const shown = (calls: Array<Call>) =>
  calls
    .map(
      (call) =>
        `${call.name}(${"raw" in call ? call.raw : JSON.stringify(call.input)})`
    )
    .join(" ")

/**
 * A run's text and calls, from the AG-UI events `chat()` streams. A call's
 * arguments are its TOOL_CALL_ARGS deltas as the model wrote them, parsed
 * once it ends, not TOOL_CALL_END's input (which is {} for text that isn't
 * a JSON object). A RUN_ERROR throws its message.
 */
export async function readRun(
  stream: AsyncIterable<Record<string, any>>
): Promise<{ text: string; calls: Array<Call> }> {
  const names = new Map<string, string>()
  const args = new Map<string, string>()
  const calls: Array<Call> = []
  let text = ""
  for await (const chunk of stream) {
    if (chunk.type === "RUN_ERROR")
      throw new Error(
        chunk.message ?? chunk.error?.message ?? JSON.stringify(chunk)
      )
    if (chunk.type === "TEXT_MESSAGE_CONTENT") text += chunk.delta
    if (chunk.type === "TOOL_CALL_START")
      names.set(chunk.toolCallId, chunk.toolCallName ?? chunk.toolName)
    if (chunk.type === "TOOL_CALL_ARGS")
      args.set(
        chunk.toolCallId,
        (args.get(chunk.toolCallId) ?? "") + chunk.delta
      )
    if (chunk.type === "TOOL_CALL_END") {
      const name = names.get(chunk.toolCallId) ?? ""
      const raw = args.get(chunk.toolCallId) ?? ""
      try {
        calls.push({ name, input: JSON.parse(raw) })
      } catch {
        calls.push({ name, raw })
      }
    }
  }
  return { text, calls }
}
