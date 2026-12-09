import assert from "node:assert/strict"
import { beforeEach, test } from "node:test"

import { chat } from "@tanstack/ai"
import type { TextOptions } from "@tanstack/ai"

import type { WorkerReply, WorkerRequest } from "./protocol.js"

type Generate = Extract<WorkerRequest, { type: "generate" }>
type Chunk = { type: string; [key: string]: unknown }

/** A stand-in for the package's worker, scripted per test. */
class FakeWorker {
  static all: Array<FakeWorker> = []
  /** What a generate request gets back. */
  static reply: (worker: FakeWorker, request: Generate) => void = () =>
    undefined
  onmessage: ((event: { data: WorkerReply }) => void) | null = null
  onerror: unknown = null
  posted: Array<WorkerRequest> = []
  terminated = false
  /** The model the worker holds. */
  held: string | undefined
  constructor() {
    FakeWorker.all.push(this)
  }
  postMessage(request: WorkerRequest) {
    this.posted.push(request)
    if (request.type === "load") {
      this.held = undefined
      setTimeout(() => {
        this.held = request.settings.model
        this.send({ status: "progress", progress: 0.5 })
        this.send({ status: "ready" })
      }, 0)
    } else if (request.type === "generate") {
      setTimeout(() => FakeWorker.reply(this, request), 0)
    }
  }
  send(data: WorkerReply) {
    this.onmessage?.({ data })
  }
  /** Sends text pieces, then completes with these counts and finish reason. */
  stream(
    pieces: Array<string>,
    outputTokens = pieces.length,
    finishReason: "stop" | "length" = "stop"
  ) {
    for (const output of pieces) this.send({ status: "update", output })
    this.send({
      status: "complete",
      inputTokens: 12,
      outputTokens,
      finishReason
    })
  }
  terminate() {
    this.terminated = true
  }
}
Object.defineProperty(globalThis, "Worker", {
  configurable: true,
  writable: true,
  value: FakeWorker
})

const { transformersJsText } = await import("./adapter.js")

const MODEL = "onnx-community/LFM3-1.7B-ONNX"
const noop = () => undefined
const logger = {
  request: noop,
  provider: noop,
  errors: noop,
  warn: noop
} as unknown as TextOptions["logger"]
const lastWorker = () => FakeWorker.all.at(-1) as FakeWorker
const generateRequests = () =>
  FakeWorker.all
    .flatMap((w) => w.posted)
    .filter((r): r is Generate => r.type === "generate")

function options(extra: Partial<TextOptions> = {}): TextOptions {
  return {
    logger,
    model: MODEL,
    threadId: "t",
    messages: [{ role: "user", content: "Hi" }],
    ...extra
  }
}

async function run(extra: Partial<TextOptions> = {}, model = MODEL) {
  const chunks: Array<Chunk> = []
  for await (const chunk of transformersJsText(model).chatStream(
    options(extra)
  ))
    chunks.push(chunk as Chunk)
  return chunks
}

beforeEach(() => {
  FakeWorker.reply = (worker) => worker.stream(["Hello ", "there"])
})

test("text streams as one message, then RUN_FINISHED with usage", async () => {
  const chunks = await run()
  assert.deepEqual(
    chunks.map((c) => c.type),
    [
      "RUN_STARTED",
      "TEXT_MESSAGE_START",
      "TEXT_MESSAGE_CONTENT",
      "TEXT_MESSAGE_CONTENT",
      "TEXT_MESSAGE_END",
      "RUN_FINISHED"
    ]
  )
  const finished = chunks.at(-1) as Chunk
  assert.equal(finished.finishReason, "stop")
  assert.deepEqual(finished.usage, {
    promptTokens: 12,
    completionTokens: 2,
    totalTokens: 14
  })
  assert.equal(chunks[3].content, "Hello there")
})

