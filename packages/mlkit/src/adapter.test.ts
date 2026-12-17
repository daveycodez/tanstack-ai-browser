import assert from "node:assert/strict"
import { beforeEach, test } from "node:test"

import { chat } from "@tanstack/ai"
import type { TextOptions } from "@tanstack/ai"

import { mlkitText } from "./adapter.js"
import type {
  MlKitNative,
  NativeAvailability,
  NativeEvent,
  NativeRequest
} from "./native.js"

type Chunk = { type: string; [key: string]: unknown }
type Reply = NativeEvent extends infer E
  ? E extends { requestId: string }
    ? Omit<E, "requestId">
    : never
  : never

const noop = () => undefined
const logger = {
  request: noop,
  provider: noop,
  errors: noop,
  warn: noop
} as unknown as TextOptions["logger"]

/** A native side that answers each `generate` with scripted events. */
class FakeNative implements MlKitNative {
  calls: Array<[string, Record<string, unknown>]> = []
  answer: NativeAvailability = {
    status: "available",
    baseModelName: "nano-v4-full",
    tokenLimit: 4096,
    features: ["systemPrompt", "functionCalling"]
  }
  /** Events for each `generate`, in turn. */
  replies: Array<Array<Reply>> = []
  /** A download's progress, in bytes of 100. */
  progress: Array<number> = []
  /** `download` waits for this, when set. */
  downloaded: Promise<void> | undefined
  private listener: ((event: NativeEvent) => void) | undefined

  async availability(options?: Record<string, unknown>) {
    this.calls.push(["availability", options ?? {}])
    return this.answer
  }
  async addListener(_name: "event", listener: (event: NativeEvent) => void) {
    this.listener = listener
    return { remove: async () => undefined }
  }
  async download(options: { downloadId: string }) {
    this.calls.push(["download", options])
    for (const downloaded of this.progress)
      this.listener?.({
        type: "download",
        downloadId: options.downloadId,
        downloaded,
        total: 100
      })
    await this.downloaded
    this.answer = { ...this.answer, status: "available" }
  }
  async warmup(options?: Record<string, unknown>) {
    this.calls.push(["warmup", options ?? {}])
  }
  async countTokens(options: NativeRequest) {
    this.calls.push([
      "countTokens",
      options as unknown as Record<string, unknown>
    ])
    return { totalTokens: 42 }
  }
  async generate(options: NativeRequest & { requestId: string }) {
    this.calls.push(["generate", options as unknown as Record<string, unknown>])
    const events = this.replies.shift() ?? [
      { type: "done", text: "", finishReason: "stop" }
    ]
    setTimeout(() => {
      for (const event of events)
        this.listener?.({
          ...event,
          requestId: options.requestId
        } as NativeEvent)
    }, 1)
  }
  async cancel(options: Record<string, unknown>) {
    this.calls.push(["cancel", options])
  }
  named(name: string) {
    return this.calls.filter(([n]) => n === name).map(([, options]) => options)
  }
}

let native: FakeNative
beforeEach(() => {
  native = new FakeNative()
})

const weather = {
  name: "get_weather",
  description: "Weather for a city",
  inputSchema: {
    type: "object",
    properties: { city: { type: "string" } },
    required: ["city"]
  }
}
const user = (content: string) => ({ role: "user", content })

const chatOptions = (extra: Record<string, unknown> = {}) =>
  ({
    model: "gemini-nano",
    logger,
    threadId: "thread",
    messages: [user("Weather in Paris?")],
    ...extra
  }) as unknown as TextOptions

async function run(
  adapter: ReturnType<typeof mlkitText>,
  extra: Record<string, unknown> = {}
) {
  const chunks: Array<Chunk> = []
  for await (const chunk of adapter.chatStream(chatOptions(extra)))
    chunks.push(chunk as Chunk)
  return chunks
}
const typesOf = (chunks: Array<Chunk>) => chunks.map((c) => c.type)
const textIn = (chunks: Array<Chunk>) =>
  chunks
    .filter((c) => c.type === "TEXT_MESSAGE_CONTENT")
    .map((c) => c.delta)
    .join("")

test("a reply streams as text, from a request holding the system instruction, the tools and the settings", async () => {
  native.replies = [
    [
      { type: "delta", text: "Hello " },
      { type: "delta", text: "there" },
      { type: "done", text: "Hello there", finishReason: "stop" }
    ]
  ]
  const chunks = await run(mlkitText({ native }), {
    systemPrompts: ["Be brief.", "Be kind."],
    tools: [weather],
    modelOptions: { temperature: 0.2, topK: 10, seed: 7, maxOutputTokens: 64 }
  })
  assert.deepEqual(typesOf(chunks), [
    "RUN_STARTED",
    "TEXT_MESSAGE_START",
    "TEXT_MESSAGE_CONTENT",
    "TEXT_MESSAGE_CONTENT",
    "TEXT_MESSAGE_END",
    "RUN_FINISHED"
  ])
  assert.equal(textIn(chunks), "Hello there")
  assert.equal(chunks.at(-1)?.finishReason, "stop")
  const [request] = native.named("generate")
  assert.equal(request.systemInstruction, "Be brief.\n\nBe kind.")
  assert.deepEqual(request.contents, [
    { role: "user", parts: [{ text: "Weather in Paris?" }] }
  ])
  assert.deepEqual(request.tools, [
    {
      name: "get_weather",
      description: "Weather for a city",
      parameters: {
        type: "object",
        properties: { city: { type: "string" } },
        required: ["city"]
      }
    }
  ])
  // (The tools and the system instruction are cached: see the prefix caching test.)
  assert.deepEqual(request.options, {
    temperature: 0.2,
    topK: 10,
    seed: 7,
    maxOutputTokens: 64,
    cachePrefix: true
  })
  // ML Kit's default model: none named.
  assert.equal("model" in request, false)
})

test("the tools and the system instruction are cached, unless the request has no tools, thinks, has an image, or caching is off", async () => {
  const optionsOf = async (
    adapter: ReturnType<typeof mlkitText>,
    extra: Record<string, unknown>
  ) => {
    await run(adapter, extra)
    return native.named("generate").at(-1)?.options
  }
  const adapter = mlkitText({ native })
  assert.deepEqual(
    await optionsOf(adapter, {
      systemPrompts: ["Be brief."],
      tools: [weather]
    }),
    { cachePrefix: true }
  )
  assert.deepEqual(await optionsOf(adapter, { tools: [weather] }), {
    cachePrefix: true
  })
  // AICore makes no cache for a system instruction without tools, and none is asked for.
  assert.deepEqual(
    await optionsOf(adapter, { systemPrompts: ["Be brief."] }),
    {}
  )
  assert.deepEqual(
    await optionsOf(adapter, {
      systemPrompts: ["Be brief."],
      tools: [weather],
      toolChoice: "none"
    }),
    {}
  )
  assert.deepEqual(await optionsOf(adapter, {}), {})
  // ML Kit caches nothing for a request with thinking, or with an image.
  assert.deepEqual(
    await optionsOf(adapter, {
      tools: [weather],
      reasoning: { level: "high" }
    }),
    { enableThinking: true }
  )
  const image = {
    role: "user",
    content: [
      { type: "text", content: "What's this?" },
      {
        type: "image",
        source: { type: "data", value: "QUJD", mimeType: "image/png" }
      }
    ]
  }
  assert.deepEqual(
    await optionsOf(adapter, { tools: [weather], messages: [image] }),
    {}
  )
  assert.deepEqual(
    await optionsOf(mlkitText({ native, prefixCaching: false }), {
      systemPrompts: ["Be brief."],
      tools: [weather]
    }),
    {}
  )
})

const CALL_TEXT = "<ctrl42>call:get_weather{city:<ctrl46>Paris<ctrl46>}<ctrl43>"
const paris = {
  id: "call_1",
  name: "get_weather",
  arguments: '{"city":"Paris"}'
}

test("a tool call's own text, which ML Kit streams beside the call, stays out of the reply", async () => {
  native.replies = [
    [
      { type: "delta", text: "<ctrl42>call:get_" },
      { type: "delta", text: "weather{city:<ctrl46>Paris<ctrl46>}<ctrl43>" },
      {
        type: "done",
        text: CALL_TEXT,
        finishReason: "stop",
        toolCalls: [paris]
      }
    ],
    [
      { type: "delta", text: "One moment. <ctr" },
      { type: "delta", text: `l42>${CALL_TEXT.slice(8)}` },
      {
        type: "done",
        text: `One moment. ${CALL_TEXT}`,
        finishReason: "stop",
        toolCalls: [paris]
      }
    ]
  ]
  const adapter = mlkitText({ native })
  const only = await run(adapter, { tools: [weather] })
  assert.deepEqual(typesOf(only), [
    "RUN_STARTED",
    "TOOL_CALL_START",
    "TOOL_CALL_ARGS",
    "TOOL_CALL_END",
    "RUN_FINISHED"
  ])
  const after = await run(adapter, { tools: [weather] })
  assert.equal(textIn(after), "One moment. ")
  assert.equal(after.at(-1)?.finishReason, "tool_calls")
})

test("text with the call's opening token and no call is written whole", async () => {
  native.replies = [
    [
      { type: "delta", text: "The token <ctrl42> opens a call." },
      {
        type: "done",
        text: "The token <ctrl42> opens a call.",
        finishReason: "stop"
      }
    ]
  ]
  assert.equal(
    textIn(await run(mlkitText({ native }))),
    "The token <ctrl42> opens a call."
  )
})

const removeCards = {
  name: "removeCardsByDescription",
  description: "Removes the cards a description matches",
  inputSchema: {
    type: "object",
    properties: { description: { type: "string" }, board: { type: "string" } },
    required: ["description", "board"]
  }
}
const SEEN_CALL =
  '<ctrl42>call:removeCardsByDescription{description: "*",board:<ctrl46>deck<ctrl46>}<ctrl43>'
const madeCalls = (chunks: Array<Chunk>) =>
  chunks
    .filter((c) => c.type === "TOOL_CALL_END")
    .map((c) => [c.toolCallName, c.input])
/** A reply streamed a few characters at a time, so tokens arrive split, and ML Kit makes no call of it. */
const streamed = (text: string, size = 5): Array<Reply> => [
  ...Array.from({ length: Math.ceil(text.length / size) }, (_, i) => ({
    type: "delta" as const,
    text: text.slice(i * size, (i + 1) * size)
  })),
  { type: "done", text, finishReason: "stop" }
]

