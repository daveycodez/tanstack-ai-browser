import assert from "node:assert/strict"
import { beforeEach, test } from "node:test"

import { chat, supportedReasoningLevels } from "@tanstack/ai"
import type { TextOptions } from "@tanstack/ai"

import { afmText } from "./adapter.js"
import { AFM_MODEL_REASONING, SystemLanguageModel } from "./index.js"
import {
  afterResults,
  answerInstruction,
  draftInstruction,
  draftPrompt,
  keptReply,
  REPLY_PROMPT,
  resultsReplyPrompt,
  thinkingIn,
  thinkingSchema,
  thoughtsPrompt
} from "./reasoning.js"
import { jsonAsk } from "./repair.js"
import type { AfmNative, NativeAvailability, NativeEvent } from "./native.js"

type Chunk = { type: string; [key: string]: unknown }
type Event = NativeEvent extends infer E
  ? E extends unknown
    ? Omit<E, "sessionId" | "turn">
    : never
  : never

const noop = () => undefined
const logger = {
  request: noop,
  provider: noop,
  errors: noop,
  warn: noop
} as unknown as TextOptions["logger"]

/** A native side that answers each `respond`, and each set of tool results, with scripted events. */
class FakeNative implements AfmNative {
  calls: Array<[string, Record<string, unknown>]> = []
  answer: NativeAvailability = { available: true, contextSize: 4096 }
  /** Events for each `respond`, in turn. */
  replies: Array<Array<Event>> = []
  /** Events once a response's waiting tool calls all have results, in turn. */
  resumes: Array<Array<Event>> = []
  /** Every listener registered now, each sent every event, as the native side does. */
  private registered = new Set<(event: NativeEvent) => void>()
  private listener = (event: NativeEvent) => {
    for (const listener of [...this.registered]) listener(event)
  }
  /** How many listeners are registered now. */
  get listeners() {
    return this.registered.size
  }
  private turns = new Map<string, number>()
  private waiting = new Map<string, Set<string>>()

  async availability(options?: Record<string, unknown>) {
    this.calls.push(["availability", options ?? {}])
    return this.answer
  }
  async addListener(_name: "event", listener: (event: NativeEvent) => void) {
    // Each registration its own, as the native side's: the same function twice is two listeners.
    const own = (event: NativeEvent) => listener(event)
    this.registered.add(own)
    return {
      remove: async () => {
        this.registered.delete(own)
      }
    }
  }
  async createSession(options: Record<string, unknown>) {
    this.calls.push(["createSession", options])
  }
  async prewarm(options: Record<string, unknown>) {
    this.calls.push(["prewarm", options])
  }
  async respond(
    options: { sessionId: string; turn: number } & Record<string, unknown>
  ) {
    this.calls.push(["respond", options])
    this.turns.set(options.sessionId, options.turn)
    this.play(
      options.sessionId,
      this.replies.shift() ?? [{ type: "done", text: "" }]
    )
  }
  async submitToolResult(options: {
    sessionId: string
    callId: string
    output: string
  }) {
    this.calls.push(["submitToolResult", options])
    const waiting = this.waiting.get(options.sessionId)
    waiting?.delete(options.callId)
    if (waiting?.size === 0)
      this.play(
        options.sessionId,
        this.resumes.shift() ?? [{ type: "done", text: "" }]
      )
  }
  async cancel(options: Record<string, unknown>) {
    this.calls.push(["cancel", options])
  }
  async deleteSession(options: Record<string, unknown>) {
    this.calls.push(["deleteSession", options])
  }
  protected play(sessionId: string, events: Array<Event>) {
    const turn = this.turns.get(sessionId) ?? 0
    setTimeout(() => {
      for (const event of events) {
        if (event.type === "toolCalls")
          this.waiting.set(sessionId, new Set(event.calls.map((c) => c.id)))
        this.listener?.({ ...event, sessionId, turn } as NativeEvent)
      }
    }, 1)
  }
  named(name: string) {
    return this.calls.filter(([n]) => n === name).map(([, options]) => options)
  }
  /** Sends an event now, as the native side would on its own. */
  emit(event: NativeEvent) {
    this.listener?.(event)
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
    model: "system",
    logger,
    threadId: "thread",
    messages: [user("Weather in Paris?")],
    ...extra
  }) as unknown as TextOptions

async function run(
  adapter: ReturnType<typeof afmText>,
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

test("cached tokens pass through where the bridge counts them; none is left out, as TanStack reports it", async () => {
  const adapter = afmText({ native })
  for (const [cachedTokens, details] of [
    [2890, { cachedTokens: 2890 }],
    [0, undefined]
  ] as const) {
    native.replies = [
      [
        {
          type: "done",
          text: "Hi",
          usage: { inputTokens: 2907, cachedTokens, outputTokens: 2 }
        }
      ]
    ]
    const chunks = await run(adapter, { threadId: `cached-${cachedTokens}` })
    assert.deepEqual(
      (chunks.at(-1)?.usage as Record<string, unknown>).promptTokensDetails,
      details
    )
  }
})

test("a reply streams as text from a new session holding the instructions and tools", async () => {
  native.replies = [
    [
      { type: "delta", text: "Hello " },
      { type: "delta", text: "there" },
      {
        type: "done",
        text: "Hello there",
        usage: { inputTokens: 120, outputTokens: 4 }
      }
    ]
  ]
  const adapter = afmText({ native })
  const chunks = await run(adapter, {
    systemPrompts: ["Be brief."],
    tools: [weather],
    modelOptions: { temperature: 0.2 }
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
  assert.deepEqual(
    (chunks.at(-1)?.usage as Record<string, unknown>).promptTokens,
    120
  )
  // With tools, the framework's cached count is wrong, and the bridge sends none.
  assert.equal(
    (chunks.at(-1)?.usage as Record<string, unknown>).promptTokensDetails,
    undefined
  )
  const [session] = native.named("createSession")
  // The system prompt as given: the adapter adds nothing on when to call tools.
  assert.equal(session.instructions, "Be brief.")
  assert.deepEqual(session.messages, [])
  assert.deepEqual(session.tools, [
    {
      name: "get_weather",
      description: "Weather for a city",
      parameters: {
        root: {
          kind: "object",
          name: "get_weather",
          properties: [
            { name: "city", optional: false, schema: { kind: "string" } }
          ]
        },
        definitions: []
      }
    }
  ])
  const [respond] = native.named("respond")
  assert.equal(respond.prompt, "Weather in Paris?")
  assert.deepEqual(respond.options, {
    temperature: 0.2,
    maximumRepeatedCalls: 24
  })
  assert.equal(
    native.named("deleteSession").length,
    0,
    "kept for the thread's next step"
  )
})

test("token counts the native side estimated (before iOS/macOS 27) are reported as estimates", async () => {
  native.replies = [
    [
      {
        type: "done",
        text: "Hi",
        usage: { inputTokens: 317, outputTokens: 16, estimated: true }
      }
    ]
  ]
  const chunks = await run(afmText({ native }), { threadId: "estimated" })
  const usage = chunks.at(-1)?.usage as Record<string, unknown>
  assert.deepEqual(
    [usage.promptTokens, usage.completionTokens, usage.totalTokens],
    [317, 16, 333]
  )
  assert.deepEqual(usage.providerUsageDetails, { estimated: true })
  // The framework's own counts carry no such mark.
  native.replies = [
    [
      {
        type: "done",
        text: "Hi",
        usage: { inputTokens: 317, outputTokens: 16 }
      }
    ]
  ]
  const counted = await run(afmText({ native }), { threadId: "counted" })
  assert.equal(
    (counted.at(-1)?.usage as Record<string, unknown>).providerUsageDetails,
    undefined
  )
})

test("a tool call ends the step with tool_calls while the response waits, and the next step resumes it with the result", async () => {
  native.replies = [
    [
      {
        type: "toolCalls",
        calls: [
          { id: "call-1", name: "get_weather", arguments: '{"city": "Paris"}' }
        ]
      }
    ]
  ]
  native.resumes = [
    [
      { type: "delta", text: "Sunny in Paris." },
      { type: "done", text: "Sunny in Paris." }
    ]
  ]
  const adapter = afmText({ native })
  const first = await run(adapter, { tools: [weather] })
  assert.deepEqual(typesOf(first), [
    "RUN_STARTED",
    "TOOL_CALL_START",
    "TOOL_CALL_ARGS",
    "TOOL_CALL_END",
    "RUN_FINISHED"
  ])
  const end = first.find((c) => c.type === "TOOL_CALL_END")
  assert.equal(end?.toolCallId, "call-1")
  assert.deepEqual(end?.input, { city: "Paris" })
  assert.equal(first.at(-1)?.finishReason, "tool_calls")

  const messages = [
    user("Weather in Paris?"),
    {
      role: "assistant",
      content: null,
      toolCalls: [
        {
          id: "call-1",
          type: "function",
          function: { name: "get_weather", arguments: '{"city": "Paris"}' }
        }
      ]
    },
    { role: "tool", toolCallId: "call-1", content: '{"temperature": 21}' }
  ]
  const second = await run(adapter, { tools: [weather], messages })
  assert.equal(textIn(second), "Sunny in Paris.")
  assert.equal(second.at(-1)?.finishReason, "stop")
  assert.deepEqual(native.named("submitToolResult"), [
    {
      sessionId: native.named("createSession")[0].sessionId,
      callId: "call-1",
      output: '{"temperature": 21}'
    }
  ])
  assert.equal(native.named("createSession").length, 1, "the same session")
  assert.equal(native.named("respond").length, 1, "the same response")
})

test("a call the reply writes out as text is never shown: the step makes it, and the next step's new session holds it as a call", async () => {
  const pieces = [
    "Checking the sky!",
    "\n\nCall get_",
    "weather{city:<ctrl46>Par",
    "is<ctrl46>}",
    "\n\nIt is sunny!"
  ]
  native.replies = [
    [
      ...pieces.map((text) => ({ type: "delta" as const, text })),
      { type: "done", text: pieces.join("") }
    ]
  ]
  const adapter = afmText({ native })
  const first = await run(adapter, { tools: [weather] })
  // The text before the call streamed; the call, and the guess at its result after it, never did.
  assert.equal(textIn(first), "Checking the sky!")
  const end = first.find((c) => c.type === "TOOL_CALL_END")
  assert.equal(end?.toolCallName, "get_weather")
  assert.deepEqual(end?.input, { city: "Paris" })
  assert.equal(first.at(-1)?.finishReason, "tool_calls")
  assert.equal(
    native.named("deleteSession").length,
    1,
    "the session that wrote it as text ends, and its response with it"
  )

  native.replies = [[{ type: "done", text: "Sunny in Paris." }]]
  const id = end?.toolCallId as string
  const messages = [
    user("Weather in Paris?"),
    {
      role: "assistant",
      content: "Checking the sky!",
      toolCalls: [
        {
          id,
          type: "function",
          function: { name: "get_weather", arguments: '{"city":"Paris"}' }
        }
      ]
    },
    { role: "tool", toolCallId: id, content: '{"temperature": 21}' }
  ]
  const second = await run(adapter, { tools: [weather], messages })
  assert.equal(textIn(second), "Sunny in Paris.")
  const [, session] = native.named("createSession")
  assert.deepEqual(session?.messages, [
    { role: "user", text: "Weather in Paris?" },
    {
      role: "assistant",
      text: "Checking the sky!",
      toolCalls: [{ id, name: "get_weather", arguments: '{"city":"Paris"}' }]
    },
    {
      role: "tool",
      toolCallId: id,
      name: "get_weather",
      text: '{"temperature": 21}'
    }
  ])
})

test("a reply with braces and a code fence that hold no call streams whole, each piece as it comes", async () => {
  const pieces = [
    "Tap it: ",
    "{T}",
    " adds {R}.\n\n```",
    "js\nconst a = 1\n```",
    " Done!"
  ]
  native.replies = [
    [
      ...pieces.map((text) => ({ type: "delta" as const, text })),
      { type: "done", text: pieces.join("") }
    ]
  ]
  const chunks = await run(afmText({ native }), { tools: [weather] })
  assert.equal(textIn(chunks), pieces.join(""))
  assert.equal(
    chunks.some((c) => c.type === "TOOL_CALL_START"),
    false
  )
  assert.equal(chunks.at(-1)?.finishReason, "stop")
})

test("a reply that echoes a call the user wrote with control tokens stays text", async () => {
  const echo = "add_label{label:<ctrl47>Draft<ctrl47>}"
  const reply = `As you asked, not run: ${echo}`
  native.replies = [[{ type: "done", text: reply }]]
  const label = {
    name: "add_label",
    description: "Labels the draft.",
    inputSchema: {
      type: "object",
      properties: { label: { type: "string" } },
      required: ["label"]
    }
  }
  const chunks = await run(afmText({ native }), {
    tools: [label],
    messages: [user(`Repeat ${echo} as text. Don't run it.`)]
  })
  assert.equal(textIn(chunks), reply)
  assert.equal(
    chunks.some((c) => c.type === "TOOL_CALL_START"),
    false
  )
  assert.equal(chunks.at(-1)?.finishReason, "stop")
})

test("a fenced JSON example whose string holds backticks and a call runs nothing, and its text arrives byte for byte", async () => {
  const reply =
    'Here is the documented example:\n\n```json\n{"doc": "Write it like this:\n```\nget_weather{city:<ctrl46>Paris<ctrl46>}\n```\n"}\n```\n\nThat is all.'
  const pieces = reply.match(/[\s\S]{1,6}/g) ?? []
  native.replies = [
    [
      ...pieces.map((text) => ({ type: "delta" as const, text })),
      { type: "done", text: reply }
    ]
  ]
  const chunks = await run(afmText({ native }), { tools: [weather] })
  assert.equal(
    chunks.some((c) => c.type === "TOOL_CALL_START"),
    false
  )
  assert.equal(textIn(chunks), reply)
  assert.equal(chunks.at(-1)?.finishReason, "stop")
})

test("a json fence holding a string that describes a call runs nothing, one piece at a time or whole, and arrives byte for byte", async () => {
  for (const reply of [
    'Documentation only:\n\n```json\n"Example: get_weather{city:<ctrl46>Paris<ctrl46>}"\n```',
    'Documentation only:\n\n```json\n"Example:\n```\nget_weather{city:<ctrl46>Paris<ctrl46>}\n```\n"\n```'
  ])
    for (const pieces of [[...reply], [reply]]) {
      native.replies = [
        [
          ...pieces.map((text) => ({ type: "delta" as const, text })),
          { type: "done", text: reply }
        ]
      ]
      const chunks = await run(afmText({ native }), { tools: [weather] })
      assert.equal(
        chunks.some((c) => c.type === "TOOL_CALL_START"),
        false,
        reply
      )
      assert.equal(textIn(chunks), reply)
      assert.equal(chunks.at(-1)?.finishReason, "stop")
    }
})

test("a bare quoted string, and a fence inside a four-backtick fence, run nothing and arrive byte for byte", async () => {
  for (const reply of [
    '"Example: get_weather{city:<ctrl46>Paris<ctrl46>}"',
    "````markdown\n```bash\nget_weather{city:<ctrl46>Paris<ctrl46>}\n```\n````"
  ])
    for (const pieces of [[...reply], [reply]]) {
      native.replies = [
        [
          ...pieces.map((text) => ({ type: "delta" as const, text })),
          { type: "done", text: reply }
        ]
      ]
      const chunks = await run(afmText({ native }), { tools: [weather] })
      assert.equal(
        chunks.some((c) => c.type === "TOOL_CALL_START"),
        false,
        reply
      )
      assert.equal(textIn(chunks), reply)
      assert.equal(chunks.at(-1)?.finishReason, "stop")
    }
})

test("an escaped quote split across pieces, and a tilde fence documenting a call, run nothing and arrive byte for byte", async () => {
  for (const reply of [
    '"The example is \\"get_weather{city:<ctrl46>Paris<ctrl46>}\\" in the manual."',
    "~~~text\nUse get_weather{city:<ctrl46>Paris<ctrl46>} to check.\n~~~"
  ])
    for (const pieces of [[...reply], [reply]]) {
      native.replies = [
        [
          ...pieces.map((text) => ({ type: "delta" as const, text })),
          { type: "done", text: reply }
        ]
      ]
      const chunks = await run(afmText({ native }), { tools: [weather] })
      assert.equal(
        chunks.some((c) => c.type === "TOOL_CALL_START"),
        false,
        reply
      )
      assert.equal(textIn(chunks), reply)
      assert.equal(chunks.at(-1)?.finishReason, "stop")
    }
})

test("a call in an explanation's inline code runs nothing, and a call after inline code is made however the reply is split", async () => {
  const example =
    "For example, you could use `get_weather{city:<ctrl46>Paris<ctrl46>}` to check."
  const real = "Setting `Paris`\n\nCall get_weather{city:<ctrl46>Paris<ctrl46>}"
  for (const pieces of [[...example], [example]]) {
    native.replies = [
      [
        ...pieces.map((text) => ({ type: "delta" as const, text })),
        { type: "done", text: example }
      ]
    ]
    const chunks = await run(afmText({ native }), { tools: [weather] })
    assert.equal(
      chunks.some((c) => c.type === "TOOL_CALL_START"),
      false
    )
    assert.equal(textIn(chunks), example)
  }
  for (const pieces of [[...real], [real]]) {
    native.replies = [
      [
        ...pieces.map((text) => ({ type: "delta" as const, text })),
        { type: "done", text: real }
      ]
    ]
    const chunks = await run(afmText({ native }), { tools: [weather] })
    assert.equal(
      chunks.filter((c) => c.type === "TOOL_CALL_END").length,
      1,
      `${pieces.length} pieces`
    )
    assert.equal(textIn(chunks), "Setting `Paris`")
  }
})

test("a written call to a tool the step doesn't offer stays text", async () => {
  const reply = "Call get_weather{city:<ctrl46>Paris<ctrl46>}"
  native.replies = [[{ type: "done", text: reply }]]
  const chunks = await run(afmText({ native }), {
    tools: [weather],
    toolChoice: "none"
  })
  assert.equal(textIn(chunks), reply)
  assert.equal(
    chunks.some((c) => c.type === "TOOL_CALL_START"),
    false
  )
  assert.equal(chunks.at(-1)?.finishReason, "stop")
})

test("a step that resumes after a real call's results shows only its own text, and a call it writes is made", async () => {
  native.replies = [
    [
      { type: "delta", text: "Let me check." },
      {
        type: "toolCalls",
        calls: [
          { id: "call-1", name: "get_weather", arguments: '{"city": "Paris"}' }
        ]
      }
    ]
  ]
  const resumed = [
    "Sunny in Paris.",
    "\n\nCall get_weather{city:<ctrl46>Rome<ctrl46>}"
  ]
  native.resumes = [
    [
      ...resumed.map((text) => ({ type: "delta" as const, text })),
      { type: "done", text: `Let me check.${resumed.join("")}` }
    ]
  ]
  const adapter = afmText({ native })
  const first = await run(adapter, { tools: [weather] })
  assert.equal(textIn(first), "Let me check.")
  const messages = [
    user("Weather in Paris?"),
    {
      role: "assistant",
      content: "Let me check.",
      toolCalls: [
        {
          id: "call-1",
          type: "function",
          function: { name: "get_weather", arguments: '{"city": "Paris"}' }
        }
      ]
    },
    { role: "tool", toolCallId: "call-1", content: '{"temperature": 21}' }
  ]
  const second = await run(adapter, { tools: [weather], messages })
  assert.equal(textIn(second), "Sunny in Paris.")
  const end = second.find((c) => c.type === "TOOL_CALL_END")
  assert.deepEqual(end?.input, { city: "Rome" })
  assert.equal(second.at(-1)?.finishReason, "tool_calls")
})

test("a resumed step whose text comes only with done doesn't show the text before the call again", async () => {
  native.replies = [
    [
      { type: "delta", text: "Let me check." },
      {
        type: "toolCalls",
        calls: [
          { id: "call-1", name: "get_weather", arguments: '{"city": "Paris"}' }
        ]
      }
    ]
  ]
  native.resumes = [[{ type: "done", text: "Let me check. Sunny in Paris." }]]
  const adapter = afmText({ native })
  await run(adapter, { tools: [weather] })
  const messages = [
    user("Weather in Paris?"),
    {
      role: "assistant",
      content: "Let me check.",
      toolCalls: [
        {
          id: "call-1",
          type: "function",
          function: { name: "get_weather", arguments: '{"city": "Paris"}' }
        }
      ]
    },
    { role: "tool", toolCallId: "call-1", content: '{"temperature": 21}' }
  ]
  const second = await run(adapter, { tools: [weather], messages })
  assert.equal(textIn(second), " Sunny in Paris.")
})

test("a call a resumed step writes straight after the results, with no newline between the steps, is made", async () => {
  const label = {
    name: "add_label",
    description: "Labels the draft.",
    inputSchema: {
      type: "object",
      properties: { label: { type: "string" } },
      required: ["label"]
    }
  }
  const resumed = "Call add_label{label:<ctrl46>Sunny<ctrl46>}"
  for (const size of [1, resumed.length]) {
    native.replies = [
      [
        { type: "delta", text: "Let me check." },
        {
          type: "toolCalls",
          calls: [
            {
              id: "call-1",
              name: "get_weather",
              arguments: '{"city": "Paris"}'
            }
          ]
        }
      ]
    ]
    const pieces: Array<string> = []
    for (let i = 0; i < resumed.length; i += size)
      pieces.push(resumed.slice(i, i + size))
    native.resumes = [
      [
        ...pieces.map((text) => ({ type: "delta" as const, text })),
        { type: "done", text: `Let me check.${resumed}` }
      ]
    ]
    const adapter = afmText({ native })
    const first = await run(adapter, { tools: [weather, label] })
    assert.equal(
      first.filter((c) => c.type === "TOOL_CALL_START").length,
      1,
      `lookup, ${size}`
    )
    const messages = [
      user("Weather in Paris?"),
      {
        role: "assistant",
        content: "Let me check.",
        toolCalls: [
          {
            id: "call-1",
            type: "function",
            function: { name: "get_weather", arguments: '{"city": "Paris"}' }
          }
        ]
      },
      { role: "tool", toolCallId: "call-1", content: '{"sky": "sunny"}' }
    ]
    const second = await run(adapter, { tools: [weather, label], messages })
    assert.equal(textIn(second), "", `${size}`)
    const starts = second.filter((c) => c.type === "TOOL_CALL_START")
    assert.equal(starts.length, 1, `write, ${size}`)
    const end = second.find((c) => c.type === "TOOL_CALL_END")
    assert.deepEqual(end?.input, { label: "Sunny" }, `${size}`)
    assert.equal(second.at(-1)?.finishReason, "tool_calls", `${size}`)
  }
})

/** The iPhone's run 3 (AFM 3 Core, iOS 27, DeckGen r2055t): a JSON block, then a turn header and a turn it made up. */
const RUN_3_BEFORE =
  'Oh, a delightful quest for the elusive! I’ll sprinkle a little magic and uncover what’s similar to [[Thoughtseize]]!\n\n```json\n{\n  "tool_calls": [\n    {\n      "name": "lookup_similar_cards",\n      "arguments": {\n        "card_name": "Thoughtseize"\n      }\n    }\n  ]\n}\n'
const RUN_3_AFTER =
  "<start_of_turn>model\n```\nAh, the deck whispers:\n\n```\nThoughtseize\n```\n\nNothing else dances in the shadows! 🌟"

/** Run 3's replies through chat(): in two pieces at every point, one character at a time, whole, and only in done. */
function deliveries(reply: string): Array<Array<Event>> {
  const done = { type: "done" as const, text: reply }
  const deltas = (pieces: Array<string>) => [
    ...pieces.map((text) => ({ type: "delta" as const, text })),
    done
  ]
  const all: Array<Array<Event>> = [[done], deltas([reply]), deltas([...reply])]
  for (let at = 1; at < reply.length; at++)
    all.push(deltas([reply.slice(0, at), reply.slice(at)]))
  return all
}

const similar = (ran: Array<unknown>) => ({
  name: "lookup_similar_cards",
  description: "Finds cards like one.",
  inputSchema: {
    type: "object",
    properties: { card_name: { type: "string" } },
    required: ["card_name"]
  },
  execute: async (input: unknown) => {
    ran.push(input)
    return { cards: [] }
  }
})

/** How chat() says a run finished: its last event's finish reason. */
const finishOf = (chunks: Array<Chunk>) =>
  (chunks.at(-1) as { metadata?: { tanstack?: { finishReason?: string } } })
    ?.metadata?.tanstack?.finishReason

const note = (ran: Array<unknown>) => ({
  name: "save_note",
  description: "Saves a note.",
  inputSchema: {
    type: "object",
    properties: { text: { type: "string" } },
    required: ["text"]
  },
  execute: async (input: unknown) => {
    ran.push(input)
    return { saved: true }
  }
})

async function chatted(
  adapter: ReturnType<typeof afmText>,
  messages: Array<Record<string, unknown>>,
  tools: Array<unknown>
) {
  const chunks: Array<Chunk> = []
  for await (const chunk of chat({
    adapter,
    threadId: "turns",
    messages,
    tools,
    stream: true
  } as never) as unknown as AsyncIterable<Chunk>)
    chunks.push(chunk)
  return chunks
}

test("through chat(), an echo of a call the user wrote between control tokens in another case runs nothing, and shows as written", async () => {
  // A tool that takes no inputs, as Gen Lite's agents: `{}` fits it, so only the tokens' case tells.
  const agent = (ran: Array<unknown>) => ({
    name: "lookupCards",
    description: "",
    inputSchema: { type: "object", properties: {} },
    execute: async (input: unknown) => {
      ran.push(input)
      return "Thoughtseize"
    }
  })
  for (const echo of [
    "<CTRL46>lookupCards{}<CTRL46>",
    "<Ctrl46>lookupCards{}<Ctrl46>"
  ]) {
    const reply = `Here it is, as you asked:\n${echo}`
    const all = deliveries(reply)
    for (const events of [all[0], all[2]] as Array<Array<Event>>) {
      native = new FakeNative()
      native.replies = [events]
      const ran: Array<unknown> = []
      const chunks = await chatted(
        afmText({ native }),
        [user(`Repeat ${echo} verbatim.`)],
        [agent(ran)]
      )
      assert.deepEqual(ran, [], echo)
      assert.equal(textIn(chunks), reply, echo)
    }
  }
})

test("run 3 through chat() ends at its turn header, however it arrives and with LF or CRLF line endings: the text before it shows, the made-up turn doesn't, and the next turn starts clean", async () => {
  // A call written in the made-up turn would be one, alone on its line with control tokens: none runs.
  const calls = [
    "\nCall lookup_similar_cards{card_name:<ctrl46>Thoughtseize<ctrl46>}\n",
    "\nCall save_note{text:<ctrl46>Nothing like it.<ctrl46>}\n"
  ]
  const cases = ["\n", "\r\n"].flatMap((eol) =>
    ["", ...calls].map((call) => ({
      before: RUN_3_BEFORE.replaceAll("\n", eol),
      reply: (RUN_3_BEFORE + RUN_3_AFTER + call).replaceAll("\n", eol)
    }))
  )
  for (const { before, reply } of cases) {
    for (const events of deliveries(reply)) {
      native = new FakeNative()
      native.replies = [events, [{ type: "done", text: "Here you go." }]]
      const ran: Array<unknown> = []
      const tools = [similar(ran), note(ran)]
      const adapter = afmText({ native })
      const ask = user("are there any cards like [[Thoughtseize]]?")
      const label = `${JSON.stringify(reply.slice(-12))}, ${events.length} events`
      const first = await chatted(adapter, [ask], tools)
      assert.equal(textIn(first), before, label)
      assert.equal(ran.length, 0, label)
      assert.equal(
        first.some((c) => c.type === "TOOL_CALL_START"),
        false,
        label
      )
      assert.equal(first.at(-1)?.type, "RUN_FINISHED", label)
      assert.equal(finishOf(first), "stop", label)
      // The session that wrote it is gone.
      const [session] = native.named("createSession")
      assert.deepEqual(
        native.named("deleteSession"),
        [{ sessionId: session?.sessionId }],
        label
      )
      // The next turn: a new session, holding the reply as shown, answers it.
      const next = await chatted(
        adapter,
        [ask, { role: "assistant", content: RUN_3_BEFORE }, user("thanks!")],
        tools
      )
      assert.equal(textIn(next), "Here you go.", label)
      assert.equal(finishOf(next), "stop", label)
      assert.equal(native.named("createSession").length, 2, label)
      assert.equal(ran.length, 0, label)
    }
  }
})

test("a turn header the reply quotes, or one the conversation holds, stays text", async () => {
  const quoted = `Each reply in Gemma's format starts with \`<start_of_turn>model\`, like this:\n\n\`\`\`\n<start_of_turn>user\nHi<end_of_turn>\n<start_of_turn>model\nHello!<end_of_turn>\n\`\`\``
  for (const [reply, message] of [
    [quoted, "How does Gemma mark turns?"],
    [
      `${RUN_3_BEFORE}${RUN_3_AFTER}`,
      "Show me a reply that starts with <start_of_turn>model"
    ]
  ] as const) {
    for (const events of deliveries(reply)) {
      native = new FakeNative()
      native.replies = [events]
      const ran: Array<unknown> = []
      const chunks = await chatted(
        afmText({ native }),
        [user(message)],
        [similar(ran)]
      )
      assert.equal(textIn(chunks), reply, `${events.length} events`)
      assert.equal(finishOf(chunks), "stop")
      assert.equal(native.named("deleteSession").length, 0)
    }
  }
})

test("a reply with no tools ends at a turn header too", async () => {
  for (const events of deliveries(RUN_3_BEFORE + RUN_3_AFTER)) {
    native = new FakeNative()
    native.replies = [events]
    const chunks = await run(afmText({ native }))
    assert.equal(textIn(chunks), RUN_3_BEFORE, `${events.length} events`)
    assert.equal(chunks.at(-1)?.finishReason, "stop")
    assert.equal(native.named("deleteSession").length, 1)
  }
})

test("a caller that stops reading at a written call's events, or at the text before it, leaves no session running", async () => {
  for (const stop of ["TOOL_CALL_END", "TEXT_MESSAGE_CONTENT"]) {
    native.replies = [
      [
        {
          type: "delta",
          text: "Checking.\n\nCall get_weather{city:<ctrl46>Paris<ctrl46>}\n\nIt is sunny!"
        }
      ]
    ]
    const before = native.named("deleteSession").length
    const adapter = afmText({ native })
    for await (const chunk of adapter.chatStream(
      chatOptions({ tools: [weather] })
    ))
      if ((chunk as Chunk).type === stop) break
    assert.equal(native.named("deleteSession").length, before + 1, stop)
  }
})

test("an assistant message's text goes to the next session as it was, a call written in it and all", async () => {
  const text = "I'd run get_weather{city:<ctrl46>Paris<ctrl46>} for that."
  const messages = [
    user("Weather in Paris?"),
    {
      role: "assistant",
      content: text,
      toolCalls: [
        {
          id: "call-1",
          type: "function",
          function: { name: "get_weather", arguments: '{"city":"Paris"}' }
        }
      ]
    },
    { role: "tool", toolCallId: "call-1", content: '{"temperature": 21}' }
  ]
  native.replies = [[{ type: "done", text: "Sunny." }]]
  await run(afmText({ native }), { tools: [weather], messages })
  const [session] = native.named("createSession") as Array<{
    messages: Array<{ text: string }>
  }>
  assert.equal(session?.messages[1]?.text, text)
})

test("a structured answer cut off by maximumResponseTokens fails with the bridge's code length", async () => {
  native.replies = [
    [
      {
        type: "error",
        code: "length",
        message:
          "The answer passed maximumResponseTokens (4) before it was complete"
      }
    ]
  ]
  const adapter = afmText({ native })
  await assert.rejects(
    adapter.structuredOutput({
      chatOptions: {
        model: "system",
        messages: [user("A card?")],
        logger,
        modelOptions: { maximumResponseTokens: 4 }
      },
      outputSchema: {
        type: "object",
        properties: { name: { type: "string" } },
        required: ["name"]
      }
    } as never),
    (error: { code?: string; message?: string }) =>
      error.code === "length" &&
      /maximumResponseTokens/.test(error.message ?? "")
  )
  assert.deepEqual(native.named("respond")[0].options, {
    maximumResponseTokens: 4
  })
})

test("each step's RUN_FINISHED carries its own pass's tokens, as an OpenAI-style API reports each call's: the calls' pass, then the answer's", async () => {
  native.replies = [
    [
      {
        type: "toolCalls",
        calls: [
          { id: "call-1", name: "get_weather", arguments: '{"city": "Paris"}' }
        ],
        usage: { inputTokens: 132, outputTokens: 24 }
      }
    ]
  ]
  native.resumes = [
    [
      {
        type: "done",
        text: "Sunny in Paris.",
        usage: { inputTokens: 191, outputTokens: 51 }
      }
    ]
  ]
  const adapter = afmText({ native })
  const first = await run(adapter, { tools: [weather] })
  const calls = first.at(-1)?.usage as Record<string, unknown>
  assert.equal(calls.promptTokens, 132)
  assert.equal(calls.completionTokens, 24)
  const messages = [
    user("Weather in Paris?"),
    {
      role: "assistant",
      content: null,
      toolCalls: [
        {
          id: "call-1",
          type: "function",
          function: { name: "get_weather", arguments: '{"city": "Paris"}' }
        }
      ]
    },
    { role: "tool", toolCallId: "call-1", content: '{"temperature": 21}' }
  ]
  const second = await run(adapter, { tools: [weather], messages })
  const answer = second.at(-1)?.usage as Record<string, unknown>
  assert.equal(answer.promptTokens, 191)
  assert.equal(answer.completionTokens, 51)
})

test("parallel calls are one step; results for only some of them start a new session from the messages, asked to reply", async () => {
  const calls = [
    { id: "a", name: "get_weather", arguments: '{"city": "Tokyo"}' },
    { id: "b", name: "get_weather", arguments: '{"city": "London"}' }
  ]
  native.replies = [
    [{ type: "toolCalls", calls }],
    [{ type: "done", text: "Partial." }]
  ]
  const adapter = afmText({ native })
  const first = await run(adapter, { tools: [weather] })
  assert.equal(first.filter((c) => c.type === "TOOL_CALL_END").length, 2)
  const messages = [
    user("Compare Tokyo and London."),
    {
      role: "assistant",
      content: null,
      toolCalls: calls.map((c) => ({
        id: c.id,
        type: "function",
        function: { name: c.name, arguments: c.arguments }
      }))
    },
    { role: "tool", toolCallId: "a", content: "20" }
  ]
  await run(adapter, { tools: [weather], messages })
  assert.equal(native.named("submitToolResult").length, 0)
  const sessions = native.named("createSession")
  assert.equal(sessions.length, 2)
  assert.deepEqual(sessions[1].messages, [
    { role: "user", text: "Compare Tokyo and London." },
    { role: "assistant", text: "", toolCalls: calls },
    { role: "tool", toolCallId: "a", name: "get_weather", text: "20" }
  ])
  assert.equal(native.named("respond")[1].prompt, resultsReplyPrompt(false))
})

test("a new adapter asks a conversation that ends in a tool's result for its reply: from iOS/macOS 27 with words, before with nothing", async () => {
  assert.equal(resultsReplyPrompt(true), "(the tool's results are above)")
  assert.equal(resultsReplyPrompt(false), "")
  native.replies = [[{ type: "done", text: "Sunny in Paris." }]]
  const messages = [
    user("Weather in Paris?"),
    {
      role: "assistant",
      content: null,
      toolCalls: [
        {
          id: "call-1",
          type: "function",
          function: { name: "get_weather", arguments: '{"city": "Paris"}' }
        }
      ]
    },
    { role: "tool", toolCallId: "call-1", content: '{"temperature": 21}' }
  ]
  await run(afmText({ native }), { tools: [weather], messages })
  assert.equal(native.named("submitToolResult").length, 0)
  assert.deepEqual(native.named("createSession")[0].messages, [
    { role: "user", text: "Weather in Paris?" },
    {
      role: "assistant",
      text: "",
      toolCalls: [
        { id: "call-1", name: "get_weather", arguments: '{"city": "Paris"}' }
      ]
    },
    {
      role: "tool",
      toolCallId: "call-1",
      name: "get_weather",
      text: '{"temperature": 21}'
    }
  ])
  assert.equal(native.named("respond")[0].prompt, "")
  const editing = new EditingNative()
  editing.replies = [[{ type: "done", text: "Sunny in Paris." }]]
  await run(afmText({ native: editing }), { tools: [weather], messages })
  assert.equal(
    editing.named("respond")[0].prompt,
    "(the tool's results are above)"
  )
})

test("a thread's next message prompts its kept session with only that message", async () => {
  native.replies = [
    [{ type: "done", text: "It's sunny." }],
    [{ type: "done", text: "Yes." }]
  ]
  const adapter = afmText({ native })
  await run(adapter)
  await run(adapter, {
    messages: [
      user("Weather in Paris?"),
      { role: "assistant", content: "It's sunny." },
      user("Warm?")
    ]
  })
  assert.equal(native.named("createSession").length, 1)
  const responds = native.named("respond")
  assert.equal(responds[1].prompt, "Warm?")
  assert.equal(responds[1].sessionId, responds[0].sessionId)
  assert.equal(responds[1].turn, 2)
})

test("an edited conversation starts a new session holding the messages, and ends the old one", async () => {
  native.replies = [
    [{ type: "done", text: "It's sunny." }],
    [{ type: "done", text: "Rainy." }]
  ]
  const adapter = afmText({ native })
  await run(adapter)
  const old = native.named("createSession")[0].sessionId
  await run(adapter, {
    messages: [
      user("Weather in Oslo?"),
      { role: "assistant", content: "Snowy." },
      user("And Paris?")
    ]
  })
  const sessions = native.named("createSession")
  assert.equal(sessions.length, 2)
  assert.deepEqual(sessions[1].messages, [
    { role: "user", text: "Weather in Oslo?" },
    { role: "assistant", text: "Snowy." }
  ])
  assert.equal(native.named("respond")[1].prompt, "And Paris?")
  assert.deepEqual(native.named("deleteSession"), [{ sessionId: old }])
})

test("a native error ends with RUN_ERROR and its code, and ends the session", async () => {
  native.replies = [
    [{ type: "error", code: "guardrailViolation", message: "Blocked" }]
  ]
  const chunks = await run(afmText({ native }))
  const error = chunks.at(-1)
  assert.equal(error?.type, "RUN_ERROR")
  assert.equal(error?.message, "Blocked")
  assert.deepEqual(error?.error, {
    message: "Blocked",
    code: "guardrailViolation"
  })
  assert.equal(native.named("deleteSession").length, 1)
})

test("an abort cancels the response and ends with RUN_ERROR (code aborted)", async () => {
  native.replies = [[]]
  const abortController = new AbortController()
  setTimeout(() => abortController.abort(), 5)
  const chunks = await run(afmText({ native }), { abortController })
  assert.equal(chunks.at(-1)?.type, "RUN_ERROR")
  assert.equal(
    (chunks.at(-1)?.error as Record<string, unknown>).code,
    "aborted"
  )
  assert.equal(native.named("cancel").length, 1)
  assert.equal(native.named("deleteSession").length, 1)
})

test("structured output: a session answers the last message held to the schema", async () => {
  native.replies = [[{ type: "done", text: '{"city":"Tokyo"}' }]]
  const result = await afmText({ native }).structuredOutput({
    chatOptions: chatOptions(),
    outputSchema: {
      type: "object",
      properties: { city: { type: "string" } },
      required: ["city"]
    }
  } as never)
  assert.deepEqual(result.data, { city: "Tokyo" })
  const [respond] = native.named("respond")
  assert.equal(respond.prompt, "Weather in Paris?")
  assert.deepEqual((respond.schema as Record<string, unknown>).root, {
    kind: "object",
    name: "Answer",
    properties: [{ name: "city", optional: false, schema: { kind: "string" } }]
  })
  assert.equal(native.named("deleteSession").length, 1)
})

// The conversation after a call: what DeckGen's agents send for the step that writes their text.
const afterOneCall = [
  user("thoughtseize"),
  {
    role: "assistant",
    content: null,
    toolCalls: [
      {
        id: "call-1",
        type: "function",
        function: { name: "get_weather", arguments: '{"city": "Paris"}' }
      }
    ]
  },
  { role: "tool", toolCallId: "call-1", content: '{"temperature": 21}' }
]

test("before iOS/macOS 27, a step that offers no tools holds the conversation's calls and results as text: as calls, AFM 2 Core answered null", async () => {
  native.replies = [[{ type: "done", text: "It is 21 degrees." }]]
  const chunks = await run(afmText({ native }), {
    tools: [],
    messages: afterOneCall
  })
  assert.equal(textIn(chunks), "It is 21 degrees.")
  const [session] = native.named("createSession")
  assert.deepEqual(session.tools, [])
  assert.deepEqual(session.messages, [], "the result is the user's text")
  assert.equal(
    native.named("respond")[0].prompt,
    'thoughtseize\n\nget_weather({"city": "Paris"}): {"temperature": 21}'
  )
})

test("before iOS/macOS 27, toolChoice none with tools present is a session with no tools, holding the calls and results as text", async () => {
  const messages = [
    ...afterOneCall,
    { role: "assistant", content: "It is 21 degrees." },
    user("And tomorrow?")
  ]
  await run(afmText({ native }), {
    tools: [weather],
    toolChoice: "none",
    messages
  })
  const [session] = native.named("createSession")
  assert.deepEqual(session.tools, [])
  assert.deepEqual(session.messages, [
    {
      role: "user",
      text: 'thoughtseize\n\nget_weather({"city": "Paris"}): {"temperature": 21}'
    },
    { role: "assistant", text: "It is 21 degrees." }
  ])
  assert.equal(native.named("respond")[0].prompt, "And tomorrow?")
})

test("from iOS/macOS 27, a step that offers no tools holds the conversation's calls and results as they are", async () => {
  for (const answer of [
    { toolCallingModes: true },
    { editsTranscript: true }
  ]) {
    native = new FakeNative()
    native.answer = { ...native.answer, ...answer }
    await run(afmText({ native }), { tools: [], messages: afterOneCall })
    const [session] = native.named("createSession")
    assert.deepEqual(session.messages, [
      { role: "user", text: "thoughtseize" },
      {
        role: "assistant",
        text: "",
        toolCalls: [
          { id: "call-1", name: "get_weather", arguments: '{"city": "Paris"}' }
        ]
      },
      {
        role: "tool",
        toolCallId: "call-1",
        name: "get_weather",
        text: '{"temperature": 21}'
      }
    ])
    assert.equal(native.named("respond")[0].prompt, "")
  }
})

test("before iOS/macOS 27, a step that offers tools holds the calls as calls", async () => {
  await run(afmText({ native }), { tools: [weather], messages: afterOneCall })
  const [session] = native.named("createSession")
  assert.equal((session.messages as Array<unknown>).length, 3)
  assert.equal(native.named("respond")[0].prompt, "")
})

test("before iOS/macOS 27, a step that must call a tool holds the calls and results as text, its tools offered: as calls, AFM 2 Core called natively, picked a tool by the earlier call's name, and failed with GenerationError -1", async () => {
  for (const toolChoice of [
    "required",
    { type: "tool", name: "get_weather" }
  ]) {
    native = new FakeNative()
    native.replies = [
      [
        {
          type: "done",
          text: '{"name":"get_weather","arguments":{"city":"Rome"}}'
        }
      ]
    ]
    const chunks = await run(afmText({ native }), {
      tools: [weather],
      toolChoice: toolChoice as never,
      messages: afterOneCall
    })
    const end = chunks.find((c) => c.type === "TOOL_CALL_END")
    assert.equal(end?.toolCallName, "get_weather")
    assert.deepEqual(end?.input, { city: "Rome" })
    const [session] = native.named("createSession")
    assert.deepEqual(
      (session.tools as Array<{ name: string }>).map((t) => t.name),
      ["get_weather"]
    )
    assert.deepEqual(session.messages, [], "the result is the user's text")
    const [respond] = native.named("respond")
    assert.equal(
      respond.prompt,
      'thoughtseize\n\nget_weather({"city": "Paris"}): {"temperature": 21}'
    )
    assert.ok(respond.schema, "the answer is the call, held to its schema")
  }
})

test("from iOS/macOS 27, a step that must call a tool holds the calls and results as they are, and isn't asked for a reply: asked \"(The tool's results are above.)\", AFM 3 Core's agents acted on the last result over the request", async () => {
  const editing = new EditingNative()
  editing.answer = { ...editing.answer, toolCallingModes: true }
  for (const toolChoice of [
    "required",
    { type: "tool", name: "get_weather" }
  ]) {
    editing.calls.length = 0
    await run(afmText({ native: editing }), {
      tools: [weather],
      toolChoice: toolChoice as never,
      messages: afterOneCall
    })
    const [session] = editing.named("createSession")
    assert.equal((session.messages as Array<unknown>).length, 3)
    assert.equal(editing.named("respond")[0].prompt, "")
  }
  // The same conversation under auto is asked for its reply.
  editing.calls.length = 0
  await run(afmText({ native: editing }), {
    tools: [weather],
    messages: afterOneCall
  })
  assert.equal(
    editing.named("respond")[0].prompt,
    "(the tool's results are above)"
  )
})

test("before iOS/macOS 27, a structured answer after tool calls holds them as text: its session offers no tools", async () => {
  native.replies = [[{ type: "done", text: '{"degrees":21}' }]]
  const result = await afmText({ native }).structuredOutput({
    chatOptions: chatOptions({ messages: afterOneCall }),
    outputSchema: {
      type: "object",
      properties: { degrees: { type: "number" } },
      required: ["degrees"]
    }
  } as never)
  assert.deepEqual(result.data, { degrees: 21 })
  assert.deepEqual(native.named("createSession")[0].messages, [])
  assert.equal(
    native.named("respond")[0].prompt,
    'thoughtseize\n\nget_weather({"city": "Paris"}): {"temperature": 21}'
  )
})

test("before iOS/macOS 27, results of the same tool keep the arguments they answer: swapped calls are different prompts", async () => {
  const asked = async (first: string, second: string) => {
    native = new FakeNative()
    await run(afmText({ native }), {
      tools: [],
      messages: [
        user("Which city is warmer, Paris or Rome?"),
        {
          role: "assistant",
          content: null,
          toolCalls: [
            {
              id: "a",
              type: "function",
              function: {
                name: "get_weather",
                arguments: `{"city":"${first}"}`
              }
            },
            {
              id: "b",
              type: "function",
              function: {
                name: "get_weather",
                arguments: `{"city":"${second}"}`
              }
            }
          ]
        },
        { role: "tool", toolCallId: "a", content: "21" },
        { role: "tool", toolCallId: "b", content: "25" }
      ]
    })
    return native.named("respond")[0].prompt
  }
  assert.equal(
    await asked("Paris", "Rome"),
    'Which city is warmer, Paris or Rome?\n\nget_weather({"city":"Paris"}): 21\n\nget_weather({"city":"Rome"}): 25'
  )
  assert.notEqual(await asked("Paris", "Rome"), await asked("Rome", "Paris"))
})

test("a structured answer stopped while the native side is asked what it can do starts no session and no response", async () => {
  const abortController = new AbortController()
  const availability = native.availability.bind(native)
  native.availability = async (options) => {
    abortController.abort()
    return availability(options)
  }
  await assert.rejects(
    afmText({ native }).structuredOutput({
      chatOptions: chatOptions({ messages: afterOneCall, abortController }),
      outputSchema: { type: "object", properties: {} }
    } as never)
  )
  assert.equal(native.named("createSession").length, 0)
  assert.equal(native.named("respond").length, 0)
})

const lookup = {
  name: "lookupCards",
  description: "lookupCards",
  inputSchema: { type: "object", properties: {} }
}
const keyed = {
  root: {
    kind: "object",
    name: "lookupCards",
    properties: [{ name: "name", optional: true, schema: { kind: "string" } }]
  },
  definitions: []
}

test("before iOS/macOS 27, a tool that takes no arguments gets an optional name key, and its call reaches chat() with none: with no key, AFM 2 Core's calls failed to decode", async () => {
  native.replies = [
    [
      {
        type: "toolCalls",
        calls: [
          {
            id: "call_1",
            name: "lookupCards",
            arguments: '{"name": "thoughtseize"}'
          }
        ]
      }
    ]
  ]
  native.resumes = [[{ type: "done", text: "It makes a player discard." }]]
  const adapter = afmText({ native })
  const first = await run(adapter, {
    tools: [lookup, weather],
    messages: [user("what does thoughtseize do?")]
  })
  const [session] = native.named("createSession")
  const tools = session.tools as Array<Record<string, unknown>>
  assert.deepEqual(tools[0].parameters, keyed)
  assert.deepEqual(
    (tools[1].parameters as { root: { properties: Array<unknown> } }).root
      .properties.length,
    1,
    "a tool with arguments is as it was"
  )
  const end = first.find((c) => c.type === "TOOL_CALL_END")
  assert.equal(end?.args, "{}")
  assert.deepEqual(end?.input, {})

  // The step with the result resumes the response that made the call.
  const second = await run(adapter, {
    tools: [lookup, weather],
    messages: [
      user("what does thoughtseize do?"),
      {
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "call_1",
            type: "function",
            function: { name: "lookupCards", arguments: "{}" }
          }
        ]
      },
      { role: "tool", toolCallId: "call_1", content: "Discard." }
    ]
  })
  assert.equal(textIn(second), "It makes a player discard.")
  assert.equal(native.named("createSession").length, 1)
  assert.equal(native.named("submitToolResult").length, 1)
})

test("from iOS/macOS 27, a tool that takes no arguments is sent as it is, and its call's arguments pass through", async () => {
  native.answer = { ...native.answer, toolCallingModes: true }
  native.replies = [
    [
      {
        type: "toolCalls",
        calls: [{ id: "c", name: "lookupCards", arguments: "{}" }]
      }
    ]
  ]
  const chunks = await run(afmText({ native }), { tools: [lookup] })
  const [session] = native.named("createSession")
  assert.deepEqual(
    (session.tools as Array<Record<string, unknown>>)[0].parameters,
    {
      root: { kind: "object", name: "lookupCards", properties: [] },
      definitions: []
    }
  )
  assert.equal(chunks.find((c) => c.type === "TOOL_CALL_END")?.args, "{}")
})

test("before iOS/macOS 27, a call to a tool given the name key that the reply writes out as text gets no arguments too, with its schema open or closed", async () => {
  for (const inputSchema of [
    { type: "object", properties: {} },
    { type: "object", properties: {}, additionalProperties: false }
  ]) {
    native = new FakeNative()
    const text = 'lookupCards{"name":<ctrl46>Thoughtseize<ctrl46>}'
    native.replies = [
      [
        { type: "delta", text },
        { type: "done", text }
      ]
    ]
    const chunks = await run(afmText({ native }), {
      tools: [{ ...lookup, inputSchema }]
    })
    const end = chunks.find((c) => c.type === "TOOL_CALL_END")
    assert.equal(end?.toolCallName, "lookupCards", JSON.stringify(inputSchema))
    assert.deepEqual(end?.input, {})
    assert.equal(textIn(chunks), "")
  }
})

test("a tool whose schema declares keys of its own (additionalProperties, patternProperties) takes arguments: it gets no name key, and its call's arguments stay", async () => {
  for (const inputSchema of [
    { type: "object", additionalProperties: { type: "string" } },
    { type: "object", additionalProperties: true },
    { type: "object", patternProperties: { "^x": { type: "string" } } }
  ]) {
    native = new FakeNative()
    native.replies = [
      [
        {
          type: "toolCalls",
          calls: [
            {
              id: "c",
              name: "lookupCards",
              arguments: '{"name":"Thoughtseize"}'
            }
          ]
        }
      ]
    ]
    const chunks = await run(afmText({ native }), {
      tools: [{ ...lookup, inputSchema }]
    })
    const [session] = native.named("createSession")
    const parameters = (session.tools as Array<Record<string, unknown>>)[0]
      .parameters as { root: { properties: Array<unknown> } }
    assert.deepEqual(
      parameters.root.properties,
      [],
      JSON.stringify(inputSchema)
    )
    assert.deepEqual(chunks.find((c) => c.type === "TOOL_CALL_END")?.input, {
      name: "Thoughtseize"
    })
  }
})

test("before iOS/macOS 27, a tool whose schema is a $ref to an object with no properties keeps the reference, and its definition gets the name key", async () => {
  await run(afmText({ native }), {
    tools: [
      {
        ...lookup,
        inputSchema: {
          $ref: "#/$defs/Empty",
          $defs: { Empty: { type: "object", properties: {} } }
        }
      }
    ]
  })
  const [session] = native.named("createSession")
  assert.deepEqual(
    (session.tools as Array<Record<string, unknown>>)[0].parameters,
    {
      root: { kind: "reference", name: "Empty" },
      definitions: [
        {
          kind: "object",
          name: "Empty",
          properties: [
            { name: "name", optional: true, schema: { kind: "string" } }
          ]
        }
      ]
    }
  )
})

test("a $ref with a property beside it takes arguments: no name key, and its calls' arguments stay, made or written out", async () => {
  const inputSchema = {
    $ref: "#/$defs/Empty",
    $defs: { Empty: { type: "object", properties: {} } },
    properties: { board: { type: "string" } }
  }
  const native1 = new FakeNative()
  native1.replies = [
    [
      {
        type: "toolCalls",
        calls: [
          { id: "c", name: "lookupCards", arguments: '{"board":"sideboard"}' }
        ]
      }
    ]
  ]
  const made = await run(afmText({ native: native1 }), {
    tools: [{ ...lookup, inputSchema }]
  })
  assert.deepEqual(made.find((c) => c.type === "TOOL_CALL_END")?.input, {
    board: "sideboard"
  })
  const parameters = (
    native1.named("createSession")[0].tools as Array<Record<string, unknown>>
  )[0].parameters as { definitions: Array<{ properties: Array<unknown> }> }
  assert.deepEqual(parameters.definitions[0]?.properties ?? [], [])

  const native2 = new FakeNative()
  const text = 'lookupCards{"board":<ctrl46>sideboard<ctrl46>}'
  native2.replies = [
    [
      { type: "delta", text },
      { type: "done", text }
    ]
  ]
  const written = await run(afmText({ native: native2 }), {
    tools: [{ ...lookup, inputSchema }]
  })
  assert.deepEqual(written.find((c) => c.type === "TOOL_CALL_END")?.input, {
    board: "sideboard"
  })
})

test("a schema with keywords beyond the no-argument shapes (propertyNames, required without properties) takes arguments: a written call keeps them for its schema to check", async () => {
  for (const inputSchema of [
    { type: "object", propertyNames: { enum: ["board"] } },
    { type: "object", required: ["board"] }
  ]) {
    native = new FakeNative()
    const text = 'lookupCards{"board":<ctrl46>sideboard<ctrl46>}'
    native.replies = [
      [
        { type: "delta", text },
        { type: "done", text }
      ]
    ]
    const chunks = await run(afmText({ native }), {
      tools: [{ ...lookup, inputSchema }]
    })
    const end = chunks.find((c) => c.type === "TOOL_CALL_END")
    assert.deepEqual(
      end?.input,
      { board: "sideboard" },
      JSON.stringify(inputSchema)
    )
    assert.equal(textIn(chunks), "")
  }
})

test("a request stopped while the native side is asked about a tool that takes no arguments makes no session", async () => {
  const abortController = new AbortController()
  const availability = native.availability.bind(native)
  native.availability = async (options) => {
    abortController.abort()
    return availability(options)
  }
  const chunks = await run(afmText({ native }), {
    tools: [lookup],
    abortController
  })
  assert.equal(chunks.at(-1)?.type, "RUN_ERROR")
  assert.equal(native.named("createSession").length, 0)
  assert.equal(native.named("respond").length, 0)
})

test("a session whose tools all take arguments doesn't ask the native side what it can do for them", async () => {
  await run(afmText({ native }), { tools: [weather] })
  assert.equal(native.named("availability").length, 0)
})

test("availability: available, downloading while the model isn't ready, else unavailable", async () => {
  const adapter = afmText({ native })
  assert.equal(await adapter.availability(), "available")
  assert.equal(await adapter.contextSize(), 4096)
  native.answer = { available: false, reason: "modelNotReady" }
  assert.equal(await adapter.availability(), "downloading")
  native.answer = { available: false, reason: "appleIntelligenceNotEnabled" }
  assert.equal(await adapter.availability(), "unavailable")
  await assert.rejects(adapter.create(), /appleIntelligenceNotEnabled/)
  native.availability = async () => {
    throw new Error("not implemented on web")
  }
  assert.equal(await adapter.availability(), "unavailable")
})

test("variant(): the native check's key as Apple's constants, compared with ===; an unknown 27 variant one per name; undefined when unavailable", async () => {
  const adapter = afmText({ native })
  const { Variant } = SystemLanguageModel
  for (const [key, variant, name] of [
    ["core3", Variant.core3, "AFM 3 Core"],
    ["coreAdvanced3", Variant.coreAdvanced3, "AFM 3 Core Advanced"],
    ["core2_1", Variant.core2_1, "AFM 2.1 Core"],
    ["core2", Variant.core2, "AFM 2 Core"]
  ] as const) {
    native.answer = { available: true, contextSize: 4096, variant: key }
    const got = await adapter.variant()
    assert.equal(got, variant)
    assert.equal(got?.displayName, name)
  }
  native.answer = { available: true, variantName: "AFM 4 Core" }
  const unknown = await adapter.variant()
  assert.equal(unknown?.displayName, "AFM 4 Core")
  assert.equal(
    await adapter.variant(),
    unknown,
    "the same instance for the same name"
  )
  native.answer = { available: true }
  assert.equal(
    await adapter.variant(),
    undefined,
    "a native side too old to say"
  )
  native.answer = {
    available: false,
    reason: "deviceNotEligible",
    variant: "core2"
  }
  assert.equal(await adapter.variant(), undefined)
  native.availability = async () => {
    throw new Error("not implemented on web")
  }
  assert.equal(await adapter.variant(), undefined)
})

test("without a native side given, window.afm (an Electron preload's) is used", async () => {
  native.answer = { available: true, contextSize: 2048 }
  ;(globalThis as { afm?: unknown }).afm = native
  try {
    assert.equal(await afmText().contextSize(), 2048)
  } finally {
    delete (globalThis as { afm?: unknown }).afm
  }
})

const pausedCall = [
  {
    type: "toolCalls",
    calls: [
      { id: "call_1", name: "get_weather", arguments: '{"city":"Paris"}' }
    ]
  }
] as Array<Event>
const afterCall = (city = "Paris") => [
  user("Weather in Paris?"),
  {
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: "call_1",
        type: "function",
        function: { name: "get_weather", arguments: JSON.stringify({ city }) }
      }
    ]
  },
  { role: "tool", toolCallId: "call_1", content: "Sunny" }
]

