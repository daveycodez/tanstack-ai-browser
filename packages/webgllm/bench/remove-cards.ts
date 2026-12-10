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
import {
  readRun,
  shown,
  tools,
  wrong,
  type ToolChoice
} from "./remove-cards-score.js"

const out = document.getElementById("out")!
const log = (text: string) => {
  out.textContent += `${text}\n`
  fetch("/log", { method: "POST", body: text }).catch(() => undefined)
}

const system =
  "If the user asks you to remove cards by name, use removeCardsByName\n\nIf the user asks you to remove cards by what they are or what they do, use removeCardsByDescription, with the player's words exactly as the player wrote them as the cardDescription"

const params = new URL(location.href).searchParams
const runs = Number(params.get("runs") ?? 10)
const model = params.get("model") ?? "LiquidAI/LFM3-1.7B-GGUF"
const toolChoice: ToolChoice =
  params.get("choice") === "name"
    ? { type: "tool", name: "removeCardsByName" }
    : "required"
const adapter = webgllmText(model, { contextLength: 8192 })

let failed = 0
for (let run = 1; run <= runs; run++) {
  const started = performance.now()
  const seconds = () => ((performance.now() - started) / 1000).toFixed(1)
  try {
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
    const { text, calls } = await readRun(stream)
    const problem = wrong(calls, toolChoice)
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