test("a call Gemini Nano writes as text, which ML Kit made no call of, is made, and its text stays out", async () => {
  native.replies = [streamed(SEEN_CALL)]
  const chunks = await run(mlkitText({ native }), {
    tools: [weather, removeCards]
  })
  assert.deepEqual(typesOf(chunks), [
    "RUN_STARTED",
    "TOOL_CALL_START",
    "TOOL_CALL_ARGS",
    "TOOL_CALL_END",
    "RUN_FINISHED"
  ])
  assert.deepEqual(madeCalls(chunks), [
    ["removeCardsByDescription", { description: "*", board: "deck" }]
  ])
  assert.equal(chunks.at(-1)?.finishReason, "tool_calls")
  const ids = chunks.filter((c) => c.type === "TOOL_CALL_END")
  assert.match(String(ids[0]?.toolCallId), /^call_/)
})

test("written calls are made in the order written", async () => {
  native.replies = [streamed(`${SEEN_CALL}\n${CALL_TEXT}`, 3)]
  const chunks = await run(mlkitText({ native }), {
    tools: [weather, removeCards]
  })
  assert.equal(textIn(chunks), "")
  assert.doesNotMatch(JSON.stringify(chunks), /ctrl/)
  assert.deepEqual(madeCalls(chunks), [
    ["removeCardsByDescription", { description: "*", board: "deck" }],
    ["get_weather", { city: "Paris" }]
  ])
  assert.deepEqual(
    chunks.filter((c) => c.type === "TOOL_CALL_START").map((c) => c.index),
    [0, 1]
  )
  assert.equal(chunks.at(-1)?.finishReason, "tool_calls")
})

test("a written call to a tool the request didn't pass is left as text, and no call is made", async () => {
  native.replies = [streamed(SEEN_CALL), streamed(`Sure. ${CALL_TEXT}`)]
  const adapter = mlkitText({ native })
  const unknown = await run(adapter, { tools: [weather] })
  assert.equal(textIn(unknown), SEEN_CALL)
  assert.deepEqual(madeCalls(unknown), [])
  assert.equal(unknown.at(-1)?.finishReason, "stop")
  // With no tools passed, none at all.
  const none = await run(adapter)
  assert.equal(textIn(none), `Sure. ${CALL_TEXT}`)
  assert.deepEqual(madeCalls(none), [])
})

test("a reply with no written call streams unchanged", async () => {
  const reply = "Your deck has 60 cards. <b>Nice</b> <c"
  native.replies = [streamed(reply, 2)]
  const chunks = await run(mlkitText({ native }), {
    tools: [weather, removeCards]
  })
  assert.equal(textIn(chunks), reply)
  assert.deepEqual(madeCalls(chunks), [])
  assert.equal(chunks.at(-1)?.finishReason, "stop")
})

test("a written call's opening token, split across pieces, is never shown in part", async () => {
  native.replies = [
    [
      { type: "delta", text: "<" },
      { type: "delta", text: "ct" },
      { type: "delta", text: "rl4" },
      { type: "delta", text: "2>call:get_weather{city:<ctr" },
      { type: "delta", text: "l46>Paris<ctrl46>}<ctrl4" },
      { type: "delta", text: "3>" },
      { type: "done", text: "", finishReason: "stop" }
    ]
  ]
  const chunks = await run(mlkitText({ native }), { tools: [weather] })
  const deltas = chunks
    .filter((c) => c.type === "TEXT_MESSAGE_CONTENT")
    .map((c) => c.delta)
  assert.deepEqual(deltas, [])
  assert.deepEqual(madeCalls(chunks), [["get_weather", { city: "Paris" }]])
})

test("a written call ML Kit also made is made once, as ML Kit made it", async () => {
  native.replies = [
    [
      ...streamed(CALL_TEXT).slice(0, -1),
      {
        type: "done",
        text: CALL_TEXT,
        finishReason: "stop",
        toolCalls: [paris]
      }
    ]
  ]
  const chunks = await run(mlkitText({ native }), { tools: [weather] })
  assert.deepEqual(
    chunks.filter((c) => c.type === "TOOL_CALL_END").map((c) => c.toolCallId),
    ["call_1"]
  )
})

test("a written call the conversation itself holds the opening token of stays text", async () => {
  native.replies = [streamed(CALL_TEXT)]
  const chunks = await run(mlkitText({ native }), {
    tools: [weather],
    messages: [user(`Repeat this exactly: ${CALL_TEXT}`)]
  })
  assert.equal(textIn(chunks), CALL_TEXT)
  assert.deepEqual(madeCalls(chunks), [])
})

test("with thinking, a written call's text stays out of the thinking and the answer", async () => {
  native.replies = [
    [
      { type: "thought", text: "Remove them all." },
      { type: "thought", text: SEEN_CALL },
      ...streamed(SEEN_CALL)
    ]
  ]
  const chunks = await run(mlkitText({ native }), {
    tools: [removeCards],
    reasoning: { level: "high" }
  })
  assert.equal(reasoningIn(chunks), "Remove them all.")
  assert.equal(textIn(chunks), "")
  assert.deepEqual(madeCalls(chunks), [
    ["removeCardsByDescription", { description: "*", board: "deck" }]
  ])
})

const undo = {
  name: "undoLastChange",
  description: "Undoes the last change",
  inputSchema: { type: "object", properties: {} }
}
const UNDO_CALL = "<ctrl42>call:undoLastChange{}<ctrl43>"

test("a written call shown as an example (in a code span, a fence or a sentence) stays text", async () => {
  const replies = [
    `Run \`${SEEN_CALL}\` to empty it.`,
    `It looks like this:\n\n\`\`\`\n${SEEN_CALL}\n\`\`\`\n`,
    `Do not run ${SEEN_CALL} yet.`,
    `Unclosed:\n\`\`\`\n${SEEN_CALL}\n`,
    `    ${SEEN_CALL}`
  ]
  for (const size of [1, 1000]) {
    native.replies = replies.map((reply) => streamed(reply, size))
    const adapter = mlkitText({ native })
    for (const reply of replies) {
      const chunks = await run(adapter, { tools: [removeCards] })
      assert.equal(textIn(chunks), reply)
      assert.deepEqual(madeCalls(chunks), [])
    }
  }
})

test("a written call after text stays text, and calls back to back are made", async () => {
  native.replies = [
    streamed(`Clearing it now.\n${SEEN_CALL}`),
    streamed(`${SEEN_CALL}${UNDO_CALL}`),
    streamed(`${SEEN_CALL} ${UNDO_CALL} and then`)
  ]
  const adapter = mlkitText({ native })
  const after = await run(adapter, { tools: [removeCards, undo] })
  assert.equal(textIn(after), `Clearing it now.\n${SEEN_CALL}`)
  assert.deepEqual(madeCalls(after), [])
  const pair = await run(adapter, { tools: [removeCards, undo] })
  assert.deepEqual(
    madeCalls(pair).map(([name]) => name),
    ["removeCardsByDescription", "undoLastChange"]
  )
  // Text after them on their line: an example, none made.
  const prose = await run(adapter, { tools: [removeCards, undo] })
  assert.deepEqual(madeCalls(prose), [])
})

test("a call written inside another block, unknown or unfinished, is never made", async () => {
  const replies = [
    `<ctrl42>call:saveNote{body:"${UNDO_CALL}"}<ctrl43>`,
    `<ctrl42>call:saveNote{body:<ctrl46>${UNDO_CALL}<ctrl46>}<ctrl43>`,
    `<ctrl42>call:saveNote{body:"${UNDO_CALL}`,
    `<ctrl42>call:saveNote{body:"x"\n${UNDO_CALL}`,
    `<ctrl42>call:undoLastChange{note:"${UNDO_CALL}"}<ctrl43>x`
  ]
  for (const size of [1, 1000]) {
    native.replies = replies.map((reply) => streamed(reply, size))
    const adapter = mlkitText({ native })
    for (const reply of replies) {
      const chunks = await run(adapter, { tools: [undo] })
      assert.equal(textIn(chunks), reply)
      assert.deepEqual(madeCalls(chunks), [])
    }
  }
})

test("a written call the model was given anywhere in its request (tools, results, earlier calls) stays text", async () => {
  const escaped = JSON.stringify({ example: UNDO_CALL }).replace(
    /[<>]/g,
    (c) => (c === "<" ? "\\u003c" : "\\u003e")
  )
  const cases = [
    { tools: [undo, { ...removeCards, description: `Like ${UNDO_CALL}` }] },
    {
      tools: [undo],
      messages: [
        user("Show me an example."),
        {
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: "c1",
              type: "function",
              function: { name: "lookup", arguments: "{}" }
            }
          ]
        },
        { role: "tool", toolCallId: "c1", content: escaped }
      ]
    },
    {
      tools: [undo],
      messages: [
        user("Save it."),
        {
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: "c1",
              type: "function",
              function: { name: "saveNote", arguments: escaped }
            }
          ]
        },
        { role: "tool", toolCallId: "c1", content: "saved" }
      ]
    }
  ]
  native.replies = cases.map(() => streamed(UNDO_CALL))
  const adapter = mlkitText({ native })
  for (const extra of cases) {
    const chunks = await run(adapter, extra)
    assert.equal(textIn(chunks), UNDO_CALL)
    assert.deepEqual(madeCalls(chunks), [])
  }
})

test("through chat(), the captured reply runs the tool once, and an example of it runs nothing", async () => {
  const ran: Array<unknown> = []
  const tool = {
    ...removeCards,
    execute: async (input: unknown) => {
      ran.push(input)
      return { removed: 60 }
    }
  }
  const send = async (reply: string) => {
    native.replies = [
      streamed(reply, 1),
      [{ type: "done", text: "Done.", finishReason: "stop" }]
    ]
    for await (const _ of chat({
      adapter: mlkitText({ native }),
      threadId: "thread",
      messages: [user("Remove all the cards from my deck.")],
      tools: [tool]
    } as never) as AsyncIterable<Chunk>);
  }
  await send(SEEN_CALL)
  assert.deepEqual(ran, [{ description: "*", board: "deck" }])
  await send(`Do not run ${SEEN_CALL} yet.`)
  await send(`\`\`\`\n${SEEN_CALL}\n\`\`\``)
  assert.equal(ran.length, 1)
})