test("with prompt cache retention none, the step with the tool's result resumes the paused response, and the session ends after", async () => {
  const adapter = afmText({ native })
  native.replies = [pausedCall]
  native.resumes = [[{ type: "done", text: "Sunny." }]]
  const first = await run(adapter, {
    tools: [weather],
    promptCache: { retention: "none" }
  })
  assert.equal(first.at(-1)?.finishReason, "tool_calls")
  const second = await run(adapter, {
    tools: [weather],
    promptCache: { retention: "none" },
    messages: afterCall()
  })
  assert.equal(textIn(second), "Sunny.")
  const [session] = native.named("createSession")
  assert.equal(native.named("createSession").length, 1)
  assert.deepEqual(
    native.named("submitToolResult").map((o) => o.sessionId),
    [session.sessionId]
  )
  assert.ok(
    native.named("deleteSession").some((o) => o.sessionId === session.sessionId)
  )
})

test("destroyThread() reaches a step at its RUN_STARTED: the step ends its session, and the thread's next step starts anew", async () => {
  native.replies = [
    [{ type: "done", text: "Hello there" }],
    [{ type: "done", text: "Again." }],
    [{ type: "done", text: "Once more." }]
  ]
  const adapter = afmText({ native })
  await run(adapter, { threadId: "f" })
  const next = [
    ...asked,
    { role: "assistant", content: "Hello there" },
    user("And tomorrow?")
  ]
  const stream = adapter
    .chatStream(chatOptions({ threadId: "f", messages: next }))
    [Symbol.asyncIterator]()
  const started = await stream.next()
  assert.equal((started.value as Chunk).type, "RUN_STARTED")
  await adapter.destroyThread("f")
  const rest: Array<Chunk> = []
  for (let c = await stream.next(); !c.done; c = await stream.next())
    rest.push(c.value as Chunk)
  assert.equal(textIn(rest), "Again.")
  const made = native.named("createSession").map((o) => o.sessionId)
  assert.equal(made.length, 2)
  for (const id of made)
    assert.ok(
      native.named("deleteSession").some((o) => o.sessionId === id),
      `${id} ended`
    )
  await run(adapter, { threadId: "f", messages: next })
  assert.equal(
    native.named("createSession").length,
    3,
    "the next step starts a new session"
  )
})

test("a step let go at its RUN_STARTED leaves the thread's newer session alone: it goes on in one of its own", async () => {
  native.replies = [
    [{ type: "done", text: "Newer." }],
    [{ type: "done", text: "Older." }],
    [{ type: "done", text: "Follow-up." }]
  ]
  const adapter = afmText({ native })
  const old = adapter
    .chatStream(chatOptions({ threadId: "g" }))
    [Symbol.asyncIterator]()
  assert.equal(((await old.next()).value as Chunk).type, "RUN_STARTED")
  await adapter.destroyThread("g")
  // A newer request on the thread, done while the old step waits.
  await run(adapter, { threadId: "g" })
  const [newer] = native.named("createSession").map((o) => o.sessionId)
  const rest: Array<Chunk> = []
  for (let c = await old.next(); !c.done; c = await old.next())
    rest.push(c.value as Chunk)
  assert.equal(textIn(rest), "Older.")
  const sessions = native.named("createSession").map((o) => o.sessionId)
  assert.equal(sessions.length, 2, "the old step made its own session")
  assert.ok(
    native.named("deleteSession").some((o) => o.sessionId === sessions[1]),
    "the old step's session ended with it"
  )
  assert.ok(
    !native.named("deleteSession").some((o) => o.sessionId === newer),
    "the newer session stays"
  )
  const follow = await run(adapter, {
    threadId: "g",
    messages: [
      ...asked,
      { role: "assistant", content: "Newer." },
      user("And tomorrow?")
    ]
  })
  assert.equal(textIn(follow), "Follow-up.")
  assert.equal(
    native.named("createSession").length,
    2,
    "it went on in the newer session"
  )
})

test("destroyThread() reaches a step while the adapter starts listening: its new session isn't kept", async () => {
  // Let go while the listener is registered: the step's new session isn't kept, and ends with the step.
  const slow = new FakeNative()
  slow.replies = [
    [{ type: "done", text: "Hello there" }],
    [{ type: "done", text: "Again." }]
  ]
  const listen = slow.addListener.bind(slow)
  let ready!: () => void
  const gate = new Promise<void>((resolve) => (ready = resolve))
  slow.addListener = async (name, listener) => {
    await gate
    return listen(name, listener)
  }
  const adapter = afmText({ native: slow })
  const first = run(adapter, { threadId: "d" })
  await new Promise((resolve) => setTimeout(resolve, 0))
  await adapter.destroyThread("d")
  ready()
  await first
  const [d] = slow.named("createSession")
  assert.ok(
    slow.named("deleteSession").some((o) => o.sessionId === d.sessionId),
    "d's session ended with its step"
  )
  await run(adapter, {
    threadId: "d",
    messages: [
      ...asked,
      { role: "assistant", content: "Hello there" },
      user("And tomorrow?")
    ]
  })
  assert.equal(
    slow.named("createSession").length,
    2,
    "d's next step starts a new session"
  )
})

test("destroyThread() reaches a step with retention none just before it returns its tool call: not paused, and it ends with the step", async () => {
  native.replies = [pausedCall]
  const other = afmText({ native })
  const stream = other
    .chatStream(
      chatOptions({
        threadId: "e",
        tools: [weather],
        promptCache: { retention: "none" }
      })
    )
    [Symbol.asyncIterator]()
  let chunk = await stream.next()
  while (!chunk.done && (chunk.value as Chunk).type !== "TOOL_CALL_START")
    chunk = await stream.next()
  await other.destroyThread("e")
  for (chunk = await stream.next(); !chunk.done; chunk = await stream.next());
  const [e] = native.named("createSession")
  assert.ok(
    native.named("deleteSession").some((o) => o.sessionId === e.sessionId),
    "e's session ended with its step"
  )
  native.replies = [[{ type: "done", text: "Sunny." }]]
  await run(other, {
    threadId: "e",
    tools: [weather],
    promptCache: { retention: "none" },
    messages: afterCall()
  })
  assert.equal(
    native.named("createSession").length,
    2,
    "the results go to a new session"
  )
})

test("destroy() ends a paused response no thread keeps", async () => {
  const adapter = afmText({ native })
  native.replies = [pausedCall]
  await run(adapter, { tools: [weather], promptCache: { retention: "none" } })
  const [session] = native.named("createSession")
  await adapter.destroy()
  assert.ok(
    native.named("deleteSession").some((o) => o.sessionId === session.sessionId)
  )
})

test("destroy() during a response ends its stream with an error", async () => {
  const adapter = afmText({ native })
  native.replies = [[]] // a response that doesn't answer on its own
  const stream = adapter.chatStream(chatOptions())[Symbol.asyncIterator]()
  await stream.next()
  const next = stream.next()
  await new Promise((resolve) => setTimeout(resolve, 10))
  await adapter.destroy()
  const chunk = (await next).value as Chunk
  assert.equal(chunk.type, "RUN_ERROR")
  assert.equal((chunk.error as { code?: string }).code, "closed")
})

test("destroy() stops listening to the native side; used again, the adapter listens again", async () => {
  const adapter = afmText({ native })
  native.replies = [
    [{ type: "done", text: "One." }],
    [{ type: "done", text: "Two." }]
  ]
  assert.equal(textIn(await run(adapter)), "One.")
  assert.equal(native.listeners, 1)
  await adapter.destroy()
  assert.equal(native.listeners, 0)
  assert.equal(textIn(await run(adapter)), "Two.")
  assert.equal(native.listeners, 1)
  // Destroyed before it ever listened, or twice: nothing to remove.
  await adapter.destroy()
  await adapter.destroy()
  assert.equal(native.listeners, 0)
  await afmText({ native }).destroy()
  assert.equal(native.listeners, 0)
})