test("the conversation and tools go to the chat template, with the model card's sampling", async () => {
  await run({
    systemPrompts: ["Be brief."],
    tools: [
      {
        name: "get_weather",
        description: "Weather",
        inputSchema: {
          type: "object",
          properties: { city: { type: "string" } }
        }
      }
    ],
    messages: [
      { role: "user", content: "Weather in Oslo?" },
      {
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "c1",
            type: "function",
            function: { name: "get_weather", arguments: '{"city":"Oslo"}' }
          }
        ]
      },
      { role: "tool", toolCallId: "c1", content: '{"temp":3}' },
      { role: "tool", toolCallId: "c1", content: "", error: "offline" }
    ]
  })
  const request = generateRequests().at(-1) as Generate
  assert.deepEqual(request.messages, [
    { role: "system", content: "Be brief." },
    { role: "user", content: "Weather in Oslo?" },
    {
      role: "assistant",
      content: "",
      tool_calls: [
        {
          id: "c1",
          type: "function",
          function: { name: "get_weather", arguments: { city: "Oslo" } }
        }
      ]
    },
    {
      role: "tool",
      tool_call_id: "c1",
      name: "get_weather",
      content: '{"temp":3}'
    },
    {
      role: "tool",
      tool_call_id: "c1",
      name: "get_weather",
      content: '{"error":true,"message":"offline"}'
    }
  ])
  assert.deepEqual(request.tools, [
    {
      type: "function",
      function: {
        name: "get_weather",
        description: "Weather",
        parameters: { type: "object", properties: { city: { type: "string" } } }
      }
    }
  ])
  // LFM3's card: its repo's generation_config.json doesn't carry it.
  assert.deepEqual(request.options, {
    max_new_tokens: 4096,
    do_sample: true,
    temperature: 0.1,
    top_k: 50,
    repetition_penalty: 1.1
  })
  // No reasoning asked for: the chat template's own default (LFM3's thinks).
  assert.equal("enableThinking" in request, false)
})

test("the model's thinking goes back to it for the turn in progress, and not for earlier turns", async () => {
  const call = (id: string) => [
    {
      id,
      type: "function" as const,
      function: { name: "get_weather", arguments: '{"city":"Oslo"}' }
    }
  ]
  await run({
    tools: [
      {
        name: "get_weather",
        description: "Weather",
        inputSchema: {
          type: "object",
          properties: { city: { type: "string" } }
        }
      }
    ],
    messages: [
      // An earlier turn, with its thinking.
      { role: "user", content: "Weather in Oslo?" },
      {
        role: "assistant",
        content: "",
        toolCalls: call("c1"),
        thinking: [{ content: "I should look it up." }]
      },
      { role: "tool", toolCallId: "c1", content: '{"temp":3}' },
      {
        role: "assistant",
        content: "3 degrees.",
        thinking: [{ content: "It is 3." }]
      },
      // The turn in progress: a tool call the model thought about, and its result.
      { role: "user", content: "And tomorrow?" },
      {
        role: "assistant",
        content: "",
        toolCalls: call("c2"),
        thinking: [
          { content: "Tomorrow needs " },
          { content: "another lookup." }
        ]
      },
      { role: "tool", toolCallId: "c2", content: '{"temp":5}' }
    ]
  })
  const messages = (generateRequests().at(-1) as Generate).messages
  assert.deepEqual(
    messages.map((m) => [m.role, m.reasoning_content]),
    [
      ["user", undefined],
      ["assistant", undefined],
      ["tool", undefined],
      ["assistant", undefined],
      ["user", undefined],
      ["assistant", "Tomorrow needs another lookup."],
      ["tool", undefined]
    ]
  )
  assert.equal("reasoning_content" in messages[1], false, "left out, not empty")
})

test("the turn's thinking goes back as TanStack replays it: another model's as its text, and no redacted block", async () => {
  const call = (id: string) => [
    {
      id,
      type: "function" as const,
      function: { name: "get_weather", arguments: '{"city":"Oslo"}' }
    }
  ]
  const foreign = {
    tanstack: {
      source: { provider: "openai", api: "openai-completions", model: "gpt-4o" }
    }
  }
  await run({
    tools: [
      {
        name: "get_weather",
        description: "Weather",
        inputSchema: {
          type: "object",
          properties: { city: { type: "string" } }
        }
      }
    ],
    messages: [
      { role: "user", content: "Weather in Oslo?" },
      // Another model's step: TanStack replays its thinking as text, not as this model's thinking.
      {
        role: "assistant",
        content: "",
        toolCalls: call("c1"),
        thinking: [{ content: "Another model's thought." }],
        metadata: foreign
      },
      { role: "tool", toolCallId: "c1", content: '{"temp":3}' },
      // This model's step, with a block the provider encrypted.
      {
        role: "assistant",
        content: "",
        toolCalls: call("c2"),
        thinking: [
          { content: "My thought." },
          { content: "OPAQUE", signature: "sig", redacted: true }
        ]
      },
      { role: "tool", toolCallId: "c2", content: '{"temp":5}' }
    ]
  })
  const messages = (generateRequests().at(-1) as Generate).messages
  assert.deepEqual(
    messages.map((m) => [m.role, m.content, m.reasoning_content]),
    [
      ["user", "Weather in Oslo?", undefined],
      ["assistant", "Another model's thought.", undefined],
      ["tool", '{"temp":3}', undefined],
      ["assistant", "", "My thought."],
      ["tool", '{"temp":5}', undefined]
    ]
  )
  assert.doesNotMatch(JSON.stringify(messages), /OPAQUE/)
})