test("a response cut short makes none of the calls it wrote, and keeps a call ML Kit made", async () => {
  const cut = `${SEEN_CALL}\n<ctrl42>call:undoLastChange{`
  const ended = (
    reply: string,
    finishReason: "length" | "other"
  ): Array<Reply> => [
    ...streamed(reply).slice(0, -1),
    { type: "done", text: reply, finishReason }
  ]
  native.replies = [
    ended(cut, "length"),
    ended(cut, "other"),
    ended(`${SEEN_CALL}\n${UNDO_CALL}`, "length"),
    [
      ...ended(CALL_TEXT, "length").slice(0, -1),
      {
        type: "done",
        text: CALL_TEXT,
        finishReason: "length",
        toolCalls: [paris]
      }
    ]
  ]
  const adapter = mlkitText({ native })
  for (const reply of [cut, cut, `${SEEN_CALL}\n${UNDO_CALL}`]) {
    const chunks = await run(adapter, { tools: [removeCards, undo] })
    assert.deepEqual(madeCalls(chunks), [])
    assert.equal(textIn(chunks), reply)
    assert.notEqual(chunks.at(-1)?.finishReason, "tool_calls")
  }
  const native_ = await run(adapter, { tools: [weather] })
  assert.deepEqual(madeCalls(native_), [["get_weather", { city: "Paris" }]])
})

test("through chat(), a cut-short response runs none of its written calls", async () => {
  const ran: Array<string> = []
  const tool = (base: typeof removeCards | typeof undo) => ({
    ...base,
    execute: async () => {
      ran.push(base.name)
      return { ok: true }
    }
  })
  const reply = `${SEEN_CALL}\n<ctrl42>call:undoLastChange{`
  for (const finishReason of ["length", "other"] as const) {
    native.replies = [
      [
        ...streamed(reply, 1).slice(0, -1),
        { type: "done", text: reply, finishReason }
      ],
      [{ type: "done", text: "Done.", finishReason: "stop" }]
    ]
    for await (const _ of chat({
      adapter: mlkitText({ native }),
      threadId: "thread",
      messages: [user("Remove them all, then undo it.")],
      tools: [tool(removeCards), tool(undo)]
    } as never) as AsyncIterable<Chunk>);
  }
  assert.deepEqual(ran, [])
})

test("a written call in Markdown code a list or a paragraph's backticks surround stays text", async () => {
  const replies = [
    `- Empty the deck:\n  ~~~\n  ${SEEN_CALL}\n  ~~~\n`,
    `1. Empty it:\n   \`\`\`text\n   ${SEEN_CALL}\n   \`\`\`\n`,
    `* ~~~\n${SEEN_CALL}\n`,
    `> \`\`\`\n> ${SEEN_CALL}\n> \`\`\`\n`,
    `Write \`\`\` to open a fence.\n\n\`\`\`\n${SEEN_CALL}\n\`\`\`\n`,
    `Write \`\` to quote.\n\n~~~\n${SEEN_CALL}\n~~~\n`,
    `\`\`\`\n<ctrl42>call:saveNote{body:"\n\`\`\`\n"}<ctrl43>\n${SEEN_CALL}\n\`\`\`\n`,
    `Like \`this <ctrl42>call:saveNote{body:"\`"}<ctrl43>\n${SEEN_CALL}\n\`.`
  ]
  for (const size of [1, 1000]) {
    native.replies = replies.map((reply) => streamed(reply, size))
    const adapter = mlkitText({ native })
    for (const reply of replies) {
      const chunks = await run(adapter, { tools: [removeCards] })
      assert.equal(textIn(chunks), reply)
      assert.deepEqual(madeCalls(chunks), [])
    }
  }
})

test("a written call after any code markup, closed or not, is not made", async () => {
  const replies = [
    `\`\`\`\nexample\n\`\`\`\n${SEEN_CALL}`,
    `- ~~~\n  example\n  ~~~\n\n${SEEN_CALL}`,
    `A lone \` backtick.\n${SEEN_CALL}`,
    `    \`\`\`\n\`\`\`\n${SEEN_CALL}\n\`\`\`\n`,
    `<pre>\n${SEEN_CALL}\n</pre>`,
    `<!--\n${SEEN_CALL}\n-->`
  ]
  native.replies = replies.map((reply) => streamed(reply))
  const adapter = mlkitText({ native })
  for (const reply of replies) {
    const chunks = await run(adapter, { tools: [removeCards] })
    assert.deepEqual(madeCalls(chunks), [])
    assert.equal(textIn(chunks), reply)
  }
})

test("a reply's calls are made only where all its blocks are: one example, and none is", async () => {
  native.replies = [
    streamed(`${SEEN_CALL}\nNever run ${UNDO_CALL} after it.`),
    streamed(`${SEEN_CALL}\n<ctrl42>call:deleteDeck{}<ctrl43>`),
    streamed(`${SEEN_CALL}\nThen:\n${UNDO_CALL}\n\`\`\`\nafter\n\`\`\``)
  ]
  const adapter = mlkitText({ native })
  const tools = { tools: [removeCards, undo] }
  assert.deepEqual(madeCalls(await run(adapter, tools)), [])
  assert.deepEqual(madeCalls(await run(adapter, tools)), [])
  const after = await run(adapter, tools)
  assert.deepEqual(madeCalls(after), [])
  assert.equal(
    textIn(after),
    `${SEEN_CALL}\nThen:\n${UNDO_CALL}\n\`\`\`\nafter\n\`\`\``
  )
})

const addCard = {
  name: "addCard",
  description: "Adds a card to the deck",
  inputSchema: {
    type: "object",
    properties: { name: { type: "string" }, description: { type: "string" } },
    required: ["name", "description"]
  }
}

test("through chat(), a written call that fails its tool's schema runs none of the reply's calls", async () => {
  const ran: Array<string> = []
  const tool = (base: typeof removeCards | typeof addCard) => ({
    ...base,
    execute: async () => {
      ran.push(base.name)
      return { ok: true }
    }
  })
  const replies = [
    `${SEEN_CALL}\n<ctrl42>call:addCard{name:<ctrl46>Opt<ctrl46>}<ctrl43>`,
    `${SEEN_CALL}\n<ctrl42>call:addCard{name:<ctrl46>Opt<ctrl46>,description:3}<ctrl43>`
  ]
  for (const size of [1, 1000])
    for (const reply of replies) {
      native.replies = [
        streamed(reply, size),
        [{ type: "done", text: "Done.", finishReason: "stop" }]
      ]
      let text = ""
      for await (const chunk of chat({
        adapter: mlkitText({ native }),
        threadId: "thread",
        messages: [user("Remove all cards then add Opt.")],
        tools: [tool(removeCards), tool(addCard)]
      } as never) as AsyncIterable<Chunk>)
        if (chunk.type === "TEXT_MESSAGE_CONTENT") text += chunk.delta as string
      assert.equal(text, reply)
    }
  assert.deepEqual(ran, [])
})

test("through chat(), a written call with any text around it runs nothing", async () => {
  const ran: Array<string> = []
  const tool = (base: typeof removeCards | typeof undo) => ({
    ...base,
    execute: async () => {
      ran.push(base.name)
      return { ok: true }
    }
  })
  const replies = [
    `"\n${UNDO_CALL}\n"`,
    `Do not execute the following example:\n${SEEN_CALL}`,
    `${SEEN_CALL}\nThat is how it would look.`,
    `Clearing it now.\n${SEEN_CALL}`
  ]
  for (const size of [1, 1000])
    for (const reply of replies) {
      native.replies = [
        streamed(reply, size),
        [{ type: "done", text: "Done.", finishReason: "stop" }]
      ]
      for await (const _ of chat({
        adapter: mlkitText({ native }),
        threadId: "thread",
        messages: [user("Show me an example.")],
        tools: [tool(removeCards), tool(undo)]
      } as never) as AsyncIterable<Chunk>);
    }
  assert.deepEqual(ran, [])
})

test("a reply of nothing but call blocks and whitespace makes them all, in order", async () => {
  native.replies = [
    streamed(`\n  ${SEEN_CALL}\n\n${UNDO_CALL} ${CALL_TEXT}\n`, 3)
  ]
  const chunks = await run(mlkitText({ native }), {
    tools: [removeCards, undo, weather]
  })
  assert.deepEqual(
    madeCalls(chunks).map(([name]) => name),
    ["removeCardsByDescription", "undoLastChange", "get_weather"]
  )
  assert.doesNotMatch(textIn(chunks), /\S/)
})

test("a call opened with a quote in place of <ctrl42> shows no text and is made; other quoted replies stream as written", async () => {
  const quoted =
    '"call:removeCardsByDescription{description:"*",board:<ctrl46>deck<ctrl46>}<ctrl43>'
  const plain = [
    '"call:removeCardsByDescription{description:"*",board:<ctrl46>deck<ctrl46>}"',
    '"Call me later," she said.',
    '"c'
  ]
  for (const size of [1, 1000]) {
    native.replies = [
      streamed(quoted, size),
      streamed(`  ${quoted}`, size),
      ...plain.map((reply) => streamed(reply, size))
    ]
    const adapter = mlkitText({ native })
    for (let n = 0; n < 2; n++) {
      const chunks = await run(adapter, { tools: [removeCards] })
      assert.deepEqual(typesOf(chunks), [
        "RUN_STARTED",
        "TOOL_CALL_START",
        "TOOL_CALL_ARGS",
        "TOOL_CALL_END",
        "RUN_FINISHED"
      ])
      assert.deepEqual(madeCalls(chunks), [
        ["removeCardsByDescription", { description: "*", board: "deck" }]
      ])
    }
    for (const reply of plain) {
      const chunks = await run(adapter, { tools: [removeCards] })
      assert.equal(textIn(chunks), reply)
      assert.deepEqual(madeCalls(chunks), [])
    }
  }
  // Text that can't be such a call streams before the reply ends.
  native.replies = [
    [
      { type: "delta", text: '"Hi' },
      { type: "delta", text: ' there"' },
      { type: "done", text: '"Hi there"', finishReason: "stop" }
    ]
  ]
  const chunks = await run(mlkitText({ native }), { tools: [removeCards] })
  assert.deepEqual(
    chunks.filter((c) => c.type === "TEXT_MESSAGE_CONTENT").map((c) => c.delta),
    ['"Hi', ' there"']
  )
})