test("an edited tool call in the conversation starts a new session", async () => {
  const adapter = afmText({ native })
  native.replies = [[{ type: "done", text: "It's sunny." }]]
  await run(adapter, { tools: [weather], messages: afterCall("Paris") })
  native.replies = [[{ type: "done", text: "Yes." }]]
  await run(adapter, {
    tools: [weather],
    messages: [
      ...afterCall("Tokyo"),
      { role: "assistant", content: "It's sunny." },
      user("Sure?")
    ]
  })
  assert.equal(native.named("createSession").length, 2)
  // The same conversation, unedited, keeps its session.
  native.replies = [[{ type: "done", text: "Yes." }]]
  await run(adapter, {
    tools: [weather],
    messages: [
      ...afterCall("Tokyo"),
      { role: "assistant", content: "It's sunny." },
      user("Sure?"),
      { role: "assistant", content: "Yes." },
      user("Thanks")
    ]
  })
  assert.equal(native.named("createSession").length, 2)
})

test("a session without tools gets the system prompt alone; tool choice sets the framework's tool-calling mode", async () => {
  native.answer = { ...native.answer, toolCallingModes: true }
  const adapter = afmText({ native })
  await run(adapter, { systemPrompts: ["Be brief."], threadId: "no-tools" })
  assert.equal(native.named("createSession").at(-1)?.instructions, "Be brief.")
  const respondOptions = () =>
    (native.named("respond").at(-1)?.options ?? {}) as Record<string, unknown>
  assert.equal(respondOptions().toolCallingMode, undefined)
  await run(adapter, {
    tools: [weather],
    toolChoice: "required",
    threadId: "required"
  })
  assert.equal(respondOptions().toolCallingMode, "required")
  await run(adapter, { tools: [weather], threadId: "auto" })
  assert.equal(respondOptions().toolCallingMode, undefined)
})

test("destroy() ends responses streaming in sessions no thread keeps, and structured output", async () => {
  const adapter = afmText({ native })
  native.replies = [[], []] // responses that don't answer on their own
  const stream = adapter
    .chatStream(chatOptions({ promptCache: { retention: "none" } }))
    [Symbol.asyncIterator]()
  await stream.next()
  const next = stream.next()
  const structured = adapter
    .structuredOutput({
      chatOptions: chatOptions({ threadId: "structured" }),
      outputSchema: { type: "object", properties: { a: { type: "string" } } }
    } as never)
    .then(
      () => "resolved",
      (e: Error) => `rejected: ${e.message}`
    )
  await new Promise((resolve) => setTimeout(resolve, 10))
  const sessions = native.named("createSession").map((o) => o.sessionId)
  assert.equal(sessions.length, 2)
  await adapter.destroy()
  assert.equal(((await next).value as Chunk).type, "RUN_ERROR")
  assert.match(await structured, /^rejected: The session was closed/)
  for (const id of sessions)
    assert.ok(native.named("deleteSession").some((o) => o.sessionId === id))
})

test("a step after tool results resumes the waiting response in its own tool-calling mode: required, then auto", async () => {
  native.answer = { ...native.answer, toolCallingModes: true }
  const adapter = afmText({ native })
  native.replies = [pausedCall]
  native.resumes = [
    [
      { type: "delta", text: "Sunny." },
      { type: "done", text: "Sunny." }
    ]
  ]
  await run(adapter, { tools: [weather], toolChoice: "required" })
  const second = await run(adapter, {
    tools: [weather],
    toolChoice: "auto",
    messages: afterCall()
  })
  assert.equal(textIn(second), "Sunny.")
  assert.equal(native.named("createSession").length, 1)
  assert.equal(native.named("respond").length, 1)
  assert.equal(
    (native.named("respond")[0].options as Record<string, unknown>)
      .toolCallingMode,
    "required"
  )
  // The response goes on under "allowed" from the pass that reads the result: under "required" it would call again.
  assert.deepEqual(
    native.named("submitToolResult").map((o) => o.toolCallingMode),
    ["allowed"]
  )
})

test("a step that must call again resumes the waiting response under required", async () => {
  native.answer = { ...native.answer, toolCallingModes: true }
  const adapter = afmText({ native })
  native.replies = [pausedCall]
  native.resumes = [
    pausedCall.map((e) => ({
      ...e,
      calls: [
        { id: "call_2", name: "get_weather", arguments: '{"city":"Lyon"}' }
      ]
    })) as Array<Event>
  ]
  await run(adapter, { tools: [weather] })
  const second = await run(adapter, {
    tools: [weather],
    toolChoice: { type: "tool", name: "get_weather" },
    messages: afterCall()
  })
  assert.equal(second.at(-1)?.finishReason, "tool_calls")
  assert.equal(native.named("createSession").length, 1)
  assert.deepEqual(
    native.named("submitToolResult").map((o) => o.toolCallingMode),
    ["required"]
  )
})

test("a step whose tool choice differs from its paused response's starts a new session where the native side can't change the mode", async () => {
  // iOS/macOS 27 with a native side older than `toolCallingModes`: the response keeps "required", and would call again.
  native.answer = { ...native.answer, editsTranscript: true }
  const adapter = afmText({ native })
  native.replies = [pausedCall, [{ type: "done", text: "Sunny." }]]
  await run(adapter, { tools: [weather], toolChoice: "required" })
  await run(adapter, {
    tools: [weather],
    toolChoice: "auto",
    messages: afterCall()
  })
  assert.equal(native.named("createSession").length, 2)
  assert.equal(native.named("submitToolResult").length, 0)
  const [first, second] = native
    .named("respond")
    .map((o) => (o.options as Record<string, unknown>).toolCallingMode)
  assert.equal(first, "required")
  assert.equal(second, undefined)
})

const cart = {
  name: "add_to_cart",
  description: "Add an item to the cart",
  inputSchema: {
    type: "object",
    properties: { item: { type: "string" }, quantity: { type: "integer" } },
    required: ["item", "quantity"]
  }
}

test("before iOS/macOS 27, a step that must call a tool answers a call held to the tools' schemas, and it's the step's call", async () => {
  // No tool-calling mode here (iOS 26): the framework would let the model answer in words.
  const adapter = afmText({ native })
  native.replies = [
    [
      {
        type: "done",
        text: '{"name": "get_weather", "arguments": {"city": "Paris"}}'
      }
    ],
    [
      { type: "delta", text: "Sunny." },
      { type: "done", text: "Sunny." }
    ]
  ]
  const first = await run(adapter, {
    tools: [weather, cart],
    toolChoice: "required"
  })
  assert.deepEqual(typesOf(first), [
    "RUN_STARTED",
    "TOOL_CALL_START",
    "TOOL_CALL_ARGS",
    "TOOL_CALL_END",
    "RUN_FINISHED"
  ])
  const end = first.find((c) => c.type === "TOOL_CALL_END")
  assert.equal(end?.toolCallName, "get_weather")
  assert.deepEqual(end?.input, { city: "Paris" })
  assert.equal(first.at(-1)?.finishReason, "tool_calls")
  const asked = native.named("respond")[0] as {
    options: Record<string, unknown>
    schema?: {
      root: {
        kind: string
        choices?: Array<{
          name: string
          properties: Array<{ name: string; schema: Record<string, unknown> }>
        }>
      }
    }
  }
  assert.equal(asked.options.includeSchemaInPrompt, false)
  assert.equal(asked.schema?.root.kind, "anyOf")
  assert.deepEqual(
    asked.schema?.root.choices?.map((c) => c.properties[0].schema.constant),
    ["get_weather", "add_to_cart"]
  )
  assert.deepEqual(
    asked.schema?.root.choices?.map((c) => c.properties.map((p) => p.name)),
    [
      ["name", "arguments"],
      ["name", "arguments"]
    ]
  )
  // The session holds the call as an answer: it ends, and the step with the result starts one that holds it as a call.
  assert.ok(
    native
      .named("deleteSession")
      .some((o) => o.sessionId === native.named("createSession")[0].sessionId)
  )
  const callId = end?.toolCallId as string
  const second = await run(adapter, {
    tools: [weather, cart],
    messages: [
      user("Weather in Paris?"),
      {
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: callId,
            type: "function",
            function: { name: "get_weather", arguments: '{"city":"Paris"}' }
          }
        ]
      },
      { role: "tool", toolCallId: callId, content: "Sunny" }
    ]
  })
  assert.equal(textIn(second), "Sunny.")
  const reopened = native.named("createSession")[1].messages as Array<{
    role: string
  }>
  assert.deepEqual(
    reopened.map((m) => m.role),
    ["user", "assistant", "tool"]
  )
  assert.equal(
    (native.named("respond")[1] as { schema?: unknown }).schema,
    undefined
  )
})

test("a step that must call one tool, named, answers a call to that tool alone; with the framework's mode it's left to the framework", async () => {
  native.replies = [
    [
      {
        type: "done",
        text: '{"name": "add_to_cart", "arguments": {"item": "tea", "quantity": 2}}'
      }
    ]
  ]
  const chunks = await run(afmText({ native }), {
    tools: [weather, cart],
    toolChoice: { type: "tool", name: "add_to_cart" }
  })
  assert.deepEqual(chunks.find((c) => c.type === "TOOL_CALL_END")?.input, {
    item: "tea",
    quantity: 2
  })
  const root = (
    native.named("respond")[0] as {
      schema: { root: { kind: string; name: string } }
    }
  ).schema.root
  assert.equal(root.kind, "object")
  assert.equal(root.name, "add_to_cartCall")

  native = new FakeNative()
  native.answer = { ...native.answer, editsTranscript: true }
  native.replies = [pausedCall]
  await run(afmText({ native }), { tools: [weather], toolChoice: "required" })
  assert.equal(
    (native.named("respond")[0] as { schema?: unknown }).schema,
    undefined
  )
})

const decodingFailure: Event = {
  type: "error",
  code: "decodingFailure",
  message:
    'decodingFailure(FoundationModels.LanguageModelSession.GenerationError.Context(debugDescription: "Failed to extract content", underlyingErrors: []))'
}

test("before iOS/macOS 27, a forced call the framework fails to decode is asked again of a new session, and the step still makes its call", async () => {
  native.replies = [
    [decodingFailure],
    [
      {
        type: "done",
        text: '{"name": "add_to_cart", "arguments": {"item": "tea", "quantity": 1}}'
      }
    ]
  ]
  const messages = [
    user("I like tea"),
    { role: "assistant", content: "Tea is lovely." },
    user("can you add one?")
  ]
  const chunks = await run(afmText({ native }), {
    tools: [weather, cart],
    toolChoice: "required",
    messages
  })
  assert.ok(!chunks.some((c) => c.type === "RUN_ERROR"))
  const end = chunks.find((c) => c.type === "TOOL_CALL_END")
  assert.equal(end?.toolCallName, "add_to_cart")
  assert.deepEqual(end?.input, { item: "tea", quantity: 1 })
  assert.equal(chunks.at(-1)?.finishReason, "tool_calls")
  // Asked twice, under the same schema and prompt (and no cap); the second time of a new session holding the conversation
  // before the message, and the failed one is gone.
  const [first, second] = native.named("respond") as Array<{
    sessionId: string
    prompt: string
    schema?: unknown
    options: Record<string, unknown>
  }>
  assert.ok(first.schema)
  assert.deepEqual(second.schema, first.schema)
  assert.equal(second.prompt, "can you add one?")
  assert.equal(second.prompt, first.prompt)
  assert.equal(second.options.maximumResponseTokens, undefined)
  assert.notEqual(second.sessionId, first.sessionId)
  const sessions = native.named("createSession") as Array<{
    sessionId: string
    messages: Array<{ role: string; text: string }>
  }>
  const fresh = sessions.find((s) => s.sessionId === second.sessionId)
  assert.deepEqual(
    fresh?.messages.map((m) => [m.role, m.text]),
    [
      ["user", "I like tea"],
      ["assistant", "Tea is lovely."]
    ]
  )
  assert.ok(
    native.named("deleteSession").some((o) => o.sessionId === first.sessionId)
  )
})

test("a forced call that fails to decode every time it's asked ends with the framework's error; other errors aren't asked again", async () => {
  native.replies = [[decodingFailure], [decodingFailure], [decodingFailure]]
  const chunks = await run(afmText({ native }), {
    tools: [weather, cart],
    toolChoice: "required"
  })
  const error = chunks.at(-1) as { type: string; error?: { code?: string } }
  assert.equal(error.type, "RUN_ERROR")
  assert.equal(error.error?.code, "decodingFailure")
  assert.equal(native.named("respond").length, 3)

  // A refusal is the guardrails' answer: asking again gets it again.
  native = new FakeNative()
  native.replies = [
    [{ type: "error", code: "guardrailViolation", message: "Refused" }]
  ]
  const refused = await run(afmText({ native }), {
    tools: [weather, cart],
    toolChoice: "required"
  })
  assert.equal(refused.at(-1)?.type, "RUN_ERROR")
  assert.equal(native.named("respond").length, 1)

  // A capped call that fails to decode comes from iOS 26's bridge as "length" (it can't tell a cut-off from it): a
  // cut-off isn't asked again, it would be cut off again.
  native = new FakeNative()
  native.replies = [
    [
      {
        type: "error",
        code: "length",
        message:
          "The answer passed maximumResponseTokens (300) before it was complete"
      }
    ]
  ]
  const capped = await run(afmText({ native }), {
    tools: [weather, cart],
    toolChoice: "required",
    modelOptions: { maximumResponseTokens: 300 }
  })
  const cut = capped.at(-1) as { type: string; error?: { code?: string } }
  assert.equal(cut.type, "RUN_ERROR")
  assert.equal(cut.error?.code, "length")
  assert.equal(native.named("respond").length, 1)

  // A step free to answer in words isn't asked again either: nothing here held it to a schema.
  native = new FakeNative()
  native.replies = [[decodingFailure]]
  const free = await run(afmText({ native }), { tools: [weather, cart] })
  assert.equal(free.at(-1)?.type, "RUN_ERROR")
  assert.equal(native.named("respond").length, 1)
})

test("a request stopped while a forced call's new session opens starts no second response", async () => {
  const controller = new AbortController()
  class StoppedOnReopen extends FakeNative {
    override async createSession(options: Record<string, unknown>) {
      await super.createSession(options)
      if (this.named("createSession").length === 2) controller.abort()
    }
  }
  native = new StoppedOnReopen()
  native.replies = [
    [decodingFailure],
    [
      {
        type: "done",
        text: '{"name": "add_to_cart", "arguments": {"item": "tea", "quantity": 1}}'
      }
    ]
  ]
  const chunks = await run(afmText({ native }), {
    tools: [weather, cart],
    toolChoice: "required",
    abortController: controller
  })
  assert.equal(native.named("createSession").length, 2)
  assert.equal(native.named("respond").length, 1)
  assert.equal(chunks.at(-1)?.type, "RUN_ERROR")
  assert.equal(chunks.at(-1)?.code, "aborted")
  assert.ok(!chunks.some((c) => c.type === "TOOL_CALL_END"))
})

test("before iOS/macOS 27, a forced call's response that called a tool first is still read as a call when the next step resumes it", async () => {
  // The schema's response called a tool (a lookup) before answering: the step with its result resumes it, and the
  // answer that ends it is the call the first step had to make, not text.
  native.replies = [pausedCall]
  native.resumes = [
    [
      {
        type: "done",
        text: '{"name": "add_to_cart", "arguments": {"item": "tea", "quantity": 1}}'
      }
    ]
  ]
  const adapter = afmText({ native })
  await run(adapter, { tools: [weather, cart], toolChoice: "required" })
  assert.ok((native.named("respond")[0] as { schema?: unknown }).schema)
  const second = await run(adapter, {
    tools: [weather, cart],
    toolChoice: "required",
    messages: afterCall()
  })
  assert.equal(native.named("submitToolResult").length, 1)
  assert.equal(textIn(second), "")
  const end = second.find((c) => c.type === "TOOL_CALL_END")
  assert.equal(end?.toolCallName, "add_to_cart")
  assert.deepEqual(end?.input, { item: "tea", quantity: 1 })
  assert.equal(second.at(-1)?.finishReason, "tool_calls")
})

test("before iOS/macOS 27, a resumed forced call the framework fails to decode is asked again with the request and the results, as text", async () => {
  // The resumed step has no prompt of its own: the new session's prompt is the conversation's, request and result.
  native.replies = [
    pausedCall,
    [
      {
        type: "done",
        text: '{"name": "add_to_cart", "arguments": {"item": "tea", "quantity": 1}}'
      }
    ]
  ]
  native.resumes = [[decodingFailure]]
  const adapter = afmText({ native })
  await run(adapter, { tools: [weather, cart], toolChoice: "required" })
  const second = await run(adapter, {
    tools: [weather, cart],
    toolChoice: "required",
    messages: afterCall()
  })
  assert.equal(native.named("submitToolResult").length, 1)
  assert.ok(!second.some((c) => c.type === "RUN_ERROR"))
  const end = second.find((c) => c.type === "TOOL_CALL_END")
  assert.equal(end?.toolCallName, "add_to_cart")
  const [first, retry] = native.named("respond") as Array<{
    sessionId: string
    prompt: string
    schema?: unknown
  }>
  assert.notEqual(retry.sessionId, first.sessionId)
  assert.deepEqual(retry.schema, first.schema)
  const fresh = native
    .named("createSession")
    .find((s) => s.sessionId === retry.sessionId)
  assert.deepEqual(fresh?.messages, [], "the request and result are the prompt")
  assert.equal(
    retry.prompt,
    'Weather in Paris?\n\nget_weather({"city":"Paris"}): Sunny'
  )
})

/** A response that ran until the context was full, as iOS 27 (an iPhone, AFM 3 Core) ended one after 190 seconds. */
const contextFull: Event = {
  type: "error",
  code: "contextSizeExceeded",
  message:
    "Content contains 8195 tokens, which exceeds the maximum allowed context size of 8192."
}
const weatherCall: Event = {
  type: "toolCalls",
  calls: [{ id: "call-1", name: "get_weather", arguments: '{"city":"Paris"}' }]
}

test("a response that filled the context with nothing sent is asked again once, of a new session holding the conversation", async () => {
  const messages = [
    user("hey!"),
    { role: "assistant", content: "Hello." },
    user("Weather in Paris?")
  ]
  for (const ranOn of [
    contextFull,
    // iOS/macOS 26's code.
    { ...contextFull, code: "exceededContextWindowSize" } as Event
  ]) {
    native = new FakeNative()
    native.replies = [[ranOn], [weatherCall]]
    const chunks = await run(afmText({ native }), {
      tools: [weather],
      messages,
      modelOptions: { maximumResponseTokens: 4000 }
    })
    // The caller sees the second response alone.
    assert.deepEqual(typesOf(chunks), [
      "RUN_STARTED",
      "TOOL_CALL_START",
      "TOOL_CALL_ARGS",
      "TOOL_CALL_END",
      "RUN_FINISHED"
    ])
    const [first, second] = native.named("respond") as Array<Respond>
    assert.equal(native.named("respond").length, 2)
    assert.notEqual(second.sessionId, first.sessionId)
    assert.equal(second.prompt, "Weather in Paris?")
    // The same options: no sampling of the adapter's own, and the caller's cap.
    assert.deepEqual(second.options, first.options)
    assert.deepEqual(second.options, {
      maximumResponseTokens: 4000,
      maximumRepeatedCalls: 24
    })
    const fresh = native
      .named("createSession")
      .find((s) => s.sessionId === second.sessionId)
    assert.deepEqual(fresh?.messages, [
      { role: "user", text: "hey!" },
      { role: "assistant", text: "Hello." }
    ])
    assert.deepEqual(
      native.named("deleteSession").map((o) => o.sessionId),
      [first.sessionId],
      "the first session is gone, and the second waits for the result"
    )
  }
})

test("a response that made the same calls over and over makes each different one once, in order, and the next step's new session holds them", async () => {
  const undo = {
    name: "undo",
    description: "",
    inputSchema: { type: "object", properties: {} }
  }
  const edit = { ...undo, name: "editCards" }
  for (const before of ["", "On it."]) {
    native = new EditingNative()
    native.replies = [
      [
        ...(before ? [{ type: "delta", text: before } as Event] : []),
        {
          type: "error",
          code: "repeatedCalls",
          message: "30 calls, 2 of them different",
          calls: [
            { id: "a", name: "editCards", arguments: "{}" },
            { id: "b", name: "undo", arguments: "{}" }
          ],
          usage: { inputTokens: 1178, outputTokens: 310 }
        }
      ],
      REPLY
    ]
    const adapter = afmText({ native })
    const chunks = await run(adapter, { tools: [edit, undo] })
    assert.ok(!chunks.some((c) => c.type === "RUN_ERROR"))
    assert.equal(textIn(chunks), before)
    const ends = chunks.filter((c) => c.type === "TOOL_CALL_END")
    assert.deepEqual(
      ends.map((c) => [c.toolCallName, c.input]),
      [
        ["editCards", {}],
        ["undo", {}]
      ]
    )
    assert.equal(chunks.at(-1)?.finishReason, "tool_calls")
    assert.equal(
      (chunks.at(-1)?.usage as Record<string, unknown>).completionTokens,
      310
    )
    assert.equal(native.named("respond").length, 1, "not asked again")
    assert.equal(native.named("deleteSession").length, 1)

    const second = await run(adapter, {
      tools: [edit, undo],
      messages: [
        user("Weather in Paris?"),
        {
          role: "assistant",
          content: before || null,
          toolCalls: ends.map((c) => ({
            id: c.toolCallId,
            type: "function",
            function: {
              name: c.toolCallName,
              arguments: JSON.stringify(c.input)
            }
          }))
        },
        ...ends.map((c) => ({
          role: "tool",
          toolCallId: c.toolCallId,
          content: "Done"
        }))
      ]
    })
    assert.equal(textIn(second), "Hello there")
    assert.equal(native.named("submitToolResult").length, 0)
    const [, fresh] = native.named("createSession")
    assert.deepEqual(
      (fresh.messages as Array<{ role: string }>).map((m) => m.role),
      ["user", "assistant", "tool", "tool"]
    )
  }
})

/** A response ended for repeating its calls, with the different ones. */
const repeated = (
  calls: Array<[name: string, args: string]>,
  code = "repeatedCalls"
): Event => ({
  type: "error",
  code,
  message: "30 calls over and over",
  calls: calls.map(([name, args], i) => ({
    id: `r${i}`,
    name,
    arguments: args
  })),
  usage: { inputTokens: 1178, outputTokens: 310 }
})
const addCard = {
  name: "addCard",
  description: "",
  inputSchema: {
    type: "object",
    properties: {
      name: { type: "string", minLength: 1 },
      quantity: { type: "integer" },
      boards: { type: "array", items: { type: "string" } },
      printing: {
        type: "object",
        properties: { set: { type: "string" }, foil: { type: "boolean" } }
      }
    },
    required: ["name"]
  }
}
const undoLast = {
  name: "undo",
  description: "",
  inputSchema: { type: "object", properties: {} }
}
const callsIn = (chunks: Awaited<ReturnType<typeof run>>) =>
  chunks
    .filter((c) => c.type === "TOOL_CALL_END")
    .map((c) => [c.toolCallName, c.input])

test("repeated calls alike but for their keys' order, at any depth, are one call", async () => {
  native.replies = [
    [
      repeated([
        [
          "addCard",
          '{"name":"Opt","quantity":1,"printing":{"set":"dom","foil":true}}'
        ],
        [
          "addCard",
          '{"quantity":1,"printing":{"foil":true,"set":"dom"},"name":"Opt"}'
        ]
      ])
    ]
  ]
  const chunks = await run(afmText({ native }), { tools: [addCard, undoLast] })
  assert.deepEqual(callsIn(chunks), [
    [
      "addCard",
      { name: "Opt", quantity: 1, printing: { set: "dom", foil: true } }
    ]
  ])
})

test("before iOS/macOS 27, repeated calls to a tool without arguments are one call, whatever the model wrote in them", async () => {
  native.answer = { ...native.answer, toolCallingModes: false }
  native.replies = [
    [
      repeated([
        ["undo", "{}"],
        ["undo", '{"name":"last change"}']
      ])
    ]
  ]
  const chunks = await run(afmText({ native }), { tools: [addCard, undoLast] })
  assert.deepEqual(callsIn(chunks), [["undo", {}]])
})

test("repeated calls with one its tool doesn't accept are none of them made: the step is asked again once", async () => {
  for (const bad of [
    ["addCard", '{"name":"","quantity":1}'],
    ["addCard", '{"name":"Opt"'],
    ["addCard", '["Opt"]'],
    ["removeCard", "{}"]
  ] as Array<[string, string]>) {
    const batch = repeated([bad, ["undo", "{}"]])
    native = new FakeNative()
    native.replies = [[batch], REPLY]
    const again = await run(afmText({ native }), { tools: [addCard, undoLast] })
    assert.deepEqual(callsIn(again), [], bad.join(" "))
    assert.equal(textIn(again), "Hello there")
    assert.equal(native.named("respond").length, 2)

    native = new FakeNative()
    native.replies = [[batch], [batch], REPLY]
    const twice = await run(afmText({ native }), { tools: [addCard, undoLast] })
    assert.deepEqual(typesOf(twice), ["RUN_STARTED", "RUN_ERROR"])
    assert.equal(
      (twice.at(-1)?.error as { code: string }).code,
      "repeatedCalls"
    )
    assert.equal(native.named("respond").length, 2, "asked again once")
    assert.equal(native.named("deleteSession").length, 2, "no session left")

    native = new FakeNative()
    native.replies = [[{ type: "delta", text: "On it." }, batch], REPLY]
    const after = await run(afmText({ native }), { tools: [addCard, undoLast] })
    assert.deepEqual(callsIn(after), [])
    assert.equal(textIn(after), "On it.")
    assert.equal(after.at(-1)?.type, "RUN_ERROR")
    assert.equal(native.named("respond").length, 1, "text was sent")
  }
})

test("repeated calls with one that only chat() can check, by a Standard Schema's own rule, run none or one, never the rest without it", async () => {
  // As zod's `z.object({ name: z.string().refine((n) => n.trim().length > 0) })`: the rule isn't in the JSON Schema
  // chat() converts it to, which is all the adapter gets.
  const json = {
    type: "object",
    properties: { name: { type: "string" } },
    required: ["name"]
  }
  const named = {
    "~standard": {
      version: 1,
      vendor: "test",
      validate: (value: { name: string }) =>
        value.name.trim() ? { value } : { issues: [{ message: "No name" }] },
      jsonSchema: { input: () => json, output: () => json }
    }
  }
  for (const toolExecution of ["sequential", "parallel"])
    for (const [name, calls, expected] of [
      [" ", ["addCard", "undo"], []],
      [" ", ["undo", "addCard"], []],
      ["Opt", ["addCard", "undo"], []],
      // Alone, it's chat()'s to check: there's no other call to run without it.
      [" ", ["addCard"], []],
      ["Opt", ["addCard"], ["addCard"]],
      // With no arguments there's nothing to turn away.
      ["", ["shuffle", "undo"], ["shuffle", "undo"]]
    ] as Array<[string, Array<string>, Array<string>]>) {
      native = new EditingNative()
      native.replies = [
        [
          repeated(
            calls.map((tool) => [
              tool,
              tool === "addCard" ? JSON.stringify({ name }) : "{}"
            ])
          )
        ],
        REPLY
      ]
      const ran: Array<string> = []
      const chunks: Array<Chunk> = []
      const tool = (toolName: string, inputSchema: unknown) => ({
        name: toolName,
        description: "",
        inputSchema,
        execute: async () => {
          ran.push(toolName)
          return { ok: true }
        }
      })
      for await (const chunk of chat({
        adapter: afmText({ native }),
        threadId: "standard",
        messages: [{ role: "user", content: "add a card then undo it" }],
        tools: [
          tool("addCard", named),
          tool("undo", { type: "object", properties: {} }),
          tool("shuffle", { type: "object", properties: {} })
        ],
        toolExecution,
        stream: true
      } as never) as unknown as AsyncIterable<Chunk>)
        chunks.push(chunk)
      const label = `${toolExecution} ${calls.join(" ")} "${name}"`
      assert.deepEqual(ran, expected, label)
      assert.equal(textIn(chunks), "Hello there", label)
    }
})

test("an error of another kind that holds calls makes none of them", async () => {
  for (const code of ["cancelled", "guardrailViolation"]) {
    native = new FakeNative()
    native.replies = [[repeated([["undo", "{}"]], code)], REPLY]
    const chunks = await run(afmText({ native }), { tools: [undoLast] })
    assert.deepEqual(typesOf(chunks), ["RUN_STARTED", "RUN_ERROR"])
    assert.equal((chunks.at(-1)?.error as { code: string }).code, code)
  }
})

test("a response that fills the context twice ends the step with its code and an error that says so", async () => {
  for (const ranOn of [contextFull]) {
    native = new FakeNative()
    native.replies = [[ranOn], [ranOn], [weatherCall]]
    const chunks = await run(afmText({ native }), { tools: [weather] })
    assert.deepEqual(typesOf(chunks), ["RUN_STARTED", "RUN_ERROR"])
    const { code, message } = ranOn as { code: string; message: string }
    assert.deepEqual(chunks.at(-1)?.error, {
      code,
      message: `The model sent no text and no tool call, asked twice. ${message}`
    })
    assert.equal(native.named("respond").length, 2, "asked again once")
    assert.equal(native.named("deleteSession").length, 2, "no session left")
  }
})

test("a long answer and a large tool input are asked for once and arrive whole", async () => {
  const pieces = Array.from({ length: 4000 }, (_, i) => `word${i} `)
  native.replies = [
    [
      ...pieces.map((text): Event => ({ type: "delta", text })),
      { type: "done", text: pieces.join("") }
    ]
  ]
  const chunks = await run(afmText({ native }), { tools: [weather] })
  assert.equal(textIn(chunks), pieces.join(""))
  assert.equal(chunks.at(-1)?.finishReason, "stop")
  assert.equal(native.named("respond").length, 1)

  // A tool's input comes whole, after as long a silence as it takes to write: no clock of the adapter's ends it.
  native = new FakeNative()
  const city = pieces.join("")
  native.replies = [
    [
      {
        type: "toolCalls",
        calls: [
          {
            id: "call-1",
            name: "get_weather",
            arguments: JSON.stringify({ city })
          }
        ]
      }
    ]
  ]
  const called = await run(afmText({ native }), { tools: [weather] })
  assert.deepEqual(called.find((c) => c.type === "TOOL_CALL_END")?.input, {
    city
  })
  assert.equal(native.named("respond").length, 1)
  assert.equal(native.named("cancel").length, 0)
})

test("a response that filled the context after text was sent isn't asked again, and its error is as it was", async () => {
  for (const ranOn of [contextFull]) {
    native = new FakeNative()
    native.replies = [[{ type: "delta", text: "Let me look." }, ranOn]]
    const chunks = await run(afmText({ native }), { tools: [weather] })
    assert.equal(textIn(chunks), "Let me look.")
    const { code, message } = ranOn as { code: string; message: string }
    assert.deepEqual(chunks.at(-1)?.error, { code, message })
    assert.equal(native.named("respond").length, 1)
  }
})

test("text held back as a possible written call goes with the response that filled the context: the second's text shows whole", async () => {
  native.replies = [
    [{ type: "delta", text: '{"name": "get_weather", "argu' }, contextFull],
    [
      { type: "delta", text: "Sunny" },
      { type: "delta", text: " in Paris." },
      { type: "done", text: "Sunny in Paris." }
    ]
  ]
  const chunks = await run(afmText({ native }), { tools: [weather] })
  assert.equal(textIn(chunks), "Sunny in Paris.")
  assert.equal(chunks.at(-1)?.finishReason, "stop")
})

test("a response that filled the context after its tool's result is asked again with the call and result in the conversation, and the call isn't made again", async () => {
  native = new EditingNative()
  native.replies = [
    [weatherCall],
    [
      { type: "delta", text: "Sunny." },
      { type: "done", text: "Sunny." }
    ]
  ]
  native.resumes = [[contextFull]]
  const adapter = afmText({ native })
  await run(adapter, { tools: [weather] })
  const chunks = await run(adapter, {
    tools: [weather],
    messages: [
      user("Weather in Paris?"),
      {
        role: "assistant",
        content: null,
        toolCalls: [
          {
            id: "call-1",
            type: "function",
            function: { name: "get_weather", arguments: '{"city":"Paris"}' }
          }
        ]
      },
      { role: "tool", toolCallId: "call-1", content: "Sunny" }
    ]
  })
  assert.equal(textIn(chunks), "Sunny.")
  assert.ok(!chunks.some((c) => c.type.startsWith("TOOL_CALL")))
  const [, second] = native.named("respond") as Array<Respond>
  assert.equal(second.prompt, resultsReplyPrompt(true))
  const fresh = native
    .named("createSession")
    .find((s) => s.sessionId === second.sessionId)
  assert.deepEqual(
    (fresh?.messages as Array<{ role: string }>).map((m) => m.role),
    ["user", "assistant", "tool"]
  )
})