test("a model the catalog doesn't list gets no sampling from the adapter: its repo's generation_config.json applies", async () => {
  await run({ model: "someone/Some-Model-ONNX" }, "someone/Some-Model-ONNX")
  assert.deepEqual((generateRequests().at(-1) as Generate).options, {
    max_new_tokens: 4096
  })
})

test("Qwen3.5's card sampling: its non-thinking settings by default, its thinking settings while thinking", async () => {
  const qwen = "onnx-community/Qwen3.5-2B-ONNX"
  await run({ model: qwen }, qwen)
  assert.deepEqual((generateRequests().at(-1) as Generate).options, {
    max_new_tokens: 4096,
    do_sample: true,
    temperature: 1,
    top_p: 1,
    top_k: 20,
    repetition_penalty: 1
  })
  await run({ model: qwen, reasoning: { level: "high", summary: false } }, qwen)
  assert.equal((generateRequests().at(-1) as Generate).options.top_p, 0.95)
})

test("modelOptions go to generate() as given, over the card's sampling; reasoning maps to enable_thinking", async () => {
  await run({
    reasoning: { level: "high", summary: true },
    modelOptions: {
      max_new_tokens: 100,
      do_sample: false,
      top_p: 0.9,
      top_k: 20,
      no_repeat_ngram_size: 3
    }
  })
  const request = generateRequests().at(-1) as Generate
  assert.equal(request.enableThinking, true)
  // Off is sent as off, so a template that thinks by default (LFM3's) doesn't.
  await run({ reasoning: { level: "off", summary: false } } as never)
  assert.equal((generateRequests().at(-1) as Generate).enableThinking, false)
  assert.deepEqual(request.options, {
    max_new_tokens: 100,
    do_sample: false,
    temperature: 0.1,
    top_p: 0.9,
    top_k: 20,
    repetition_penalty: 1.1,
    no_repeat_ngram_size: 3
  })
  // Thinking without a cap gets the longer default.
  await run({ reasoning: { level: "high", summary: true } })
  assert.equal(
    (generateRequests().at(-1) as Generate).options.max_new_tokens,
    8192
  )
})

test("a tool call becomes TOOL_CALL events, stops the worker, and finishes with tool_calls", async () => {
  FakeWorker.reply = (worker) =>
    worker.stream([
      "Checking. ",
      "<|tool_call_start|>",
      '[get_weather(city="Oslo")]',
      "<|tool_call_end|>",
      " ignored"
    ])
  const chunks = await run({
    tools: [{ name: "get_weather", description: "Weather" }]
  })
  const types = chunks.map((c) => c.type)
  assert.deepEqual(types.slice(-5), [
    "TEXT_MESSAGE_END",
    "TOOL_CALL_START",
    "TOOL_CALL_ARGS",
    "TOOL_CALL_END",
    "RUN_FINISHED"
  ])
  const end = chunks.find((c) => c.type === "TOOL_CALL_END") as Chunk
  assert.equal(end.toolCallName, "get_weather")
  assert.deepEqual(end.input, { city: "Oslo" })
  assert.equal((chunks.at(-1) as Chunk).finishReason, "tool_calls")
  const text = chunks
    .filter((c) => c.type === "TEXT_MESSAGE_CONTENT")
    .at(-1) as Chunk
  assert.equal(text.content, "Checking. ")
  assert.ok(lastWorker().posted.some((r) => r.type === "interrupt"))
})