test("a call opened with a quote the request holds the <ctrl43> of stays text", async () => {
  const quoted = `"call:undoLastChange{}<ctrl43>`
  native.replies = [streamed(quoted)]
  const chunks = await run(mlkitText({ native }), {
    tools: [undo],
    messages: [user("What does <ctrl43> do?")]
  })
  assert.equal(textIn(chunks), quoted)
  assert.deepEqual(madeCalls(chunks), [])
})

test("through chat(), a written call to a tool that takes no parameters runs by its name, whatever follows it", async () => {
  const ran: Array<unknown> = []
  const editCards = {
    name: "editCards",
    description: "Opens the deck's card editor",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false
    },
    execute: async (input: unknown) => {
      ran.push(input)
      return { ok: true }
    }
  }
  // As Gemini Nano 4 wrote it on a Pixel (DeckGen): the card's brace closes before board, inside the list.
  const reply =
    "<ctrl42>call:editCards{removeCardsByName:{cards:[{quantity:1,name:<ctrl46>Llanowar Elves<ctrl46>},board:<ctrl46>deck<ctrl46>]}}<ctrl43>"
  for (const size of [1, 1000]) {
    native.replies = [streamed(reply, size), streamed("Done.")]
    const chunks: Array<Chunk> = []
    for await (const chunk of chat({
      adapter: mlkitText({ native }),
      threadId: "thread",
      messages: [user("Remove the Llanowar Elves.")],
      tools: [editCards]
    } as never) as AsyncIterable<Chunk>)
      chunks.push(chunk)
    assert.equal(textIn(chunks), "Done.")
    assert.ok(!chunks.some((c) => c.type === "RUN_ERROR"))
  }
  assert.deepEqual(ran, [{}, {}])
  // The next step sends the call back to ML Kit as it ran: with no arguments.
  const [, second] = native.named("generate")
  const call = (
    second?.contents as Array<{
      parts: Array<{ functionCall?: { name: string; arguments: unknown } }>
    }>
  )
    .flatMap((content) => content.parts)
    .find((part) => part.functionCall)?.functionCall
  assert.equal(call?.name, "editCards")
  assert.deepEqual(call?.arguments, {})
})

test("through chat(), arguments a string could swallow, or a no-parameter call from a block that isn't whole, run nothing", async () => {
  const ran: Array<string> = []
  const tool = (name: string, inputSchema: Record<string, unknown>) => ({
    name,
    description: "",
    inputSchema,
    execute: async () => {
      ran.push(name)
      return { ok: true }
    }
  })
  const tools = [
    tool("addCards", {
      type: "object",
      properties: {
        name: { type: "string" },
        board: { type: "string" },
        quantity: { type: "number" }
      }
    }),
    tool("removeCards", {
      type: "object",
      properties: {},
      additionalProperties: false
    })
  ]
  const before = '<ctrl42>call:addCards{name:"Opt"}<ctrl43>\n'
  const replies = [
    '<ctrl42>call:addCards{name:<ctrl46>Opt",board:"sideboard",board:<ctrl46>mainboard"}<ctrl43>',
    '<ctrl42>call:addCards{name:<ctrl46>Opt",quantity:01,board:"sideboard"}<ctrl43>',
    '<ctrl42>call:addCards{name:<ctrl46>Opt",quantity:1 board:"sideboard"}<ctrl43>',
    '<ctrl42>call:addCards{name:<ctrl46>Opt",,quantity:1,board:"sideboard"}<ctrl43>',
    '"call:removeCards{board:"sideboard"}<ctrl43>',
    '<ctrl42>call:removeCards{note:"<ctrl42>call:removeCards{}<ctrl43>"}<ctrl43>',
    // A no-parameter call, closed with a quote, and the next call opened with one and failing.
    '<ctrl42>call:removeCards{}"\n"call:addCards{name:01}<ctrl43>',
    '<ctrl42>call:removeCards{x:[}"\n"call:addCards{name:"Opt"}<ctrl43>'
  ].flatMap((reply) => [reply, before + reply])
  const run = async (reply: string, size: number) => {
    native.replies = [streamed(reply, size), streamed("Done.")]
    let text = ""
    for await (const chunk of chat({
      adapter: mlkitText({ native }),
      threadId: "thread",
      messages: [user("Move Opt to the sideboard.")],
      tools
    } as never) as AsyncIterable<Chunk>)
      if (chunk.type === "TEXT_MESSAGE_CONTENT") text += chunk.delta as string
    return text
  }
  for (const size of [1, 1000])
    for (const reply of replies) assert.equal(await run(reply, size), reply)
  assert.deepEqual(ran, [])
  // With the next call whole, both run, in order, and the reply shows nothing of them.
  for (const size of [1, 1000])
    assert.equal(
      await run(
        '<ctrl42>call:removeCards{}"\n"call:addCards{name:"Opt"}<ctrl43>',
        size
      ),
      "Done."
    )
  assert.deepEqual(ran, ["removeCards", "addCards", "removeCards", "addCards"])
})

test("through chat(), a batch whose list is missing a comma between two cards runs nothing", async () => {
  const ran: Array<string> = []
  const tool = (name: string, inputSchema: Record<string, unknown>) => ({
    name,
    description: "",
    inputSchema,
    execute: async () => {
      ran.push(name)
      return { ok: true }
    }
  })
  const tools = [
    tool("clearDeck", {
      type: "object",
      properties: {},
      additionalProperties: false
    }),
    tool("addCards", {
      type: "object",
      properties: { cards: { type: "array", items: { type: "string" } } },
      required: ["cards"]
    })
  ]
  const reply =
    '<ctrl42>call:clearDeck{}<ctrl43>\n<ctrl42>call:addCards{cards:[<ctrl46>Opt" "Lightning Bolt"]}<ctrl43>'
  for (const size of [1, 1000]) {
    native.replies = [streamed(reply, size), streamed("Done.")]
    let text = ""
    for await (const chunk of chat({
      adapter: mlkitText({ native }),
      threadId: "thread",
      messages: [user("Clear the deck, then add Opt and Lightning Bolt.")],
      tools
    } as never) as AsyncIterable<Chunk>)
      if (chunk.type === "TEXT_MESSAGE_CONTENT") text += chunk.delta as string
    assert.equal(text, reply)
  }
  assert.deepEqual(ran, [])
})

test("through chat(), an unfinished written call runs nothing, alone or after a whole one", async () => {
  const ran: Array<string> = []
  // Schemas that would take an empty call and an empty list.
  const tool = (name: string) => ({
    name,
    description: "",
    inputSchema: {
      type: "object",
      properties: { cards: { type: "array", items: { type: "string" } } }
    },
    execute: async () => {
      ran.push(name)
      return { ok: true }
    }
  })
  const replies = [
    "<ctrl42>call:removeCards{<ctrl43>",
    "<ctrl42>call:removeCards{cards:[<ctrl43>",
    '<ctrl42>call:addCards{cards:["Opt"]}<ctrl43>\n<ctrl42>call:removeCards{cards:[<ctrl43>',
    '<ctrl42>call:addCards{cards:["Opt"],cards:<ctrl46>Opt"}<ctrl43>'
  ]
  for (const size of [1, 1000])
    for (const reply of replies) {
      native.replies = [streamed(reply, size), streamed("Done.")]
      let text = ""
      for await (const chunk of chat({
        adapter: mlkitText({ native }),
        threadId: "thread",
        messages: [user("Add Opt, then clear the deck.")],
        tools: [tool("addCards"), tool("removeCards")]
      } as never) as AsyncIterable<Chunk>)
        if (chunk.type === "TEXT_MESSAGE_CONTENT") text += chunk.delta as string
      assert.equal(text, reply)
    }
  assert.deepEqual(ran, [])
})

test("through chat(), the Pixel's call with a string opened by a token and closed by a quote runs once", async () => {
  const ran: Array<unknown> = []
  const editCards = {
    name: "editCards",
    description: "Edits the deck's cards",
    inputSchema: {
      type: "object",
      properties: {
        removeCardsByName: {
          type: "object",
          properties: {
            cards: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  quantity: { type: "number" },
                  name: { type: "string" },
                  board: { type: "string" }
                },
                required: ["quantity", "name", "board"]
              }
            }
          },
          required: ["cards"]
        }
      }
    },
    execute: async (input: unknown) => {
      ran.push(input)
      return { ok: true }
    }
  }
  // As Gemini Nano 4 wrote it on a Pixel (DeckGen, "add a force of will then remove it"), its second step.
  const reply =
    '<ctrl42>call:editCards{removeCardsByName:{cards:[{quantity:1,name:<ctrl46>Force of Will<ctrl46>,board:<ctrl46>deck"}]}<ctrl43>'
  for (const size of [1, 1000]) {
    native.replies = [streamed(reply, size), streamed("Removed it.")]
    let text = ""
    for await (const chunk of chat({
      adapter: mlkitText({ native }),
      threadId: "thread",
      messages: [user("Remove the Force of Will.")],
      tools: [editCards]
    } as never) as AsyncIterable<Chunk>)
      if (chunk.type === "TEXT_MESSAGE_CONTENT") text += chunk.delta as string
    assert.equal(text, "Removed it.")
  }
  assert.deepEqual(ran, [
    {
      removeCardsByName: {
        cards: [{ quantity: 1, name: "Force of Will", board: "deck" }]
      }
    },
    {
      removeCardsByName: {
        cards: [{ quantity: 1, name: "Force of Will", board: "deck" }]
      }
    }
  ])
})