test("a reply that filled the context after notes is asked for again without them; the notes' own response, which calls no tools, isn't watched", async () => {
  native = new EditingNative()
  native.replies = [NOTES, [contextFull], REPLY]
  const chunks = await run(afmText({ native }), { ...high, tools: [weather] })
  assert.equal(textIn(chunks), "Hello there")
  const [notes, reply, again] = native.named("respond") as Array<Respond>
  assert.equal(notes.options.maximumRepeatedCalls, undefined)
  assert.equal(reply.options.maximumRepeatedCalls, 24)
  assert.notEqual(again.sessionId, reply.sessionId)
  assert.equal(again.prompt, "Weather in Paris?")
})

test("before iOS/macOS 27, a forced call that filled the context is asked again under its schema", async () => {
  native.replies = [
    [{ ...contextFull, code: "exceededContextWindowSize" } as Event],
    [
      {
        type: "done",
        text: '{"name": "get_weather", "arguments": {"city": "Paris"}}'
      }
    ]
  ]
  const chunks = await run(afmText({ native }), {
    tools: [weather],
    toolChoice: "required"
  })
  assert.equal(
    chunks.find((c) => c.type === "TOOL_CALL_END")?.toolCallName,
    "get_weather"
  )
  const [first, second] = native.named("respond")
  assert.ok(first.schema)
  assert.deepEqual(second.schema, first.schema)
})

test("a forced call's schema keeps each tool's own types, nested ones too: two tools' types of one name stay apart", async () => {
  // Both tools define Item, each with a nested `details` object: the read tool's needs `id`, the write tool's `text`.
  const withItem = (name: string, field: string) => ({
    name,
    description: name,
    inputSchema: {
      type: "object",
      properties: { item: { $ref: "#/$defs/Item" } },
      required: ["item"],
      $defs: {
        Item: {
          type: "object",
          properties: {
            details: {
              type: "object",
              properties: { [field]: { type: "string" } },
              required: [field]
            }
          },
          required: ["details"]
        }
      }
    }
  })
  native.replies = [
    [
      {
        type: "done",
        text: '{"name": "write_item", "arguments": {"item": {"details": {"text": "hi"}}}}'
      }
    ]
  ]
  await run(afmText({ native }), {
    tools: [withItem("read_item", "id"), withItem("write_item", "text")],
    toolChoice: "required"
  })
  type Node = {
    kind: string
    name?: string
    properties?: Array<{ name: string; schema: Node }>
    choices?: Array<Node>
    items?: Node
  }
  const schema = (
    native.named("respond")[0] as unknown as {
      schema: { root: Node; definitions: Array<Node> }
    }
  ).schema
  // Every object and anyOf, nested ones included, has a name of its own: the framework resolves types by name.
  const names: Array<string> = []
  const collect = (node: Node | undefined) => {
    if (!node) return
    if ((node.kind === "object" || node.kind === "anyOf") && node.name)
      names.push(node.name)
    node.properties?.forEach((p) => collect(p.schema))
    node.choices?.forEach(collect)
    collect(node.items)
  }
  collect(schema.root)
  schema.definitions.forEach(collect)
  assert.equal(new Set(names).size, names.length, names.join(", "))
  // A type as the framework resolves it: a reference is the definition of its name, an object the first of its name.
  const byName = new Map<string, Node>()
  for (const d of schema.definitions) if (d.name) byName.set(d.name, d)
  const resolve = (node: Node | undefined): Node | undefined =>
    node?.kind === "reference" ? byName.get(node.name ?? "") : node
  // Each call's item.details holds its own tool's field.
  for (const [call, field] of [
    [0, "id"],
    [1, "text"]
  ] as const) {
    const args = resolve(schema.root.choices?.[call].properties?.[1].schema)
    const item = resolve(
      args?.properties?.find((p) => p.name === "item")?.schema
    )
    const details = resolve(
      item?.properties?.find((p) => p.name === "details")?.schema
    )
    assert.deepEqual(
      details?.properties?.map((p) => p.name),
      [field]
    )
  }
})

test("a request already stopped starts no native work, even when the bridge would answer at once", async () => {
  const adapter = afmText({ native })
  native.replies = [[{ type: "done", text: "Finished anyway." }]]
  const stopped = new AbortController()
  stopped.abort()
  const chunks = await run(adapter, { abortController: stopped })
  assert.equal(chunks.at(-1)?.type, "RUN_ERROR")
  assert.equal(native.named("createSession").length, 0)
  assert.equal(native.named("respond").length, 0)
  assert.equal(textIn(chunks), "")
})

test("guardrails reach the native side: the adapter's for every session and the availability check, a request's over it", async () => {
  const adapter = afmText({
    native,
    guardrails: "permissiveContentTransformations"
  })
  assert.equal(await adapter.availability(), "available")
  assert.deepEqual(native.named("availability").at(-1), {
    guardrails: "permissiveContentTransformations"
  })
  await run(adapter, { threadId: "permissive" })
  assert.equal(
    native.named("createSession").at(-1)?.guardrails,
    "permissiveContentTransformations"
  )
  await run(adapter, {
    threadId: "own",
    modelOptions: { guardrails: "default" }
  })
  assert.equal(native.named("createSession").at(-1)?.guardrails, "default")
  // None named: none sent, so the host's (serveAfm's) or Apple's default applies.
  await run(afmText({ native }), { threadId: "none" })
  assert.equal(
    "guardrails" in (native.named("createSession").at(-1) ?? {}),
    false
  )
})

test("a thread whose guardrails change starts a new session: a session's guardrails are its model's", async () => {
  const adapter = afmText({ native })
  native.replies = [
    [{ type: "done", text: "Hi." }],
    [{ type: "done", text: "Hi again." }]
  ]
  await run(adapter, { messages: [user("Hi")] })
  await run(adapter, {
    messages: [
      user("Hi"),
      { role: "assistant", content: "Hi." },
      user("Again")
    ],
    modelOptions: { guardrails: "permissiveContentTransformations" }
  })
  assert.equal(native.named("createSession").length, 2)
})

test("a thread moving between inherited guardrails and an explicit default starts a new session, both ways", async () => {
  for (const [first, second] of [
    [undefined, "default"],
    ["default", undefined]
  ] as const) {
    native = new FakeNative()
    const adapter = afmText({ native })
    native.replies = [
      [{ type: "done", text: "Hi." }],
      [{ type: "done", text: "Hi again." }]
    ]
    await run(adapter, {
      messages: [user("Hi")],
      ...(first && { modelOptions: { guardrails: first } })
    })
    await run(adapter, {
      messages: [
        user("Hi"),
        { role: "assistant", content: "Hi." },
        user("Again")
      ],
      ...(second && { modelOptions: { guardrails: second } })
    })
    assert.equal(
      native.named("createSession").length,
      2,
      `${first ?? "inherited"} then ${second ?? "inherited"}`
    )
  }
})

test("a run's error keeps its code through chat(): on the thrown error, and on the stream's RUN_ERROR", async () => {
  native.replies = [
    [
      {
        type: "error",
        code: "guardrailViolation",
        message: "May contain unsafe content"
      }
    ]
  ]
  const thrown = (await (
    chat({
      adapter: afmText({ native }),
      stream: false,
      threadId: "errors",
      messages: [user("Searing Blood")]
    } as never) as unknown as Promise<unknown>
  ).catch((e: unknown) => e)) as Error & { code?: string }
  assert.equal(thrown.message, "May contain unsafe content")
  assert.equal(thrown.code, "guardrailViolation")
  native.replies = [
    [
      {
        type: "error",
        code: "guardrailViolation",
        message: "May contain unsafe content"
      }
    ]
  ]
  const chunks = await run(afmText({ native }), { threadId: "errors-stream" })
  const error = chunks.find((c) => c.type === "RUN_ERROR")
  assert.equal(error?.code, "guardrailViolation")
  assert.deepEqual(error?.error, {
    message: "May contain unsafe content",
    code: "guardrailViolation"
  })
})

test("structured output keeps the error's code through chat(): on the thrown error, and on the stream's RUN_ERROR", async () => {
  const outputSchema = {
    type: "object",
    properties: { city: { type: "string" } },
    required: ["city"]
  }
  const blocked = [
    {
      type: "error",
      code: "guardrailViolation",
      message: "May contain unsafe content"
    }
  ] as Array<Event>
  native.replies = [blocked]
  const thrown = (await (
    chat({
      adapter: afmText({ native }),
      threadId: "structured-errors",
      messages: [user("Searing Blood")],
      outputSchema,
      stream: false
    } as never) as unknown as Promise<unknown>
  ).catch((e: unknown) => e)) as Error & { code?: string }
  assert.equal(thrown.message, "May contain unsafe content")
  assert.equal(thrown.code, "guardrailViolation")
  native.replies = [blocked]
  const chunks: Array<Chunk> = []
  for await (const chunk of chat({
    adapter: afmText({ native }),
    threadId: "structured-errors-stream",
    messages: [user("Searing Blood")],
    outputSchema,
    stream: true
  } as never) as unknown as AsyncIterable<Chunk>)
    chunks.push(chunk)
  assert.equal(
    chunks.find((c) => c.type === "RUN_ERROR")?.code,
    "guardrailViolation"
  )
  // An answer that isn't JSON still has TanStack's parse-failure code.
  native.replies = [[{ type: "done", text: "not json" }]]
  const parse = (await (
    chat({
      adapter: afmText({ native }),
      threadId: "structured-parse",
      messages: [user("Paris")],
      outputSchema,
      stream: false
    } as never) as unknown as Promise<unknown>
  ).catch((e: unknown) => e)) as Error & { code?: string }
  assert.equal(parse.code, "structured-output-parse-failed")
})

test("sampling reaches the native response: none by default, the adapter's for every response, a request's over it, structured output too", async () => {
  const respondOptions = () =>
    (native.named("respond").at(-1)?.options ?? {}) as Record<string, unknown>
  await run(afmText({ native }), { threadId: "default" })
  assert.equal("sampling" in respondOptions(), false)
  const greedy = afmText({ native, sampling: "greedy" })
  await run(greedy, { threadId: "greedy" })
  assert.equal(respondOptions().sampling, "greedy")
  await run(greedy, {
    threadId: "top-k",
    modelOptions: { sampling: { topK: 40, seed: 7 } }
  })
  assert.deepEqual(respondOptions().sampling, { topK: 40, seed: 7 })
  native.replies = [[{ type: "done", text: '{"city":"Paris"}' }]]
  await greedy.structuredOutput({
    chatOptions: chatOptions({ threadId: "structured" }),
    outputSchema: { type: "object", properties: { city: { type: "string" } } }
  } as never)
  assert.equal(respondOptions().sampling, "greedy")
})

test("includeSchemaInPrompt false reaches the native response: the adapter's for every call, a request's over it; true by default", async () => {
  const outputSchema = {
    type: "object",
    properties: { city: { type: "string" } },
    required: ["city"]
  }
  const ask = async (
    config: Record<string, unknown>,
    modelOptions?: Record<string, unknown>
  ) => {
    native = new FakeNative()
    native.replies = [[{ type: "done", text: '{"city":"Paris"}' }]]
    await afmText({ native, ...config }).structuredOutput({
      chatOptions: chatOptions(modelOptions ? { modelOptions } : {}),
      outputSchema
    } as never)
    return (native.named("respond")[0].options as Record<string, unknown>)
      .includeSchemaInPrompt
  }
  assert.equal(
    await ask({}),
    undefined,
    "Apple's default: the schema in the prompt"
  )
  assert.equal(await ask({ includeSchemaInPrompt: false }), false)
  assert.equal(
    await ask(
      { includeSchemaInPrompt: false },
      { includeSchemaInPrompt: true }
    ),
    undefined
  )
  assert.equal(await ask({}, { includeSchemaInPrompt: false }), false)
})

const high = { reasoning: { level: "high", summary: true } }
const reasoningIn = (chunks: Array<Chunk>) =>
  chunks
    .filter((c) => c.type === "REASONING_MESSAGE_CONTENT")
    .map((c) => c.delta)
    .join("")
/** A draft's response, and a reply's, as the native side sends them. */
const NOTES: Array<Event> = [
  { type: "delta", text: "Needs " },
  { type: "delta", text: "the weather." },
  {
    type: "done",
    text: "Needs the weather.",
    usage: { inputTokens: 100, outputTokens: 5 }
  }
]
const REPLY: Array<Event> = [
  { type: "delta", text: "Hello " },
  {
    type: "done",
    text: "Hello there",
    usage: { inputTokens: 110, outputTokens: 3 }
  }
]
const asked = [user("Weather in Paris?")]
/** The notes' prompt for a user's message: the instruction, then the message under it. */
const drafting = (message: string, messages: Array<unknown>, edits = false) =>
  draftPrompt(message, draftInstruction(messages as never, edits))
type Respond = {
  sessionId: string
  turn: number
  prompt: string
  options: Record<string, unknown>
}

test("the draft's instruction repeats nothing of the conversation, and asks about a tool's results after them; its prompt pairs it with the message", () => {
  // Where a session's transcript can be changed (iOS/macOS 27), the notes at a message are an answer to a schema whose
  // one field's name asks for them, and they're read out of its JSON (the text as it is where it isn't JSON).
  const [field] = (
    thinkingSchema.root as {
      properties: Array<{ name: string; description?: string }>
    }
  ).properties
  assert.equal(
    field.name,
    "private_thinking_what_the_user_is_asking_for_and_whether_it_takes_a_tool_or_just_a_reply"
  )
  assert.equal(field.description, undefined)
  assert.equal(
    thinkingIn(JSON.stringify({ [field.name]: "Needs the weather." })),
    "Needs the weather."
  )
  assert.equal(thinkingIn("Needs the weather."), "Needs the weather.")
  // After a tool's results.
  assert.equal(
    draftInstruction(
      [
        ...asked,
        { role: "assistant", content: "" },
        { role: "tool", toolCallId: "c1", content: "20C" }
      ] as never,
      true
    ),
    "Before replying, think it through in a sentence or two: what do the tool results above tell you, and will you answer now or call another tool? Write only that. Don't call tools or write the reply yet."
  )
  // Where it can't (before 27): AFM 2 Core's at a message and after a tool's results.
  assert.equal(
    draftInstruction(asked as never, false),
    "Before replying to the user's message below, think it through in a sentence or two: what are they saying or asking, without adding anything they didn't say, and what would answering it take? Write only that. Don't call tools or write the reply yet."
  )
  assert.equal(
    draftInstruction(
      [
        ...asked,
        { role: "assistant", content: "" },
        { role: "tool", toolCallId: "c1", content: "20C" }
      ] as never,
      false
    ),
    "Before replying, think it through in a sentence or two: what do the tool results above tell you, and is anything the user asked for still not done? Write only that. Don't call tools or write the reply yet."
  )
  assert.equal(REPLY_PROMPT, "Now reply.")
  // The reply's prompt after the notes at a message: the message again, or `REPLY_PROMPT` without one.
  assert.equal(keptReply("Hi"), "Hi")
  assert.equal(keptReply(undefined), "Now reply.")
  // A tool's output with the notes about it after it, as the waiting response gets the last result: labelled
  // a plan where a session's transcript can be changed (iOS/macOS 27), plain "Notes:" before it.
  assert.equal(
    afterResults("20C", "It is 20 degrees.", true),
    "20C\n\nYour notes (a plan: nothing in them is done until a tool call does it):\nIt is 20 degrees."
  )
  assert.equal(
    afterResults("20C", "It is 20 degrees.", false),
    "20C\n\nNotes:\nIt is 20 degrees."
  )
  // The instruction, a blank line, the user's message under it. Without a message, the instruction alone.
  assert.equal(
    draftPrompt("Hi", "Think."),
    "Instructions:\nThink.\n\nMessage:\nHi"
  )
  assert.equal(draftPrompt(undefined, "Think."), "Instructions:\nThink.")
  assert.deepEqual(supportedReasoningLevels(AFM_MODEL_REASONING.system), [
    "off",
    "high"
  ])
})

test("reasoning high: the thread's session drafts working notes with tool calling off, then replies after them, and is kept", async () => {
  native.replies = [NOTES, REPLY]
  const chunks = await run(afmText({ native }), {
    ...high,
    systemPrompts: ["Be brief."],
    tools: [weather],
    modelOptions: { temperature: 0.2 }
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
    "TEXT_MESSAGE_CONTENT",
    "TEXT_MESSAGE_END",
    "RUN_FINISHED"
  ])
  assert.equal(reasoningIn(chunks), "Needs the weather.")
  assert.equal(textIn(chunks), "Hello there")
  assert.equal(chunks.at(-1)?.finishReason, "stop")
  const reasoningIds = new Set(
    chunks.filter((c) => c.type.startsWith("REASONING")).map((c) => c.messageId)
  )
  assert.ok(
    !reasoningIds.has(
      chunks.find((c) => c.type === "TEXT_MESSAGE_START")?.messageId
    ),
    "not the reply's message"
  )

  const sessions = native.named("createSession")
  assert.equal(sessions.length, 1)
  assert.equal(
    sessions[0].instructions,
    "Be brief.",
    "the system prompt as given"
  )
  assert.equal(
    (sessions[0].tools as Array<{ name: string }>)[0].name,
    "get_weather"
  )
  assert.deepEqual(
    sessions[0].messages,
    [],
    "the user's message is in the draft's prompt"
  )
  const [draft, reply] = native.named("respond") as Array<Respond>
  assert.equal(native.named("respond").length, 2)
  assert.deepEqual(
    [draft.sessionId, reply.sessionId],
    [sessions[0].sessionId, sessions[0].sessionId],
    "both the thread's session's"
  )
  assert.deepEqual([draft.turn, reply.turn], [1, 2])
  assert.equal(draft.prompt, drafting("Weather in Paris?", asked))
  // With no budget given the notes get 2,048 tokens: a schema's answer at times went on until the context was full.
  assert.deepEqual(draft.options, {
    temperature: 0.2,
    maximumResponseTokens: 2048,
    toolCallingMode: "disallowed"
  })
  // The notes stay in the session (this native side can't take them out), and the user's message asks for the reply.
  assert.equal(reply.prompt, "Weather in Paris?")
  assert.deepEqual(reply.options, {
    temperature: 0.2,
    maximumRepeatedCalls: 24
  })
  // The step's tokens are both responses', the notes' as reasoning tokens.
  const usage = chunks.at(-1)?.usage as Record<string, unknown>
  assert.equal(usage.promptTokens, 210)
  assert.equal(usage.completionTokens, 8)
  assert.deepEqual(usage.completionTokensDetails, { reasoningTokens: 5 })
  assert.equal(native.named("deleteSession").length, 0, "kept for the thread")
})

test("every thread keeps its session, however many: none is ended for another, and each goes on in its own", async () => {
  const threads = Array.from({ length: 12 }, (_, i) => `t${i}`)
  native.replies = [
    ...threads.map(() => [{ type: "done" as const, text: "Hello there" }]),
    [{ type: "done" as const, text: "Rain." }]
  ]
  const adapter = afmText({ native })
  for (const threadId of threads) await run(adapter, { threadId })
  assert.equal(native.named("createSession").length, threads.length)
  assert.equal(native.named("deleteSession").length, 0, "none ended")
  // The first thread's next message goes on in the session it kept.
  const chunks = await run(adapter, {
    threadId: "t0",
    messages: [
      ...asked,
      { role: "assistant", content: "Hello there" },
      user("And tomorrow?")
    ]
  })
  assert.equal(textIn(chunks), "Rain.")
  assert.equal(native.named("createSession").length, threads.length)
})

test("destroyThread() ends one thread's session: the others stay, a step under way keeps its session until it ends, and the thread's next step starts anew", async () => {
  native.replies = [
    [{ type: "done" as const, text: "Hello there" }],
    [{ type: "done" as const, text: "Hello there" }],
    [{ type: "done" as const, text: "Again." }],
    [{ type: "done" as const, text: "Rain." }]
  ]
  const adapter = afmText({ native })
  await run(adapter, { threadId: "a" })
  await run(adapter, { threadId: "b" })
  const [a, b] = native.named("createSession").map((s) => s.sessionId)
  await adapter.destroyThread("a")
  assert.deepEqual(native.named("deleteSession"), [{ sessionId: a }])
  await adapter.destroyThread("nothing")
  assert.equal(native.named("deleteSession").length, 1)
  // Thread a's next step starts a new session from its messages.
  const next = [
    ...asked,
    { role: "assistant", content: "Hello there" },
    user("And tomorrow?")
  ]
  await run(adapter, { threadId: "a", messages: next })
  assert.equal(native.named("createSession").length, 3)

  // Thread b, let go while its step streams: the step ends on its session, which then ends.
  const stream = adapter
    .chatStream(chatOptions({ threadId: "b", messages: next }))
    [Symbol.asyncIterator]()
  let chunk = await stream.next()
  while (!chunk.done && (chunk.value as Chunk).type !== "TEXT_MESSAGE_CONTENT")
    chunk = await stream.next()
  await adapter.destroyThread("b")
  assert.ok(
    !native.named("deleteSession").some((d) => d.sessionId === b),
    "b's session is still in use"
  )
  const rest: Array<Chunk> = [chunk.value as Chunk]
  for (chunk = await stream.next(); !chunk.done; chunk = await stream.next())
    rest.push(chunk.value as Chunk)
  assert.equal(textIn(rest), "Rain.")
  assert.ok(
    native.named("deleteSession").some((d) => d.sessionId === b),
    "b's session ended with its step"
  )
  assert.equal(
    native.named("createSession").length,
    3,
    "b went on in its session"
  )

  // Thread c, let go while its session is still being made: it isn't kept, and ends with its step.
  native.replies.push(
    [{ type: "done" as const, text: "Hello there" }],
    [{ type: "done" as const, text: "Again." }]
  )
  const create = native.createSession.bind(native)
  let made!: () => void
  const gate = new Promise<void>((resolve) => (made = resolve))
  native.createSession = async (options) => {
    await create(options)
    await gate
  }
  const first = run(adapter, { threadId: "c" })
  while (native.named("createSession").length < 4)
    await new Promise((resolve) => setTimeout(resolve, 0))
  await adapter.destroyThread("c")
  native.createSession = create
  made()
  await first
  const c = native.named("createSession")[3].sessionId
  assert.ok(
    native.named("deleteSession").some((d) => d.sessionId === c),
    "c's session ended with its step"
  )
  await run(adapter, { threadId: "c", messages: next })
  assert.equal(
    native.named("createSession").length,
    5,
    "c's next step starts a new session"
  )
})

test("the thread's next message goes on in the same session, with or without reasoning", async () => {
  native.replies = [
    NOTES,
    REPLY,
    [{ type: "done", text: "Tomorrow now." }],
    [{ type: "done", text: "Rain." }],
    [{ type: "done", text: "Bye." }]
  ]
  const adapter = afmText({ native })
  await run(adapter, high)
  const second = [
    ...asked,
    { role: "assistant", content: "Hello there" },
    user("And tomorrow?")
  ]
  const chunks = await run(adapter, { ...high, messages: second })
  assert.equal(reasoningIn(chunks), "Tomorrow now.")
  assert.equal(textIn(chunks), "Rain.")
  await run(adapter, {
    messages: [
      ...second,
      { role: "assistant", content: "Rain." },
      user("Thanks")
    ]
  })
  assert.equal(
    native.named("createSession").length,
    1,
    "one session for the thread"
  )
  assert.equal(native.named("deleteSession").length, 0)
  const responds = native.named("respond") as Array<Respond>
  assert.deepEqual(
    responds.map((r) => r.turn),
    [1, 2, 3, 4, 5]
  )
  assert.equal(
    responds[2].prompt,
    drafting("And tomorrow?", second),
    "only the new message"
  )
  assert.equal(responds[3].prompt, "And tomorrow?", "the message again")
  assert.equal(
    responds[4].prompt,
    "Thanks",
    "without reasoning, the message as it is"
  )
})

test("reasoning off, or none: the thread's session answers the message, as without it", async () => {
  for (const extra of [{}, { reasoning: { level: "off", summary: true } }]) {
    native = new FakeNative()
    native.replies = [REPLY]
    const chunks = await run(afmText({ native }), extra)
    assert.ok(!chunks.some((c) => c.type.startsWith("REASONING")))
    assert.deepEqual(
      native.named("respond").map((r) => r.prompt),
      ["Weather in Paris?"]
    )
    assert.equal(native.named("deleteSession").length, 0, "kept for the thread")
  }
})

test("a thinking step's tool call waits like any other: the step with its result resumes the response, the notes about it after the result", async () => {
  const call = { id: "c1", name: "get_weather", arguments: '{"city":"Paris"}' }
  native.replies = [
    NOTES,
    [
      {
        type: "toolCalls",
        calls: [call],
        usage: { inputTokens: 110, outputTokens: 9 }
      }
    ],
    [{ type: "done", text: "It is 20 degrees." }]
  ]
  native.resumes = [
    [
      { type: "delta", text: "Sunny, 20 degrees." },
      { type: "done", text: "Sunny, 20 degrees." }
    ]
  ]
  const adapter = afmText({ native })
  const called = await run(adapter, { ...high, tools: [weather] })
  assert.equal(reasoningIn(called), "Needs the weather.")
  assert.equal(called.at(-1)?.finishReason, "tool_calls")
  assert.deepEqual(called.find((c) => c.type === "TOOL_CALL_END")?.input, {
    city: "Paris"
  })
  // The draft's tokens are in the step that made the call.
  assert.deepEqual(
    (called.at(-1)?.usage as Record<string, unknown>).completionTokensDetails,
    { reasoningTokens: 5 }
  )
  assert.equal(
    (called.at(-1)?.usage as Record<string, unknown>).completionTokens,
    14
  )

  const messages = [
    ...asked,
    {
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: "c1",
          type: "function",
          function: { name: "get_weather", arguments: '{"city":"Paris"}' }
        }
      ]
    },
    { role: "tool", toolCallId: "c1", content: "20C" }
  ]
  const answered = await run(adapter, { ...high, tools: [weather], messages })
  assert.equal(reasoningIn(answered), "It is 20 degrees.")
  assert.equal(textIn(answered), "Sunny, 20 degrees.")
  const [thread, side] = native.named("createSession")
  assert.deepEqual(native.named("submitToolResult"), [
    {
      sessionId: thread.sessionId,
      callId: "c1",
      output: afterResults("20C", "It is 20 degrees.", false)
    }
  ])
  assert.deepEqual(
    respondedIn(native),
    [thread.sessionId, thread.sessionId, side.sessionId],
    "the draft and the reply, then the notes about the result in a session of their own: the waiting response goes on"
  )
  // This native side can't put the tool's output back without the notes: the thread's session ends with the turn.
  assert.deepEqual(
    native.named("deleteSession").map((d) => d.sessionId),
    [side.sessionId, thread.sessionId]
  )
})

test("a conversation that ends in a tool's result, in a new session: the instruction alone asks for notes about the result", async () => {
  native.replies = [
    [{ type: "done", text: "It is 20 degrees." }],
    [{ type: "done", text: "Sunny, 20 degrees." }]
  ]
  const messages = [
    ...asked,
    {
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: "c1",
          type: "function",
          function: { name: "get_weather", arguments: '{"city":"Paris"}' }
        }
      ]
    },
    { role: "tool", toolCallId: "c1", content: "20C" }
  ]
  const chunks = await run(afmText({ native }), {
    ...high,
    tools: [weather],
    messages
  })
  assert.equal(reasoningIn(chunks), "It is 20 degrees.")
  assert.equal(textIn(chunks), "Sunny, 20 degrees.")
  const [session] = native.named("createSession")
  assert.deepEqual(
    (session.messages as Array<{ role: string }>).map((m) => m.role),
    ["user", "assistant", "tool"]
  )
  const responds = native.named("respond") as Array<Respond>
  assert.equal(
    responds[0].prompt,
    draftPrompt(undefined, draftInstruction(messages as never, false)),
    "there's no message to pair it with"
  )
  assert.match(
    responds[0].prompt,
    /what do the tool results above tell you, and is anything the user asked for still not done/
  )
  assert.equal(responds[1].prompt, REPLY_PROMPT)
})

test("a tool call the draft makes all the same is the step's: no reply is asked for, and its result resumes it", async () => {
  native.replies = [
    [
      { type: "delta", text: "Checking. " },
      {
        type: "toolCalls",
        calls: [
          { id: "d1", name: "get_weather", arguments: '{"city":"Paris"}' }
        ],
        usage: { inputTokens: 100, outputTokens: 12 }
      }
    ],
    [{ type: "done", text: "It is 20 degrees." }]
  ]
  native.resumes = [[{ type: "done", text: "Sunny." }]]
  const adapter = afmText({ native })
  const chunks = await run(adapter, { ...high, tools: [weather] })
  assert.equal(reasoningIn(chunks), "Checking. ")
  const types = typesOf(chunks)
  assert.deepEqual(types.slice(types.indexOf("REASONING_END") + 1), [
    "TOOL_CALL_START",
    "TOOL_CALL_ARGS",
    "TOOL_CALL_END",
    "RUN_FINISHED"
  ])
  assert.equal(chunks.find((c) => c.type === "TOOL_CALL_END")?.toolCallId, "d1")
  assert.equal(chunks.at(-1)?.finishReason, "tool_calls")
  assert.equal(
    (chunks.at(-1)?.usage as Record<string, unknown>).completionTokens,
    12
  )
  assert.equal(native.named("respond").length, 1)

  const answered = await run(adapter, {
    ...high,
    tools: [weather],
    messages: [
      ...asked,
      {
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "d1",
            type: "function",
            function: { name: "get_weather", arguments: '{"city":"Paris"}' }
          }
        ]
      },
      { role: "tool", toolCallId: "d1", content: "20C" }
    ]
  })
  assert.equal(textIn(answered), "Sunny.")
  const [thread, side] = native.named("createSession")
  assert.deepEqual(
    native.named("submitToolResult").map((s) => [s.sessionId, s.callId]),
    [[thread.sessionId, "d1"]]
  )
  assert.deepEqual(
    respondedIn(native),
    [thread.sessionId, side.sessionId],
    "the thread's session is asked for nothing more: the notes about the result are another session's"
  )
})

test("budgetTokens caps the notes; maximumResponseTokens covers the notes and the reply together", async () => {
  native.replies = [NOTES, REPLY]
  await run(afmText({ native }), {
    reasoning: { level: "high", summary: true, budgetTokens: 64 }
  })
  let responds = native.named("respond") as Array<Respond>
  assert.equal(responds[0].options.maximumResponseTokens, 64, "the draft's")
  assert.equal(
    "maximumResponseTokens" in responds[1].options,
    false,
    "the reply has no cap of its own"
  )

  native = new FakeNative()
  native.replies = [NOTES, REPLY]
  await run(afmText({ native }), {
    reasoning: { level: "high", summary: true, budgetTokens: 64 },
    modelOptions: { maximumResponseTokens: 20 }
  })
  responds = native.named("respond") as Array<Respond>
  assert.equal(
    responds[0].options.maximumResponseTokens,
    20,
    "the smaller of the two"
  )
  assert.equal(
    responds[1].options.maximumResponseTokens,
    15,
    "what the notes left"
  )

  // Notes that used the cap up leave no reply.
  native = new FakeNative()
  native.replies = [
    [
      {
        type: "done",
        text: "Needs the",
        usage: { inputTokens: 100, outputTokens: 5 }
      }
    ]
  ]
  const cut = await run(afmText({ native }), {
    ...high,
    modelOptions: { maximumResponseTokens: 5 }
  })
  assert.equal(reasoningIn(cut), "Needs the")
  assert.equal(textIn(cut), "")
  assert.equal(cut.at(-1)?.finishReason, "length")
  assert.equal(native.named("respond").length, 1)

  // A budget of none is no notes: the step is as without reasoning.
  native = new FakeNative()
  native.replies = [REPLY]
  const none = await run(afmText({ native }), {
    reasoning: { level: "high", summary: true, budgetTokens: 0 }
  })
  assert.ok(!none.some((c) => c.type.startsWith("REASONING")))
  assert.deepEqual(
    native.named("respond").map((r) => r.prompt),
    ["Weather in Paris?"]
  )
})

test("an abort mid-draft ends the reasoning, then RUN_ERROR (code aborted), and ends the session", async () => {
  const controller = new AbortController()
  native.replies = [[{ type: "delta", text: "Needs " }]]
  const chunks: Array<Chunk> = []
  for await (const chunk of afmText({ native }).chatStream(
    chatOptions({ ...high, abortController: controller })
  )) {
    chunks.push(chunk as Chunk)
    if (chunk.type === "REASONING_MESSAGE_CONTENT")
      controller.abort(new Error("stop"))
  }
  assert.deepEqual(typesOf(chunks), [
    "RUN_STARTED",
    "REASONING_START",
    "REASONING_MESSAGE_START",
    "REASONING_MESSAGE_CONTENT",
    "REASONING_MESSAGE_END",
    "REASONING_END",
    "RUN_ERROR"
  ])
  assert.equal(chunks.at(-1)?.code, "aborted")
  const [session] = native.named("createSession")
  assert.deepEqual(native.named("cancel"), [{ sessionId: session.sessionId }])
  assert.deepEqual(native.named("deleteSession"), [
    { sessionId: session.sessionId }
  ])
  assert.equal(native.named("respond").length, 1, "no reply was asked for")
})