test("a call written as JSON streams its arguments as they're written: the text ends, then one TOOL_CALL_START and a TOOL_CALL_ARGS a piece", async () => {
  const call =
    '{"name": "smallTalk", "arguments": {"reply": "Hello there, \\"friend\\" {not a brace}!"}}'
  FakeWorker.reply = (worker) =>
    worker.stream([
      "Hi! ",
      "<tool_call>",
      ...(call.match(/[\s\S]{1,3}/g) ?? []),
      "</tool_call>",
      " ignored"
    ])
  const chunks = await run({ tools: [{ name: "smallTalk", description: "" }] })
  const types = chunks.map((c) => c.type)
  const first = types.indexOf("TOOL_CALL_START")
  assert.equal(types[first - 1], "TEXT_MESSAGE_END")
  assert.equal(types.filter((t) => t === "TEXT_MESSAGE_END").length, 1)
  assert.equal(types.filter((t) => t === "TOOL_CALL_START").length, 1)
  assert.deepEqual(types.slice(-2), ["TOOL_CALL_END", "RUN_FINISHED"])
  const deltas = chunks
    .filter((c) => c.type === "TOOL_CALL_ARGS")
    .map((c) => (c as Chunk).delta)
  assert.ok(deltas.length > 5, `${deltas.length} pieces`)
  assert.equal(
    deltas.join(""),
    '{"reply": "Hello there, \\"friend\\" {not a brace}!"}'
  )
  const end = chunks.find((c) => c.type === "TOOL_CALL_END") as Chunk
  assert.equal(end.toolCallId, (chunks[first] as Chunk).toolCallId)
  assert.deepEqual(end.input, { reply: 'Hello there, "friend" {not a brace}!' })
  assert.equal((chunks.at(-1) as Chunk).finishReason, "tool_calls")
})

test("thinking between <think> tags comes back as REASONING events, then the answer as text", async () => {
  FakeWorker.reply = (worker) =>
    worker.stream(["<think>", "Let me ", "check.", "</think>", "\n\nHi!"])
  const chunks = await run()
  assert.deepEqual(
    chunks.map((c) => c.type),
    [
      "RUN_STARTED",
      "REASONING_START",
      "REASONING_MESSAGE_START",
      "REASONING_MESSAGE_CONTENT",
      "REASONING_MESSAGE_CONTENT",
      "REASONING_MESSAGE_END",
      "REASONING_END",
      "TEXT_MESSAGE_START",
      "TEXT_MESSAGE_CONTENT",
      "TEXT_MESSAGE_END",
      "RUN_FINISHED"
    ]
  )
  assert.equal(
    chunks
      .filter((c) => c.type === "REASONING_MESSAGE_CONTENT")
      .map((c) => c.delta)
      .join(""),
    "Let me check."
  )
  assert.equal(
    (chunks.find((c) => c.type === "TEXT_MESSAGE_CONTENT") as Chunk).content,
    "\n\nHi!"
  )
})

test("text after a tool call in the same piece is dropped", async () => {
  FakeWorker.reply = (worker) =>
    worker.stream([
      '<|tool_call_start|>[get_weather(city="Oslo")]<|tool_call_end|>I am checking'
    ])
  const chunks = await run({
    tools: [{ name: "get_weather", description: "Weather" }]
  })
  assert.ok(!chunks.some((c) => c.type === "TEXT_MESSAGE_CONTENT"))
  assert.equal(
    (chunks.find((c) => c.type === "TOOL_CALL_END") as Chunk).toolCallName,
    "get_weather"
  )
})

test("toolChoice none sends no tools", async () => {
  await run({
    tools: [{ name: "get_weather", description: "Weather" }],
    toolChoice: "none"
  })
  assert.equal((generateRequests().at(-1) as Generate).tools, undefined)
})

/** Runs `chat()` with a get_weather tool that counts its runs, the model's first reply calling it. */
async function weatherRuns(
  extra: {
    toolChoice?: unknown
    tools?: Array<{ name: string; description: string }>
  } = {}
) {
  let runs = 0
  let generations = 0
  FakeWorker.reply = (worker) =>
    worker.stream(
      generations++ === 0
        ? [
            "<|tool_call_start|>",
            '[get_weather(city="Oslo")]',
            "<|tool_call_end|>"
          ]
        : ["Done."]
    )
  const getWeather = {
    name: "get_weather",
    description: "Weather",
    execute: async () => {
      runs++
      return { temp: 3 }
    }
  }
  const stream = chat({
    adapter: transformersJsText(MODEL),
    threadId: "t",
    messages: [{ role: "user", content: "Weather in Oslo?" }],
    tools: [getWeather, ...(extra.tools ?? [])],
    ...(extra.toolChoice !== undefined && {
      toolChoice: extra.toolChoice as never
    })
  })
  const chunks: Array<Chunk> = []
  for await (const chunk of stream) chunks.push(chunk as Chunk)
  return { runs, chunks }
}

test("chat() runs a tool the model calls", async () => {
  assert.equal((await weatherRuns()).runs, 1)
})