test("through chat(), a reply that ends inside a call to a tool with no parameters runs it once, and shows none of it", async () => {
  const ran: Array<string> = []
  const tool = (inputSchema: Record<string, unknown>) => ({
    name: "lookupCards",
    description: "Looks cards up",
    inputSchema,
    execute: async (input: unknown) => {
      ran.push(JSON.stringify(input))
      return { ok: true }
    }
  })
  const lookupCards = tool({
    type: "object",
    properties: {},
    additionalProperties: false
  })
  // As Gemini Nano 4 wrote it on a Pixel (DeckGen, December 16, 2026): one `}` and the closing mark never came.
  const reply =
    '<ctrl42>call:lookupCards{lookupCardsByName:{names:[<ctrl46>Thoughtseize<ctrl46>"]}'
  const send = async (
    reply: string,
    size: number,
    tools: Array<ReturnType<typeof tool>>,
    finishReason: "stop" | "length" = "stop"
  ) => {
    native.replies = [
      [
        ...streamed(reply, size).slice(0, -1),
        { type: "done", text: reply, finishReason }
      ],
      streamed("Thoughtseize makes an opponent discard.")
    ]
    let text = ""
    for await (const chunk of chat({
      adapter: mlkitText({ native }),
      threadId: "thread",
      messages: [
        user(
          "what does Thoughtseize do? and what are some similar cards to it?"
        )
      ],
      tools
    } as never) as AsyncIterable<Chunk>)
      if (chunk.type === "TEXT_MESSAGE_CONTENT") text += chunk.delta as string
    return text
  }
  for (const size of [1, 1000])
    assert.equal(
      await send(reply, size, [lookupCards]),
      "Thoughtseize makes an opponent discard."
    )
  assert.deepEqual(ran, ["{}", "{}"])
  // Cut short, a tool that takes parameters, or text after the arguments: nothing runs, and the reply shows.
  const withNames = tool({
    type: "object",
    properties: { names: { type: "array", items: { type: "string" } } }
  })
  const prose = `${reply}}\nThoughtseize makes an opponent discard.`
  for (const size of [1, 1000]) {
    assert.equal(await send(reply, size, [lookupCards], "length"), reply)
    assert.equal(await send(reply, size, [withNames]), reply)
    assert.equal(await send(prose, size, [lookupCards]), prose)
    // A refusal after a block it opened: the reply's own text, not arguments.
    const refusal =
      "<ctrl42>call:lookupCards{\nI won't clear your deck without confirmation."
    assert.equal(await send(refusal, size, [lookupCards]), refusal)
    const quoted =
      "<ctrl42>call:lookupCards{board:<ctrl46>sideboard\"\nI won't clear your deck without confirmation."
    assert.equal(await send(quoted, size, [lookupCards]), quoted)
    for (const short of [
      "<ctrl42>call:lookupCards{\nNo.",
      '<ctrl42>call:lookupCards{board:<ctrl46>sideboard"\nCancelled.',
      '<ctrl42>call:lookupCards{board:<ctrl46>sideboard"\n確認なしには削除できません。'
    ])
      assert.equal(await send(short, size, [lookupCards]), short)
  }
  assert.equal(ran.length, 2)
})

test("through chat(), a written call ML Kit's history can't hold runs nothing, and the chat goes on", async () => {
  const ran: Array<unknown> = []
  const saveLabels = {
    name: "saveLabels",
    description: "Saves the deck's labels",
    inputSchema: {
      type: "object",
      properties: {
        labels: { type: "array", items: { type: ["string", "null"] } }
      },
      required: ["labels"]
    },
    execute: async (input: unknown) => {
      ran.push(input)
      return { ok: true }
    }
  }
  const reply =
    "<ctrl42>call:saveLabels{labels:[<ctrl46>Draft<ctrl46>,null]}<ctrl43>"
  for (const size of [1, 1000]) {
    native.replies = [
      streamed(reply, size),
      [{ type: "done", text: "Done.", finishReason: "stop" }]
    ]
    const chunks: Array<Chunk> = []
    for await (const chunk of chat({
      adapter: mlkitText({ native }),
      threadId: "thread",
      messages: [user("Label it Draft.")],
      tools: [saveLabels]
    } as never) as AsyncIterable<Chunk>)
      chunks.push(chunk)
    assert.equal(textIn(chunks), reply)
    assert.ok(!chunks.some((c) => c.type === "RUN_ERROR"))
  }
  assert.deepEqual(ran, [])
  // The same call without the null is made.
  native.replies = [
    streamed("<ctrl42>call:saveLabels{labels:[<ctrl46>Draft<ctrl46>]}<ctrl43>"),
    [{ type: "done", text: "Done.", finishReason: "stop" }]
  ]
  const chunks: Array<Chunk> = []
  for await (const chunk of chat({
    adapter: mlkitText({ native }),
    threadId: "thread",
    messages: [user("Label it Draft.")],
    tools: [saveLabels]
  } as never) as AsyncIterable<Chunk>)
    chunks.push(chunk)
  assert.deepEqual(ran, [{ labels: ["Draft"] }])
  assert.ok(!chunks.some((c) => c.type === "RUN_ERROR"))
})

test("whitespace before a written call is held, and shown only where no call is made", async () => {
  const leads = ["  ", "\n\n", " \t\n  "]
  for (const size of [1, 1000]) {
    native.replies = [
      ...leads.map((lead) => streamed(lead + SEEN_CALL, size)),
      streamed(`  Hi ${SEEN_CALL}`, size),
      streamed("  Hi", size),
      streamed("  ", size)
    ]
    const adapter = mlkitText({ native })
    for (const _ of leads) {
      const chunks = await run(adapter, { tools: [removeCards] })
      assert.deepEqual(typesOf(chunks), [
        "RUN_STARTED",
        "TOOL_CALL_START",
        "TOOL_CALL_ARGS",
        "TOOL_CALL_END",
        "RUN_FINISHED"
      ])
    }
    const example = await run(adapter, { tools: [removeCards] })
    assert.equal(textIn(example), `  Hi ${SEEN_CALL}`)
    assert.deepEqual(madeCalls(example), [])
    assert.equal(textIn(await run(adapter, { tools: [removeCards] })), "  Hi")
    assert.equal(textIn(await run(adapter, { tools: [removeCards] })), "  ")
  }
})

const reasoningIn = (chunks: Array<Chunk>) =>
  chunks
    .filter((c) => c.type === "REASONING_MESSAGE_CONTENT")
    .map((c) => c.delta)
    .join("")

test("the thinking loses its opening label and a call's own text", async () => {
  native.replies = [
    [
      { type: "thought", text: "thou" },
      { type: "thought", text: "ght\nThe user wants " },
      { type: "thought", text: `the weather. ${CALL_TEXT}` },
      { type: "delta", text: CALL_TEXT },
      {
        type: "done",
        text: CALL_TEXT,
        finishReason: "stop",
        toolCalls: [paris]
      }
    ],
    [
      { type: "thought", text: "thoughtful words" },
      { type: "delta", text: "Hi" },
      { type: "done", text: "Hi", finishReason: "stop" }
    ],
    [
      { type: "thought", text: "tho" },
      { type: "delta", text: "Hi" },
      { type: "done", text: "Hi", finishReason: "stop" }
    ]
  ]
  const adapter = mlkitText({ native })
  const called = await run(adapter, {
    tools: [weather],
    reasoning: { level: "high" }
  })
  assert.equal(reasoningIn(called), "The user wants the weather. ")
  assert.equal(textIn(called), "")
  // Thinking that only starts like the label is kept whole.
  assert.equal(
    reasoningIn(await run(adapter, { reasoning: { level: "high" } })),
    "thoughtful words"
  )
  assert.equal(
    reasoningIn(await run(adapter, { reasoning: { level: "high" } })),
    "tho"
  )
})

test("the adapter's release stage and preference pick ML Kit's model, in every call", async () => {
  const adapter = mlkitText({
    native,
    releaseStage: "preview",
    preference: "fast"
  })
  await adapter.availability()
  await run(adapter)
  assert.deepEqual(native.named("availability")[0], {
    model: { releaseStage: "preview", preference: "fast" }
  })
  assert.deepEqual(native.named("generate")[0].model, {
    releaseStage: "preview",
    preference: "fast"
  })
})

test("the model's tool calls end the step with tool_calls, after any text", async () => {
  native.replies = [
    [
      { type: "delta", text: "Let me check." },
      {
        type: "done",
        text: "Let me check.",
        finishReason: "stop",
        toolCalls: [
          { id: "call_1", name: "get_weather", arguments: '{"city":"Paris"}' },
          { id: "call_2", name: "get_weather", arguments: '{"city":"Rome"}' }
        ]
      }
    ]
  ]
  const chunks = await run(mlkitText({ native }), { tools: [weather] })
  assert.deepEqual(typesOf(chunks), [
    "RUN_STARTED",
    "TEXT_MESSAGE_START",
    "TEXT_MESSAGE_CONTENT",
    "TEXT_MESSAGE_END",
    "TOOL_CALL_START",
    "TOOL_CALL_ARGS",
    "TOOL_CALL_END",
    "TOOL_CALL_START",
    "TOOL_CALL_ARGS",
    "TOOL_CALL_END",
    "RUN_FINISHED"
  ])
  const ends = chunks.filter((c) => c.type === "TOOL_CALL_END")
  assert.deepEqual(
    ends.map((c) => [c.toolCallId, c.toolCallName, c.input]),
    [
      ["call_1", "get_weather", { city: "Paris" }],
      ["call_2", "get_weather", { city: "Rome" }]
    ]
  )
  assert.equal(chunks.at(-1)?.finishReason, "tool_calls")
})

test("chat() runs the tool and the next step sends the calls and their results as ML Kit's parts", async () => {
  native.replies = [
    [
      {
        type: "done",
        text: "",
        finishReason: "stop",
        toolCalls: [
          { id: "call_1", name: "get_weather", arguments: '{"city":"Paris"}' }
        ]
      }
    ],
    [
      { type: "delta", text: "Sunny in Paris." },
      { type: "done", text: "Sunny in Paris.", finishReason: "stop" }
    ]
  ]
  const tool = {
    ...weather,
    execute: async ({ city }: { city: string }) => ({ city, sky: "sunny" })
  }
  let text = ""
  for await (const chunk of chat({
    adapter: mlkitText({ native }),
    threadId: "thread",
    messages: [user("Weather in Paris?")],
    tools: [tool]
  } as never) as AsyncIterable<Chunk>) {
    if (chunk.type === "TEXT_MESSAGE_CONTENT") text += chunk.delta as string
  }
  assert.equal(text, "Sunny in Paris.")
  const [, second] = native.named("generate")
  assert.deepEqual(second.contents, [
    { role: "user", parts: [{ text: "Weather in Paris?" }] },
    {
      role: "model",
      parts: [
        {
          functionCall: {
            id: "call_1",
            name: "get_weather",
            arguments: { city: "Paris" }
          }
        }
      ]
    },
    {
      role: "user",
      parts: [
        {
          functionResponse: {
            id: "call_1",
            name: "get_weather",
            response: { city: "Paris", sky: "sunny" }
          }
        }
      ]
    }
  ])
  // The tools go with every request.
  assert.equal((second.tools as Array<unknown>).length, 1)
})