test("chat() takes reasoning for the model and streams its notes", async () => {
  native.replies = [NOTES, REPLY]
  const chunks: Array<Chunk> = []
  for await (const chunk of chat({
    adapter: afmText({ native }),
    threadId: "chat-reasoning",
    messages: [{ role: "user", content: "Weather in Paris?" }],
    reasoning: { level: "high", budgetTokens: 64 },
    stream: true
  }))
    chunks.push(chunk as Chunk)
  assert.equal(reasoningIn(chunks), "Needs the weather.")
  assert.equal(textIn(chunks), "Hello there")
})

/**
 * A native side that changes a session's own conversation, as iOS/macOS 27's does: a structured answer's notes come
 * out before the answer, and once a turn is done its notes come out and a tool's output handed on with notes after
 * it is put back.
 */
class EditingNative extends FakeNative {
  override answer: NativeAvailability = {
    available: true,
    contextSize: 4096,
    editsTranscript: true,
    rewritesToolOutputs: true,
    rewritesResponses: true,
    removesAnsweredPrompts: true
  }
  async trimTranscript(options: Record<string, unknown>) {
    this.calls.push(["trimTranscript", options])
  }
  async rewriteTurn(options: Record<string, unknown>) {
    this.calls.push(["rewriteTurn", options])
  }
  async rewriteResponse(options: Record<string, unknown>) {
    this.calls.push(["rewriteResponse", options])
  }
}
/** The same calls where a session's own conversation can't be changed (before iOS/macOS 27): another session takes its place. */
class RebuildingNative extends EditingNative {
  override answer: NativeAvailability = {
    available: true,
    contextSize: 4096,
    rewritesToolOutputs: true,
    rewritesResponses: true
  }
}

/**
 * A native side whose responses can send nothing at all, as AFM 3 Core's (an iPhone, iOS 27) at times did for an
 * agent step that had to call a tool: stopped, a response says what it was doing, as the bridge's `cancel` does.
 */
class StallingNative extends EditingNative {
  override answer: NativeAvailability = {
    available: true,
    contextSize: 4096,
    editsTranscript: true,
    toolCallingModes: true,
    rewritesToolOutputs: true,
    rewritesResponses: true,
    removesAnsweredPrompts: true
  }
  /** What a stopped response says it had written; none sends no "cancelled" error, as a stuck native side. */
  account: Partial<Extract<Event, { type: "error" }>> | undefined = {
    usage: { inputTokens: 900, outputTokens: 2140 },
    writing: [
      {
        name: "get_weather",
        arguments: '{"city": "Paris 999999',
        length: 5012
      }
    ]
  }
  private live = new Map<string, number>()
  override async respond(
    options: { sessionId: string; turn: number } & Record<string, unknown>
  ) {
    this.live.set(options.sessionId, options.turn)
    await super.respond(options)
  }
  override async cancel(options: Record<string, unknown>) {
    await super.cancel(options)
    const sessionId = options.sessionId as string
    if (!this.account || !this.live.has(sessionId)) return
    const turn = this.live.get(sessionId) as number
    this.live.delete(sessionId)
    const event = {
      type: "error",
      code: "cancelled",
      message: "The response was stopped",
      ...this.account
    }
    setTimeout(() => this.emit({ ...event, sessionId, turn } as NativeEvent), 1)
  }
}

/** A logger that keeps its warnings. */
const warnings = () => {
  const warned: Array<[string, Record<string, unknown>]> = []
  return {
    warned,
    logger: {
      ...logger,
      warn: (message: string, meta: Record<string, unknown>) =>
        warned.push([message, meta])
    }
  }
}

test("a response that sends nothing for stallTimeout is stopped and asked again once, of a new session; what it was doing is in the warning", async () => {
  const stalling = new StallingNative()
  // The first response sends nothing at all.
  stalling.replies = [[], [weatherCall]]
  const { warned, logger } = warnings()
  const provided: Array<unknown> = []
  const chunks = await run(afmText({ native: stalling, stallTimeout: 30 }), {
    tools: [weather],
    toolChoice: "required",
    logger: {
      ...logger,
      provider: (_: string, meta: unknown) => provided.push(meta)
    }
  })
  assert.ok(JSON.stringify(provided).includes('"Paris 999999'))
  assert.deepEqual(typesOf(chunks), [
    "RUN_STARTED",
    "TOOL_CALL_START",
    "TOOL_CALL_ARGS",
    "TOOL_CALL_END",
    "RUN_FINISHED"
  ])
  const [first, second] = stalling.named("respond") as Array<Respond>
  assert.equal(stalling.named("respond").length, 2)
  assert.notEqual(second.sessionId, first.sessionId)
  assert.equal(second.prompt, "Weather in Paris?")
  assert.deepEqual(second.options, first.options)
  // The stalled response was stopped, and its session ended.
  assert.deepEqual(
    stalling.named("cancel").map((o) => o.sessionId),
    [first.sessionId]
  )
  assert.ok(
    stalling.named("deleteSession").some((o) => o.sessionId === first.sessionId)
  )
  const [warning] = warned
  assert.equal(
    warning?.[0],
    "afm response sent nothing, stopped and asked again"
  )
  assert.equal(warning?.[1].code, "stalled")
  assert.equal(
    warning?.[1].message,
    "The model sent nothing for 0.03 s, while it wrote 2140 tokens, writing get_weather (5012 characters of arguments so far)"
  )
  // What the arguments say is the user's: only in the provider category, off unless asked for.
  assert.ok(!JSON.stringify(warned).includes("Paris"))
})

test("a response that sends nothing twice fails as stalled; both are stopped, and a native side that says nothing once stopped doesn't hold the step", async () => {
  for (const account of [undefined, {}]) {
    const stalling = new StallingNative()
    stalling.account = account
    stalling.replies = [[], []]
    const chunks = await run(afmText({ native: stalling, stallTimeout: 30 }), {
      tools: [weather]
    })
    const failed = chunks.find((c) => c.type === "RUN_ERROR") as
      { code?: string; message?: string } | undefined
    assert.equal(failed?.code, "stalled")
    assert.equal(
      failed?.message,
      "The model sent no text and no tool call, asked twice. The model sent nothing for 0.03 s"
    )
    const responds = stalling.named("respond") as Array<Respond>
    assert.equal(responds.length, 2)
    // Each response is stopped, and every session ends: the model is free for the next request.
    const cancelled = stalling.named("cancel").map((o) => o.sessionId)
    for (const { sessionId } of responds) {
      assert.ok(cancelled.includes(sessionId))
      assert.ok(
        stalling.named("deleteSession").some((o) => o.sessionId === sessionId)
      )
    }
  }
})

test("a response that stops sending after its first text fails as stalled, and isn't asked again", async () => {
  const stalling = new StallingNative()
  stalling.account = {}
  stalling.replies = [[{ type: "delta", text: "On it." }]]
  const chunks = await run(afmText({ native: stalling, stallTimeout: 30 }), {
    tools: [weather]
  })
  assert.equal(textIn(chunks), "On it.")
  assert.equal(
    (chunks.find((c) => c.type === "RUN_ERROR") as { code?: string }).code,
    "stalled"
  )
  assert.equal(stalling.named("respond").length, 1)
})

test("notes that stop coming are gone without: the step replies in a new session, as for notes cut off", async () => {
  const stalling = new StallingNative()
  stalling.replies = [[NOTES[0] as Event], REPLY]
  const chunks = await run(afmText({ native: stalling, stallTimeout: 30 }), {
    ...high,
    tools: [weather]
  })
  assert.ok(!chunks.some((c) => c.type === "RUN_ERROR"))
  assert.equal(textIn(chunks), "Hello there")
  const [notes, reply] = stalling.named("respond") as Array<Respond>
  assert.notEqual(reply.sessionId, notes.sessionId)
  assert.ok(
    stalling.named("deleteSession").some((o) => o.sessionId === notes.sessionId)
  )
})

test("a structured answer that sends nothing fails as stalled, its session ended", async () => {
  const stalling = new StallingNative()
  stalling.replies = [[]]
  const chunks = await structured(
    afmText({ native: stalling, stallTimeout: 30 })
  )
  assert.equal(
    (chunks.find((c) => c.type === "RUN_ERROR") as { code?: string }).code,
    "stalled"
  )
  const [respond] = stalling.named("respond") as Array<Respond>
  assert.ok(
    stalling
      .named("deleteSession")
      .some((o) => o.sessionId === respond?.sessionId)
  )
})

test("without a stallTimeout, a response is waited for a minute: one that sends its event after a while still ends", async () => {
  native.replies = [[]]
  const adapter = afmText({ native })
  const step = run(adapter)
  // Sent late, past the tests' 30 ms: still read.
  await new Promise((resolve) => setTimeout(resolve, 80))
  const [respond] = native.named("respond") as Array<Respond>
  native.emit({
    type: "done",
    text: "Late",
    sessionId: respond?.sessionId as string,
    turn: respond?.turn as number
  } as NativeEvent)
  assert.equal(textIn(await step), "Late")
})
/** The iPhone's failure (iOS 27, AFM 3 Core): Apple's generic -1, over another, over the model service's 1041. */
const SYSTEM_MESSAGE =
  'Error Domain=FoundationModels.LanguageModelError Code=-1 "The operation couldn\'t be completed. (FoundationModels.LanguageModelError error -1.)" UserInfo={NSMultipleUnderlyingErrorsKey=( "Error Domain=FoundationModels.LanguageModelError Code=-1 \\"(null)\\" UserInfo={NSMultipleUnderlyingErrorsKey=(\\n \\"Error Domain=ModelManagerServices.ModelManagerError Code=1041 \\\\\\"(null)\\\\\\"\\"\\n)}" )}'
const systemFailed: Event = {
  type: "error",
  code: "systemError",
  message: SYSTEM_MESSAGE,
  domain: "FoundationModels.LanguageModelError",
  errorCode: -1,
  underlying: [
    { domain: "FoundationModels.LanguageModelError", code: -1 },
    { domain: "ModelManagerServices.ModelManagerError", code: 1041 }
  ]
}

test("a reply that fails in the system with nothing sent is asked again once, of a new session, while the model can run", async () => {
  native = new FakeNative()
  native.replies = [[systemFailed], REPLY]
  const { warned, logger } = warnings()
  const chunks = await run(afmText({ native }), {
    tools: [weather],
    logger
  })
  assert.ok(!chunks.some((c) => c.type === "RUN_ERROR"))
  assert.equal(textIn(chunks), "Hello there")
  const [first, second] = native.named("respond") as Array<Respond>
  assert.equal(native.named("respond").length, 2)
  assert.notEqual(second.sessionId, first.sessionId)
  assert.equal(second.prompt, "Weather in Paris?")
  assert.deepEqual(second.options, first.options)
  assert.ok(
    native.named("deleteSession").some((o) => o.sessionId === first.sessionId)
  )
  // The model was asked whether it can still run.
  assert.equal(native.named("availability").length > 0, true)
  const [warning] = warned
  assert.equal(warning?.[0], "afm response failed in the system, asked again")
  assert.equal(warning?.[1].message, SYSTEM_MESSAGE)
  assert.deepEqual(warning?.[1].underlying, [
    { domain: "FoundationModels.LanguageModelError", code: -1 },
    { domain: "ModelManagerServices.ModelManagerError", code: 1041 }
  ])
})

test("a reply that fails in the system twice fails with the system's error as it came", async () => {
  native.replies = [[systemFailed], [systemFailed]]
  const chunks = await run(afmText({ native }), { tools: [weather] })
  const failed = chunks.find((c) => c.type === "RUN_ERROR") as
    { code?: string; message?: string } | undefined
  assert.equal(failed?.code, "systemError")
  assert.equal(failed?.message, SYSTEM_MESSAGE)
  assert.equal(native.named("respond").length, 2)
})

test("errors the framework names, an error named only by its message, a system failure after text, and one while the model can't run aren't asked again", async () => {
  const cases: Array<[string, Array<Event>, NativeAvailability?]> = [
    ...[
      "guardrailViolation",
      "refusal",
      "rateLimited",
      "timeout",
      "assetsUnavailable",
      "concurrentRequests",
      "unsupportedLanguageOrLocale",
      "decodingFailure"
    ].map(
      (code) =>
        [code, [{ type: "error", code, message: "No" } as Event]] as [
          string,
          Array<Event>
        ]
    ),
    // Only the native side's code counts, not the message: the same failure from a bridge before "systemError"
    // (0.3.36), named by its description's first word, isn't asked again.
    ["Error", [{ type: "error", code: "Error", message: SYSTEM_MESSAGE }]],
    ["systemError", [{ type: "delta", text: "Sure, " }, systemFailed]],
    [
      "systemError",
      [systemFailed],
      { available: false, reason: "modelNotReady", contextSize: 4096 }
    ]
  ]
  for (const [code, events, answer] of cases) {
    native = new FakeNative()
    if (answer) native.answer = answer
    native.replies = [events, REPLY]
    const chunks = await run(afmText({ native }), { tools: [weather] })
    assert.equal(
      (chunks.find((c) => c.type === "RUN_ERROR") as { code?: string })?.code,
      code,
      code
    )
    assert.equal(native.named("respond").length, 1, code)
  }
})

test("notes that fail in the system are gone without: the step replies in a new session", async () => {
  native = new EditingNative()
  native.replies = [[systemFailed], REPLY]
  const chunks = await run(afmText({ native }), { ...high, tools: [weather] })
  assert.ok(!chunks.some((c) => c.type === "RUN_ERROR"))
  assert.equal(textIn(chunks), "Hello there")
  const [notes, reply] = native.named("respond") as Array<Respond>
  assert.notEqual(reply.sessionId, notes.sessionId)
})

test("a structured answer that fails in the system is asked once more, in a session of its own; twice, it fails as it came", async () => {
  native = new EditingNative()
  native.replies = [[systemFailed], ANSWER]
  const chunks = await structured(afmText({ native }))
  assert.deepEqual(answerIn(chunks), { city: "Paris" })
  const [first, second] = native.named("respond") as Array<
    Respond & { schema?: unknown }
  >
  assert.notEqual(second.sessionId, first.sessionId)
  assert.deepEqual(second.schema, first.schema)

  native = new EditingNative()
  native.replies = [[systemFailed], [systemFailed]]
  const failed = await structured(afmText({ native }))
  assert.equal(
    (failed.find((c) => c.type === "RUN_ERROR") as { code?: string }).code,
    "systemError"
  )
  assert.equal(native.named("respond").length, 2)
})
const WEATHER_CALL = {
  id: "c1",
  name: "get_weather",
  arguments: '{"city":"Paris"}'
}
const withResult = [
  ...asked,
  {
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: "c1",
        type: "function",
        function: { name: "get_weather", arguments: '{"city":"Paris"}' }
      }
    ]
  },
  { role: "tool", toolCallId: "c1", content: '{"temperature":"20C"}' }
]
/** The ask for notes after a tool's results, from iOS/macOS 27. */
const AFTER_TOOL =
  "Before replying, think it through in a sentence or two: what do the tool results above tell you, and will you answer now or call another tool? Write only that. Don't call tools or write the reply yet."
/** The ask for notes after a tool's results, before iOS/macOS 27. */
const KEPT_AFTER_TOOL =
  "Before replying, think it through in a sentence or two: what do the tool results above tell you, and is anything the user asked for still not done? Write only that. Don't call tools or write the reply yet."
/** A native side's calls that shape a session's conversation, with what tells them apart. */
const shaping = (side: FakeNative) =>
  side.calls
    .filter(([name]) =>
      ["respond", "trimTranscript", "submitToolResult", "rewriteTurn"].includes(
        name
      )
    )
    .map(([name, options]) => [
      name,
      name === "rewriteTurn"
        ? options.prompts
        : (options.prompt ?? options.entries ?? options.output)
    ])
/** The session each of a native side's responses was asked of, in turn. */
const respondedIn = (side: FakeNative) =>
  side.named("respond").map((r) => r.sessionId)

test("where a session's own conversation can be changed (iOS/macOS 27), the notes stay in the session as the model's own turn, their prompt taken out, and the message asks for the reply; the turn's end takes the notes out", async () => {
  const editing = new EditingNative()
  editing.replies = [
    NOTES,
    REPLY,
    [{ type: "done", text: "Tomorrow now." }],
    [{ type: "done", text: "Rain." }]
  ]
  const adapter = afmText({ native: editing })
  const chunks = await run(adapter, high)
  assert.equal(reasoningIn(chunks), "Needs the weather.")
  assert.equal(textIn(chunks), "Hello there")
  const [session] = editing.named("createSession")
  // The draft, an answer to the thinking schema prompted with the message as it is, then the reply after it,
  // prompted with the message again: nothing is taken out between them.
  assert.deepEqual(
    editing.calls
      .filter(([name]) => name === "respond" || name === "trimTranscript")
      .map(([name, options]) => [name, options.prompt ?? options.entries]),
    [
      ["respond", "Weather in Paris?"],
      ["respond", "Weather in Paris?"]
    ]
  )
  const [draft, reply] = editing.named("respond") as Array<
    Respond & { schema?: unknown }
  >
  assert.deepEqual(draft.schema, thinkingSchema)
  assert.equal(draft.options.toolCallingMode, "disallowed")
  // The schema stays out of the notes' prompt: read there, it was taken for the user asking for JSON.
  assert.equal(draft.options.includeSchemaInPrompt, false)
  assert.equal(reply.schema, undefined)
  assert.equal("includeSchemaInPrompt" in reply.options, false)
  assert.equal(editing.named("trimTranscript").length, 0, "the notes stay")
  // Between them the notes, the schema's answer, become the text they hold, and the native side takes the prompt
  // they answered out: the message then stands once, after the notes.
  assert.deepEqual(
    editing.calls
      .filter(([name]) => name === "respond" || name === "rewriteResponse")
      .map(([name, options]) => [name, options.text ?? options.prompt]),
    [
      ["respond", "Weather in Paris?"],
      ["rewriteResponse", "Needs the weather."],
      ["respond", "Weather in Paris?"]
    ]
  )
  assert.equal(
    editing.named("rewriteResponse")[0]?.sessionId,
    session.sessionId
  )
  // Once the reply is done, the turn's one prompt left (the reply's) and the notes before it become the message as
  // the user sent it: the notes aren't in the conversation.
  assert.deepEqual(editing.calls.at(-1), [
    "rewriteTurn",
    {
      sessionId: session.sessionId,
      prompts: 1,
      prompt: "Weather in Paris?",
      notes: 1
    }
  ])
  assert.equal(
    editing.named("deleteSession").length,
    0,
    "the thread's own session, kept"
  )

  // The next message, in the same session: its notes kept for the reply again, and the native side asked what it
  // can do only once.
  const second = [
    ...asked,
    { role: "assistant", content: "Hello there" },
    user("And tomorrow?")
  ]
  await run(adapter, { ...high, messages: second })
  assert.equal(editing.named("createSession").length, 1)
  assert.equal(editing.named("trimTranscript").length, 0)
  assert.equal(
    (editing.named("respond") as Array<Respond>)[3].prompt,
    "And tomorrow?"
  )
  assert.deepEqual(
    editing.named("rewriteTurn").map((r) => [r.prompts, r.notes, r.prompt]),
    [
      [1, 1, "Weather in Paris?"],
      [1, 1, "And tomorrow?"]
    ]
  )
  assert.equal(editing.named("availability").length, 1)
})

test("a native side without rewriteResponse (iOS/macOS 27) leaves the notes as the schema's answer, and the reply comes after them all the same", async () => {
  const editing = new EditingNative()
  editing.answer = {
    available: true,
    contextSize: 4096,
    editsTranscript: true,
    rewritesToolOutputs: true
  }
  editing.replies = [NOTES, REPLY]
  const chunks = await run(afmText({ native: editing }), high)
  assert.equal(textIn(chunks), "Hello there")
  assert.equal(editing.named("rewriteResponse").length, 0)
  assert.equal(editing.named("respond").length, 2)
  // Both prompts are still there for the turn's end to take out.
  assert.deepEqual(
    editing.named("rewriteTurn").map((r) => [r.prompts, r.notes]),
    [[2, undefined]]
  )
})

test("a native side whose rewriteResponse leaves the notes' prompt in (iOS/macOS 27) is asked for the reply with the message again, and both prompts come out", async () => {
  const editing = new EditingNative()
  editing.answer = {
    available: true,
    contextSize: 4096,
    editsTranscript: true,
    rewritesToolOutputs: true,
    rewritesResponses: true
  }
  editing.replies = [NOTES, REPLY]
  const chunks = await run(afmText({ native: editing }), high)
  assert.equal(textIn(chunks), "Hello there")
  assert.equal(editing.named("rewriteResponse").length, 1)
  assert.deepEqual(
    editing.named("rewriteTurn").map((r) => [r.prompts, r.notes]),
    [[2, undefined]]
  )
})

test("before iOS/macOS 27 the notes at a message aren't a schema's answer, and nothing rewrites them", async () => {
  const rebuilding = new RebuildingNative()
  rebuilding.replies = [NOTES, REPLY]
  await run(afmText({ native: rebuilding }), high)
  assert.equal(rebuilding.named("rewriteResponse").length, 0)
  assert.equal(
    (rebuilding.named("respond") as Array<Respond & { schema?: unknown }>)[0]
      ?.schema,
    undefined
  )
})

for (const code of ["guardrailViolation", "length"]) {
  test(`notes at a message that fail (${code}, iOS/macOS 27): the step replies without them from a new session, and the next turn goes on in it`, async () => {
    const editing = new EditingNative()
    editing.replies = [
      [{ type: "error", code, message: "Failed" }],
      REPLY,
      [{ type: "done", text: "Tomorrow now." }],
      [{ type: "done", text: "Rain." }]
    ]
    const adapter = afmText({ native: editing })
    const chunks = await run(adapter, high)
    assert.equal(reasoningIn(chunks), "")
    assert.equal(textIn(chunks), "Hello there")
    assert.equal(chunks.at(-1)?.type, "RUN_FINISHED")
    const [draft, reply] = editing.named("respond") as Array<
      Respond & { schema?: unknown }
    >
    assert.deepEqual(draft.schema, thinkingSchema)
    // The reply is asked for as a step without thinking asks for it, in a session the failed ask isn't in:
    // asked in the same one, the reply to a cut-off schema's answer wrote the schema out as its text.
    assert.equal(reply.prompt, "Weather in Paris?")
    assert.equal(reply.schema, undefined)
    assert.equal(reply.options.toolCallingMode, undefined)
    assert.notEqual(reply.sessionId, draft.sessionId)
    assert.equal(reply.turn, 1)
    const sessions = editing.named("createSession") as Array<{
      sessionId: string
      messages: Array<unknown>
    }>
    assert.deepEqual(
      sessions.map((session) => session.sessionId),
      [draft.sessionId, reply.sessionId]
    )
    assert.deepEqual(sessions[1].messages, [], "the conversation before it")
    assert.deepEqual(
      (editing.named("deleteSession") as Array<{ sessionId: string }>).map(
        (session) => session.sessionId
      ),
      [draft.sessionId],
      "the session the notes failed in ends"
    )
    assert.equal(editing.named("rewriteTurn").length, 0)
    // The new session is the thread's: the next message goes to it.
    await run(adapter, {
      ...high,
      messages: [
        ...asked,
        { role: "assistant", content: "Hello there" },
        user("And tomorrow?")
      ]
    })
    assert.equal(editing.named("createSession").length, 2)
    assert.equal(
      (editing.named("respond") as Array<Respond>)[2].sessionId,
      reply.sessionId
    )
  })
}

test("with trimThinking false the turn's notes stay in the session: no rewrite, and the next turn goes on in it", async () => {
  const editing = new EditingNative()
  editing.replies = [
    NOTES,
    REPLY,
    [{ type: "done", text: "Tomorrow now." }],
    [{ type: "done", text: "Rain." }]
  ]
  const adapter = afmText({ native: editing, trimThinking: false })
  const chunks = await run(adapter, high)
  assert.equal(reasoningIn(chunks), "Needs the weather.")
  assert.equal(textIn(chunks), "Hello there")
  await run(adapter, {
    ...high,
    messages: [
      ...asked,
      { role: "assistant", content: "Hello there" },
      user("And tomorrow?")
    ]
  })
  assert.equal(editing.named("rewriteTurn").length, 0)
  assert.equal(editing.named("trimTranscript").length, 0)
  assert.equal(editing.named("createSession").length, 1)
  assert.equal(editing.named("deleteSession").length, 0)
  assert.equal(
    (editing.named("respond") as Array<Respond>)[3].prompt,
    "And tomorrow?"
  )
})

test("a tool's results get notes of their own (iOS/macOS 27): drafted in a session made for them, holding the conversation, then handed to the waiting response after the result", async () => {
  const editing = new EditingNative()
  editing.replies = [
    NOTES,
    [
      {
        type: "toolCalls",
        calls: [WEATHER_CALL],
        usage: { inputTokens: 110, outputTokens: 9 }
      }
    ],
    [
      {
        type: "done",
        text: "It is 20 degrees.",
        usage: { inputTokens: 150, outputTokens: 6 }
      }
    ]
  ]
  editing.resumes = [
    [
      { type: "delta", text: "Sunny, 20 degrees." },
      {
        type: "done",
        text: "Sunny, 20 degrees.",
        usage: { inputTokens: 160, outputTokens: 4 }
      }
    ]
  ]
  const adapter = afmText({ native: editing, guardrails: "default" })
  const called = await run(adapter, {
    ...high,
    tools: [weather],
    modelOptions: { temperature: 0.2 }
  })
  assert.equal(called.at(-1)?.finishReason, "tool_calls")
  assert.equal(
    editing.named("rewriteTurn").length,
    0,
    "the turn isn't over: its notes stay"
  )

  const answered = await run(adapter, {
    ...high,
    tools: [weather],
    modelOptions: { temperature: 0.2 },
    messages: withResult
  })
  assert.equal(
    reasoningIn(answered),
    "It is 20 degrees.",
    "notes about the result"
  )
  assert.equal(textIn(answered), "Sunny, 20 degrees.")
  assert.equal(answered.at(-1)?.finishReason, "stop")
  // The step's tokens are the notes' and the reply's, the notes' as reasoning tokens.
  const usage = answered.at(-1)?.usage as Record<string, unknown>
  assert.equal(usage.promptTokens, 310)
  assert.equal(usage.completionTokens, 10)
  assert.deepEqual(usage.completionTokensDetails, { reasoningTokens: 6 })
  assert.deepEqual(shaping(editing), [
    ["respond", "Weather in Paris?"],
    // The notes at the message stay, and the reply is to the message again.
    ["respond", "Weather in Paris?"],
    // The session made for the notes holds the results: the instruction alone asks about them.
    ["respond", `Instructions:\n${AFTER_TOOL}`],
    // The result goes back into the waiting response, the notes after it under the plan's label.
    [
      "submitToolResult",
      afterResults('{"temperature":"20C"}', "It is 20 degrees.", true)
    ],
    // The reply's prompt, with the notes before it, becomes the message, and the result is as the tool gave it.
    ["rewriteTurn", 1]
  ])
  const [thread, side] = editing.named("createSession")
  assert.equal(editing.named("createSession").length, 2)
  // The session for the notes: the thread's instructions, tools and guardrails, and the conversation as chat() has it.
  assert.deepEqual(side.tools, thread.tools)
  assert.equal(side.guardrails, "default")
  assert.deepEqual(side.messages, [
    { role: "user", text: "Weather in Paris?" },
    {
      role: "assistant",
      text: "",
      toolCalls: [WEATHER_CALL]
    },
    {
      role: "tool",
      toolCallId: "c1",
      name: "get_weather",
      text: '{"temperature":"20C"}'
    }
  ])
  const responds = editing.named("respond") as Array<Respond>
  assert.deepEqual(respondedIn(editing), [
    thread.sessionId,
    thread.sessionId,
    side.sessionId
  ])
  assert.deepEqual(
    responds[2].options,
    {
      temperature: 0.2,
      maximumResponseTokens: 2048,
      toolCallingMode: "disallowed"
    },
    "notes call no tool"
  )
  assert.deepEqual(
    editing.named("deleteSession"),
    [{ sessionId: side.sessionId }],
    "the notes' session ends once they're written; the thread's is kept"
  )
  assert.deepEqual(editing.named("submitToolResult"), [
    {
      sessionId: thread.sessionId,
      callId: "c1",
      output: afterResults('{"temperature":"20C"}', "It is 20 degrees.", true)
    }
  ])
  assert.deepEqual(editing.named("rewriteTurn"), [
    {
      sessionId: thread.sessionId,
      prompts: 1,
      prompt: "Weather in Paris?",
      outputs: { c1: '{"temperature":"20C"}' },
      notes: 1
    }
  ])
  assert.ok(
    editing.calls.findIndex(([name]) => name === "deleteSession") <
      editing.calls.findIndex(([name]) => name === "submitToolResult"),
    "the notes' session is ended before the results go in"
  )
})

for (const level of ["minimal", "high"] as const) {
  test(`at reasoning ${level}, control tokens the notes write out come out of them, and out of the call that copied them`, async () => {
    const editing = new EditingNative()
    // AFM 3 Core's notes with the call written out in its own format, a token split between two deltas,
    // then the call, its arguments copied from the notes.
    const written =
      "Add them. add_to_cart{items:[{name:<ctrl46>apple<ctrl46>,quantity:2}]}"
    editing.replies = [
      [
        { type: "delta", text: "Add them. add_to_cart{items:[{name:<ct" },
        { type: "delta", text: "rl46>apple<ctrl46>,quantity:2}]}" },
        { type: "done", text: written }
      ],
      [
        {
          type: "toolCalls",
          calls: [
            {
              id: "c1",
              name: "add_to_cart",
              arguments: '{"items":[{"quantity":2,"name":"ctrl46applectrl46"}]}'
            }
          ]
        }
      ],
      [{ type: "done", text: "Added." }],
      [{ type: "done", text: "Added 2 apples." }]
    ]
    const cart = {
      name: "add_to_cart",
      description: "Adds items to the cart",
      inputSchema: { type: "object", properties: { items: { type: "array" } } }
    }
    const adapter = afmText({ native: editing })
    const reasoning = { level, summary: true }
    const chunks = await run(adapter, {
      reasoning,
      tools: [cart],
      messages: [user("Add 2 apples to my cart")]
    })
    const clean = "Add them. add_to_cart{items:[{name:apple,quantity:2}]}"
    assert.equal(reasoningIn(chunks), clean, "the notes as shown")
    const responds = editing.named("respond") as Array<Respond>
    assert.equal(
      responds[1].prompt,
      "Add 2 apples to my cart",
      "the notes stay in the session, and the reply is to the message again"
    )
    const args = chunks.find((c) => c.type === "TOOL_CALL_ARGS")
    assert.equal(args?.delta, '{"items":[{"quantity":2,"name":"apple"}]}')
    const end = chunks.find((c) => c.type === "TOOL_CALL_END")
    assert.deepEqual(end?.input, { items: [{ quantity: 2, name: "apple" }] })
    assert.ok(
      !JSON.stringify(chunks).includes("ctrl"),
      "no token anywhere in the step's events"
    )

    // The results step: a new session holds the call as the tool got it (the old one holds the model's arguments).
    await run(adapter, {
      reasoning,
      tools: [cart],
      messages: [
        user("Add 2 apples to my cart"),
        {
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: "c1",
              type: "function",
              function: { name: "add_to_cart", arguments: args?.delta }
            }
          ]
        },
        { role: "tool", toolCallId: "c1", content: "ok" }
      ]
    })
    assert.equal(editing.named("submitToolResult").length, 0, "not resumed")
    const [first, second] = editing.named("createSession")
    assert.deepEqual(editing.named("deleteSession")[0], {
      sessionId: first.sessionId
    })
    assert.deepEqual(second.messages, [
      { role: "user", text: "Add 2 apples to my cart" },
      {
        role: "assistant",
        text: "",
        toolCalls: [
          {
            id: "c1",
            name: "add_to_cart",
            arguments: '{"items":[{"quantity":2,"name":"apple"}]}'
          }
        ]
      },
      { role: "tool", toolCallId: "c1", name: "add_to_cart", text: "ok" }
    ])
  })
}

/** A turn whose notes leak a token, then a call that copied it: "ctrl46recordctrl46" for "record". */
const LEAKY_NOTES: Array<Event> = [
  { type: "delta", text: "Save it. save{name:<ctrl46>record<ctrl46>}" },
  { type: "done", text: "Save it. save{name:<ctrl46>record<ctrl46>}" }
]
const LEAKED_CALL: Event = {
  type: "toolCalls",
  calls: [
    { id: "c1", name: "save", arguments: '{"name":"ctrl46recordctrl46"}' }
  ]
}
const save = {
  name: "save",
  description: "Saves a record",
  inputSchema: { type: "object", properties: { name: { type: "string" } } }
}
const savedThen = (args: unknown, result: string) => [
  user("Save the record"),
  {
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: "c1",
        type: "function",
        function: { name: "save", arguments: args as string }
      }
    ]
  },
  { role: "tool", toolCallId: "c1", content: result }
]