test("through chat(): what the model thought before a tool call is in the prompt of the step with the tool's result", async () => {
  let generations = 0
  FakeWorker.reply = (worker) =>
    worker.stream(
      generations++ === 0
        ? [
            "<think>",
            "I should ",
            "look it up.",
            "</think>",
            "<|tool_call_start|>",
            '[get_weather(city="Oslo")]',
            "<|tool_call_end|>"
          ]
        : ["<think>", "It is 3.", "</think>", "3 degrees."]
    )
  const getWeather = {
    name: "get_weather",
    description: "Weather",
    execute: async () => ({ temp: 3 })
  }
  const stream = chat({
    adapter: transformersJsText(MODEL),
    threadId: "t",
    messages: [{ role: "user", content: "Weather in Oslo?" }],
    tools: [getWeather],
    reasoning: "high"
  })
  for await (const _chunk of stream) void _chunk
  const [first, second] = generateRequests().slice(-2)
  assert.deepEqual(
    first.messages.map((m) => m.role),
    ["user"]
  )
  // The step with the result: the call it follows carries the thinking that led to it.
  assert.deepEqual(
    second.messages.map((m) => [m.role, m.reasoning_content]),
    [
      ["user", undefined],
      ["assistant", "I should look it up."],
      ["tool", undefined]
    ]
  )
})

test("toolChoice none: a call the model writes anyway is text, and no tool runs", async () => {
  const { runs, chunks } = await weatherRuns({ toolChoice: "none" })
  assert.equal(runs, 0)
  assert.ok(!chunks.some((c) => c.type === "TOOL_CALL_START"))
  const text = chunks
    .filter((c) => c.type === "TEXT_MESSAGE_CONTENT")
    .map((c) => c.delta)
    .join("")
  assert.equal(
    text,
    '<|tool_call_start|>[get_weather(city="Oslo")]<|tool_call_end|>'
  )
})

test("toolChoice naming a tool: only that tool goes to the model, and a call to another doesn't run", async () => {
  const { runs } = await weatherRuns({
    toolChoice: { type: "tool", name: "lookup" },
    tools: [{ name: "lookup", description: "Look it up" }]
  })
  assert.equal(runs, 0)
  assert.deepEqual(
    generateRequests()
      .at(-1)
      ?.tools?.map((t) => t.function.name),
    ["lookup"]
  )
})

test("two overlapping requests for different models each generate on their own model", async () => {
  FakeWorker.reply = (worker) => worker.stream([`on ${worker.held}`])
  const a = "someone/Model-A-ONNX"
  const b = "someone/Model-B-ONNX"
  const [chunksA, chunksB] = await Promise.all([
    run({ model: a }, a),
    run({ model: b }, b)
  ])
  const text = (chunks: Array<Chunk>) =>
    (chunks.filter((c) => c.type === "TEXT_MESSAGE_CONTENT").at(-1) as Chunk)
      .content
  assert.equal(text(chunksA), `on ${a}`)
  assert.equal(text(chunksB), `on ${b}`)
})

test("a request aborted while it waits for the worker never starts its generation", async () => {
  let finish: (() => void) | undefined
  FakeWorker.reply = (worker) => {
    // The first generation waits for `finish`; any later one completes at once.
    if (finish) return worker.stream(["Second"])
    worker.send({ status: "update", output: "First" })
    finish = () =>
      worker.send({
        status: "complete",
        inputTokens: 1,
        outputTokens: 1,
        finishReason: "stop"
      })
  }
  const first = run()
  // Wait until the first request is generating.
  while (!finish) await new Promise((resolve) => setTimeout(resolve, 0))
  const before = generateRequests().length
  const controller = new AbortController()
  const second = run({ abortController: controller })
  await new Promise((resolve) => setTimeout(resolve, 5))
  controller.abort()
  finish?.()
  await first
  const chunks = await second
  assert.equal((chunks.at(-1) as Chunk).code, "aborted")
  assert.equal(generateRequests().length, before)
})

test("the finish reason is the worker's: length when it ran out of tokens, stop when it ended on the last one", async () => {
  FakeWorker.reply = (worker) => worker.stream(["long"], 5, "length")
  const chunks = await run({ modelOptions: { max_new_tokens: 5 } })
  assert.equal((chunks.at(-1) as Chunk).finishReason, "length")
  // The end-of-turn token as the last allowed one: a stop.
  FakeWorker.reply = (worker) => worker.stream(["done"], 5, "stop")
  const ended = await run({ modelOptions: { max_new_tokens: 5 } })
  assert.equal((ended.at(-1) as Chunk).finishReason, "stop")
})