test("toolChoice none sends no tools, and a named tool sends only it", async () => {
  const other = { ...weather, name: "get_time" }
  const adapter = mlkitText({ native })
  await run(adapter, { tools: [weather, other], toolChoice: "none" })
  await run(adapter, {
    tools: [weather, other],
    toolChoice: { type: "function", name: "get_time" }
  })
  const [none, named] = native.named("generate")
  assert.equal("tools" in none, false)
  assert.deepEqual(
    (named.tools as Array<{ name: string }>).map((t) => t.name),
    ["get_time"]
  )
})

const holding = () => {
  native.answer = {
    ...native.answer,
    features: ["systemPrompt", "functionCalling", "structuredOutput"]
  }
}
const clock = {
  name: "get_time",
  description: "The time in a timezone",
  inputSchema: {
    type: "object",
    properties: { timezone: { type: "string" } },
    required: ["timezone"]
  }
}
const ping = {
  name: "ping",
  description: "Checks the connection",
  inputSchema: { type: "object", properties: {} }
}
const callsIn = (chunks: Array<Chunk>) =>
  chunks
    .filter((c) => c.type === "TOOL_CALL_END")
    .map((c) => [c.toolCallName, c.input])

test("a named tool is called with an answer held to its parameters", async () => {
  holding()
  native.replies = [
    [{ type: "done", text: '{"city":"London"}', finishReason: "stop" }]
  ]
  const chunks = await run(mlkitText({ native }), {
    messages: [user("Hi there")],
    tools: [weather, clock],
    toolChoice: { type: "function", name: "get_weather" },
    reasoning: { level: "high" },
    modelOptions: { temperature: 0.2 }
  })
  assert.deepEqual(typesOf(chunks), [
    "RUN_STARTED",
    "TOOL_CALL_START",
    "TOOL_CALL_ARGS",
    "TOOL_CALL_END",
    "RUN_FINISHED"
  ])
  assert.deepEqual(callsIn(chunks), [["get_weather", { city: "London" }]])
  assert.equal(chunks.at(-1)?.finishReason, "tool_calls")
  const [request] = native.named("generate")
  assert.deepEqual(request.schema, weather.inputSchema)
  // Its declaration goes beside the schema, and the answer is the JSON alone: no thinking.
  assert.deepEqual(
    (request.tools as Array<{ name: string }>).map((t) => t.name),
    ["get_weather"]
  )
  assert.deepEqual(request.options, { temperature: 0.2 })
})

test("required picks a tool with an answer held to their names, then its arguments", async () => {
  holding()
  native.replies = [
    [{ type: "done", text: '{"tool":"get_time"}', finishReason: "stop" }],
    [{ type: "done", text: '{"timezone":"Asia/Tokyo"}', finishReason: "stop" }]
  ]
  const chunks = await run(mlkitText({ native }), {
    messages: [user("What time is it in Tokyo?")],
    tools: [weather, clock, ping],
    toolChoice: "required"
  })
  assert.deepEqual(callsIn(chunks), [["get_time", { timezone: "Asia/Tokyo" }]])
  const [pick, args] = native.named("generate")
  assert.deepEqual(pick.schema, {
    type: "object",
    properties: {
      tool: {
        type: "string",
        enum: ["get_weather", "get_time", "ping"],
        description: "The function to call"
      }
    },
    required: ["tool"]
  })
  assert.equal((pick.tools as Array<unknown>).length, 3)
  assert.deepEqual(args.schema, clock.inputSchema)
  assert.deepEqual(
    (args.tools as Array<{ name: string }>).map((t) => t.name),
    ["get_time"]
  )
})

test("a tool without parameters is called without asking for arguments, and one tool alone without a pick", async () => {
  holding()
  native.replies = [
    [{ type: "done", text: '{"tool":"ping"}', finishReason: "stop" }]
  ]
  const adapter = mlkitText({ native })
  assert.deepEqual(
    callsIn(
      await run(adapter, { tools: [weather, ping], toolChoice: "required" })
    ),
    [["ping", {}]]
  )
  assert.equal(native.named("generate").length, 1)
  // One tool without parameters: nothing to ask the model.
  assert.deepEqual(
    callsIn(await run(adapter, { tools: [ping], toolChoice: "required" })),
    [["ping", {}]]
  )
  assert.equal(native.named("generate").length, 1)
  // One tool with parameters: only its arguments.
  native.replies = [
    [{ type: "done", text: '{"city":"Paris"}', finishReason: "stop" }]
  ]
  assert.deepEqual(
    callsIn(await run(adapter, { tools: [weather], toolChoice: "required" })),
    [["get_weather", { city: "Paris" }]]
  )
  assert.equal(native.named("generate").length, 2)
})

test("an argument that isn't required and came as null is left out of a forced call", async () => {
  holding()
  const optional = {
    ...weather,
    inputSchema: {
      type: "object",
      properties: {
        city: { type: "string" },
        unit: { type: "string", enum: ["celsius", "fahrenheit"] }
      },
      required: ["city"]
    }
  }
  native.replies = [
    [
      {
        type: "done",
        text: '{"city":"Paris","unit":null}',
        finishReason: "stop"
      }
    ]
  ]
  const chunks = await run(mlkitText({ native }), {
    tools: [optional],
    toolChoice: "required"
  })
  assert.deepEqual(callsIn(chunks), [["get_weather", { city: "Paris" }]])
  assert.equal(
    chunks.find((c) => c.type === "TOOL_CALL_END")?.args,
    '{"city":"Paris"}'
  )
})

test("where the call can't be held, required is left to the model", async () => {
  // A model without structured output.
  native.replies = [
    [
      { type: "delta", text: "Hello!" },
      { type: "done", text: "Hello!", finishReason: "stop" }
    ]
  ]
  const adapter = mlkitText({ native })
  assert.equal(
    textIn(await run(adapter, { tools: [weather], toolChoice: "required" })),
    "Hello!"
  )
  assert.equal("schema" in native.named("generate")[0], false)
  // A tool whose parameters ML Kit can't hold.
  holding()
  const loose = {
    ...weather,
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: { id: { anyOf: [{ type: "string" }, { type: "integer" }] } }
    }
  }
  native.replies = [
    [
      {
        type: "done",
        text: "",
        finishReason: "stop",
        toolCalls: [{ id: "call_1", name: "lookup", arguments: '{"id":7}' }]
      }
    ]
  ]
  assert.deepEqual(
    callsIn(
      await run(adapter, { tools: [weather, loose], toolChoice: "required" })
    ),
    [["lookup", { id: 7 }]]
  )
  const [, left] = native.named("generate")
  assert.equal("schema" in left, false)
  assert.equal((left.tools as Array<unknown>).length, 2)
})

test("a forced call's failure ends the run with its code, and a stop cancels it", async () => {
  holding()
  native.replies = [
    [{ type: "error", code: "busy", message: "Out of quota" }],
    [
      {
        type: "error",
        code: "structuredOutputMaxTokensError",
        message: "FinishReason: 1"
      }
    ]
  ]
  const adapter = mlkitText({ native })
  assert.equal(
    (await run(adapter, { tools: [weather], toolChoice: "required" })).at(-1)
      ?.code,
    "busy"
  )
  assert.equal(
    (await run(adapter, { tools: [weather], toolChoice: "required" })).at(-1)
      ?.code,
    "length"
  )
  // A response that never ends.
  native.replies = [[{ type: "delta", text: "" }]]
  const abortController = new AbortController()
  setTimeout(() => abortController.abort(), 5)
  const stopped = await run(adapter, {
    tools: [weather],
    toolChoice: "required",
    abortController
  })
  assert.equal(stopped.at(-1)?.code, "aborted")
  assert.equal(native.named("cancel").length, 1)
})

test("thinking comes as reasoning events before the text, when reasoning is asked for", async () => {
  native.replies = [
    [
      { type: "thought", text: "The user " },
      { type: "thought", text: "greets me." },
      { type: "delta", text: "Hi!" },
      { type: "done", text: "Hi!", finishReason: "stop" }
    ]
  ]
  const chunks = await run(mlkitText({ native }), {
    reasoning: { level: "high" }
  })
  assert.deepEqual(typesOf(chunks), [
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
  ])
  assert.deepEqual(native.named("generate")[0].options, {
    enableThinking: true
  })
})

test("the last of the thinking, which ML Kit sends after the answer's first piece, comes before the answer", async () => {
  native.replies = [
    [
      { type: "thought", text: "The user greets" },
      { type: "delta", text: "Hi" },
      { type: "thought", text: " me." },
      { type: "delta", text: " there!" },
      { type: "done", text: "Hi there!", finishReason: "stop" }
    ],
    // An answer of one piece, and thinking that ends before it.
    [
      { type: "thought", text: "A greeting." },
      { type: "delta", text: "Hi!" },
      { type: "done", text: "Hi!", finishReason: "stop" }
    ]
  ]
  const adapter = mlkitText({ native })
  const chunks = await run(adapter, { reasoning: { level: "high" } })
  assert.deepEqual(typesOf(chunks), [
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
  ])
  assert.equal(reasoningIn(chunks), "The user greets me.")
  assert.equal(textIn(chunks), "Hi there!")
  const one = await run(adapter, { reasoning: { level: "high" } })
  assert.equal(reasoningIn(one), "A greeting.")
  assert.equal(textIn(one), "Hi!")
})

test("thinking that has shown only its label still comes before the answer", async () => {
  native.replies = [
    [
      { type: "thought", text: "thought\n" },
      { type: "delta", text: "Hi" },
      { type: "thought", text: "A greeting is enough." },
      { type: "delta", text: "!" },
      { type: "done", text: "Hi!", finishReason: "stop" }
    ]
  ]
  const chunks = await run(mlkitText({ native }), {
    reasoning: { level: "high" }
  })
  assert.deepEqual(typesOf(chunks), [
    "RUN_STARTED",
    "REASONING_START",
    "REASONING_MESSAGE_START",
    "REASONING_MESSAGE_CONTENT",
    "REASONING_MESSAGE_END",
    "REASONING_END",
    "TEXT_MESSAGE_START",
    "TEXT_MESSAGE_CONTENT",
    "TEXT_MESSAGE_END",
    "RUN_FINISHED"
  ])
  assert.equal(reasoningIn(chunks), "A greeting is enough.")
  assert.equal(textIn(chunks), "Hi!")
})