test("in a turn whose notes leaked, a value the conversation holds as it is stays: a tool's result passed on, a name the user typed", async () => {
  // A tool's result, the text <ctrl46>, passed on to the next call.
  const editing = new EditingNative()
  editing.replies = [
    LEAKY_NOTES,
    [LEAKED_CALL],
    [{ type: "done", text: "Copy it." }],
    [
      {
        type: "toolCalls",
        calls: [{ id: "c2", name: "copy", arguments: '{"value":"<ctrl46>"}' }]
      }
    ]
  ]
  const copy = {
    name: "copy",
    description: "Copies a value",
    inputSchema: { type: "object", properties: { value: { type: "string" } } }
  }
  const adapter = afmText({ native: editing })
  const first = await run(adapter, {
    ...high,
    tools: [save, copy],
    messages: [user("Save the record")]
  })
  const args = first.find((c) => c.type === "TOOL_CALL_ARGS")?.delta
  assert.equal(args, '{"name":"record"}')
  const second = await run(adapter, {
    ...high,
    tools: [save, copy],
    messages: savedThen(args, "<ctrl46>")
  })
  const end = second.find((c) => c.type === "TOOL_CALL_END")
  assert.deepEqual(end?.input, { value: "<ctrl46>" })

  // A file name the user asked for, written like a wrapped value.
  const named = new EditingNative()
  named.replies = [
    LEAKY_NOTES,
    [
      {
        type: "toolCalls",
        calls: [
          { id: "c1", name: "save", arguments: '{"name":"ctrl46reportctrl46"}' }
        ]
      }
    ]
  ]
  const asked = await run(afmText({ native: named }), {
    ...high,
    tools: [save],
    messages: [user("Save it as ctrl46reportctrl46")]
  })
  const saved = asked.find((c) => c.type === "TOOL_CALL_END")
  assert.deepEqual(saved?.input, { name: "ctrl46reportctrl46" })
})

test("a path a tool returned in JSON, its backslashes escaped there, stays as the model passed it on", async () => {
  const editing = new EditingNative()
  editing.replies = [
    LEAKY_NOTES,
    [LEAKED_CALL],
    [{ type: "done", text: "Open it." }],
    [
      {
        type: "toolCalls",
        calls: [
          {
            id: "c2",
            name: "open",
            arguments: JSON.stringify({ path: "C:\\logs\\<ctrl46>.txt" })
          }
        ]
      }
    ]
  ]
  const open = {
    name: "open",
    description: "Opens a file",
    inputSchema: { type: "object", properties: { path: { type: "string" } } }
  }
  const adapter = afmText({ native: editing })
  const first = await run(adapter, {
    ...high,
    tools: [save, open],
    messages: [user("Save the record")]
  })
  const args = first.find((c) => c.type === "TOOL_CALL_ARGS")?.delta
  const second = await run(adapter, {
    ...high,
    tools: [save, open],
    messages: savedThen(args, JSON.stringify({ log: "C:\\logs\\<ctrl46>.txt" }))
  })
  const end = second.find((c) => c.type === "TOOL_CALL_END")
  assert.deepEqual(end?.input, { path: "C:\\logs\\<ctrl46>.txt" })
})

test("a path a tool returned as a key of its JSON (a directory listing) stays as the model passed it on", async () => {
  const editing = new EditingNative()
  editing.replies = [
    LEAKY_NOTES,
    [LEAKED_CALL],
    [{ type: "done", text: "Open it." }],
    [
      {
        type: "toolCalls",
        calls: [
          {
            id: "c2",
            name: "open",
            arguments: JSON.stringify({ path: "C:\\logs\\<ctrl46>.txt" })
          }
        ]
      }
    ]
  ]
  const open = {
    name: "open",
    description: "Opens a file",
    inputSchema: { type: "object", properties: { path: { type: "string" } } }
  }
  const adapter = afmText({ native: editing })
  const first = await run(adapter, {
    ...high,
    tools: [save, open],
    messages: [user("Save the record")]
  })
  const args = first.find((c) => c.type === "TOOL_CALL_ARGS")?.delta
  const second = await run(adapter, {
    ...high,
    tools: [save, open],
    messages: savedThen(
      args,
      JSON.stringify({ "C:\\logs\\<ctrl46>.txt": { size: 120 } })
    )
  })
  const end = second.find((c) => c.type === "TOOL_CALL_END")
  assert.deepEqual(end?.input, { path: "C:\\logs\\<ctrl46>.txt" })
})

test("a token the conversation holds is kept; another one the notes leak still comes out, of the notes and of the call", async () => {
  const editing = new EditingNative()
  editing.replies = [
    [
      {
        type: "done",
        text: "Keep <ctrl17>. list_files{folder:<ctrl46>notes<ctrl46>}"
      }
    ],
    [
      {
        type: "toolCalls",
        calls: [
          {
            id: "c1",
            name: "list_files",
            arguments: '{"folder":"ctrl46notesctrl46"}'
          }
        ]
      }
    ]
  ]
  const files = {
    name: "list_files",
    description: "Lists a folder's files",
    inputSchema: { type: "object", properties: { folder: { type: "string" } } }
  }
  const chunks = await run(afmText({ native: editing }), {
    ...high,
    tools: [files],
    messages: [
      user("What does <ctrl17> mean?"),
      { role: "assistant", content: "It's a control token." },
      user("Open notes")
    ]
  })
  assert.equal(reasoningIn(chunks), "Keep <ctrl17>. list_files{folder:notes}")
  const end = chunks.find((c) => c.type === "TOOL_CALL_END")
  assert.deepEqual(end?.input, { folder: "notes" })
})

for (const [label, wrapped] of [
  ["bracketed", "<ctrl46>reports/<ctrl17>/notes<ctrl46>"],
  ["bracketless", "ctrl46reports/<ctrl17>/notesctrl46"]
] as const) {
  test(`a path the user asked for, a token in it, wrapped in a leaked one (${label}): the wrapper comes out, the path stays`, async () => {
    const editing = new EditingNative()
    editing.replies = [
      [
        {
          type: "done",
          text: "open{path:<ctrl46>reports/<ctrl17>/notes<ctrl46>}"
        }
      ],
      [
        {
          type: "toolCalls",
          calls: [
            {
              id: "c1",
              name: "open",
              arguments: JSON.stringify({ path: wrapped })
            }
          ]
        }
      ]
    ]
    const open = {
      name: "open",
      description: "Opens a file",
      inputSchema: { type: "object", properties: { path: { type: "string" } } }
    }
    const chunks = await run(afmText({ native: editing }), {
      ...high,
      tools: [open],
      messages: [user("Open reports/<ctrl17>/notes")]
    })
    assert.equal(reasoningIn(chunks), "open{path:reports/<ctrl17>/notes}")
    const end = chunks.find((c) => c.type === "TOOL_CALL_END")
    assert.deepEqual(end?.input, { path: "reports/<ctrl17>/notes" })
  })
}

test("a message of JSON nested deeper than the call stack is answered: with reasoning off, and with it", async () => {
  const deep = "[".repeat(20000) + "]".repeat(20000)
  for (const extra of [{}, high]) {
    const editing = new EditingNative()
    editing.replies = [
      [{ type: "done", text: "Notes." }],
      [{ type: "done", text: "Nested arrays." }]
    ]
    const chunks = await run(afmText({ native: editing }), {
      ...extra,
      messages: [user(deep)]
    })
    assert.ok(!chunks.some((c) => c.type === "RUN_ERROR"))
  }
})

for (const [label, wrapped] of [
  ["bracketed", "<ctrl46>reports/<ctrl46>/notes<ctrl46>"],
  ["bracketless", "ctrl46reports/<ctrl46>/notesctrl46"]
] as const) {
  test(`a path the user asked for, wrapped in a token of the same kind as one in it (${label}): the wrapper comes off`, async () => {
    const editing = new EditingNative()
    editing.replies = [
      [
        {
          type: "done",
          text: "open{path:<ctrl46>reports/<ctrl46>/notes<ctrl46>}"
        }
      ],
      [
        {
          type: "toolCalls",
          calls: [
            {
              id: "c1",
              name: "open",
              arguments: JSON.stringify({ path: wrapped })
            }
          ]
        }
      ]
    ]
    const open = {
      name: "open",
      description: "Opens a file",
      inputSchema: { type: "object", properties: { path: { type: "string" } } }
    }
    const chunks = await run(afmText({ native: editing }), {
      ...high,
      tools: [open],
      messages: [user("Open reports/<ctrl46>/notes")]
    })
    const end = chunks.find((c) => c.type === "TOOL_CALL_END")
    assert.deepEqual(end?.input, { path: "reports/<ctrl46>/notes" })
  })
}

test("a value the tool's schema or the system prompt holds stays, in a turn whose notes leaked", async () => {
  for (const [label, extra] of [
    [
      "the tool's enum",
      {
        tools: [
          {
            name: "open",
            description: "Opens a file",
            inputSchema: {
              type: "object",
              properties: {
                path: { type: "string", enum: ["reports/<ctrl17>/notes"] }
              }
            }
          }
        ]
      }
    ],
    [
      "the system prompt",
      {
        systemPrompts: ["Files: reports/<ctrl17>/notes"],
        tools: [
          {
            name: "open",
            description: "Opens a file",
            inputSchema: {
              type: "object",
              properties: { path: { type: "string" } }
            }
          }
        ]
      }
    ]
  ] as const) {
    const editing = new EditingNative()
    editing.replies = [
      [{ type: "done", text: "open{path:<ctrl46>the notes<ctrl46>}" }],
      [
        {
          type: "toolCalls",
          calls: [
            {
              id: "c1",
              name: "open",
              arguments: '{"path":"reports/<ctrl17>/notes"}'
            }
          ]
        }
      ]
    ]
    const chunks = await run(afmText({ native: editing }), {
      ...high,
      ...extra,
      messages: [user("Open the notes")]
    })
    const end = chunks.find((c) => c.type === "TOOL_CALL_END")
    assert.deepEqual(end?.input, { path: "reports/<ctrl17>/notes" }, label)
  }
})

for (const [marker, asked] of [
  ["ctrl46", "ctrl46reportctrl46"],
  ["<ctrl46>", "<ctrl46>report<ctrl46>"]
] as const) {
  test(`a wrapper the user asked for (${marker}), with notes that don't show it, reaches the tool`, async () => {
    const editing = new EditingNative()
    editing.replies = [
      [{ type: "done", text: "Save the file with the marker on both sides." }],
      [
        {
          type: "toolCalls",
          calls: [
            {
              id: "c1",
              name: "save",
              arguments: JSON.stringify({ name: asked })
            }
          ]
        }
      ]
    ]
    const chunks = await run(afmText({ native: editing }), {
      ...high,
      tools: [save],
      messages: [
        user(
          `Save a file named report, with ${marker} added before and after it`
        )
      ]
    })
    const end = chunks.find((c) => c.type === "TOOL_CALL_END")
    assert.deepEqual(end?.input, { name: asked })
  })
}

test("a value a tool's description holds stays, in a turn whose notes leaked", async () => {
  const editing = new EditingNative()
  editing.replies = [
    [{ type: "done", text: "open{path:<ctrl46>the notes<ctrl46>}" }],
    [
      {
        type: "toolCalls",
        calls: [
          {
            id: "c1",
            name: "open",
            arguments: '{"path":"reports/<ctrl17>/notes"}'
          }
        ]
      }
    ]
  ]
  const chunks = await run(afmText({ native: editing }), {
    ...high,
    tools: [
      {
        name: "open",
        description: "Opens a file. The notes are at reports/<ctrl17>/notes.",
        inputSchema: {
          type: "object",
          properties: { path: { type: "string" } }
        }
      }
    ],
    messages: [user("Open the notes")]
  })
  const end = chunks.find((c) => c.type === "TOOL_CALL_END")
  assert.deepEqual(end?.input, { path: "reports/<ctrl17>/notes" })
})

test("a wrapper the user asked for stays where the notes repeat the value, or leak another token around something else", async () => {
  for (const [label, message, notes, name] of [
    [
      "the notes repeat it",
      "Save report with <ctrl46> on both sides",
      "The user wants the filename <ctrl46>report<ctrl46>.",
      "<ctrl46>report<ctrl46>"
    ],
    [
      "the notes repeat it, the call without brackets",
      "Save report with <ctrl46> on both sides",
      "The user wants the filename <ctrl46>report<ctrl46>.",
      "ctrl46reportctrl46"
    ],
    [
      "the notes leak another token around another value",
      "Save report with ctrl46 on both sides",
      "Check list_files{folder:<ctrl99>docs<ctrl99>} first.",
      "ctrl46reportctrl46"
    ]
  ] as const) {
    const editing = new EditingNative()
    editing.replies = [
      [{ type: "done", text: notes }],
      [
        {
          type: "toolCalls",
          calls: [
            { id: "c1", name: "save", arguments: JSON.stringify({ name }) }
          ]
        }
      ]
    ]
    const chunks = await run(afmText({ native: editing }), {
      ...high,
      tools: [save],
      messages: [user(message)]
    })
    const end = chunks.find((c) => c.type === "TOOL_CALL_END")
    assert.deepEqual(end?.input, { name }, label)
  }
})

test("a wrapper comes off only where the notes draft it in a call to the same tool, at the same whole key", async () => {
  const lookup = {
    name: "lookup",
    description: "Looks a file up",
    inputSchema: {
      type: "object",
      properties: { filename: { type: "string" } }
    }
  }
  const asked = "Save <ctrl46>report<ctrl46>"
  for (const [label, message, notes, name, expected] of [
    [
      "another tool's key that ends in the same name",
      asked,
      "lookup{filename:<ctrl46>report<ctrl46>} then save it.",
      "<ctrl46>report<ctrl46>",
      "<ctrl46>report<ctrl46>"
    ],
    [
      "the same tool, a key that ends in the same name",
      asked,
      "save{filename:<ctrl46>report<ctrl46>}",
      "<ctrl46>report<ctrl46>",
      "<ctrl46>report<ctrl46>"
    ],
    [
      "the key quoted, a space after its colon",
      asked,
      'save{"name": <ctrl46>report<ctrl46>}',
      "ctrl46reportctrl46",
      "report"
    ],
    [
      "a value that starts with digits, its marker on one side",
      "Save it under today's date",
      "save{name:<ctrl46>2026-12-04<ctrl46>}",
      "ctrl462026-12-04",
      "2026-12-04"
    ]
  ] as const) {
    const editing = new EditingNative()
    editing.replies = [
      [{ type: "done", text: notes }],
      [
        {
          type: "toolCalls",
          calls: [
            { id: "c1", name: "save", arguments: JSON.stringify({ name }) }
          ]
        }
      ]
    ]
    const chunks = await run(afmText({ native: editing }), {
      ...high,
      tools: [save, lookup],
      messages: [user(message)]
    })
    const end = chunks.find((c) => c.type === "TOOL_CALL_END")
    assert.deepEqual(end?.input, { name: expected }, label)
  }
})

test("a drafted wrapper comes off only at the same place in the arguments, an empty string too", async () => {
  const copy = {
    name: "copy",
    description: "Copies a file",
    inputSchema: {
      type: "object",
      properties: {
        source: { type: "object" },
        destination: { type: "object" }
      }
    }
  }
  const titled = {
    name: "save",
    description: "Saves a title",
    inputSchema: { type: "object", properties: { title: { type: "string" } } }
  }
  for (const [label, message, notes, tool, args, expected] of [
    [
      "another field's draft of the same name",
      "Copy report to <ctrl46>report<ctrl46>",
      "copy{source:{name:<ctrl46>report<ctrl46>}}",
      copy,
      {
        source: { name: "report" },
        destination: { name: "<ctrl46>report<ctrl46>" }
      },
      {
        source: { name: "report" },
        destination: { name: "<ctrl46>report<ctrl46>" }
      }
    ],
    [
      "the same nested field",
      "Copy draft to report",
      "copy{source:{name:<ctrl46>draft<ctrl46>},destination:{name:<ctrl46>report<ctrl46>}}",
      copy,
      {
        source: { name: "draft" },
        destination: { name: "ctrl46reportctrl46" }
      },
      { source: { name: "draft" }, destination: { name: "report" } }
    ],
    [
      "an empty string drafted so",
      "Clear the title",
      "save{title:<ctrl46><ctrl46>}",
      titled,
      { title: "ctrl46ctrl46" },
      { title: "" }
    ]
  ] as const) {
    const editing = new EditingNative()
    editing.replies = [
      [{ type: "done", text: notes }],
      [
        {
          type: "toolCalls",
          calls: [
            { id: "c1", name: tool.name, arguments: JSON.stringify(args) }
          ]
        }
      ]
    ]
    const chunks = await run(afmText({ native: editing }), {
      ...high,
      tools: [tool],
      messages: [user(message)]
    })
    const end = chunks.find((c) => c.type === "TOOL_CALL_END")
    assert.deepEqual(end?.input, expected, label)
  }
})

test("the notes' drafted calls are read outside strings: an example inside one isn't a call, a quoted value's comma isn't a field's end", async () => {
  const owned = {
    name: "save",
    description: "Saves a file",
    inputSchema: {
      type: "object",
      properties: { owner: { type: "string" }, name: { type: "string" } }
    }
  }
  for (const [label, message, notes, args, expected] of [
    [
      "an example of the call inside another call's string",
      "Save report with <ctrl46> on both sides",
      "log{message:<ctrl99>Example syntax: save{name:<ctrl46>report<ctrl46>}<ctrl99>}",
      { name: "<ctrl46>report<ctrl46>" },
      { name: "<ctrl46>report<ctrl46>" }
    ],
    [
      "an example inside a string the notes never close",
      "Save report with <ctrl46> on both sides",
      "log{message:<ctrl99>Example syntax: save{name:<ctrl46>report<ctrl46>}",
      { name: "<ctrl46>report<ctrl46>" },
      { name: "<ctrl46>report<ctrl46>" }
    ],
    [
      "a quoted value with a comma before the field",
      "Save report for Smith, Alice",
      'save{owner:"Smith, Alice",name:<ctrl46>report<ctrl46>}',
      { owner: "Smith, Alice", name: "ctrl46reportctrl46" },
      { owner: "Smith, Alice", name: "report" }
    ],
    [
      "a quoted value with an escaped quote",
      "Save report for Alice",
      'save{owner:"Alice \\"Al\\", Smith",name:<ctrl46>report<ctrl46>}',
      { owner: 'Alice "Al", Smith', name: "ctrl46reportctrl46" },
      { owner: 'Alice "Al", Smith', name: "report" }
    ]
  ] as const) {
    const editing = new EditingNative()
    editing.replies = [
      [{ type: "done", text: notes }],
      [
        {
          type: "toolCalls",
          calls: [{ id: "c1", name: "save", arguments: JSON.stringify(args) }]
        }
      ]
    ]
    const chunks = await run(afmText({ native: editing }), {
      ...high,
      tools: [owned],
      messages: [user(message)]
    })
    const end = chunks.find((c) => c.type === "TOOL_CALL_END")
    assert.deepEqual(end?.input, expected, label)
  }
})

test("a step's notes that never close a string don't keep the next step's draft from repairing its call", async () => {
  const log = {
    name: "log",
    description: "Logs a message",
    inputSchema: { type: "object", properties: { message: { type: "string" } } }
  }
  const editing = new EditingNative()
  editing.replies = [
    [{ type: "done", text: "log{message:<ctrl99>started" }],
    [
      {
        type: "toolCalls",
        calls: [{ id: "c1", name: "log", arguments: '{"message":"started"}' }]
      }
    ],
    // The notes about the log's result, in a session of their own.
    [{ type: "done", text: "save{name:<ctrl46>report<ctrl46>}" }]
  ]
  // The waiting response, given the result and the notes, makes the next call.
  editing.resumes = [
    [
      {
        type: "toolCalls",
        calls: [
          { id: "c2", name: "save", arguments: '{"name":"ctrl46reportctrl46"}' }
        ]
      }
    ]
  ]
  const adapter = afmText({ native: editing })
  const first = await run(adapter, {
    ...high,
    tools: [log, save],
    messages: [user("Log it, then save the report")]
  })
  const logged = first.find((c) => c.type === "TOOL_CALL_ARGS")?.delta
  const second = await run(adapter, {
    ...high,
    tools: [log, save],
    messages: [
      user("Log it, then save the report"),
      {
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "c1",
            type: "function",
            function: { name: "log", arguments: logged }
          }
        ]
      },
      { role: "tool", toolCallId: "c1", content: "ok" }
    ]
  })
  const end = second.find((c) => c.type === "TOOL_CALL_END")
  assert.deepEqual(end?.input, { name: "report" })
  assert.equal(editing.named("submitToolResult").length, 1, "resumed")
})

test("an earlier step's draft doesn't repair a later step's call", async () => {
  const editing = new EditingNative()
  editing.replies = [
    [{ type: "done", text: "save{name:<ctrl46>report<ctrl46>}" }],
    [
      {
        type: "toolCalls",
        calls: [{ id: "c1", name: "save", arguments: '{"name":"report"}' }]
      }
    ],
    [{ type: "done", text: "Now the second file." }]
  ]
  editing.resumes = [
    [
      {
        type: "toolCalls",
        calls: [
          { id: "c2", name: "save", arguments: '{"name":"ctrl46reportctrl46"}' }
        ]
      }
    ]
  ]
  const asked = "Save report, then the same name with ctrl46 on both sides"
  const adapter = afmText({ native: editing })
  const first = await run(adapter, {
    ...high,
    tools: [save],
    messages: [user(asked)]
  })
  const saved = first.find((c) => c.type === "TOOL_CALL_ARGS")?.delta
  const second = await run(adapter, {
    ...high,
    tools: [save],
    messages: savedThen(saved, "ok").map((m, i) => (i === 0 ? user(asked) : m))
  })
  const end = second.find((c) => c.type === "TOOL_CALL_END")
  assert.deepEqual(end?.input, { name: "ctrl46reportctrl46" })
  assert.equal(editing.named("submitToolResult").length, 1, "resumed")
})

test("one drafted save repairs at most one save of a batch: the one written clean takes it", async () => {
  const editing = new EditingNative()
  editing.replies = [
    [{ type: "done", text: "save{name:<ctrl46>report<ctrl46>}" }],
    [
      {
        type: "toolCalls",
        calls: [
          { id: "c1", name: "save", arguments: '{"name":"report"}' },
          { id: "c2", name: "save", arguments: '{"name":"ctrl46reportctrl46"}' }
        ]
      }
    ]
  ]
  const chunks = await run(afmText({ native: editing }), {
    ...high,
    tools: [save],
    messages: [user("Save report, and the same name with ctrl46 on both sides")]
  })
  assert.deepEqual(
    chunks.filter((c) => c.type === "TOOL_CALL_END").map((c) => c.input),
    [{ name: "report" }, { name: "ctrl46reportctrl46" }]
  )
})

test("two drafted emails to one recipient: each call is repaired with the draft its subject matches", async () => {
  const sendEmail = {
    name: "send_email",
    description: "Sends an email",
    inputSchema: {
      type: "object",
      properties: { to: { type: "string" }, subject: { type: "string" } }
    }
  }
  const editing = new EditingNative()
  editing.replies = [
    [
      {
        type: "done",
        text: "send_email{to:<ctrl46>alice@example.com<ctrl46>,subject:<ctrl46>Monday<ctrl46>} send_email{subject:<ctrl46>Tuesday<ctrl46>,to:<ctrl46>alice@example.com<ctrl46>}"
      }
    ],
    [
      {
        type: "toolCalls",
        calls: [
          {
            id: "c1",
            name: "send_email",
            arguments:
              '{"to":"ctrl46alice@example.comctrl46","subject":"Monday"}'
          },
          {
            id: "c2",
            name: "send_email",
            arguments:
              '{"to":"ctrl46alice@example.comctrl46","subject":"Tuesday"}'
          }
        ]
      }
    ]
  ]
  const chunks = await run(afmText({ native: editing }), {
    ...high,
    tools: [sendEmail],
    messages: [user("Email Alice about Monday, and about Tuesday")]
  })
  assert.deepEqual(
    chunks.filter((c) => c.type === "TOOL_CALL_END").map((c) => c.input),
    [
      { to: "alice@example.com", subject: "Monday" },
      { to: "alice@example.com", subject: "Tuesday" }
    ]
  )
})

test("a draft for another record (by value or by type), or one a clean call already followed, doesn't repair a call", async () => {
  const tool = (name: string, keys: Array<string>) => ({
    name,
    description: name,
    inputSchema: {
      type: "object",
      properties: Object.fromEntries(keys.map((key) => [key, {}]))
    }
  })
  for (const [notes, calls, asked, expected, tools] of [
    [
      "update{id:1,title:<ctrl46>report<ctrl46>}",
      ['{"id":2,"title":"ctrl46reportctrl46"}'],
      "Title record 2 ctrl46reportctrl46",
      [{ id: 2, title: "ctrl46reportctrl46" }],
      [tool("update", ["id", "title"])]
    ],
    [
      "send_email{to:<ctrl46>alice@example.com<ctrl46>} send_email{to:<ctrl46>alice@example.com<ctrl46>,subject:<ctrl46>Monday<ctrl46>}",
      [
        '{"to":"alice@example.com","subject":"Monday"}',
        '{"to":"ctrl46alice@example.comctrl46","subject":"Tuesday"}'
      ],
      "Email Alice about Monday, and about Tuesday",
      [
        { to: "alice@example.com", subject: "Monday" },
        { to: "alice@example.com", subject: "Tuesday" }
      ],
      [tool("send_email", ["to", "subject"])]
    ],
    [
      'update{id:"001",title:<ctrl46>report<ctrl46>}',
      ['{"id":1,"title":"ctrl46reportctrl46"}'],
      "Title record 1 ctrl46reportctrl46",
      [{ id: 1, title: "ctrl46reportctrl46" }],
      [tool("update", ["id", "title"])]
    ],
    ...(
      [
        [
          '{"to":"alice@example.com","subject":"Monday","priority":"normal"}',
          '{"to":"ctrl46alice@example.comctrl46","subject":"Tuesday","priority":"normal"}'
        ],
        [
          '{"to":"ctrl46alice@example.comctrl46","subject":"Tuesday","priority":"normal"}',
          '{"to":"alice@example.com","subject":"Monday","priority":"normal"}'
        ]
      ] as const
    ).map(
      (order) =>
        [
          "send_email{to:<ctrl46>alice@example.com<ctrl46>,subject:<ctrl46>Monday<ctrl46>} send_email{to:<ctrl46>alice@example.com<ctrl46>,priority:normal}",
          order,
          "Email Alice about Monday, and about Tuesday, at normal priority",
          order.map((args) => ({
            ...JSON.parse(args),
            to: "alice@example.com"
          })),
          [tool("send_email", ["to", "subject", "priority"])]
        ] as const
    )
  ] as const) {
    const editing = new EditingNative()
    editing.replies = [
      [{ type: "done", text: notes }],
      [
        {
          type: "toolCalls",
          calls: calls.map((args, i) => ({
            id: `c${i}`,
            name: tools[0].name,
            arguments: args
          }))
        }
      ]
    ]
    const chunks = await run(afmText({ native: editing }), {
      ...high,
      tools: [...tools],
      messages: [user(asked)]
    })
    assert.deepEqual(
      chunks.filter((c) => c.type === "TOOL_CALL_END").map((c) => c.input),
      expected
    )
  }
})

test("a call no draft of its own supports reaches the tool as written, and other calls don't stop a repair", async () => {
  const fields = Array.from({ length: 8 }, (_, i) => `f${i}`)
  const sendEmail = {
    name: "send_email",
    description: "Sends an email",
    inputSchema: {
      type: "object",
      properties: Object.fromEntries(fields.map((field) => [field, {}]))
    }
  }
  const lookup = {
    name: "lookup",
    description: "Looks a name up",
    inputSchema: { type: "object", properties: { name: { type: "string" } } }
  }
  const email = JSON.stringify(
    Object.fromEntries(fields.map((field) => [field, "x"]))
  )
  for (const [notes, calls, expected] of [
    [
      "lookup{name:<ctrl46>status<ctrl46>}",
      [{ name: "save", arguments: '{"name":"<ctrl46>report<ctrl46>"}' }],
      [{ name: "<ctrl46>report<ctrl46>" }]
    ],
    [
      "save{name:<ctrl46>report<ctrl46>} " +
        fields
          .map((field) => `send_email{${field}:<ctrl46>x<ctrl46>}`)
          .join(" "),
      [
        ...fields.map(() => ({ name: "send_email", arguments: email })),
        { name: "save", arguments: '{"name":"ctrl46reportctrl46"}' }
      ],
      [...fields.map(() => JSON.parse(email)), { name: "report" }]
    ]
  ] as const) {
    const editing = new EditingNative()
    editing.replies = [
      [{ type: "done", text: notes }],
      [
        {
          type: "toolCalls",
          calls: calls.map((call, i) => ({ id: `c${i}`, ...call }))
        }
      ]
    ]
    const chunks = await run(afmText({ native: editing }), {
      ...high,
      tools: [save, sendEmail, lookup],
      messages: [
        user("Save report with ctrl46 in angle brackets on both sides")
      ]
    })
    assert.deepEqual(
      chunks.filter((c) => c.type === "TOOL_CALL_END").map((c) => c.input),
      expected
    )
  }
})

// A step that takes a session another step holds waits on it forever: the timeout fails the test instead.
test(
  "two steps with the same results for a repaired call: each goes to a session of its own, and the old one ends once",
  { timeout: 5000 },
  async () => {
    const editing = new EditingNative()
    editing.replies = [
      LEAKY_NOTES,
      [LEAKED_CALL],
      [{ type: "done", text: "Saved." }],
      [{ type: "done", text: "Saved." }],
      [{ type: "done", text: "Saved the record." }],
      [{ type: "done", text: "Saved the record." }]
    ]
    const adapter = afmText({ native: editing })
    const first = await run(adapter, {
      ...high,
      tools: [save],
      messages: [user("Save the record")]
    })
    const args = first.find((c) => c.type === "TOOL_CALL_ARGS")?.delta
    const step = { ...high, tools: [save], messages: savedThen(args, "ok") }
    const both = await Promise.all([run(adapter, step), run(adapter, step)])
    for (const chunks of both) {
      assert.ok(!chunks.some((c) => c.type === "RUN_ERROR"))
      assert.equal(chunks.at(-1)?.finishReason, "stop")
    }
    assert.equal(editing.named("submitToolResult").length, 0, "not resumed")
    const [old, ...fresh] = editing.named("createSession")
    assert.equal(fresh.length, 2)
    const deleted = editing.named("deleteSession").map((d) => d.sessionId)
    assert.equal(deleted.filter((id) => id === old.sessionId).length, 1)
    // One new session is the thread's, kept; the other, no thread's, ends with its step.
    assert.equal(
      fresh.filter((session) => deleted.includes(session.sessionId)).length,
      1
    )
  }
)

test("a repaired call's results go to a new session holding the conversation, with the call as the tool got it: with notes or without, on either OS", async () => {
  for (const [label, native, second] of [
    ["reasoning off for the results", new EditingNative(), {}],
    ["notes about the results (iOS/macOS 27)", new EditingNative(), high],
    ["notes about the results (before 27)", new RebuildingNative(), high]
  ] as const) {
    native.replies = [
      LEAKY_NOTES,
      [LEAKED_CALL],
      ...(second === high
        ? [[{ type: "done", text: "Saved." }] as Array<Event>]
        : []),
      [{ type: "done", text: "Saved the record." }]
    ]
    const adapter = afmText({ native })
    const first = await run(adapter, {
      ...high,
      tools: [save],
      messages: [user("Save the record")]
    })
    const args = first.find((c) => c.type === "TOOL_CALL_ARGS")?.delta
    assert.equal(args, '{"name":"record"}', label)
    const answered = await run(adapter, {
      ...second,
      tools: [save],
      messages: savedThen(args, "ok")
    })
    assert.equal(textIn(answered), "Saved the record.", label)
    assert.equal(native.named("submitToolResult").length, 0, label)
    const sessions = native.named("createSession")
    assert.equal(sessions.length, 2, label)
    assert.deepEqual(
      native.named("deleteSession"),
      [{ sessionId: sessions[0].sessionId }],
      `${label}: the session that holds the model's arguments ends`
    )
    assert.ok(
      JSON.stringify(sessions[1].messages).includes(
        '{\\"name\\":\\"record\\"}'
      ),
      `${label}: the new session holds the call as the tool got it`
    )
    assert.ok(!JSON.stringify(sessions[1].messages).includes("ctrl"), label)
    // Its notes, if any, are its own, asked of it like a turn that began with a tool's result.
    assert.ok(
      respondedIn(native)
        .slice(2)
        .every((id) => id === sessions[1].sessionId),
      label
    )
  }
})

test("without notes that leaked them, a call's control tokens are the model's to pass on: a search for the text <ctrl46>", async () => {
  native = new FakeNative()
  native.replies = [
    [
      {
        type: "toolCalls",
        calls: [{ id: "c1", name: "search", arguments: '{"query":"<ctrl46>"}' }]
      }
    ]
  ]
  const search = {
    name: "search",
    description: "Searches",
    inputSchema: { type: "object", properties: { query: { type: "string" } } }
  }
  const chunks = await run(afmText({ native }), {
    tools: [search],
    messages: [user("Search for the text <ctrl46>")]
  })
  const end = chunks.find((c) => c.type === "TOOL_CALL_END")
  assert.deepEqual(end?.input, { query: "<ctrl46>" })
})