test("an abort interrupts the worker and ends with RUN_ERROR", async () => {
  const controller = new AbortController()
  FakeWorker.reply = (worker) => {
    worker.send({ status: "update", output: "Hel" })
    controller.abort()
    setTimeout(
      () =>
        worker.send({
          status: "complete",
          inputTokens: 12,
          outputTokens: 1,
          finishReason: "stop"
        }),
      0
    )
  }
  const chunks = await run({ abortController: controller })
  const error = chunks.at(-1) as Chunk
  assert.equal(error.type, "RUN_ERROR")
  assert.equal(error.code, "aborted")
  assert.ok(lastWorker().posted.some((r) => r.type === "interrupt"))
})

test("a worker error ends with RUN_ERROR", async () => {
  FakeWorker.reply = (worker) =>
    worker.send({ status: "error", message: "out of memory" })
  const chunks = await run()
  assert.deepEqual(
    chunks.map((c) => c.type),
    ["RUN_STARTED", "RUN_ERROR"]
  )
  assert.equal(chunks[1].message, "out of memory")
})

const schema = {
  type: "object",
  properties: { city: { type: "string" } },
  required: ["city"]
}
const structured = (extra: Partial<TextOptions> = {}) =>
  transformersJsText(MODEL).structuredOutput({
    chatOptions: options(extra),
    outputSchema: schema
  } as never)

test("structured output sends the schema to the worker, without tools or thinking, and parses the answer", async () => {
  FakeWorker.reply = (worker) => worker.stream(['{"city": ', '"Tokyo"}'])
  const result = await structured({
    tools: [{ name: "get_weather", description: "Weather" }],
    reasoning: "high" as never
  })
  assert.deepEqual(result.data, { city: "Tokyo" })
  assert.equal(result.rawText, '{"city": "Tokyo"}')
  assert.equal(result.usage?.promptTokens, 12)
  const request = generateRequests().at(-1) as Generate
  assert.deepEqual(request.outputSchema, schema)
  assert.equal(request.enableThinking, false)
  assert.equal("tools" in request, false)
})

test("structured output cut off at max_new_tokens fails with code length; a worker error rejects", async () => {
  FakeWorker.reply = (worker) => worker.stream(['{"city": "To'], 5, "length")
  await assert.rejects(
    structured({ modelOptions: { max_new_tokens: 5 } } as never),
    (error: Error & { code?: string }) => error.code === "length"
  )
  // A whole answer whose end-of-turn token was the last one allowed: not cut off.
  FakeWorker.reply = (worker) => worker.stream(["{}"], 2, "stop")
  assert.deepEqual(
    (await structured({ modelOptions: { max_new_tokens: 2 } } as never)).data,
    {}
  )
  FakeWorker.reply = (worker) =>
    worker.send({ status: "error", message: "String pattern is not supported" })
  await assert.rejects(structured(), /pattern/)
})

test("availability, create and destroy", async () => {
  const other = "someone/Other-ONNX"
  const adapter = transformersJsText(other)
  // No WebGPU here: a listed model without CPU weights can't run, any other id may.
  assert.equal(
    await transformersJsText("LiquidAI/LFM2.5-350M-ONNX").availability(),
    "unavailable"
  )
  assert.equal(await adapter.availability(), "downloadable")
  const progress: Array<number> = []
  const ready = adapter.create({ onDownloadProgress: (p) => progress.push(p) })
  assert.equal(await adapter.availability(), "downloading")
  assert.equal(await ready, adapter)
  assert.deepEqual(progress, [0.5, 1])
  assert.equal(await adapter.availability(), "available")
  const load = lastWorker().posted.at(-1)
  assert.deepEqual(load, { type: "load", settings: { model: other } })
  // Loaded already: no second load, and progress says 1.
  const again: Array<number> = []
  await adapter.create({ onDownloadProgress: (p) => again.push(p) })
  assert.deepEqual(again, [1])
  assert.equal(
    lastWorker().posted.filter(
      (r) => r.type === "load" && r.settings.model === other
    ).length,
    1
  )
  await adapter.destroy()
  assert.ok(lastWorker().terminated)
  assert.equal(await adapter.availability(), "downloadable")
})

test("an aborted create rejects at once", async () => {
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(
    transformersJsText("someone/Third-ONNX").create({
      signal: controller.signal
    }),
    { name: "AbortError" }
  )
})

