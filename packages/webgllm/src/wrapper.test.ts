/**
 * What the adapter adds to TanStack's Chat Completions adapter: loading the
 * model, webgllm's option names, reasoning levels and thinking budget, the
 * history it reads, structured output's schema, and aborts.
 */
import assert from "node:assert/strict"
import { beforeEach, test } from "node:test"
import { WebGLLM, WebGLLMError } from "webgllm"

import { webgllmText } from "./adapter.js"
import {
  chunk,
  collect,
  fake,
  lastBody,
  MODEL,
  textOptions,
  usageChunk
} from "./fake-webgllm.test.js"

;(WebGLLM as unknown as { isSupported: () => boolean }).isSupported = () => true
beforeEach(() => fake.reset())

type Event = { type: string } & Record<string, unknown>
const types = (events: Array<unknown>) =>
  (events as Array<Event>).map((e) => e.type)

test("a call loads the model, then streams thinking, text and tool calls as AG-UI events", async () => {
  fake.script = () => [
    chunk({ role: "assistant", reasoning_content: "Let me look." }),
    chunk({ content: "Checking." }),
    chunk({
      tool_calls: [
        {
          index: 0,
          id: "call_a",
          type: "function",
          function: { name: "lookup", arguments: '{"q":"a"}' }
        }
      ]
    }),
    chunk({}, "tool_calls"),
    usageChunk({ prompt: 20, completion: 7 })
  ]
  const lookup = {
    name: "lookup",
    description: "Look up",
    inputSchema: { type: "object", properties: { q: { type: "string" } } }
  }
  const events = (await collect(
    webgllmText(MODEL, { contextLength: 4096 }).chatStream(
      textOptions({ tools: [lookup] })
    )
  )) as Array<Event>
  assert.equal(fake.loads[0]?.model, MODEL)
  assert.equal(fake.loads[0]?.options.contextLength, 4096)
  const kinds = types(events)
  for (const kind of [
    "RUN_STARTED",
    "REASONING_MESSAGE_CONTENT",
    "TEXT_MESSAGE_CONTENT",
    "TOOL_CALL_START",
    "TOOL_CALL_END",
    "RUN_FINISHED"
  ]) {
    assert.ok(kinds.includes(kind), `${kind} in ${kinds.join(", ")}`)
  }
  assert.equal(
    events.find((e) => e.type === "REASONING_MESSAGE_CONTENT")?.delta,
    "Let me look."
  )
  assert.equal(
    events.find((e) => e.type === "TOOL_CALL_END")?.toolName ??
      events.find((e) => e.type === "TOOL_CALL_END")?.toolCallName,
    "lookup"
  )
  assert.equal(events.at(-1)?.finishReason, "tool_calls")
  const body = lastBody() as unknown as Record<string, unknown>
  assert.equal(body.model, MODEL)
  assert.equal(body.stream, true)
  // The tool as given: its own schema, without OpenAI's strict mode (no rewrite, no additionalProperties, no strict flag).
  assert.deepEqual((body.tools as Array<unknown>)[0], {
    type: "function",
    function: {
      name: "lookup",
      description: "Look up",
      parameters: lookup.inputSchema
    }
  })
})

test("modelOptions go to webgllm as given", async () => {
  const given = {
    max_completion_tokens: 64,
    temperature: 0.2,
    top_p: 0.9,
    top_k: 40,
    min_p: 0.05,
    repetition_penalty: 1.1,
    presence_penalty: 0.5,
    stop: ["END"],
    seed: 7,
    parallel_tool_calls: false,
    repair_tool_calls: false
  }
  await collect(
    webgllmText(MODEL).chatStream(textOptions({ modelOptions: given }))
  )
  const body = lastBody() as unknown as Record<string, unknown>
  for (const [key, value] of Object.entries(given))
    assert.deepEqual(body[key], value, key)
})

