/**
 * DeckGen's removeCards agent call through the adapter (`webgllmText`),
 * as the app sends it: its system prompt and two tools, "remove all the
 * cards from my deck", a tool call required, reasoning "minimal". Each run
 * prints the call or the error; `ALL DONE` ends the page.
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

let failed = 0
for (let run = 1; run <= runs; run++) {
  const started = performance.now()
  const seconds = () => ((performance.now() - started) / 1000).toFixed(1)
  try {
    const names = new Map<string, string>()
    const calls: Array<string> = []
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
      if (chunk.type === "TOOL_CALL_START")
        names.set(chunk.toolCallId, chunk.toolCallName ?? chunk.toolName)
      if (chunk.type === "TOOL_CALL_END")
        calls.push(
          `${names.get(chunk.toolCallId)}(${typeof chunk.input === "string" ? chunk.input : JSON.stringify(chunk.input)})`
        )
    }
    log(`RUN ${run} OK ${seconds()}s ${calls.join(" ")}`)
  } catch (error) {
    failed++
    log(
      `RUN ${run} ERROR: ${seconds()}s ${error instanceof Error ? error.message : String(error)}`
    )
  }
}
log(`ALL DONE ${runs - failed}/${runs} ok`)
