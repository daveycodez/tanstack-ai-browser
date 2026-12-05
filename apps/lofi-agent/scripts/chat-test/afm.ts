/**
 * The chat test in Node, on Apple's model through this repo's adapter
 * (`@tanstack-ai-browser/afm`) and its macOS addon, as the desktop app runs
 * it: the adapter's own thinking at `--reasoning high`.
 */
import { writeFileSync } from "node:fs"

import { afmText } from "@tanstack-ai-browser/afm"
import type { AfmNative } from "@tanstack-ai-browser/afm"

import { run } from "./run"
import type { Chat } from "./run"

type Args = {
  /** The addon as the adapter's native side (packages/afm/device-tests/node-native.mjs). */
  native: AfmNative
  reasoning: "off" | "high"
  /** One log per run: `out` itself for one run, else log-1.md, log-2.md, … */
  outs: Array<string>
  ask?: Array<string>
  chat?: Chat
}

export async function main({ native, reasoning, outs, ask, chat }: Args) {
  for (const [i, out] of outs.entries()) {
    if (outs.length > 1) console.log(`Run ${i + 1} of ${outs.length}`)
    // A new adapter each run: no session of an earlier run carries over.
    const adapter = afmText({ native })
    const log = await run({
      name: "Apple Foundation Model (afm)",
      adapter,
      reasoning,
      ask,
      chat,
      progress: (line) => console.log(line)
    })
    await adapter.destroy()
    writeFileSync(out, log)
    console.log(`Log: ${out}`)
  }
}