test("a 0-token budget reaches webgllm, to read a prompt ahead of time", async () => {
  fake.script = () => [
    chunk({}, "length"),
    usageChunk({ prompt: 2371, completion: 0, cached: 2346 })
  ]
  const events = (await collect(
    webgllmText(MODEL).chatStream(
      textOptions({ modelOptions: { max_completion_tokens: 0 } })
    )
  )) as Array<Event>
  assert.equal(
    (lastBody() as unknown as Record<string, unknown>).max_completion_tokens,
    0
  )
  const usage = events.find((e) => e.type === "RUN_FINISHED")?.usage as {
    promptTokens: number
    promptTokensDetails?: unknown
  }
  assert.equal(usage.promptTokens, 2371)
  assert.deepEqual(usage.promptTokensDetails, { cachedTokens: 2346 })
})

test("reasoning: off and high as webgllm's reasoning_effort, a budget as reasoning.max_tokens", async () => {
  await collect(
    webgllmText(MODEL).chatStream(
      textOptions({ reasoning: { level: "off", summary: false } })
    )
  )
  assert.equal(
    (lastBody() as unknown as Record<string, unknown>).reasoning_effort,
    "none"
  )
  await collect(
    webgllmText(MODEL).chatStream(
      textOptions({
        reasoning: { level: "high", summary: false, budgetTokens: 256 }
      })
    )
  )
  const body = lastBody() as unknown as Record<string, unknown>
  assert.equal(body.reasoning_effort, "high")
  assert.deepEqual(body.reasoning, { max_tokens: 256 })
  // Off ignores a budget; a model that doesn't think gets neither.
  await collect(
    webgllmText(MODEL).chatStream(
      textOptions({ reasoning: { level: "off", summary: false } })
    )
  )
  assert.equal(
    (lastBody() as unknown as Record<string, unknown>).reasoning,
    undefined
  )
  await collect(
    webgllmText("LiquidAI/LFM2.5-350M-GGUF").chatStream(
      textOptions({ model: "LiquidAI/LFM2.5-350M-GGUF" })
    )
  )
  assert.equal(
    (lastBody() as unknown as Record<string, unknown>).reasoning_effort,
    undefined
  )
})

test("an LFM3 assistant turn that only calls tools goes back with a space for its text, so LFM3 replies after the result", async () => {
  const call = (id: string, content: string | null) => ({
    role: "assistant",
    content,
    toolCalls: [
      {
        id,
        type: "function",
        function: { name: "getDeckNameFormat", arguments: "{}" }
      }
    ]
  })
  const messages = [
    { role: "user", content: "take the part about counterspells out" },
    call("c1", ""),
    { role: "tool", toolCallId: "c1", content: '{"deck":{}}' },
    call("c2", null),
    { role: "tool", toolCallId: "c2", content: '{"deck":{}}' },
    call("c3", "Let me check."),
    { role: "tool", toolCallId: "c3", content: '{"deck":{}}' },
    { role: "assistant", content: "Done." }
  ]
  const sent = async (model: string) => {
    fake.reset()
    await collect(
      webgllmText(model as never).chatStream(
        textOptions({ model, messages } as never)
      )
    )
    return (lastBody().messages as Array<{ role: string; content: unknown }>)
      .filter((m) => m.role === "assistant")
      .map((m) => m.content)
  }
  // LFM3's template, and its VL build's: a call with no text gets " "; text and replies stay as written.
  for (const model of [MODEL, "LiquidAI/LFM3-VL-2B-GGUF"])
    assert.deepEqual(await sent(model), [" ", " ", "Let me check.", "Done."])
  // Other templates are left as TanStack AI writes them.
  const qwen = await sent("unsloth/Qwen3.5-2B-GGUF")
  assert.notEqual(qwen[0], " ")
  assert.notEqual(qwen[1], " ")
})