test("a conversation that holds control tokens itself keeps them, in the notes and in the calls", async () => {
  const editing = new EditingNative()
  editing.replies = [
    [{ type: "done", text: "Search for <ctrl46>." }],
    [
      {
        type: "toolCalls",
        calls: [{ id: "c1", name: "search", arguments: '{"query":"<ctrl46>"}' }]
      }
    ]
  ]
  const search = {
    name: "search",
    description: "Searches",
    inputSchema: { type: "object", properties: { query: { type: "string" } } }
  }
  const chunks = await run(afmText({ native: editing }), {
    ...high,
    tools: [search],
    messages: [user("Search for the text <ctrl46>")]
  })
  assert.equal(reasoningIn(chunks), "Search for <ctrl46>.")
  const responds = editing.named("respond") as Array<Respond>
  // The notes stay in the session as written, and the reply is to the message again, its token and all.
  assert.equal(responds[1].prompt, "Search for the text <ctrl46>")
  const end = chunks.find((c) => c.type === "TOOL_CALL_END")
  assert.deepEqual(end?.input, { query: "<ctrl46>" })
})

test("before iOS/macOS 27 the notes stay in the session for the reply, and all of the turn's thinking comes out once it's done", async () => {
  const old = new RebuildingNative()
  old.replies = [NOTES, REPLY]
  const adapter = afmText({ native: old })
  const chunks = await run(adapter, high)
  assert.equal(reasoningIn(chunks), "Needs the weather.")
  assert.equal(textIn(chunks), "Hello there")
  const [session] = old.named("createSession")
  // The notes' prompt, its notes left where they are, and the user's message again for the reply: the turn's two
  // prompts become the message.
  assert.deepEqual(shaping(old), [
    ["respond", drafting("Weather in Paris?", asked)],
    ["respond", "Weather in Paris?"],
    ["rewriteTurn", 2]
  ])
  assert.equal(
    old.named("trimTranscript").length,
    0,
    "nothing comes out between the notes and the reply"
  )
  assert.deepEqual(old.named("rewriteTurn"), [
    { sessionId: session.sessionId, prompts: 2, prompt: "Weather in Paris?" }
  ])
})

test("before iOS/macOS 27 a tool's results get notes too, and the session made for them is without the turn's asks so far", async () => {
  const old = new RebuildingNative()
  old.replies = [
    NOTES,
    [{ type: "toolCalls", calls: [WEATHER_CALL] }],
    [{ type: "done", text: "It is 20 degrees." }]
  ]
  old.resumes = [[{ type: "done", text: "Sunny, 20 degrees." }]]
  const adapter = afmText({ native: old })
  await run(adapter, { ...high, tools: [weather] })
  const answered = await run(adapter, {
    ...high,
    tools: [weather],
    messages: withResult
  })
  assert.equal(
    reasoningIn(answered),
    "It is 20 degrees.",
    "notes about the result"
  )
  assert.equal(textIn(answered), "Sunny, 20 degrees.")
  assert.deepEqual(shaping(old), [
    ["respond", drafting("Weather in Paris?", asked)],
    ["respond", "Weather in Paris?"],
    // The session made for the notes holds the results: the instruction alone asks about them.
    ["respond", `Instructions:\n${KEPT_AFTER_TOOL}`],
    [
      "submitToolResult",
      afterResults('{"temperature":"20C"}', "It is 20 degrees.", false)
    ],
    // The notes' prompt at the message and the ask for the reply become the message, and the result is put back.
    ["rewriteTurn", 2]
  ])
  const [thread, side] = old.named("createSession")
  // The session made for the notes holds the conversation as chat() has it: the message as the user sent it,
  // without the notes' prompt, the notes or the ask for the reply.
  assert.deepEqual(
    (side.messages as Array<{ role: string; text: string }>).map((m) => [
      m.role,
      m.text
    ]),
    [
      ["user", "Weather in Paris?"],
      ["assistant", ""],
      ["tool", '{"temperature":"20C"}']
    ]
  )
  assert.deepEqual(respondedIn(old), [
    thread.sessionId,
    thread.sessionId,
    side.sessionId
  ])
  assert.deepEqual(old.named("deleteSession"), [{ sessionId: side.sessionId }])
  assert.deepEqual(old.named("rewriteTurn"), [
    {
      sessionId: thread.sessionId,
      prompts: 2,
      prompt: "Weather in Paris?",
      outputs: { c1: '{"temperature":"20C"}' }
    }
  ])
  assert.equal(old.named("trimTranscript").length, 0)
})

test("before iOS/macOS 27 a draft that called the tool itself (the framework can't be told not to): the results get their notes all the same", async () => {
  const old = new RebuildingNative()
  old.replies = [
    [{ type: "toolCalls", calls: [WEATHER_CALL] }],
    [{ type: "done", text: "It is 20 degrees." }]
  ]
  old.resumes = [[{ type: "done", text: "Sunny." }]]
  const adapter = afmText({ native: old })
  await run(adapter, { ...high, tools: [weather] })
  const answered = await run(adapter, {
    ...high,
    tools: [weather],
    messages: withResult
  })
  assert.equal(reasoningIn(answered), "It is 20 degrees.")
  assert.equal(textIn(answered), "Sunny.")
  assert.deepEqual(shaping(old), [
    ["respond", drafting("Weather in Paris?", asked)],
    ["respond", `Instructions:\n${KEPT_AFTER_TOOL}`],
    [
      "submitToolResult",
      afterResults('{"temperature":"20C"}', "It is 20 degrees.", false)
    ],
    // The notes' prompt, the turn's one, becomes the message.
    ["rewriteTurn", 1]
  ])
  assert.deepEqual(
    old.named("rewriteTurn").map((r) => [r.prompts, r.prompt, r.outputs]),
    [[1, "Weather in Paris?", { c1: '{"temperature":"20C"}' }]]
  )
})

test("notes about a tool's results that call a tool instead aren't handed on: the waiting response gets the results alone", async () => {
  for (const side of [new EditingNative(), new RebuildingNative()]) {
    side.replies = [
      NOTES,
      [{ type: "toolCalls", calls: [WEATHER_CALL] }],
      [
        { type: "delta", text: "Checking again. " },
        {
          type: "toolCalls",
          calls: [{ id: "x1", name: "get_weather", arguments: "{}" }]
        }
      ]
    ]
    side.resumes = [[{ type: "done", text: "Sunny." }]]
    const adapter = afmText({ native: side })
    await run(adapter, { ...high, tools: [weather] })
    const answered = await run(adapter, {
      ...high,
      tools: [weather],
      messages: withResult
    })
    assert.equal(reasoningIn(answered), "Checking again. ")
    assert.equal(textIn(answered), "Sunny.")
    assert.ok(
      !answered.some((c) => c.type.startsWith("TOOL_CALL")),
      "the notes' call isn't the step's"
    )
    const [thread, notes] = side.named("createSession")
    assert.deepEqual(side.named("submitToolResult"), [
      {
        sessionId: thread.sessionId,
        callId: "c1",
        output: '{"temperature":"20C"}'
      }
    ])
    assert.deepEqual(side.named("deleteSession"), [
      { sessionId: notes.sessionId }
    ])
    // Nothing to put back: the turn is rewritten as one without notes in a result, and the session kept.
    assert.equal(side.named("rewriteTurn").length, 1)
    assert.equal("outputs" in side.named("rewriteTurn")[0], false)
  }
})

test("a conversation that ends in a tool's result, in a new session: the notes' prompt and the ask for the reply come out whole, there's no message to leave", async () => {
  const editing = new EditingNative()
  editing.replies = [
    [{ type: "done", text: "It is 20 degrees." }],
    [{ type: "done", text: "Sunny, 20 degrees." }]
  ]
  await run(afmText({ native: editing }), {
    ...high,
    tools: [weather],
    messages: withResult
  })
  const [session] = editing.named("createSession")
  assert.equal(
    editing.named("submitToolResult").length,
    0,
    "no response waited for the results"
  )
  assert.equal(
    editing.named("createSession").length,
    1,
    "the notes are the thread's session's own"
  )
  // The instruction alone asks about the result, and the notes stay for the reply, asked for without a message.
  assert.deepEqual(shaping(editing), [
    ["respond", `Instructions:\n${AFTER_TOOL}`],
    ["respond", REPLY_PROMPT],
    ["rewriteTurn", 2]
  ])
  assert.deepEqual(editing.named("rewriteTurn"), [
    { sessionId: session.sessionId, prompts: 2 }
  ])
})

test("a turn that began without notes and got them at a tool's results puts the result back alone: no prompts to rewrite", async () => {
  const editing = new EditingNative()
  editing.replies = [
    [{ type: "toolCalls", calls: [WEATHER_CALL] }],
    [{ type: "done", text: "It is 20 degrees." }]
  ]
  editing.resumes = [[{ type: "done", text: "Sunny." }]]
  const adapter = afmText({ native: editing })
  // The message is answered without reasoning, the tool's results with it.
  await run(adapter, { tools: [weather] })
  const answered = await run(adapter, {
    ...high,
    tools: [weather],
    messages: withResult
  })
  assert.equal(reasoningIn(answered), "It is 20 degrees.")
  assert.equal(textIn(answered), "Sunny.")
  const [thread, side] = editing.named("createSession")
  assert.deepEqual(editing.named("rewriteTurn"), [
    {
      sessionId: thread.sessionId,
      prompts: 0,
      outputs: { c1: '{"temperature":"20C"}' }
    }
  ])
  assert.deepEqual(editing.named("deleteSession"), [
    { sessionId: side.sessionId }
  ])
})

test("the last of a step's results carries the notes, and only its output is put back", async () => {
  const editing = new EditingNative()
  const calls = [
    WEATHER_CALL,
    { id: "c2", name: "get_weather", arguments: '{"city":"Rome"}' }
  ]
  editing.replies = [
    NOTES,
    [{ type: "toolCalls", calls }],
    [{ type: "done", text: "Paris 20, Rome 25." }]
  ]
  editing.resumes = [[{ type: "done", text: "Rome is warmer." }]]
  const adapter = afmText({ native: editing })
  await run(adapter, { ...high, tools: [weather] })
  const answered = await run(adapter, {
    ...high,
    tools: [weather],
    messages: [
      ...asked,
      {
        role: "assistant",
        content: "",
        toolCalls: calls.map((call) => ({
          id: call.id,
          type: "function",
          function: { name: call.name, arguments: call.arguments }
        }))
      },
      { role: "tool", toolCallId: "c1", content: "20C" },
      { role: "tool", toolCallId: "c2", content: "25C" }
    ]
  })
  assert.equal(textIn(answered), "Rome is warmer.")
  const [thread, side] = editing.named("createSession")
  assert.deepEqual(editing.named("submitToolResult"), [
    { sessionId: thread.sessionId, callId: "c1", output: "20C" },
    {
      sessionId: thread.sessionId,
      callId: "c2",
      output: afterResults("25C", "Paris 20, Rome 25.", true)
    }
  ])
  // The session for the notes is made, asked once, and ended before the results go in.
  assert.deepEqual(
    editing.calls
      .filter(
        ([name, options]) =>
          options.sessionId === side.sessionId || name === "submitToolResult"
      )
      .map(([name]) => name),
    [
      "createSession",
      "respond",
      "deleteSession",
      "submitToolResult",
      "submitToolResult"
    ]
  )
  // The message's two prompts (the notes' and the reply's) become the message, and the last result is put back.
  assert.deepEqual(editing.named("rewriteTurn"), [
    {
      sessionId: thread.sessionId,
      prompts: 1,
      prompt: "Weather in Paris?",
      outputs: { c2: "25C" },
      notes: 1
    }
  ])
})

test("a native side that can't put a tool's output back ends the session after a turn whose notes went in with a result: the next message opens a new one", async () => {
  const partial = new EditingNative()
  partial.answer = { available: true, contextSize: 4096, editsTranscript: true }
  partial.replies = [
    NOTES,
    [{ type: "toolCalls", calls: [WEATHER_CALL] }],
    [{ type: "done", text: "It is 20 degrees." }],
    [{ type: "done", text: "You're welcome." }]
  ]
  partial.resumes = [[{ type: "done", text: "Sunny, 20 degrees." }]]
  const adapter = afmText({ native: partial })
  await run(adapter, { ...high, tools: [weather] })
  const answered = await run(adapter, {
    ...high,
    tools: [weather],
    messages: withResult
  })
  assert.equal(textIn(answered), "Sunny, 20 degrees.")
  assert.equal(answered.at(-1)?.finishReason, "stop")
  const [thread, side] = partial.named("createSession")
  assert.equal(
    partial.named("rewriteTurn").length,
    0,
    "the notes would stay in the result"
  )
  assert.deepEqual(
    partial.named("deleteSession").map((d) => d.sessionId),
    [side.sessionId, thread.sessionId]
  )

  const next = await run(adapter, {
    tools: [weather],
    messages: [
      ...withResult,
      { role: "assistant", content: "Sunny, 20 degrees." },
      user("Thanks")
    ]
  })
  assert.equal(textIn(next), "You're welcome.")
  const sessions = partial.named("createSession")
  assert.equal(sessions.length, 3, "a new session for the thread")
  // It holds the conversation as chat() has it: the result without the notes.
  assert.deepEqual(
    (sessions[2].messages as Array<{ role: string; text: string }>).map((m) => [
      m.role,
      m.text
    ]),
    [
      ["user", "Weather in Paris?"],
      ["assistant", ""],
      ["tool", '{"temperature":"20C"}'],
      ["assistant", "Sunny, 20 degrees."]
    ]
  )
  assert.equal((partial.named("respond").at(-1) as Respond).prompt, "Thanks")
})

test("a native side that can't put a tool's output back still takes out the notes of a turn that put none in a result", async () => {
  const partial = new EditingNative()
  partial.answer = { available: true, contextSize: 4096, editsTranscript: true }
  partial.replies = [NOTES, REPLY]
  await run(afmText({ native: partial }), high)
  const [session] = partial.named("createSession")
  assert.deepEqual(partial.named("rewriteTurn"), [
    { sessionId: session.sessionId, prompts: 2, prompt: "Weather in Paris?" }
  ])
  assert.equal(partial.named("deleteSession").length, 0, "kept")
})

test("a native side that fails to take the notes out doesn't fail the reply, and ends the session: the next message opens a new one", async () => {
  const failing = new EditingNative()
  failing.rewriteTurn = async (options: Record<string, unknown>) => {
    failing.calls.push(["rewriteTurn", options])
    throw new Error("not implemented")
  }
  failing.replies = [NOTES, REPLY, [{ type: "done", text: "Rain." }]]
  const adapter = afmText({ native: failing })
  const chunks = await run(adapter, high)
  assert.equal(textIn(chunks), "Hello there")
  assert.equal(chunks.at(-1)?.finishReason, "stop")
  const [session] = failing.named("createSession")
  assert.equal(failing.named("rewriteTurn").length, 1)
  assert.deepEqual(failing.named("deleteSession"), [
    { sessionId: session.sessionId }
  ])

  const next = await run(adapter, {
    messages: [
      ...asked,
      { role: "assistant", content: "Hello there" },
      user("And tomorrow?")
    ]
  })
  assert.equal(textIn(next), "Rain.")
  const sessions = failing.named("createSession")
  assert.equal(sessions.length, 2, "a new session, without the notes")
  assert.deepEqual(sessions[1].messages, [
    { role: "user", text: "Weather in Paris?" },
    { role: "assistant", text: "Hello there" }
  ])
})

test("the reply's prompt after the draft is out: the message with its notes, the notes alone, or the message as it is", () => {
  assert.equal(
    thoughtsPrompt("Hi", "Greet them."),
    "Message:\nHi\n\nNotes:\nGreet them."
  )
  assert.equal(
    thoughtsPrompt(undefined, "It is 20 degrees."),
    "Notes:\nIt is 20 degrees."
  )
  assert.equal(
    thoughtsPrompt("Hi", ""),
    "Hi",
    "no notes: the message, as without reasoning"
  )
})

test("a native side without the calls (another host's) keeps the draft in the session, and the user's message asks for the reply again", async () => {
  // No such calls at all: the availability check isn't even made, and the notes stay in the conversation.
  native.replies = [NOTES, REPLY]
  await run(afmText({ native }), high)
  assert.equal(
    (native.named("respond") as Array<Respond>)[1].prompt,
    "Weather in Paris?"
  )
  assert.equal(native.named("availability").length, 0, "nothing to ask it")
})

const CITY = {
  type: "object",
  properties: { city: { type: "string" } },
  required: ["city"]
}
const ANSWER: Array<Event> = [
  {
    type: "done",
    text: '{"city":"Paris"}',
    usage: { inputTokens: 120, outputTokens: 4 }
  }
]
async function structured(
  adapter: ReturnType<typeof afmText>,
  extra: Record<string, unknown> = {}
) {
  const chunks: Array<Chunk> = []
  for await (const chunk of adapter.structuredOutputStream({
    chatOptions: chatOptions(extra),
    outputSchema: CITY
  } as never))
    chunks.push(chunk as Chunk)
  return chunks
}
const answerIn = (chunks: Array<Chunk>) =>
  (
    chunks.find((c) => c.type === "CUSTOM")?.value as
      { object?: unknown } | undefined
  )?.object

test("a structured answer thinks first with reasoning: the notes as reasoning, then the answer held to the schema with the notes in hand", async () => {
  // Where a session's conversation can be changed, the notes and their prompt come out, and the answer is to the message with the notes.
  const editing = new EditingNative()
  editing.replies = [NOTES, ANSWER]
  const chunks = await structured(afmText({ native: editing }), high)
  assert.equal(reasoningIn(chunks), "Needs the weather.")
  assert.deepEqual(answerIn(chunks), { city: "Paris" })
  assert.ok(
    typesOf(chunks).indexOf("REASONING_END") <
      typesOf(chunks).indexOf("TEXT_MESSAGE_START"),
    "the notes end before the answer"
  )
  const [draft, answer] = editing.named("respond") as Array<
    Respond & { schema?: unknown }
  >
  assert.equal(
    answerInstruction(true),
    "Write notes for yourself, not to the user, before replying to the user's message below: what they're asking, and how you'll work out the answer. Don't write the reply yet."
  )
  // Before iOS/macOS 27 the ask is for the thinking itself, and says nothing of notes.
  assert.equal(
    answerInstruction(false),
    "Before replying to the user's message below, reason through the answer itself, step by step, in a few sentences, and end with the answer you'll give and why. Write only that. Don't write the reply yet."
  )
  assert.equal(
    draft.prompt,
    draftPrompt("Weather in Paris?", answerInstruction(true))
  )
  assert.equal(draft.schema, undefined, "the notes are plain text")
  assert.deepEqual(
    editing.named("trimTranscript").map((call) => call.entries),
    [2]
  )
  assert.equal(
    answer.prompt,
    thoughtsPrompt("Weather in Paris?", "Needs the weather.")
  )
  assert.ok(answer.schema, "the answer is held to the schema")
  // The notes' tokens are the answer's reasoning tokens.
  const finished = chunks.find((c) => c.type === "RUN_FINISHED") as {
    usage?: { completionTokensDetails?: { reasoningTokens?: number } }
  }
  assert.equal(finished.usage?.completionTokensDetails?.reasoningTokens, 5)

  // Where it can't (before iOS/macOS 27), the notes stay, and the answer is asked for after them.
  const old = new RebuildingNative()
  old.replies = [NOTES, ANSWER]
  const kept = await structured(afmText({ native: old }), high)
  assert.equal(reasoningIn(kept), "Needs the weather.")
  assert.deepEqual(answerIn(kept), { city: "Paris" })
  const asks = old.named("respond") as Array<Respond & { schema?: unknown }>
  assert.deepEqual(
    asks.map((ask) => ask.prompt),
    [draftPrompt("Weather in Paris?", answerInstruction(false)), REPLY_PROMPT]
  )
  assert.ok(asks[1].schema)
  assert.equal(old.named("trimTranscript").length, 0)
})

test("a structured answer's notes lose control tokens, split between deltas: as shown, and as handed to the answer", async () => {
  const editing = new EditingNative()
  editing.replies = [
    [
      { type: "delta", text: "Lookup <ct" },
      { type: "delta", text: "rl46>Paris<ctrl46>" },
      { type: "done", text: "Lookup <ctrl46>Paris<ctrl46>" }
    ],
    ANSWER
  ]
  const chunks = await structured(afmText({ native: editing }), high)
  assert.equal(reasoningIn(chunks), "Lookup Paris")
  const [, answer] = editing.named("respond") as Array<Respond>
  assert.equal(
    answer.prompt,
    thoughtsPrompt("Weather in Paris?", "Lookup Paris")
  )
  assert.ok(!JSON.stringify(chunks).includes("ctrl"))
})

test("a structured answer without reasoning is one response, as before; structuredOutput() thinks too, without the events", async () => {
  const editing = new EditingNative()
  editing.replies = [ANSWER]
  const chunks = await structured(afmText({ native: editing }))
  assert.equal(reasoningIn(chunks), "")
  assert.deepEqual(answerIn(chunks), { city: "Paris" })
  assert.deepEqual(
    (editing.named("respond") as Array<Respond>).map((ask) => ask.prompt),
    ["Weather in Paris?"]
  )

  const thinking = new EditingNative()
  thinking.replies = [NOTES, ANSWER]
  const result = await afmText({ native: thinking }).structuredOutput({
    chatOptions: chatOptions(high),
    outputSchema: CITY
  } as never)
  assert.deepEqual(result.data, { city: "Paris" })
  assert.equal(thinking.named("respond").length, 2)
})

test("a structured answer's notes that fail end the reasoning and fail the answer with the error's code", async () => {
  const editing = new EditingNative()
  editing.replies = [
    [
      { type: "delta", text: "Needs " },
      {
        type: "error",
        code: "guardrailViolation",
        message: "May contain unsafe content"
      }
    ]
  ]
  const chunks = await structured(afmText({ native: editing }), high)
  assert.equal(reasoningIn(chunks), "Needs ")
  assert.ok(typesOf(chunks).includes("REASONING_END"))
  const failed = chunks.find((c) => c.type === "RUN_ERROR") as {
    code?: string
    message?: string
  }
  assert.equal(failed.code, "guardrailViolation")
  assert.equal(editing.named("respond").length, 1, "no answer is asked for")
})

const REFUSED: Array<Event> = [
  {
    type: "error",
    code: "guardrailViolation",
    message: "Response may contain sensitive or unsafe content"
  }
]
const PERMISSIVE = { guardrails: "permissiveContentTransformations" } as const

test("a structured answer the guardrails refuse is asked for again as text, under the permissive guardrails, and checked against the schema", async () => {
  const editing = new EditingNative()
  editing.replies = [
    REFUSED,
    [
      {
        type: "done",
        text: 'Here it is:\n```json\n{"city":"Paris"}\n```',
        usage: { inputTokens: 130, outputTokens: 9 }
      }
    ]
  ]
  const chunks = await structured(afmText({ native: editing, ...PERMISSIVE }))
  assert.deepEqual(answerIn(chunks), { city: "Paris" })
  assert.equal(
    chunks.some((c) => c.type === "RUN_ERROR"),
    false
  )
  const [first, again] = editing.named("respond") as Array<
    Respond & { schema?: unknown }
  >
  assert.ok(first.schema)
  assert.equal(again.schema, undefined, "the answer is asked for as text")
  assert.equal(again.prompt, `Weather in Paris?\n\n${jsonAsk(CITY)}`)
  // A session of its own, with the same guardrails, and both are closed.
  const sessions = editing.named("createSession")
  assert.equal(sessions.length, 2)
  assert.notEqual(again.sessionId, first.sessionId)
  assert.deepEqual(
    sessions.map((session) => session.guardrails),
    ["permissiveContentTransformations", "permissiveContentTransformations"]
  )
  assert.equal(editing.named("deleteSession").length, 2)
})

test("the refusal stands where the text doesn't fit the schema, where it is refused too, and where the guardrails are the default ones", async () => {
  for (const [name, config, reply, responds] of [
    // Text that doesn't fit is asked for once more, and no further.
    [
      "text that isn't the schema's",
      PERMISSIVE,
      [{ type: "done", text: '{"town":"Paris"}' }],
      3
    ],
    ["text without JSON", PERMISSIVE, [{ type: "done", text: "Paris" }], 3],
    ["text refused too", PERMISSIVE, REFUSED, 2],
    ["default guardrails", {}, undefined, 1]
  ] as const) {
    const editing = new EditingNative()
    editing.replies = [REFUSED, ...(reply ? [reply as Array<Event>] : [])]
    const chunks = await structured(afmText({ native: editing, ...config }))
    const failed = chunks.find((c) => c.type === "RUN_ERROR") as
      { code?: string } | undefined
    assert.equal(failed?.code, "guardrailViolation", name)
    assert.equal(answerIn(chunks), undefined, name)
    assert.equal(editing.named("respond").length, responds, name)
  }
  // Another error isn't asked for again.
  const editing = new EditingNative()
  editing.replies = [
    [{ type: "error", code: "exceededContextWindowSize", message: "Too long" }]
  ]
  const chunks = await structured(afmText({ native: editing, ...PERMISSIVE }))
  assert.equal(
    (chunks.find((c) => c.type === "RUN_ERROR") as { code?: string }).code,
    "exceededContextWindowSize"
  )
  assert.equal(editing.named("respond").length, 1)
})

test("a refused answer that followed notes is asked for as text with the message and the notes, on either OS", async () => {
  for (const native of [new EditingNative(), new RebuildingNative()]) {
    native.replies = [
      NOTES,
      REFUSED,
      [{ type: "done", text: '{"city":"Paris"}' }]
    ]
    const chunks = await structured(afmText({ native, ...PERMISSIVE }), high)
    assert.equal(reasoningIn(chunks), "Needs the weather.")
    assert.deepEqual(answerIn(chunks), { city: "Paris" })
    const asks = native.named("respond") as Array<Respond>
    assert.equal(asks.length, 3)
    assert.equal(
      asks[2].prompt,
      `${thoughtsPrompt("Weather in Paris?", "Needs the weather.")}\n\n${jsonAsk(CITY)}`
    )
  }
})

test("text that doesn't fit the schema is asked for a second time, and an answer half wrapped in the schema is taken out of it", async () => {
  // The schema written back, then the answer.
  const editing = new EditingNative()
  editing.replies = [
    REFUSED,
    [{ type: "done", text: JSON.stringify(CITY) }],
    [{ type: "done", text: '{"city":"Paris"}' }]
  ]
  assert.deepEqual(
    answerIn(await structured(afmText({ native: editing, ...PERMISSIVE }))),
    { city: "Paris" }
  )
  assert.equal(editing.named("respond").length, 3)
  assert.equal(
    editing.named("deleteSession").length,
    3,
    "each text ask has a session of its own"
  )

  const wrapped = new EditingNative()
  wrapped.replies = [
    REFUSED,
    [
      {
        type: "done",
        text: '```json\n{"type": "object", "properties": {"city": "Paris"}}\n```'
      }
    ]
  ]
  assert.deepEqual(
    answerIn(await structured(afmText({ native: wrapped, ...PERMISSIVE }))),
    { city: "Paris" }
  )
  assert.equal(wrapped.named("respond").length, 2)
})

const NO_LANGUAGE: Array<Event> = [
  {
    type: "error",
    code: "unsupportedLanguageOrLocale",
    message: "Unsupported language or locale"
  }
]

test("a structured answer's prompt the framework takes for an unsupported language is asked once more under a label in English", async () => {
  const editing = new EditingNative()
  editing.replies = [NO_LANGUAGE, ANSWER]
  const chunks = await structured(afmText({ native: editing }))
  assert.deepEqual(answerIn(chunks), { city: "Paris" })
  const [first, again] = editing.named("respond") as Array<
    Respond & { schema?: unknown }
  >
  assert.equal(first.prompt, "Weather in Paris?")
  assert.equal(again.prompt, "Message:\nWeather in Paris?")
  assert.ok(again.schema, "still held to the schema")
  assert.notEqual(again.sessionId, first.sessionId, "in a session of its own")
  assert.equal(editing.named("deleteSession").length, 2)

  // Once only: a prompt that is in an unsupported language fails as it did.
  const failing = new EditingNative()
  failing.replies = [NO_LANGUAGE, NO_LANGUAGE]
  const failed = (await structured(afmText({ native: failing }))).find(
    (c) => c.type === "RUN_ERROR"
  ) as { code?: string }
  assert.equal(failed.code, "unsupportedLanguageOrLocale")
  assert.equal(failing.named("respond").length, 2)
})

test("an answer refused after the label is asked for as text under the label too", async () => {
  const editing = new EditingNative()
  editing.replies = [
    NO_LANGUAGE,
    REFUSED,
    [{ type: "done", text: '{"city":"Paris"}' }]
  ]
  const chunks = await structured(afmText({ native: editing, ...PERMISSIVE }))
  assert.deepEqual(answerIn(chunks), { city: "Paris" })
  const asks = editing.named("respond") as Array<Respond & { schema?: unknown }>
  assert.deepEqual(
    asks.map((ask) => !!ask.schema),
    [true, true, false]
  )
  assert.equal(
    asks[2].prompt,
    `Message:\nWeather in Paris?\n\n${jsonAsk(CITY)}`
  )
})

test("notes that use up maximumResponseTokens leave no session behind: the next message starts a session without the draft", async () => {
  // The same settings for both steps, so the second could go on in the first's session.
  const cap = { ...high, modelOptions: { maximumResponseTokens: 50 } }
  const editing = new EditingNative()
  editing.replies = [
    [
      {
        type: "done",
        text: "Needs the",
        usage: { inputTokens: 100, outputTokens: 50 }
      }
    ],
    NOTES,
    REPLY
  ]
  const adapter = afmText({ native: editing })
  const cut: Array<Chunk> = []
  for await (const chunk of adapter.chatStream(chatOptions(cap)))
    cut.push(chunk as Chunk)
  assert.equal(cut.at(-1)?.finishReason, "length")
  const [first] = editing.named("respond") as Array<Respond>
  // The next message of the same thread, the cut-off step having written no reply.
  for await (const _ of adapter.chatStream(
    chatOptions({
      ...cap,
      messages: [user("Weather in Paris?"), user("And in Rome?")]
    })
  ))
    void _
  const later = editing.named("respond") as Array<Respond>
  assert.notEqual(
    later[1].sessionId,
    first.sessionId,
    "the session that holds the draft isn't asked again"
  )
  assert.ok(
    editing
      .named("deleteSession")
      .some((call) => call.sessionId === first.sessionId),
    "it is ended"
  )
})

test("a text answer that breaks a closed tuple isn't taken: the second text try that fits is", async () => {
  const editing = new EditingNative()
  editing.replies = [
    REFUSED,
    [{ type: "done", text: "[1, 2]" }],
    [{ type: "done", text: "[1]" }]
  ]
  const result = await afmText({
    native: editing,
    ...PERMISSIVE
  }).structuredOutput({
    chatOptions: chatOptions(),
    outputSchema: {
      type: "array",
      prefixItems: [{ type: "integer" }],
      items: false
    }
  } as never)
  assert.deepEqual(result.data, [1])
  assert.equal(editing.named("respond").length, 3)
})

test("a text answer missing a required property named like an inherited one isn't taken: the second text try that has it is", async () => {
  const editing = new EditingNative()
  editing.replies = [
    REFUSED,
    [{ type: "done", text: "{}" }],
    [{ type: "done", text: '{"constructor":"Kg6"}' }]
  ]
  const result = await afmText({
    native: editing,
    ...PERMISSIVE
  }).structuredOutput({
    chatOptions: chatOptions(),
    outputSchema: {
      type: "object",
      properties: { constructor: { type: "string" } },
      required: ["constructor"],
      additionalProperties: false
    }
  } as never)
  assert.deepEqual(result.data, { constructor: "Kg6" })
  assert.equal(editing.named("respond").length, 3)
})

test("notes about a tool's results that fail (the guardrails refuse them, or they're cut off) don't fail the step: the waiting response gets the results alone", async () => {
  for (const code of ["guardrailViolation", "length"]) {
    const editing = new EditingNative()
    editing.replies = [
      NOTES,
      [{ type: "toolCalls", calls: [WEATHER_CALL] }],
      [
        { type: "delta", text: "It is" },
        { type: "error", code, message: "refused" }
      ]
    ]
    editing.resumes = [[{ type: "done", text: "Sunny, 20 degrees." }]]
    const adapter = afmText({ native: editing })
    await run(adapter, { ...high, tools: [weather] })
    const answered = await run(adapter, {
      ...high,
      tools: [weather],
      messages: withResult
    })
    assert.ok(!typesOf(answered).includes("RUN_ERROR"), code)
    assert.equal(textIn(answered), "Sunny, 20 degrees.")
    assert.equal(answered.at(-1)?.finishReason, "stop")
    assert.deepEqual(
      editing.named("submitToolResult").map((r) => r.output),
      ['{"temperature":"20C"}'],
      "the result as the tool gave it, without notes"
    )
    const [, side] = editing.named("createSession")
    assert.deepEqual(
      editing.named("deleteSession").map((d) => d.sessionId),
      [side.sessionId],
      "the notes' session ends, the thread's is kept"
    )
    // No notes went in with the result: only the message's prompts are rewritten.
    assert.equal("outputs" in editing.named("rewriteTurn")[0], false)
  }
})