test("with thinking on, thinking that starts after the answer's first piece still comes before the answer", async () => {
  native.replies = [
    [
      { type: "delta", text: "Hi" },
      { type: "thought", text: "thought\nA greeting is enough." },
      { type: "delta", text: "!" },
      { type: "done", text: "Hi!", finishReason: "stop" }
    ]
  ]
  const chunks = await run(mlkitText({ native }), {
    reasoning: { level: "high" }
  })
  assert.deepEqual(typesOf(chunks), [
    "RUN_STARTED",
    "REASONING_START",
    "REASONING_MESSAGE_START",
    "REASONING_MESSAGE_CONTENT",
    "REASONING_MESSAGE_END",
    "REASONING_END",
    "TEXT_MESSAGE_START",
    "TEXT_MESSAGE_CONTENT",
    "TEXT_MESSAGE_END",
    "RUN_FINISHED"
  ])
  assert.equal(reasoningIn(chunks), "A greeting is enough.")
  assert.equal(textIn(chunks), "Hi!")
})

test("thinking held back until the end, as maybe a call's text, still comes before the answer", async () => {
  native.replies = [
    [
      { type: "thought", text: "Mention <ctrl42> as an example." },
      { type: "delta", text: "Hi" },
      { type: "delta", text: "!" },
      { type: "done", text: "Hi!", finishReason: "stop" }
    ],
    // Thinking that might be the start of its label, until the end.
    [
      { type: "thought", text: "thou" },
      { type: "delta", text: "Hi" },
      { type: "delta", text: "!" },
      { type: "done", text: "Hi!", finishReason: "stop" }
    ]
  ]
  const adapter = mlkitText({ native })
  const expected = [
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
  const chunks = await run(adapter, { reasoning: { level: "high" } })
  assert.deepEqual(typesOf(chunks), expected)
  assert.equal(reasoningIn(chunks), "Mention <ctrl42> as an example.")
  assert.equal(textIn(chunks), "Hi!")
  const label = await run(adapter, { reasoning: { level: "high" } })
  assert.deepEqual(
    typesOf(label),
    expected.filter((type, i) => i !== 4)
  )
  assert.equal(reasoningIn(label), "thou")
  assert.equal(textIn(label), "Hi!")
})

test("a response that fails keeps the thinking and answer it held back, all but a call's text", async () => {
  native.replies = [
    [
      { type: "thought", text: "thou" },
      { type: "delta", text: "2 <" },
      { type: "error", code: "busy", message: "Out of quota" }
    ],
    [
      { type: "thought", text: "Done.<ctrl42>call:add_cards{" },
      { type: "delta", text: "Hi" },
      { type: "error", code: "busy", message: "Out of quota" }
    ]
  ]
  const adapter = mlkitText({ native })
  const expected = [
    "RUN_STARTED",
    "REASONING_START",
    "REASONING_MESSAGE_START",
    "REASONING_MESSAGE_CONTENT",
    "REASONING_MESSAGE_END",
    "REASONING_END",
    "TEXT_MESSAGE_START",
    "TEXT_MESSAGE_CONTENT",
    "TEXT_MESSAGE_END",
    "RUN_ERROR"
  ]
  const label = await run(adapter, { reasoning: { level: "high" } })
  assert.deepEqual(typesOf(label), expected)
  assert.equal(reasoningIn(label), "thou")
  assert.equal(textIn(label), "2 <")
  const call = await run(adapter, { reasoning: { level: "high" } })
  assert.deepEqual(typesOf(call), expected)
  assert.equal(reasoningIn(call), "Done.")
  assert.equal(textIn(call), "Hi")
})

test("a response that fails keeps the answer it had, held or not, and ends its blocks before the error", async () => {
  native.replies = [
    [
      { type: "thought", text: "A greeting" },
      { type: "delta", text: "Hi" },
      { type: "error", code: "busy", message: "Out of quota" }
    ]
  ]
  const chunks = await run(mlkitText({ native }), {
    reasoning: { level: "high" }
  })
  assert.deepEqual(typesOf(chunks), [
    "RUN_STARTED",
    "REASONING_START",
    "REASONING_MESSAGE_START",
    "REASONING_MESSAGE_CONTENT",
    "REASONING_MESSAGE_END",
    "REASONING_END",
    "TEXT_MESSAGE_START",
    "TEXT_MESSAGE_CONTENT",
    "TEXT_MESSAGE_END",
    "RUN_ERROR"
  ])
  assert.equal(textIn(chunks), "Hi")
  assert.equal(chunks.at(-1)?.code, "busy")
})

test("thinking is off unless asked for: reasoning off, or none", async () => {
  const adapter = mlkitText({ native })
  await run(adapter)
  await run(adapter, { reasoning: { level: "off" } })
  await run(adapter, {
    reasoning: { level: "off" },
    modelOptions: { enableThinking: true }
  })
  assert.deepEqual(
    native.named("generate").map((r) => r.options),
    [{}, {}, { enableThinking: true }]
  )
})

test("a response cut off at the token limit finishes with length", async () => {
  native.replies = [
    [
      { type: "delta", text: "Once upon" },
      { type: "done", text: "Once upon", finishReason: "length" }
    ]
  ]
  assert.equal(
    (await run(mlkitText({ native }))).at(-1)?.finishReason,
    "length"
  )
})

test("ML Kit's error ends the run with its code", async () => {
  native.replies = [
    [
      {
        type: "error",
        code: "backgroundUseBlocked",
        message: "The app isn't in the foreground"
      }
    ]
  ]
  const chunks = await run(mlkitText({ native }))
  const last = chunks.at(-1) as Chunk
  assert.equal(last.type, "RUN_ERROR")
  assert.equal(last.code, "backgroundUseBlocked")
  assert.equal(last.message, "The app isn't in the foreground")
})

test("a stopped request cancels the native response and ends with aborted", async () => {
  // A response that never ends.
  native.replies = [[{ type: "delta", text: "Thinking" }]]
  const abortController = new AbortController()
  const chunks: Array<Chunk> = []
  for await (const chunk of mlkitText({ native }).chatStream(
    chatOptions({ abortController })
  )) {
    chunks.push(chunk as Chunk)
    if (chunk.type === "TEXT_MESSAGE_CONTENT") abortController.abort()
  }
  assert.equal(chunks.at(-1)?.type, "RUN_ERROR")
  assert.equal(chunks.at(-1)?.code, "aborted")
  const [request] = native.named("generate")
  assert.deepEqual(native.named("cancel"), [{ requestId: request.requestId }])
})

test("a request stopped before it starts does no native work", async () => {
  const abortController = new AbortController()
  abortController.abort()
  const chunks = await run(mlkitText({ native }), { abortController })
  assert.equal(chunks.at(-1)?.code, "aborted")
  assert.deepEqual(native.named("generate"), [])
})

test("availability, the context size, the variant and the features come from ML Kit", async () => {
  const adapter = mlkitText({ native })
  assert.equal(await adapter.availability(), "available")
  assert.equal(await adapter.contextSize(), 4096)
  assert.deepEqual(await adapter.variant(), {
    baseModelName: "nano-v4-full",
    version: 4,
    displayName: "Gemini Nano 4"
  })
  assert.deepEqual(await adapter.features(), [
    "systemPrompt",
    "functionCalling"
  ])
  native.answer = { status: "downloadable" }
  assert.equal(await adapter.availability(), "downloadable")
  assert.equal(await adapter.variant(), undefined)
  assert.deepEqual(await adapter.features(), [])
})

test("without the plugin (a browser, iOS) the model is unavailable", async () => {
  native.availability = async () => {
    throw new Error('"MlKit" plugin is not implemented on web')
  }
  const adapter = mlkitText({ native })
  assert.equal(await adapter.availability(), "unavailable")
  await assert.rejects(adapter.create(), /not implemented/)
})

test("create downloads a model that isn't on the device, with its progress, then loads it", async () => {
  native.answer = { status: "downloadable" }
  native.progress = [0, 25, 100]
  const heard: Array<number> = []
  const own: Array<number> = []
  const adapter = mlkitText({
    native,
    onDownloadProgress: (p) => heard.push(p)
  })
  assert.equal(
    await adapter.create({ onDownloadProgress: (p) => own.push(p) }),
    adapter
  )
  // Under 1 until the model is ready.
  assert.deepEqual(heard, [0, 0.25, 0.999, 1])
  assert.deepEqual(own, heard)
  assert.deepEqual(
    native.calls.map(([name]) => name).filter((n) => n !== "availability"),
    ["download", "warmup"]
  )
})

test("create only loads a model that's on the device, and rejects where there's none", async () => {
  const heard: Array<number> = []
  await mlkitText({ native }).create({
    onDownloadProgress: (p) => heard.push(p)
  })
  assert.deepEqual(heard, [1])
  assert.deepEqual(native.named("download"), [])
  assert.equal(native.named("warmup").length, 1)
  native.answer = { status: "unavailable", reason: "aicoreIncompatible" }
  await assert.rejects(
    mlkitText({ native }).create(),
    (error: Error & { code?: string }) => error.code === "aicoreIncompatible"
  )
})

test("create's signal stops the wait", async () => {
  native.answer = { status: "downloadable" }
  native.downloaded = new Promise(() => undefined)
  const controller = new AbortController()
  const ready = mlkitText({ native }).create({ signal: controller.signal })
  setTimeout(() => controller.abort(), 5)
  await assert.rejects(ready, { name: "AbortError" })
})

test("countTokens counts the conversation as it would be sent", async () => {
  const adapter = mlkitText({ native })
  assert.equal(
    await adapter.countTokens({
      messages: [user("Hi")] as never,
      systemPrompts: ["Be brief."],
      tools: [weather] as never
    }),
    42
  )
  const [request] = native.named("countTokens")
  assert.equal(request.systemInstruction, "Be brief.")
  assert.deepEqual(request.contents, [
    { role: "user", parts: [{ text: "Hi" }] }
  ])
  assert.equal((request.tools as Array<unknown>).length, 1)
})

test("destroy ends the responses streaming now", async () => {
  native.replies = [[{ type: "delta", text: "Thinking" }]]
  const adapter = mlkitText({ native })
  const chunks: Array<Chunk> = []
  for await (const chunk of adapter.chatStream(chatOptions())) {
    chunks.push(chunk as Chunk)
    if (chunk.type === "TEXT_MESSAGE_CONTENT") void adapter.destroy()
  }
  assert.equal(chunks.at(-1)?.type, "RUN_ERROR")
  assert.equal(chunks.at(-1)?.code, "closed")
  assert.equal(native.named("cancel").length, 1)
})

const schema = {
  type: "object",
  properties: { city: { type: "string" } },
  required: ["city"]
}
const structured = (extra: Record<string, unknown> = {}) =>
  ({ outputSchema: schema, chatOptions: chatOptions(extra) }) as never

test("structured output puts the schema in the system instruction, after the caller's, and reads the answer as JSON", async () => {
  native.replies = [
    [
      {
        type: "done",
        text: '```json\n{"city":"Paris"}\n```',
        finishReason: "stop"
      }
    ],
    [{ type: "done", text: '{"city":"Rome"}', finishReason: "stop" }]
  ]
  const adapter = mlkitText({ native })
  const result = await adapter.structuredOutput(
    structured({
      tools: [weather],
      reasoning: { level: "high" },
      systemPrompts: ["Be brief."]
    })
  )
  assert.deepEqual(result.data, { city: "Paris" })
  assert.equal(result.rawText, '{"city":"Paris"}')
  assert.deepEqual((await adapter.structuredOutput(structured())).data, {
    city: "Rome"
  })
  const [request, bare] = native.named("generate")
  const instruction = `Answer with one JSON value that is valid for this JSON Schema, and nothing else:\n${JSON.stringify(schema)}`
  assert.equal(request.systemInstruction, `Be brief.\n\n${instruction}`)
  assert.equal(bare.systemInstruction, instruction)
  assert.deepEqual(request.contents, [
    { role: "user", parts: [{ text: "Weather in Paris?" }] }
  ])
  // The answer is the JSON alone: no tools, no thinking.
  assert.equal("tools" in request, false)
  assert.deepEqual(request.options, {})
})

test("where the model has structured output, ML Kit holds the answer to the schema", async () => {
  native.answer = {
    ...native.answer,
    features: ["systemPrompt", "structuredOutput"]
  }
  const optional = {
    type: "object",
    properties: { city: { type: "string" }, nickname: { type: "string" } },
    required: ["city"]
  }
  native.replies = [
    [
      {
        type: "done",
        text: '{"city":"Paris","nickname":null}',
        finishReason: "stop"
      }
    ],
    [
      {
        type: "done",
        text: '{"city":"Rome","nickname":"The Eternal City"}',
        finishReason: "stop"
      }
    ]
  ]
  const adapter = mlkitText({ native })
  const result = await adapter.structuredOutput({
    outputSchema: optional,
    chatOptions: chatOptions({
      systemPrompts: ["Be brief."],
      modelOptions: { maxOutputTokens: 64 }
    })
  } as never)
  // The null ML Kit's schema allowed for the property that isn't required is left out.
  assert.deepEqual(result.data, { city: "Paris" })
  assert.equal(result.rawText, '{"city":"Paris"}')
  const [request] = native.named("generate")
  assert.deepEqual(request.schema, optional)
  // The schema is ML Kit's to write into the prompt: the system instruction is the caller's.
  assert.equal(request.systemInstruction, "Be brief.")
  assert.deepEqual(request.options, { maxOutputTokens: 64 })
  await mlkitText({ native, includeSchemaInPrompt: false }).structuredOutput({
    outputSchema: optional,
    chatOptions: chatOptions()
  } as never)
  assert.deepEqual(native.named("generate")[1].options, {
    includeSchemaInPrompt: false
  })
})

test("a schema ML Kit can't hold, or a model without structured output, gets the schema in the prompt", async () => {
  const choice = {
    type: "object",
    properties: { id: { anyOf: [{ type: "string" }, { type: "integer" }] } },
    required: ["id"]
  }
  native.answer = {
    ...native.answer,
    features: ["systemPrompt", "structuredOutput"]
  }
  native.replies = [[{ type: "done", text: '{"id":7}', finishReason: "stop" }]]
  assert.deepEqual(
    (
      await mlkitText({ native }).structuredOutput({
        outputSchema: choice,
        chatOptions: chatOptions()
      } as never)
    ).data,
    { id: 7 }
  )
  const [request] = native.named("generate")
  assert.equal("schema" in request, false)
  assert.match(
    request.systemInstruction as string,
    /valid for this JSON Schema/
  )
})

test("a held answer cut off at the token limit fails with length, as ML Kit's finish reason or its error says", async () => {
  native.answer = { ...native.answer, features: ["structuredOutput"] }
  native.replies = [
    [{ type: "done", text: "{}", finishReason: "length" }],
    [
      {
        type: "error",
        code: "structuredOutputMaxTokensError",
        message: "Failed to parse JSON syntax. FinishReason: 1"
      }
    ],
    [
      {
        type: "error",
        code: "structuredOutputResponseError",
        message: "JSON structure does not match expected type Slot0."
      }
    ]
  ]
  const adapter = mlkitText({ native })
  const code = (expected: string) => (error: Error & { code?: string }) =>
    error.code === expected
  await assert.rejects(adapter.structuredOutput(structured()), code("length"))
  await assert.rejects(adapter.structuredOutput(structured()), code("length"))
  await assert.rejects(
    adapter.structuredOutput(structured()),
    code("structuredOutputResponseError")
  )
})

test("a structured answer that isn't JSON is a SyntaxError, and one cut off fails with length", async () => {
  native.replies = [
    [{ type: "done", text: "Paris, I think", finishReason: "stop" }],
    [{ type: "done", text: '{"city":"Pa', finishReason: "length" }]
  ]
  const adapter = mlkitText({ native })
  await assert.rejects(adapter.structuredOutput(structured()), SyntaxError)
  await assert.rejects(
    adapter.structuredOutput(structured()),
    (error: Error & { code?: string }) => error.code === "length"
  )
})

test("required with a tool whose schema has no top-level properties but isn't parameterless is left to the model", async () => {
  holding()
  const either = {
    ...weather,
    name: "lookup",
    inputSchema: {
      anyOf: [
        {
          type: "object",
          properties: { city: { type: "string" } },
          required: ["city"]
        },
        {
          type: "object",
          properties: { id: { type: "integer" } },
          required: ["id"]
        }
      ]
    }
  }
  native.replies = [
    [
      { type: "delta", text: "Which one?" },
      { type: "done", text: "Which one?", finishReason: "stop" }
    ]
  ]
  const chunks = await run(mlkitText({ native }), {
    tools: [either],
    toolChoice: "required"
  })
  assert.deepEqual(callsIn(chunks), [])
  assert.equal(textIn(chunks), "Which one?")
  const [request] = native.named("generate")
  assert.equal("schema" in request, false)
  // A free-form object isn't parameterless either.
  const loose = {
    ...weather,
    name: "store",
    inputSchema: { type: "object", additionalProperties: true }
  }
  native.replies = [
    [
      { type: "delta", text: "What?" },
      { type: "done", text: "What?", finishReason: "stop" }
    ]
  ]
  assert.deepEqual(
    callsIn(
      await run(mlkitText({ native }), {
        tools: [loose],
        toolChoice: "required"
      })
    ),
    []
  )
})

test("a stream its reader leaves early cancels the native response", async () => {
  native.replies = [
    [
      { type: "delta", text: "Once " },
      { type: "delta", text: "upon" }
    ]
  ]
  const adapter = mlkitText({ native })
  for await (const chunk of adapter.chatStream(chatOptions())) {
    if ((chunk as Chunk).type === "TEXT_MESSAGE_CONTENT") break
  }
  const [request] = native.named("generate")
  assert.deepEqual(native.named("cancel"), [{ requestId: request.requestId }])
  // Nothing is left for destroy to end.
  await adapter.destroy()
  assert.equal(native.named("cancel").length, 1)
})

test("a response that ended isn't cancelled", async () => {
  native.replies = [
    [
      { type: "delta", text: "Hi" },
      { type: "done", text: "Hi", finishReason: "stop" }
    ],
    [{ type: "error", code: "busy", message: "Out of quota" }]
  ]
  const adapter = mlkitText({ native })
  await run(adapter)
  await run(adapter)
  assert.deepEqual(native.named("cancel"), [])
})

test("a request stopped while the features are asked for makes no forced call", async () => {
  holding()
  const abortController = new AbortController()
  const answer = native.answer
  let release: (() => void) | undefined
  native.availability = async () => {
    await new Promise<void>((resolve) => (release = resolve))
    return answer
  }
  const reading = run(mlkitText({ native }), {
    tools: [ping],
    toolChoice: "required",
    abortController
  })
  await new Promise((resolve) => setTimeout(resolve, 5))
  abortController.abort()
  release?.()
  const chunks = await reading
  assert.deepEqual(callsIn(chunks), [])
  assert.equal(chunks.at(-1)?.type, "RUN_ERROR")
  assert.equal(chunks.at(-1)?.code, "aborted")
})

test("a stop ends a request that waits on an image's download", async () => {
  const fetching = globalThis.fetch
  let signalled: AbortSignal | undefined
  globalThis.fetch = ((_url: string, init?: RequestInit) => {
    signalled = init?.signal ?? undefined
    return new Promise((_, reject) =>
      init?.signal?.addEventListener(
        "abort",
        () => reject(init.signal?.reason),
        { once: true }
      )
    )
  }) as typeof fetch
  try {
    const abortController = new AbortController()
    const image = {
      role: "user",
      content: [
        {
          type: "image",
          source: { type: "url", value: "https://example.com/slow.png" }
        }
      ]
    }
    const reading = run(mlkitText({ native }), {
      messages: [image],
      abortController
    })
    await new Promise((resolve) => setTimeout(resolve, 5))
    abortController.abort()
    const chunks = await reading
    assert.equal(chunks.at(-1)?.code, "aborted")
    assert.equal(signalled, abortController.signal)
    assert.deepEqual(native.named("generate"), [])
  } finally {
    globalThis.fetch = fetching
  }
})