test("an assistant message's thinking goes back to webgllm as reasoning_content: the chat template says which the model reads", async () => {
  await collect(
    webgllmText(MODEL).chatStream(
      textOptions({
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
            ],
            thinking: [{ content: "I should look it up." }]
          },
          { role: "tool", toolCallId: "c1", content: '{"temp":3}' },
          {
            role: "assistant",
            content: "3 degrees.",
            thinking: [{ content: "It is 3." }]
          },
          { role: "user", content: "And tomorrow?" },
          {
            role: "assistant",
            content: "",
            toolCalls: [
              {
                id: "c2",
                type: "function",
                function: { name: "get_weather", arguments: '{"city":"Oslo"}' }
              }
            ],
            thinking: [
              { content: "Tomorrow needs " },
              { content: "another lookup." }
            ]
          },
          { role: "tool", toolCallId: "c2", content: '{"temp":5}' }
        ]
      } as never)
    )
  )
  assert.deepEqual(
    (
      lastBody().messages as Array<{ role: string; reasoning_content?: string }>
    ).map((m) => [m.role, m.reasoning_content]),
    [
      ["user", undefined],
      ["assistant", "I should look it up."],
      ["tool", undefined],
      ["assistant", "It is 3."],
      ["user", undefined],
      ["assistant", "Tomorrow needs another lookup."],
      ["tool", undefined]
    ]
  )
})

test("no prompt cache when asked", async () => {
  await collect(
    webgllmText(MODEL).chatStream(
      textOptions({ promptCache: { retention: "none" } } as never)
    )
  )
  assert.equal(
    (lastBody() as unknown as { cache_prompt?: boolean }).cache_prompt,
    false
  )
})

test("structured output: the schema as given in response_format, the system prompt as given, and the answer parsed", async () => {
  const schema = {
    type: "object",
    properties: { moveId: { type: "string" }, note: { type: "string" } },
    required: ["moveId"]
  }
  fake.script = () => [
    chunk({ content: '{"moveId":"b6-a5"}' }),
    chunk({}, "stop"),
    usageChunk()
  ]
  const result = await webgllmText(MODEL).structuredOutput({
    chatOptions: textOptions({ systemPrompts: ["Play well."] }),
    outputSchema: schema
  })
  assert.deepEqual(result.data, { moveId: "b6-a5" })
  const body = lastBody() as unknown as {
    messages: Array<{ role: string; content: string }>
    response_format: { json_schema: { schema: unknown } }
  }
  assert.deepEqual(body.response_format.json_schema.schema, schema)
  assert.equal(body.messages[0]?.content, "Play well.")

  const events = (await collect(
    webgllmText(MODEL).structuredOutputStream({
      chatOptions: textOptions(),
      outputSchema: schema
    })
  )) as Array<Event>
  assert.ok(types(events).includes("RUN_FINISHED"))
})

test("a model that can't load ends the stream with RUN_ERROR and webgllm's error, before any request", async () => {
  fake.loadError = new WebGLLMError("storage-full", "No room for the model.")
  const events = (await collect(
    webgllmText(MODEL).chatStream(textOptions())
  )) as Array<Event>
  const failure = events.find((e) => e.type === "RUN_ERROR") as
    (Event & { message?: string; error?: { code?: string } }) | undefined
  assert.match(String(failure?.message), /No room for the model/)
  assert.equal(failure?.error?.code, "storage-full")
  assert.equal(fake.requests.length, 0)
  // create() still rejects with it.
  await assert.rejects(
    webgllmText(MODEL).create(),
    (error) => error instanceof WebGLLMError && error.code === "storage-full"
  )
})

test("a reply that fails partway ends with RUN_ERROR and webgllm's error as it is, with what the model had written", async () => {
  // webgllm puts the output so far in the error: a tool call's value doesn't stream until it ends.
  const message =
    'The output can\'t satisfy the JSON Schema\'s pattern, format or numeric constraints. Output so far: `<tool_call>\n<function=removeCardsByName>\n<parameter=cards>\n[{"cardName": "all", "quantity": 0`'
  fake.script = () => [
    chunk({ role: "assistant", content: "" }),
    new WebGLLMError("invalid-output", message)
  ]
  const events = (await collect(
    webgllmText(MODEL).chatStream(textOptions())
  )) as Array<Event>
  const failure = events.find((e) => e.type === "RUN_ERROR") as
    (Event & { message?: string; error?: { code?: string } }) | undefined
  assert.equal(failure?.message, message)
  assert.equal(failure?.error?.code, "invalid-output")
})