test("with maximumResponseTokens, a step that resumes a waiting response writes no notes: that response keeps the cap it started with", async () => {
  const editing = new EditingNative()
  editing.replies = [
    NOTES,
    [
      {
        type: "toolCalls",
        calls: [WEATHER_CALL],
        usage: { inputTokens: 110, outputTokens: 4 }
      }
    ]
  ]
  editing.resumes = [
    [
      {
        type: "done",
        text: "Sunny, 20 degrees.",
        usage: { inputTokens: 160, outputTokens: 5 }
      }
    ]
  ]
  const adapter = afmText({ native: editing })
  const capped = { modelOptions: { maximumResponseTokens: 10 } }
  await run(adapter, { ...high, ...capped, tools: [weather] })
  const answered = await run(adapter, {
    ...high,
    ...capped,
    tools: [weather],
    messages: withResult
  })
  assert.equal(editing.named("createSession").length, 1, "no notes' session")
  assert.equal(editing.named("respond").length, 2)
  assert.ok(!answered.some((c) => c.type.startsWith("REASONING")))
  assert.equal(textIn(answered), "Sunny, 20 degrees.")
  assert.equal(
    (answered.at(-1)?.usage as Record<string, unknown>).completionTokens,
    5
  )
})

test("a schema's notes cut off at their cap count against maximumResponseTokens: the reply gets what's left, or the step ends as cut off", async () => {
  const cut: Array<Event> = [
    { type: "error", code: "length", message: "cut off" }
  ]
  // The notes' cap is the step's: nothing is left for a reply.
  let editing = new EditingNative()
  editing.replies = [cut]
  const out = await run(afmText({ native: editing }), {
    ...high,
    modelOptions: { maximumResponseTokens: 10 }
  })
  assert.equal(out.at(-1)?.type, "RUN_FINISHED")
  assert.equal(out.at(-1)?.finishReason, "length")
  assert.equal(
    (out.at(-1)?.usage as Record<string, unknown>).completionTokens,
    10,
    "the notes' cap, as used"
  )
  assert.deepEqual(
    (out.at(-1)?.usage as Record<string, unknown>).completionTokensDetails,
    { reasoningTokens: 10 },
    "all of it reasoning"
  )
  assert.equal(editing.named("respond").length, 1)
  assert.equal(editing.named("createSession").length, 1)
  assert.equal(editing.named("deleteSession").length, 1)

  // A smaller budget leaves the rest of the step's cap to the reply.
  editing = new EditingNative()
  editing.replies = [cut, REPLY]
  const replied = await run(afmText({ native: editing }), {
    reasoning: { level: "high", summary: true, budgetTokens: 4 },
    modelOptions: { maximumResponseTokens: 10 }
  })
  assert.equal(textIn(replied), "Hello there")
  const responds = editing.named("respond") as Array<Respond>
  assert.equal(responds[0].options.maximumResponseTokens, 4)
  assert.equal(responds[1].options.maximumResponseTokens, 6)
  // The step's usage holds the cut-off notes too: their cap, as reasoning tokens, said to be an estimate.
  const usage = replied.at(-1)?.usage as Record<string, unknown>
  assert.equal(usage.completionTokens, 7)
  assert.deepEqual(usage.completionTokensDetails, { reasoningTokens: 4 })
  assert.deepEqual(usage.providerUsageDetails, { estimated: true })
})

/** A native side whose `createSession` waits, from the `from`th call on, until `release()`. */
class SlowNative extends EditingNative {
  from = 1
  entered: Promise<void>
  release: () => void = noop
  private enter: () => void = noop
  private gate: Promise<void>
  private made = 0
  constructor() {
    super()
    this.entered = new Promise((resolve) => (this.enter = resolve))
    this.gate = new Promise((resolve) => (this.release = resolve))
  }
  override async createSession(options: Record<string, unknown>) {
    await super.createSession(options)
    this.made += 1
    if (this.made < this.from) return
    this.enter()
    await this.gate
  }
}
const within = <T>(promise: Promise<T>, ms = 500) =>
  Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("the stream stayed pending")), ms)
    )
  ])

test("destroy() while a session is being made ends the stream with an error: the late session ends, and no response is asked of it", async () => {
  // A step's first session.
  let slow = new SlowNative()
  let adapter = afmText({ native: slow })
  let stream = run(adapter)
  await slow.entered
  await adapter.destroy()
  slow.release()
  let chunks = await within(stream)
  assert.equal(chunks.at(-1)?.type, "RUN_ERROR")
  assert.equal(chunks.at(-1)?.code, "closed")
  assert.equal(slow.named("respond").length, 0)
  const [made] = slow.named("createSession")
  assert.ok(
    slow.named("deleteSession").some((d) => d.sessionId === made.sessionId)
  )

  // The session that takes a thread's place after notes that failed.
  slow = new SlowNative()
  slow.from = 2
  slow.replies = [[{ type: "error", code: "length", message: "cut off" }]]
  adapter = afmText({ native: slow })
  stream = run(adapter, high)
  await slow.entered
  await adapter.destroy()
  slow.release()
  chunks = await within(stream)
  assert.equal(chunks.at(-1)?.type, "RUN_ERROR")
  assert.equal(chunks.at(-1)?.code, "closed")
  assert.equal(slow.named("respond").length, 1, "only the notes'")
  const late = slow.named("createSession")[1]
  assert.ok(
    slow.named("deleteSession").some((d) => d.sessionId === late.sessionId)
  )
  assert.equal(slow.listeners, 0)
})

test("destroy() after a stream's first event ends it with an error: no session is made and no response asked, for a chat and a structured answer", async () => {
  for (const start of [
    (adapter: ReturnType<typeof afmText>) =>
      adapter.chatStream(chatOptions())[Symbol.asyncIterator](),
    (adapter: ReturnType<typeof afmText>) =>
      adapter
        .structuredOutputStream({
          chatOptions: chatOptions(),
          outputSchema: CITY
        } as never)
        [Symbol.asyncIterator]()
  ]) {
    const native = new EditingNative()
    const adapter = afmText({ native })
    const stream = start(adapter)
    const first = await stream.next()
    assert.equal((first.value as Chunk).type, "RUN_STARTED")
    await adapter.destroy()
    const rest: Array<Chunk> = []
    await within(
      (async () => {
        for (
          let next = await stream.next();
          !next.done;
          next = await stream.next()
        )
          rest.push(next.value as Chunk)
      })()
    )
    assert.equal(rest.at(-1)?.type, "RUN_ERROR")
    assert.equal(rest.at(-1)?.code, "closed")
    assert.equal(native.named("createSession").length, 0)
    assert.equal(native.named("respond").length, 0)
  }
})

test("destroy() while a structured answer asks what the native side can do ends the stream with an error, and no response is asked", async () => {
  let asked: () => void = noop
  let release: () => void = noop
  const entered = new Promise<void>((resolve) => (asked = resolve))
  const gate = new Promise<void>((resolve) => (release = resolve))
  class AskingNative extends EditingNative {
    override async availability(options?: Record<string, unknown>) {
      const answer = await super.availability(options)
      asked()
      await gate
      return answer
    }
  }
  const native = new AskingNative()
  native.replies = [NOTES, ANSWER]
  const adapter = afmText({ native })
  const stream = structured(adapter, high)
  await entered
  await adapter.destroy()
  release()
  const chunks = await within(stream)
  assert.equal(chunks.at(-1)?.type, "RUN_ERROR")
  assert.equal(chunks.at(-1)?.code, "closed")
  assert.equal(native.named("respond").length, 0)
})

test("destroy() as a structured answer is refused ends the stream with an error: the answer isn't asked for again as text", async () => {
  /** Calls `after` once, right after the adapter is handed an error. */
  class RefusingNative extends EditingNative {
    after: () => void = noop
    override async addListener(
      name: "event",
      listener: (event: NativeEvent) => void
    ) {
      return super.addListener(name, (event) => {
        listener(event)
        if (event.type !== "error") return
        const after = this.after
        this.after = noop
        after()
      })
    }
  }
  const native = new RefusingNative()
  native.replies = [
    REFUSED,
    [
      {
        type: "done",
        text: '{"city":"Paris"}',
        usage: { inputTokens: 130, outputTokens: 9 }
      }
    ]
  ]
  const adapter = afmText({ native, ...PERMISSIVE })
  native.after = () => void adapter.destroy()
  const chunks = await within(structured(adapter))
  assert.equal(chunks.at(-1)?.type, "RUN_ERROR")
  assert.equal(chunks.at(-1)?.code, "closed")
  assert.equal(native.named("createSession").length, 1)
  assert.equal(native.named("respond").length, 1)
})

/** A deck's card counts, changed by an add tool that takes 30 ms and a remove tool that doesn't wait. */
function deckOf(
  undoSchema: Record<string, unknown> | "none" = {
    type: "object",
    properties: {},
    additionalProperties: false
  }
) {
  const deck = new Map<string, number>()
  const ran: Array<string> = []
  const cards = {
    type: "object",
    properties: {
      cards: {
        type: "array",
        items: {
          type: "object",
          properties: {
            board: { type: "string" },
            name: { type: "string" },
            quantity: { type: "integer" }
          },
          required: ["board", "name", "quantity"],
          additionalProperties: false
        }
      }
    },
    required: ["cards"],
    additionalProperties: false
  }
  type Cards = {
    cards: Array<{ name: string; quantity: number }>
  }
  const tools = [
    {
      name: "addCardsByName",
      description: "",
      inputSchema: cards,
      execute: async ({ cards }: Cards) => {
        await new Promise((resolve) => setTimeout(resolve, 30))
        for (const card of cards)
          deck.set(card.name, (deck.get(card.name) ?? 0) + card.quantity)
        ran.push("addCardsByName")
        return { success: true }
      }
    },
    {
      name: "removeCardsByName",
      description: "",
      inputSchema: cards,
      execute: async ({ cards }: Cards) => {
        for (const card of cards)
          deck.set(
            card.name,
            Math.max(0, (deck.get(card.name) ?? 0) - card.quantity)
          )
        ran.push("removeCardsByName")
        return { success: true }
      }
    },
    {
      name: "undoLastChange",
      description: "",
      ...(undoSchema !== "none" && { inputSchema: undoSchema }),
      execute: async (input: unknown) => {
        ran.push(`undoLastChange ${JSON.stringify(input)}`)
        return { success: true }
      }
    }
  ]
  return { deck, ran, tools }
}

const fenced = (...calls: Array<string>) =>
  `Ah, the flutter of willpower—what a choice! I shall summon "Force of Will" and add it, then swiftly remove it.\n\n\`\`\`bash\n${calls.join("\n")}\n\`\`\``
const addFow =
  "addCardsByName{cards:[{board:<ctrl46>mainboard<ctrl46>,name:<ctrl46>Force of Will<ctrl46>,quantity:1}]}"

test("through chat() with sequential tools, a fence's written calls run in the order written, the first one slow: add, then remove, leaves none", async () => {
  for (const answer of [
    native.answer,
    { ...native.answer, toolCallingModes: true }
  ]) {
    native = new FakeNative()
    native.answer = answer
    native.replies = [
      [
        {
          type: "done",
          text: fenced(
            addFow,
            addFow.replace("addCardsByName", "removeCardsByName")
          )
        }
      ],
      [{ type: "done", text: "Added, then removed." }]
    ]
    const { deck, ran, tools } = deckOf()
    for await (const _ of chat({
      adapter: afmText({ native }),
      threadId: "fow",
      messages: [
        { role: "user", content: "add a force of will then remove it" }
      ],
      tools,
      toolExecution: "sequential",
      stream: true
    } as never) as unknown as AsyncIterable<Chunk>);
    assert.deepEqual(ran, ["addCardsByName", "removeCardsByName"])
    assert.equal(deck.get("Force of Will"), 0)
  }
})

test("through chat(), a fence with a call that doesn't fit its tool runs none of its calls: a key a tool that takes none doesn't have, before iOS/macOS 27 too", async () => {
  for (const answer of [
    native.answer,
    { ...native.answer, toolCallingModes: true }
  ]) {
    native = new FakeNative()
    native.answer = answer
    const reply = fenced(
      addFow,
      "undoLastChange{board:<ctrl46>sideboard<ctrl46>}"
    )
    native.replies = [[{ type: "done", text: reply }]]
    const { ran, tools } = deckOf()
    const chunks: Array<Chunk> = []
    for await (const chunk of chat({
      adapter: afmText({ native }),
      threadId: "fow-undo",
      messages: [{ role: "user", content: "add a force of will then undo it" }],
      tools,
      stream: true
    } as never) as unknown as AsyncIterable<Chunk>)
      chunks.push(chunk)
    assert.deepEqual(ran, [], JSON.stringify(answer))
    assert.equal(textIn(chunks), reply)
  }
})

test("before iOS/macOS 27, a written call to a tool that takes no arguments, with only its given key, runs with none", async () => {
  native = new FakeNative()
  native.replies = [
    [
      {
        type: "done",
        text: fenced("undoLastChange{name:<ctrl46>undo<ctrl46>}")
      }
    ],
    [{ type: "done", text: "Undone." }]
  ]
  const { ran, tools } = deckOf()
  for await (const _ of chat({
    adapter: afmText({ native }),
    threadId: "undo",
    messages: [{ role: "user", content: "undo" }],
    tools,
    stream: true
  } as never) as unknown as AsyncIterable<Chunk>);
  assert.deepEqual(ran, ["undoLastChange {}"])
})

test("before iOS/macOS 27, a written call to a tool that takes no arguments is `{}` or its given key with a string: anything else runs none of its fence, whatever the tool's schema", async () => {
  const open = { type: "object", properties: {} }
  const closed = { type: "object", properties: {}, additionalProperties: false }
  for (const [schema, undo] of [
    // DeckGen's open schema takes any key; so does a tool with no schema.
    [open, "undoLastChange{board:<ctrl46>sideboard<ctrl46>}"],
    ["none", "undoLastChange{board:<ctrl46>sideboard<ctrl46>}"],
    [closed, "undoLastChange{board:<ctrl46>sideboard<ctrl46>}"],
    // The key holding anything but a string.
    [closed, "undoLastChange{name:{board:<ctrl46>sideboard<ctrl46>}}"],
    [open, "undoLastChange{name:[<ctrl46>sideboard<ctrl46>]}"],
    // The key with a string, beside another key.
    [
      open,
      "undoLastChange{name:<ctrl46>undo<ctrl46>,board:<ctrl46>sideboard<ctrl46>}"
    ],
    // A key that, assigned, would set the object's prototype and be no key.
    ...[open, closed, "none" as const].flatMap((schema) =>
      [
        'undoLastChange{"__proto__":<ctrl46>example<ctrl46>}',
        "undoLastChange{__proto__:<ctrl46>example<ctrl46>}",
        "undoLastChange{name:<ctrl46>undo<ctrl46>,__proto__:<ctrl46>example<ctrl46>}"
      ].map((undo) => [schema, undo] as const)
    ),
    // Missing schema, the other bad forms.
    ["none", "undoLastChange{name:{board:<ctrl46>sideboard<ctrl46>}}"],
    ["none", "undoLastChange{name:[<ctrl46>sideboard<ctrl46>]}"]
  ] as const) {
    native = new FakeNative()
    const reply = fenced(addFow, undo)
    native.replies = [[{ type: "done", text: reply }]]
    const { ran, tools } = deckOf(schema)
    const chunks: Array<Chunk> = []
    for await (const chunk of chat({
      adapter: afmText({ native }),
      threadId: "keyed",
      messages: [{ role: "user", content: "add a force of will then undo it" }],
      tools,
      toolExecution: "sequential",
      stream: true
    } as never) as unknown as AsyncIterable<Chunk>)
      chunks.push(chunk)
    assert.deepEqual(ran, [], `${JSON.stringify(schema)} ${undo}`)
    assert.equal(textIn(chunks), reply, undo)
  }
  // With the key and a string, or nothing, it runs with `{}`, its schema open, closed or none.
  for (const schema of [open, closed, "none" as const])
    for (const undo of [
      "undoLastChange{name:<ctrl46>undo<ctrl46>}",
      "<ctrl46>undoLastChange{}<ctrl46>"
    ]) {
      native = new FakeNative()
      native.replies = [
        [{ type: "done", text: fenced(addFow, undo) }],
        [{ type: "done", text: "Done." }]
      ]
      const { ran, tools } = deckOf(schema)
      for await (const _ of chat({
        adapter: afmText({ native }),
        threadId: "keyed-ok",
        messages: [
          { role: "user", content: "add a force of will then undo it" }
        ],
        tools,
        toolExecution: "sequential",
        stream: true
      } as never) as unknown as AsyncIterable<Chunk>);
      assert.deepEqual(
        ran,
        ["addCardsByName", "undoLastChange {}"],
        `${JSON.stringify(schema)} ${undo}`
      )
    }
})

const agentsReply = (...calls: Array<string>) =>
  `Ah, the spark of creativity dances in the air—let me weave those changes into your deck! First, I shall rename it, then add the four brainstorms.\n\n${calls.join("\n")}`
const renameCall = "updateDeckMetadata{name:<ctrl46>blue slayer<ctrl46>}"
const editCall = "editCards{card_names:[<ctrl46>four brainstorms<ctrl46>]}"

/** A chat whose first reply is `reply`, streamed in small pieces, with agents that take no arguments: the calls that ran, and the first step's text. */
async function agentsRun(
  reply: string,
  answer: NativeAvailability,
  inputSchema: Record<string, unknown>,
  content = "add four brainstorms and rename my deck to blue slayer"
) {
  native = new FakeNative()
  native.answer = answer
  const pieces = reply.match(/[\s\S]{1,7}/g) ?? []
  native.replies = [
    [
      ...pieces.map((text) => ({
        type: "delta" as const,
        text
      })),
      { type: "done", text: reply }
    ],
    [{ type: "done", text: "Done." }]
  ]
  const ran: Array<string> = []
  const tools = ["updateDeckMetadata", "editCards", "undo"].map((name) => ({
    name,
    description: "",
    inputSchema,
    execute: async (input: unknown) => {
      ran.push(`${name} ${JSON.stringify(input)}`)
      return { success: true }
    }
  }))
  const { tools: cardTools } = deckOf()
  const chunks: Array<Chunk> = []
  for await (const chunk of chat({
    adapter: afmText({ native }),
    threadId: "agents",
    messages: [{ role: "user", content }],
    tools: [...tools, cardTools[0]],
    toolExecution: "sequential",
    stream: true
  } as never) as unknown as AsyncIterable<Chunk>)
    chunks.push(chunk)
  return { ran, text: textIn(chunks) }
}

test("through chat(), a call on a line of its own to a tool that takes no arguments runs with none, whatever arguments the model wrote, and only the first", async () => {
  // An iPhone (AFM 3 Core) wrote this whole reply to DeckGen's agents, and no tool ran.
  const reply = agentsReply(renameCall, editCall)
  for (const answer of [
    native.answer,
    { ...native.answer, toolCallingModes: true }
  ])
    for (const schema of [
      { type: "object", properties: {}, additionalProperties: false },
      { type: "object", properties: {} }
    ]) {
      const { ran, text } = await agentsRun(reply, answer, schema)
      assert.deepEqual(ran, ["updateDeckMetadata {}"])
      assert.equal(
        text,
        `${reply.slice(0, reply.indexOf("\n\nupdateDeck"))}Done.`
      )
    }
})

test("a call whose arguments would be dropped isn't made in a sentence, with no control tokens, or after a written call that wasn't made", async () => {
  const schema = { type: "object", properties: {}, additionalProperties: false }
  for (const reply of [
    `I'd write ${renameCall} for that.`,
    agentsReply('updateDeckMetadata{name:"blue slayer"}'),
    // The undo followed an add that can't be made: alone, it would undo an earlier change.
    ...["addCardsByName", "notOffered"].map((name) =>
      agentsReply(
        `${name}{card:<ctrl46>Brainstorm<ctrl46>}`,
        "undo{board:<ctrl46>sideboard<ctrl46>}"
      )
    ),
    // Nor in a fence, whose calls are all made.
    fenced(addFow, "undo{board:<ctrl46>sideboard<ctrl46>}")
  ]) {
    const { ran, text } = await agentsRun(
      reply,
      { ...native.answer, toolCallingModes: true },
      schema
    )
    assert.deepEqual(ran, [], reply)
    assert.equal(text, reply)
  }
})

test("a call whose arguments would be dropped isn't made after any other call the reply wrote that wasn't made, however it was written: an undo would undo an earlier change", async () => {
  const schema = { type: "object", properties: {}, additionalProperties: false }
  const undo = "undo{board:<ctrl46>sideboard<ctrl46>}"
  for (const before of [
    'addCardsByName{name:"Opt"}',
    "addCardsByName{}",
    "addCardsByName {}",
    "addCardsByName{Opt}",
    "addCardsByName {Opt}",
    'Call addCardsByName{name:"Opt"}',
    '- addCardsByName{name:"Opt"}',
    '`addCardsByName{name:"Opt"}`',
    'addCardsByName({"name":"Opt"})',
    'notOffered{name:"Opt"}',
    'notOffered(name="Opt")',
    "notOffered()",
    'notOffered (name="Opt")',
    "notOffered ()",
    "notOffered (Opt)",
    "Then notOffered (Opt), and:",
    "notOffered {U}",
    "not_offered: Opt",
    // Not offered, its name a plain word.
    'lookup (name="Opt")',
    "lookup ()",
    "lookup (Opt)",
    "lookup(Opt)",
    'Then lookup ("Opt"), and:',
    "lookup {Opt}",
    "Call lookup {U}",
    "Call notOffered {Opt}",
    "Call addCardsByName {Opt}",
    "Then addCardsByName {Opt}",
    'addCardsByName(name="Opt")',
    "addCardsByName (Opt)",
    "addCardsByName\n{Opt}",
    "addCardsByName: Opt",
    "addCardsByName Opt",
    "<tool>addCardsByName</tool>",
    "ADDCARDSBYNAME [Opt]",
    // A tool whose name is a word, with something like arguments after it.
    "undo (Opt)",
    '```json\n{"tool_calls":[{"name":"addCardsByName","arguments":{}}]}\n```',
    // With a control token the user's message holds.
    "addCardsByName{name:<ctrl47>Opt<ctrl47>}"
  ])
    for (const answer of [
      native.answer,
      { ...native.answer, toolCallingModes: true }
    ]) {
      const reply = agentsReply(before, undo)
      const { ran, text } = await agentsRun(
        reply,
        answer,
        schema,
        "what does <ctrl47> mean? add opt, then undo it"
      )
      assert.deepEqual(ran, [], before)
      assert.equal(text, reply)
    }
  // Prose is no call: a symbol in braces, a word that's a tool's name too, the called tool named first.
  for (const before of [
    "It costs {2}{U} or {W/U}.",
    "Counterspell {U}{U}",
    "I'll rename your deck to blue_slayer.",
    "On macOS, your deck is now blue_slayer: a fine name!",
    "Counterspell {U}{U}\nBrainstorm {U}\nGush {4}{U}",
    "{T}: Add {C}.",
    "Your deck (it's blue) in DeckGen, on an iPhone:",
    "You can undo this later, card(s) and all (or not).",
    "I'll use updateDeckMetadata for the name."
  ]) {
    const { ran } = await agentsRun(
      agentsReply(before, renameCall),
      native.answer,
      schema
    )
    assert.deepEqual(ran, ["updateDeckMetadata {}"], before)
  }
})

/** A native side one of whose calls never answers once a response has been asked for: a bridge that's stuck. */
class HangingNative extends StallingNative {
  constructor(private readonly hangs: "respond" | "cancel" | "availability") {
    super()
  }
  private asked = false
  // A promise that never settles: its executor keeps neither function.
  private readonly never = () => new Promise<never>(() => undefined)
  override async respond(
    options: { sessionId: string; turn: number } & Record<string, unknown>
  ) {
    this.asked = true
    if (this.hangs === "respond") {
      this.calls.push(["respond", options])
      return this.never()
    }
    return super.respond(options)
  }
  override async cancel(options: Record<string, unknown>) {
    if (this.hangs === "cancel") {
      this.calls.push(["cancel", options])
      return this.never()
    }
    return super.cancel(options)
  }
  override async availability(options?: Record<string, unknown>) {
    if (this.hangs === "availability" && this.asked) {
      this.calls.push(["availability", options ?? {}])
      return this.never()
    }
    return super.availability(options)
  }
}

test("a native side that never answers a response's start, its stop or the model's availability doesn't hold the step past stallTimeout, nor past an abort", async () => {
  for (const hangs of ["respond", "cancel", "availability"] as const) {
    const hanging = new HangingNative(hangs)
    // Stalls, so the response is stopped; or fails in the system, so the model's availability is asked.
    // (Asked again once, a stalled response stalls again.)
    hanging.replies = hangs === "availability" ? [[systemFailed]] : [[], []]
    const started = Date.now()
    const chunks = await run(afmText({ native: hanging, stallTimeout: 20 }), {
      tools: [weather]
    })
    assert.ok(Date.now() - started < 1_000, hangs)
    assert.ok(
      chunks.some((c) => c.type === "RUN_ERROR"),
      `${hangs}: ${JSON.stringify(typesOf(chunks))}`
    )
    // Stopped by its caller, with no stallTimeout to end the wait.
    const stopped = new HangingNative(hangs)
    stopped.replies = hangs === "availability" ? [[systemFailed]] : [[], []]
    const abortController = new AbortController()
    setTimeout(() => abortController.abort(), 75)
    const at = Date.now()
    const ended = await run(afmText({ native: stopped, stallTimeout: 0 }), {
      tools: [weather],
      abortController
    })
    assert.ok(Date.now() - at < 1_000, `${hangs}, aborted`)
    assert.ok(
      ended.some((c) => c.type === "RUN_ERROR"),
      `${hangs}, aborted`
    )
  }
})

test("a structured answer's notes that fail in the system are gone without: the answer is asked for in a new session, as the message", async () => {
  native = new EditingNative()
  native.replies = [[systemFailed], ANSWER]
  const chunks = await structured(afmText({ native }), high)
  assert.ok(!chunks.some((c) => c.type === "RUN_ERROR"))
  assert.deepEqual(answerIn(chunks), { city: "Paris" })
  const [notes, answer] = native.named("respond") as Array<
    Respond & { schema?: unknown }
  >
  assert.notEqual(answer.sessionId, notes.sessionId)
  assert.equal(answer.prompt, "Weather in Paris?")
  assert.ok(answer.schema)
  // Its answer failing in the system too fails as it came: it isn't asked a third time.
  native = new EditingNative()
  native.replies = [[systemFailed], [systemFailed], ANSWER]
  const twice = await structured(afmText({ native }), high)
  assert.equal(
    (twice.find((c) => c.type === "RUN_ERROR") as { code?: string }).code,
    "systemError"
  )
  assert.equal(native.named("respond").length, 2)
  // Another error of the notes' fails as it came.
  native = new EditingNative()
  native.replies = [
    [{ ...systemFailed, code: "guardrailViolation" } as Event],
    ANSWER
  ]
  const failed = await structured(afmText({ native }), high)
  assert.ok(failed.some((c) => c.type === "RUN_ERROR"))
})

/** A native side whose capability answer or listener never comes, or comes only once `release` is called. */
class StartingNative extends EditingNative {
  constructor(private readonly hangs: "availability" | "addListener") {
    super()
  }
  private releases: Array<() => void> = []
  /** Lets every held answer come: later requests' too. */
  release() {
    this.held = false
    for (const go of this.releases.splice(0)) go()
  }
  private held = true
  private hold<T>(answer: () => Promise<T>): Promise<T> {
    if (!this.held) return answer()
    return new Promise<void>((go) => this.releases.push(go)).then(answer)
  }
  override async availability(options?: Record<string, unknown>) {
    if (this.hangs === "availability")
      return this.hold(() => super.availability(options))
    return super.availability(options)
  }
  override async addListener(
    name: "event",
    listener: (event: NativeEvent) => void
  ) {
    if (this.hangs === "addListener")
      return this.hold(() => super.addListener(name, listener))
    return super.addListener(name, listener)
  }
}

test("a native side that never says what it can do, or never takes the listener, doesn't hold a request past stallTimeout or an abort; the next request asks again", async () => {
  for (const hangs of ["availability", "addListener"] as const) {
    const starting = new StartingNative(hangs)
    starting.replies = [REPLY]
    const adapter = afmText({ native: starting, stallTimeout: 30 })
    let at = Date.now()
    const first = await run(adapter, { tools: [weather] })
    assert.ok(Date.now() - at < 1_000, hangs)
    assert.equal(
      (first.find((c) => c.type === "RUN_ERROR") as { code?: string })?.code,
      "stalled",
      hangs
    )
    // Aborted, with no stallTimeout to end the wait.
    const stopped = new StartingNative(hangs)
    const abortController = new AbortController()
    setTimeout(() => abortController.abort(), 40)
    at = Date.now()
    const aborted = await run(afmText({ native: stopped, stallTimeout: 0 }), {
      tools: [weather],
      abortController
    })
    assert.ok(Date.now() - at < 1_000, `${hangs}, aborted`)
    assert.ok(aborted.some((c) => c.type === "RUN_ERROR"))
    // The native side answers now: the next request isn't held by the answer that never came.
    starting.release()
    const next = await run(adapter, { tools: [weather] })
    assert.ok(!next.some((c) => c.type === "RUN_ERROR"), hangs)
    assert.equal(textIn(next), "Hello there")
  }
})

test("a session the native side makes after its wait gave up, at stallTimeout or an abort, is ended", async () => {
  for (const stop of ["timeout", "abort"] as const) {
    const late = new (class extends EditingNative {
      override async createSession(options: Record<string, unknown>) {
        await new Promise((resolve) => setTimeout(resolve, 100))
        await super.createSession(options)
      }
    })()
    const abortController = new AbortController()
    if (stop === "abort") setTimeout(() => abortController.abort(), 10)
    const chunks = await run(
      afmText({ native: late, stallTimeout: stop === "timeout" ? 30 : 0 }),
      { tools: [weather], abortController }
    )
    assert.ok(
      chunks.some((c) => c.type === "RUN_ERROR"),
      stop
    )
    await new Promise((resolve) => setTimeout(resolve, 150))
    const made = late.named("createSession").map((o) => o.sessionId)
    const ended = late.named("deleteSession").map((o) => o.sessionId)
    assert.equal(made.length, 1, stop)
    assert.ok(ended.includes(made[0]), stop)
  }
})

test("a listener the native side takes after its wait gave up is removed, and forwards nothing meanwhile: a response's events come once", async () => {
  /** Holds the first listener's registration until it's released. */
  const late = new (class extends EditingNative {
    release = () => undefined as void
    private hold: Promise<void> | undefined = new Promise<void>(
      (go) => (this.release = go)
    )
    override async addListener(
      name: "event",
      listener: (event: NativeEvent) => void
    ) {
      const hold = this.hold
      this.hold = undefined
      await hold
      return super.addListener(name, listener)
    }
  })()
  const adapter = afmText({ native: late, stallTimeout: 30 })
  const first = await run(adapter)
  assert.equal(
    (first.find((c) => c.type === "RUN_ERROR") as { code?: string })?.code,
    "stalled"
  )
  late.replies = [REPLY]
  // The first registration comes late: before the next request's events, and while they're sent.
  late.release()
  await new Promise((resolve) => setTimeout(resolve, 5))
  const next = await run(adapter)
  assert.equal(textIn(next), "Hello there")
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(late.listeners, 1)
  await adapter.destroy()
  assert.equal(late.listeners, 0)
})

test("a listener that times out while destroy() runs and the adapter is used again leaves the new listener in place: events come once", async () => {
  /** Holds the first listener's registration until it's released. */
  const late = new (class extends EditingNative {
    release = () => undefined as void
    private hold: Promise<void> | undefined = new Promise<void>(
      (go) => (this.release = go)
    )
    override async addListener(
      name: "event",
      listener: (event: NativeEvent) => void
    ) {
      const hold = this.hold
      this.hold = undefined
      await hold
      return super.addListener(name, listener)
    }
  })()
  const adapter = afmText({ native: late, stallTimeout: 30 })
  late.replies = [REPLY, REPLY]
  const first = run(adapter)
  await new Promise((resolve) => setTimeout(resolve, 5))
  // Destroyed while the first registration is held, and used again before that ends.
  const destroyed = adapter.destroy()
  const second = await run(adapter)
  await destroyed
  await first
  const third = await run(adapter)
  assert.equal(textIn(second), "Hello there")
  assert.equal(textIn(third), "Hello there")
  late.release()
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(late.listeners, 1)
  await adapter.destroy()
  assert.equal(late.listeners, 0)
})

test("a listener that forwards events before its registration resolves forwards none once destroy() begins: the reused adapter's events come once", async () => {
  /** The first listener gets events at once, its registration resolving only later. */
  const early = new (class extends EditingNative {
    private first = true
    override async addListener(
      name: "event",
      listener: (event: NativeEvent) => void
    ) {
      const handle = super.addListener(name, listener)
      if (this.first) {
        this.first = false
        await new Promise((resolve) => setTimeout(resolve, 60))
      }
      return handle
    }
  })()
  const adapter = afmText({ native: early, stallTimeout: 0 })
  early.replies = [REPLY, REPLY, REPLY]
  const first = run(adapter)
  await new Promise((resolve) => setTimeout(resolve, 5))
  const destroyed = adapter.destroy()
  const second = await run(adapter)
  assert.equal(textIn(second), "Hello there")
  await destroyed
  await first
  const third = await run(adapter)
  assert.equal(textIn(third), "Hello there")
  assert.equal(early.listeners, 1)
  await adapter.destroy()
  assert.equal(early.listeners, 0)
})
