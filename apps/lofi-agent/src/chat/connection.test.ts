import assert from "node:assert/strict"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, mock, test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"

import {
  chat,
  EventType,
  genericInterruptContinuationFromDescriptor,
  wrapGenericInterruptContinuation
} from "@tanstack/ai"
import type { RunAgentResumeItem } from "@tanstack/ai"
import { fakeText } from "@tanstack/ai/testing"
import { build } from "esbuild"

import { confirmDownload, confirmDownloadMiddleware } from "./download-interrupt.ts"

// The real connection and model list, bundled as the app's are (Node can't run the packages' TypeScript as it
// is), without the reply's stats, which are saved in the browser's database.
const { outputFiles } = await build({
  stdin: {
    contents: `export { browserChatConnection } from "./connection"; export { modelInfo } from "./models"`,
    resolveDir: fileURLToPath(new URL(".", import.meta.url)),
    loader: "ts"
  },
  bundle: true,
  write: false,
  format: "esm",
  platform: "node",
  conditions: ["@tanstack-ai-browser/source"],
  banner: {
    js: `import { createRequire } from "node:module"; const require = createRequire(${JSON.stringify(import.meta.url)});`
  },
  plugins: [
    {
      name: "no-stats",
      setup: ({ onLoad }) =>
        onLoad({ filter: /chat\/generation-stats\.ts$/ }, () => ({
          contents: "export const startReply = () => {}, recordGeneration = () => {}"
        }))
    }
  ]
})
const folder = await mkdtemp(join(tmpdir(), "lofi-connection-"))
after(() => rm(folder, { recursive: true }))
const bundle = join(folder, "connection.mjs")
await writeFile(bundle, outputFiles[0]!.contents)
const { browserChatConnection, modelInfo } = (await import(pathToFileURL(bundle).href)) as Pick<
  typeof import("./connection"),
  "browserChatConnection"
> &
  Pick<typeof import("./models"), "modelInfo">

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1"
const MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Safari/605.1.15"

/** A saved chat's confirmation for Qwen3.5 2B, answered with "Download". */
async function acceptedDownload(): Promise<Array<RunAgentResumeItem>> {
  const model = { id: "qwen3.5-2b", name: "Qwen3.5-2B-ONNX-OPT", icon: "/icons/qwen.svg" }
  const run = chat({
    adapter: fakeText(),
    messages: [{ role: "user", content: "Hello" }],
    threadId: "thread",
    runId: "run-1",
    interrupts: [confirmDownload],
    middleware: [confirmDownloadMiddleware({ model, onDevice: [] })]
  })
  for await (const chunk of run) {
    if (chunk.type !== EventType.RUN_FINISHED || chunk.outcome?.type !== "interrupt") continue
    const interrupt = chunk.outcome.interrupts[0]!
    const request = genericInterruptContinuationFromDescriptor(interrupt)
    assert.ok(request)
    return [
      {
        interruptId: interrupt.id,
        status: "resolved",
        payload: { model: model.id },
        metadata: wrapGenericInterruptContinuation(request)
      }
    ]
  }
  throw new Error("The run didn't pause on the confirmation")
}

/** Continues that chat on a device with `userAgent`: how often the model was loaded, and the error shown. */
async function resumeOn(userAgent: string) {
  const { adapter } = modelInfo("qwen3.5-2b")
  mock.getter(navigator, "userAgent", () => userAgent)
  mock.method(adapter, "availability", async () => "downloadable")
  const create = mock.method(adapter, "create", async () => {
    throw new Error("loaded")
  })
  let error = ""
  try {
    const resume = await acceptedDownload()
    const run = browserChatConnection.connect(
      [{ role: "user", content: "Hello" }],
      undefined,
      undefined,
      { threadId: "thread", runId: "run-2", parentRunId: "run-1", resume }
    )
    for await (const chunk of run) if (chunk.type === EventType.RUN_ERROR) error = chunk.message
  } catch (thrown) {
    error = (thrown as Error).message
  } finally {
    mock.restoreAll()
  }
  return { loads: create.mock.callCount(), error }
}

test("a saved chat's download confirmation doesn't load Qwen3.5 2B on an iPhone, and asks for another model", async () => {
  const { loads, error } = await resumeOn(IPHONE)
  assert.equal(loads, 0)
  assert.match(error, /Qwen3\.5-2B-ONNX-OPT needs more memory.*Pick another model/)
})

test("elsewhere, the same confirmation loads it", async () => {
  const { loads, error } = await resumeOn(MAC)
  assert.equal(loads, 1)
  assert.match(error, /loaded/)
})