test("images: the vision encoder loads with the first image, each image in its place, and stays loaded for text", async () => {
  const qwen = "onnx-community/Qwen3.5-0.8B-ONNX"
  assert.deepEqual(transformersJsText(qwen).inputModalities, ["text", "image"])
  assert.deepEqual(transformersJsText(MODEL).inputModalities, ["text"])
  assert.equal(
    transformersJsText("someone/Unlisted-ONNX").inputModalities,
    undefined
  )
  const image = {
    type: "image",
    source: { type: "data", value: "AAAA", mimeType: "image/png" }
  } as const
  await run(
    {
      model: qwen,
      messages: [
        {
          role: "user",
          content: [image, { type: "text", content: "What's this?" }]
        }
      ]
    },
    qwen
  )
  const loads = () =>
    FakeWorker.all
      .flatMap((w) => w.posted)
      .filter((r) => r.type === "load" && r.settings.model === qwen)
  assert.deepEqual(loads().at(-1), {
    type: "load",
    settings: { model: qwen, vision: true }
  })
  const request = generateRequests().at(-1) as Generate
  assert.deepEqual(request.messages.at(-1), {
    role: "user",
    content: [{ type: "image" }, { type: "text", text: "What's this?" }]
  })
  assert.deepEqual(request.images, ["data:image/png;base64,AAAA"])
  // Text afterwards: no reload without the encoder.
  await run({ model: qwen }, qwen)
  assert.equal(loads().length, 1)
  assert.equal((generateRequests().at(-1) as Generate).images, undefined)
})

/** A worker of the caller's: it answers through its listeners, like a real one, and frees its model when asked. */
class OwnWorker {
  posted: Array<WorkerRequest> = []
  listeners = new Set<(event: { data: WorkerReply }) => void>()
  terminated = false
  addEventListener(
    type: string,
    listener: (event: { data: WorkerReply }) => void
  ) {
    if (type === "message") this.listeners.add(listener)
  }
  removeEventListener(
    _type: string,
    listener: (event: { data: WorkerReply }) => void
  ) {
    this.listeners.delete(listener)
  }
  send(data: WorkerReply) {
    for (const listener of this.listeners) listener({ data })
  }
  postMessage(request: WorkerRequest) {
    this.posted.push(request)
    setTimeout(() => {
      if (request.type === "load") this.send({ status: "ready" })
      else if (request.type === "unload") this.send({ status: "unloaded" })
      else if (request.type === "generate") {
        this.send({ status: "update", output: "Mine" })
        this.send({
          status: "complete",
          inputTokens: 3,
          outputTokens: 1,
          finishReason: "stop"
        })
      }
    }, 0)
  }
  terminate() {
    this.terminated = true
  }
}

test("a worker of your own runs the model, shared by the adapters given it; destroy frees the model and leaves it running", async () => {
  const worker = new OwnWorker()
  const config = { worker: worker as unknown as Worker }
  const before = FakeWorker.all.length
  const adapter = transformersJsText("someone/Mine-ONNX", config)
  const chunks: Array<Chunk> = []
  for await (const chunk of adapter.chatStream(
    options({ model: "someone/Mine-ONNX" })
  ))
    chunks.push(chunk as Chunk)
  assert.equal(
    chunks.find((c) => c.type === "TEXT_MESSAGE_CONTENT")?.delta,
    "Mine"
  )
  await transformersJsText("someone/Mine-ONNX", config).create()
  assert.deepEqual(
    worker.posted.map((r) => r.type),
    ["load", "generate"],
    "the second adapter found the model loaded"
  )
  assert.equal(
    FakeWorker.all.length,
    before,
    "the package's worker wasn't started"
  )
  assert.equal(await adapter.availability(), "available")
  await adapter.destroy()
  assert.deepEqual(
    worker.posted.map((r) => r.type),
    ["load", "generate", "interrupt", "unload"]
  )
  assert.equal(worker.terminated, false)
  assert.equal(await adapter.availability(), "downloadable")
  await adapter.create()
  assert.equal(
    worker.posted.at(-1)?.type,
    "load",
    "it loads again in the same worker"
  )
})

test("vision: a model the package doesn't list reads images, and loads with its vision encoder from the start", async () => {
  const adapter = transformersJsText("HuggingFaceTB/SmolVLM-256M-Instruct", {
    vision: true
  })
  assert.deepEqual(adapter.inputModalities, ["text", "image"])
  assert.equal(
    transformersJsText("HuggingFaceTB/SmolVLM-256M-Instruct").inputModalities,
    undefined
  )
  await adapter.create()
  const load = lastWorker()
    .posted.filter((r) => r.type === "load")
    .at(-1)
  assert.deepEqual(load, {
    type: "load",
    settings: { model: "HuggingFaceTB/SmolVLM-256M-Instruct", vision: true }
  })
})