test("the caller's signal reaches webgllm, which stops the generation", async () => {
  const controller = new AbortController()
  await collect(
    webgllmText(MODEL).chatStream(
      textOptions({ request: { signal: controller.signal } })
    )
  )
  assert.equal(fake.requests[0]?.options.signal, controller.signal)
})

test("images: a model with a vision encoder reads them, sent as OpenAI image_url parts; a text model doesn't", async () => {
  const qwen = "onnx-community/Qwen3.5-2B-ONNX"
  assert.deepEqual(webgllmText(qwen).inputModalities, ["text", "image"])
  // webgllm 0.3.3: Liquid's vision models, in GGUF and ONNX, and Qwen3.5's GGUF with its projector.
  for (const vision of [
    "LiquidAI/LFM3-VL-2B-GGUF",
    "LiquidAI/LFM2.5-VL-450M-ONNX",
    "unsloth/Qwen3.5-2B-GGUF"
  ] as const) {
    assert.deepEqual(
      webgllmText(vision).inputModalities,
      ["text", "image"],
      vision
    )
  }
  assert.deepEqual(webgllmText("LiquidAI/LFM3-1.7B-GGUF").inputModalities, [
    "text"
  ])
  assert.equal(webgllmText("someone/Unlisted-ONNX").inputModalities, undefined)
  const image = {
    type: "image",
    source: { type: "data", value: "AAAA", mimeType: "image/png" }
  }
  await collect(
    webgllmText(qwen).chatStream(
      textOptions({
        model: qwen,
        messages: [
          {
            role: "user",
            content: [image, { type: "text", content: "What's this?" }]
          }
        ]
      } as never)
    )
  )
  const body = lastBody() as unknown as {
    messages: Array<{ content: unknown }>
  }
  assert.deepEqual(body.messages.at(-1)?.content, [
    {
      type: "image_url",
      image_url: { url: "data:image/png;base64,AAAA", detail: "auto" }
    },
    { type: "text", text: "What's this?" }
  ])
})

test("usage is TanStack's conversion of webgllm's: its cached count, and none for 0", async () => {
  for (const [cached, details] of [
    [352, { cachedTokens: 352 }],
    [0, undefined]
  ] as const) {
    fake.script = () => [
      chunk({ role: "assistant", content: "Hi" }),
      chunk({}, "stop"),
      usageChunk({ prompt: 371, completion: 2, cached })
    ]
    const events = (await collect(
      webgllmText(MODEL).chatStream(textOptions())
    )) as Array<Event>
    const usage = events.find((e) => e.type === "RUN_FINISHED")?.usage as {
      promptTokens: number
      promptTokensDetails?: unknown
    }
    assert.equal(usage.promptTokens, 371)
    assert.deepEqual(usage.promptTokensDetails, details)
  }
})

test("structured answers carry webgllm's cached count too, streamed or not", async () => {
  const schema = {
    type: "object",
    properties: { title: { type: "string" } },
    required: ["title"]
  }
  fake.script = () => [
    chunk({ content: '{"title":"Water"}' }),
    chunk({}, "stop"),
    usageChunk({ prompt: 2371, completion: 6, cached: 2349 })
  ]
  const result = await webgllmText(MODEL).structuredOutput({
    chatOptions: textOptions(),
    outputSchema: schema
  })
  assert.deepEqual(
    (result as { usage?: { promptTokensDetails?: unknown } }).usage
      ?.promptTokensDetails,
    { cachedTokens: 2349 }
  )
  const events = (await collect(
    webgllmText(MODEL).structuredOutputStream({
      chatOptions: textOptions(),
      outputSchema: schema
    })
  )) as Array<{ type: string; usage?: { promptTokensDetails?: unknown } }>
  assert.deepEqual(
    events.find((e) => e.type === "RUN_FINISHED")?.usage?.promptTokensDetails,
    { cachedTokens: 2349 }
  )
})