test("vision: every message goes to the template as parts: the system prompt, earlier replies and tool results too", async () => {
  const adapter = transformersJsText("HuggingFaceTB/SmolVLM-256M-Instruct", {
    vision: true
  })
  const messages = [
    { role: "user", content: "Hi" },
    {
      role: "assistant",
      content: "Hello!",
      toolCalls: [
        { id: "c1", type: "function", function: { name: "t", arguments: "{}" } }
      ]
    },
    { role: "tool", toolCallId: "c1", content: "done" },
    { role: "user", content: "Again" }
  ] as TextOptions["messages"]
  for await (const _ of adapter.chatStream(
    options({ systemPrompts: ["Be brief."], messages })
  ))
    void _
  const request = generateRequests().at(-1) as Generate
  assert.deepEqual(
    request.messages.map((m) => [m.role, m.content]),
    [
      ["system", [{ type: "text", text: "Be brief." }]],
      ["user", [{ type: "text", text: "Hi" }]],
      ["assistant", [{ type: "text", text: "Hello!" }]],
      ["tool", [{ type: "text", text: "done" }]],
      ["user", [{ type: "text", text: "Again" }]]
    ]
  )
})

test("localModelPath and cacheDir go with the load", async () => {
  await transformersJsText("owner/local-model", {
    localModelPath: "/models",
    cacheDir: "/cache"
  }).create()
  const load = lastWorker()
    .posted.filter((r) => r.type === "load")
    .at(-1)
  assert.deepEqual(load, {
    type: "load",
    settings: {
      model: "owner/local-model",
      localModelPath: "/models",
      cacheDir: "/cache"
    }
  })
})

/** Runs `chat()` with two inert note tools that count their runs, the model's first reply being `pieces`. */
async function noteRuns(pieces: Array<string>) {
  const runs: Record<string, number> = { read_note: 0, delete_note: 0 }
  let generations = 0
  FakeWorker.reply = (worker) =>
    worker.stream(generations++ === 0 ? pieces : ["Done."])
  const tool = (name: string) => ({
    name,
    description: name,
    execute: async () => {
      runs[name] = (runs[name] ?? 0) + 1
      return { ok: true }
    }
  })
  const stream = chat({
    adapter: transformersJsText(MODEL),
    threadId: "t",
    messages: [{ role: "user", content: "Read note 1." }],
    tools: [tool("read_note"), tool("delete_note")]
  })
  const chunks: Array<Chunk> = []
  for await (const chunk of stream) chunks.push(chunk as Chunk)
  return { runs, chunks }
}

test("through chat(): a streamed call that isn't the whole call runs no tool, and the run fails; one that is runs once", async () => {
  // The name and arguments first written start the call; JSON.parse keeps the last ones. Which the model meant
  // can't be told from the bytes, so nothing runs.
  for (const [json, error] of [
    [
      '{"name": "read_note", "arguments": {"id": "1"}, "name": "delete_note"}',
      /names two tools: "read_note".*"delete_note"/
    ],
    [
      '{"name": "delete_note", "arguments": {"id": "1"}, "name": "read_note"}',
      /names two tools: "delete_note".*"read_note"/
    ],
    [
      '{"name": "read_note", "arguments": {"id": "1"}, "arguments": {"id": "2"}}',
      /two sets of arguments/
    ]
  ] as const) {
    const { runs, chunks } = await noteRuns([
      "<tool_call>",
      ...(json.match(/[\s\S]{1,6}/g) ?? []),
      "</tool_call>"
    ])
    assert.deepEqual(runs, { read_note: 0, delete_note: 0 }, json)
    assert.ok(!chunks.some((c) => c.type === "TOOL_CALL_END"), json)
    const failed = chunks.find((c) => c.type === "RUN_ERROR")
    assert.match(
      String(
        (failed?.error as { message?: string } | undefined)?.message ??
          failed?.message
      ),
      error,
      json
    )
  }
  const json = '{"name": "read_note", "arguments": {"id": "1"}}'
  const { runs } = await noteRuns([
    "<tool_call>",
    ...(json.match(/[\s\S]{1,6}/g) ?? []),
    "</tool_call>"
  ])
  assert.deepEqual(runs, { read_note: 1, delete_note: 0 })
})
