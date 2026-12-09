import assert from "node:assert/strict"
import { beforeEach, test } from "node:test"

import { chat, supportedReasoningLevels } from "@tanstack/ai"
import type { TextOptions } from "@tanstack/ai"

import { promptApiText } from "./adapter.js"
import type { PromptApiConfig } from "./adapter.js"
import { PROMPT_API_MODEL_REASONING } from "./model-meta.js"
import {
  answerInstruction,
  draftInstruction,
  draftPrompt,
  keptNotesReply,
  withWorkingNotes,
  REFERENCE_CONSTRAINT
} from "./reasoning.js"
import { RUNAWAY_WHITESPACE } from "./runaway.js"
import { callDecision, DECIDES, textStart } from "./tools.js"
import { PromptApiVariant } from "./variant.js"

type Chunk = { type: string; [key: string]: unknown }
type Prompt = {
  kind: "prompt" | "stream"
  input: unknown
  options: Record<string, unknown>
  session: EventTarget
}

const noop = () => undefined
const logger = {
  request: noop,
  provider: noop,
  errors: noop,
  warn: noop
} as unknown as TextOptions["logger"]

/** The ask whether a reply calls a tool (`callDecision`). */
const deciding = (p: Prompt) => p.options.responseConstraint === callDecision

/** The sessions the ask whether to call was made of (a clone each, ended after it). */
const askers = () =>
  new Set(control.prompts.filter(deciding).map((p) => p.session))

/** The prompts but the asks whether to call. */
const undecided = () => control.prompts.filter((p) => !deciding(p))

/** The clones but those the ask whether to call was made of. */
const unasked = () => control.clones.filter((c) => !askers().has(c))

/** The sessions ended, but those the ask whether to call was made of. */
const endedUnasked = () => control.ended.filter((c) => !askers().has(c))

/** A prompt held to a JSON schema (a forced call, an argument ask, a structured answer), not the ask whether to call. */
const heldToSchema = (p: Prompt) =>
  !!p.options.responseConstraint && !deciding(p)

/** What the fake browser does, per test. */
const control = {
  creates: [] as Array<Record<string, unknown>>,
  prompts: [] as Array<Prompt>,
  /** The streamed reply, in these pieces (text, or content such as a native tool call). */
  pieces: ["Hello ", "there"] as Array<
    string | { type: string; value: unknown }
  >,
  /** A structured answer (a prompt under responseConstraint). */
  answer: '{"city":"Tokyo"}',
  /**
   * What the ask whether to call answers (`callDecision`), one per ask: an error is thrown. Unscripted, the ask
   * fails, and the reply is as it would be without it: text that calls are read out of.
   */
  decisions: [] as Array<string | Error>,
  /** Structured answers in pieces, one list per prompt, before `answer`. */
  answers: [] as Array<Array<string>>,
  /** What a clone writes, in pieces, one list per prompt, before `pieces`: a step's working notes. */
  drafts: [] as Array<Array<string | { type: string; value: unknown }>>,
  /** Thrown by create(), or by the prompt. */
  createFailure: undefined as unknown,
  promptFailure: undefined as unknown,
  /** Thrown by streamed prompts under responseConstraint, one per prompt, before `answers`. */
  answerFailures: [] as Array<unknown>,
  /** Called before each streamed piece. */
  beforePiece: noop as (index: number) => void,
  /** Pieces written before the stream stopped. */
  written: 0,
  destroyed: 0,
  /** The sessions destroyed, clones too, in order: one entry per destroy(). */
  ended: [] as Array<EventTarget>,
  /** Download progress the browser reports on create. */
  progress: [0, 1] as Array<number>,
  /** Sessions made, in order. */
  sessions: [] as Array<EventTarget>,
  /** Sessions cloned from another, in order. */
  clones: [] as Array<EventTarget>,
  /** The session each clone was cloned from. */
  parents: new Map<EventTarget, EventTarget>(),
  /** append()'s calls: the messages, and the session they were added to. */
  appends: [] as Array<{ input: unknown; session: EventTarget }>,
  /** measureContextUsage()'s calls: the input, the options, and the session asked. */
  measures: [] as Array<{
    input: unknown
    options?: Record<string, unknown>
    session: EventTarget
  }>
}

class FakeSession extends EventTarget {
  constructor() {
    super()
    control.sessions.push(this)
  }
  contextUsage = 120
  readonly contextWindow = 9216
  destroy() {
    control.destroyed++
    control.ended.push(this)
  }
  async clone(options: { signal?: AbortSignal } = {}) {
    options.signal?.throwIfAborted()
    const clone = new FakeSession()
    // A clone isn't a session the page made.
    control.sessions.pop()
    control.clones.push(clone)
    control.parents.set(clone, this)
    return clone
  }
  async append(input: unknown, options: { signal?: AbortSignal } = {}) {
    options.signal?.throwIfAborted()
    control.appends.push({ input, session: this })
  }
  async measureContextUsage(input: unknown, options?: Record<string, unknown>) {
    control.measures.push({ input, ...(options && { options }), session: this })
    return JSON.stringify(input).length
  }
  async prompt(input: unknown, options: Record<string, unknown> = {}) {
    control.prompts.push({ kind: "prompt", input, options, session: this })
    ;(options.signal as AbortSignal | undefined)?.throwIfAborted()
    if (control.promptFailure) throw control.promptFailure
    return control.answer
  }
  promptStreaming(input: unknown, options: Record<string, unknown> = {}) {
    control.prompts.push({ kind: "stream", input, options, session: this })
    const signal = options.signal as AbortSignal | undefined
    let index = 0
    // Under a schema, the structured answer; asked for working notes, the draft's pieces; else the reply's.
    const last = Array.isArray(input)
      ? (input.at(-1) as { content?: unknown } | undefined)?.content
      : input
    const drafting =
      typeof last === "string" && last.startsWith("Instructions:\n")
    const decides = options.responseConstraint === callDecision
    const structured = !decides && !!options.responseConstraint
    const decision = decides
      ? (control.decisions.shift() ??
        new DOMException("Not scripted", "NotSupportedError"))
      : ""
    const failure = structured
      ? control.answerFailures.shift()
      : decision instanceof Error
        ? decision
        : undefined
    const pieces = decides
      ? failure
        ? []
        : [JSON.stringify({ [DECIDES]: decision })]
      : structured
        ? failure
          ? []
          : (control.answers.shift() ?? [control.answer])
        : ((drafting ? control.drafts.shift() : undefined) ?? control.pieces)
    return new ReadableStream<string | { type: string; value: unknown }>({
      pull(controller) {
        // An aborted signal first, as prompt() rejects: then the browser's own failure.
        if (signal?.aborted && index === 0)
          return controller.error(signal.reason)
        if (control.promptFailure ?? failure)
          return controller.error(control.promptFailure ?? failure)
        control.beforePiece(index)
        if (signal?.aborted) return controller.error(signal.reason)
        if (index >= pieces.length) return controller.close()
        control.written++
        controller.enqueue(pieces[index++])
      }
    })
  }
}

;(globalThis as { LanguageModel?: unknown }).LanguageModel = {
  availability: async () => "available",
  async create(options: Record<string, unknown>) {
    control.creates.push(options)
    if (control.createFailure) throw control.createFailure
    const monitor = new EventTarget()
    ;(options.monitor as ((m: EventTarget) => void) | undefined)?.(monitor)
    for (const loaded of control.progress)
      monitor.dispatchEvent(
        Object.assign(new Event("downloadprogress"), { loaded })
      )
    return new FakeSession()
  }
}

beforeEach(() => {
  Object.assign(control, {
    creates: [],
    prompts: [],
    pieces: ["Hello ", "there"],
    answer: '{"city":"Tokyo"}',
    decisions: [],
    answers: [],
    drafts: [],
    createFailure: undefined,
    promptFailure: undefined,
    answerFailures: [],
    beforePiece: noop,
    written: 0,
    destroyed: 0,
    ended: [],
    progress: [0, 1],
    sessions: [],
    clones: [],
    parents: new Map(),
    appends: [],
    measures: []
  })
})

const chatOptions = (extra: Record<string, unknown> = {}) =>
  ({
    model: "text",
    logger,
    threadId: "thread",
    messages: [{ role: "user", content: "Weather in Paris?" }],
    ...extra
  }) as unknown as TextOptions

async function run(
  extra: Record<string, unknown> = {},
  config: PromptApiConfig = {}
) {
  const chunks: Array<Chunk> = []
  for await (const chunk of promptApiText("text", config).chatStream(
    chatOptions(extra)
  ))
    chunks.push(chunk as Chunk)
  return chunks
}
const typesOf = (chunks: Array<Chunk>) => chunks.map((c) => c.type)
const textIn = (chunks: Array<Chunk>) =>
  chunks
    .filter((c) => c.type === "TEXT_MESSAGE_CONTENT")
    .map((c) => c.delta)
    .join("")
const weather = {
  name: "get_weather",
  description: "Weather for a city",
  inputSchema: { type: "object", properties: { city: { type: "string" } } }
}

test("a reply streams as text, from a clone that goes on as the thread's session", async () => {
  const chunks = await run({
    systemPrompts: ["Be brief."],
    modelOptions: { topK: 3 }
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
  const finished = chunks.at(-1)
  assert.equal(finished?.finishReason, "stop")
  const [create] = control.creates
  assert.deepEqual(create.initialPrompts, [
    { role: "system", content: "Be brief." }
  ])
  assert.equal(create.topK, 3)
  assert.equal("tools" in create, false)
  assert.deepEqual(control.prompts[0].input, [
    { role: "user", content: "Weather in Paris?" }
  ])
  // The thread's session isn't asked itself: a clone of it is, and the finished reply's clone is the thread's from here.
  assert.equal(control.prompts.length, 1)
  assert.equal(control.clones.length, 1)
  assert.equal(control.prompts[0].session, control.clones[0])
  assert.equal(control.parents.get(control.clones[0]), control.sessions[0])
  assert.deepEqual(
    control.ended,
    [control.sessions[0]],
    "the session it was cloned from ends; the clone is kept for the thread's next step"
  )
})

test("tools go in the system prompt; a fenced call ends the step with TOOL_CALL events and tool_calls", async () => {
  control.pieces = [
    "Checking. ",
    "```tool_call\n",
    '{"name": "get_weather", ',
    '"arguments": {"city": "Paris"}}\n',
    "```",
    "never read",
    "never read"
  ]
  const chunks = await run({ tools: [weather], systemPrompts: ["Be brief."] })
  const system = String(
    (control.creates[0].initialPrompts as Array<{ content: string }>)[0].content
  )
  assert.match(system, /^# Tools\n\{"name":"get_weather"/)
  // The session reads how a call is written and that its result comes back, with no result fence to copy, then the caller's prompt.
  assert.match(
    system,
    /```tool_call\n\{"name": "tool_name", "arguments": \{\}\}\n```\n\nCall one tool at a time, in a ```tool_call fence that starts the reply: each tool’s result comes back in the next message\.\n\nBe brief\.$/
  )
  assert.doesNotMatch(system, /tool_result/)
  assert.deepEqual(typesOf(chunks), [
    "RUN_STARTED",
    "TEXT_MESSAGE_START",
    "TEXT_MESSAGE_CONTENT",
    "TEXT_MESSAGE_END",
    "TOOL_CALL_START",
    "TOOL_CALL_ARGS",
    "TOOL_CALL_END",
    "RUN_FINISHED"
  ])
  assert.equal(textIn(chunks), "Checking.")
  const end = chunks.find((c) => c.type === "TOOL_CALL_END")
  assert.equal(end?.toolCallName, "get_weather")
  assert.deepEqual(end?.input, { city: "Paris" })
  assert.equal(chunks.at(-1)?.finishReason, "tool_calls")
  // Stopped at the closing fence (the stream reads at most one piece ahead): the ask's answer is a piece too.
  assert.ok(control.written <= 7, `wrote ${control.written} of 8 pieces`)
  assert.equal((undecided()[0].options.signal as AbortSignal).aborted, true)
})

test("a call with no text before it sends no text message", async () => {
  control.pieces = [
    '```tool_call\n{"name":"get_weather","arguments":{"city":"Paris"}}\n```'
  ]
  const chunks = await run({ tools: [weather] })
  assert.deepEqual(typesOf(chunks), [
    "RUN_STARTED",
    "TOOL_CALL_START",
    "TOOL_CALL_ARGS",
    "TOOL_CALL_END",
    "RUN_FINISHED"
  ])
})

test("with tools by prompt, a clone is asked first whether the reply calls a tool, shown the question; a reply streams piece by piece, with no constraint", async () => {
  control.decisions = ["reply"]
  const chunks = await run({ tools: [weather] })
  const [ask, reply] = control.prompts
  assert.equal(ask.options.responseConstraint, callDecision)
  assert.equal(ask.options.omitResponseConstraintInput, false)
  assert.deepEqual(ask.input, [{ role: "user", content: "Weather in Paris?" }])
  assert.equal(control.parents.get(ask.session), control.sessions[0])
  assert.ok(control.ended.includes(ask.session), "the ask's clone ends")
  assert.notEqual(reply.session, ask.session)
  assert.equal("responseConstraint" in reply.options, false)
  assert.deepEqual(
    chunks.filter((c) => c.type === "TEXT_MESSAGE_CONTENT").map((c) => c.delta),
    ["Hello", " there"]
  )
  // Without tools, and with the browser's own tool use, nothing is asked first.
  control.prompts = []
  await run({ threadId: "plain" })
  assert.equal(control.prompts.length, 1)
  assert.equal("responseConstraint" in control.prompts[0].options, false)
  await withToolUse(async () => {
    control.prompts = []
    await run({ tools: [weather], threadId: "native" })
    assert.ok(!control.prompts.some(deciding))
  })
})

test("a reply the ask chose is text as written: a call in it, in a ```json fence or Python-style, is never run, and Markdown is shown whole", async () => {
  const addLabel = {
    name: "add_label",
    description: "Add a label",
    inputSchema: { type: "object", properties: { label: { type: "string" } } }
  }
  for (const pieces of [
    // Asked for an example of the call and not to run it.
    ['```json\n{"name": "add_label", "arguments": {"label": "draft"}}\n```'],
    ["Write ", '[[add_label(label="draft")]]', " to add it."],
    [
      "Use `[1, 2]` to illustrate an array, the `<div>` tag, ",
      "and [`code`](https://example.com)."
    ]
  ]) {
    control.decisions = ["reply"]
    control.pieces = pieces
    const chunks = await run({
      tools: [addLabel],
      threadId: JSON.stringify(pieces)
    })
    assert.ok(
      !chunks.some((c) => c.type.startsWith("TOOL_CALL")),
      JSON.stringify(pieces)
    )
    assert.equal(chunks.at(-1)?.finishReason, "stop")
    assert.equal(textIn(chunks), pieces.join(""))
  }
})

test("a reply the ask chose that opens with a call fence all the same shows none of it and runs nothing: it's asked again, its first character held off a fence's", async () => {
  control.decisions = ["reply"]
  control.pieces = [
    "```tool_call\n",
    '{"name": "get_weather", "arguments": {"city": "Paris"}}\n```',
    "never read"
  ]
  control.answers = [["Paris is ", "sunny."]]
  const chunks = await run({ tools: [weather] })
  assert.ok(!chunks.some((c) => c.type.startsWith("TOOL_CALL")))
  assert.deepEqual(
    chunks.filter((c) => c.type === "TEXT_MESSAGE_CONTENT").map((c) => c.delta),
    ["Paris is", " sunny."]
  )
  assert.equal(chunks.at(-1)?.finishReason, "stop")
  const [reply, again] = undecided()
  assert.equal("responseConstraint" in reply.options, false)
  assert.equal((reply.options.signal as AbortSignal).aborted, true)
  assert.equal(again.options.responseConstraint, textStart)
  assert.notEqual(
    again.session,
    reply.session,
    "a clone that never read the reply"
  )
  assert.deepEqual(again.input, [
    { role: "user", content: "Weather in Paris?" }
  ])
  assert.ok(control.ended.includes(again.session))
  // A browser that can't hold a reply to a pattern: asked without it, and read the same way.
  control.decisions = ["reply"]
  control.prompts = []
  control.answerFailures = [new DOMException("invalid", "NotSupportedError")]
  const unsupported = await run({ tools: [weather], threadId: "unsupported" })
  assert.ok(!unsupported.some((c) => c.type.startsWith("TOOL_CALL")))
  assert.ok(!unsupported.some((c) => c.type.startsWith("TEXT_MESSAGE")))
  assert.equal(undecided().length, 3)
  assert.equal("responseConstraint" in undecided()[2].options, false)
})

test("chat() keeps a runaway call's code on its RUN_ERROR event", async () => {
  control.decisions = ["call a tool"]
  control.answers = [
    [
      '{"name": "get_weather", "arguments": {',
      ...Array.from({ length: 4096 }, () => " ")
    ]
  ]
  const chunks: Array<Chunk> = []
  for await (const chunk of chat({
    adapter: promptApiText("text"),
    threadId: "chat-runaway",
    messages: [{ role: "user", content: "Weather in Paris?" }],
    tools: [weather],
    stream: true
  } as never) as unknown as AsyncIterable<Chunk>)
    chunks.push(chunk)
  const error = chunks.find((c) => c.type === "RUN_ERROR")
  // chat() makes the event's `error` from the message alone: the code is the event's own.
  assert.equal(errorCode(error)[0], "runaway")
  assert.match(String(error?.message), /whitespace without end/)
})

test("a reply asked again that fails ends the step with the browser's error, not an empty reply", async () => {
  control.decisions = ["reply"]
  control.pieces = [
    '```tool_call\n{"name": "get_weather", "arguments": {"city": "Paris"}}\n```'
  ]
  control.answerFailures = [new DOMException("busy", "UnknownError")]
  const chunks = await run({ tools: [weather] })
  const last = chunks.at(-1)
  assert.equal(last?.type, "RUN_ERROR")
  assert.equal(last?.message, "busy")
  assert.ok(!chunks.some((c) => c.type.startsWith("TOOL_CALL")))
  assert.ok(control.ended.includes(undecided()[1].session))
})

test("a call held to the tools' schemas that runs away into whitespace is stopped and ends the step with a runaway error", async () => {
  const spaces = Array.from({ length: 4096 }, () => " ")
  for (const [decisions, toolChoice] of [
    [["call a tool"], undefined],
    [[], "required"]
  ] as const) {
    control.decisions = [...decisions]
    control.answers = [['{"name": "get_weather", "arguments": {', ...spaces]]
    control.written = 0
    const chunks = await run({
      tools: [weather],
      ...(toolChoice && { toolChoice }),
      threadId: String(toolChoice)
    })
    const last = chunks.at(-1)
    assert.equal(last?.type, "RUN_ERROR", String(toolChoice))
    assert.equal(
      (last?.error as { code?: string } | undefined)?.code,
      "runaway"
    )
    assert.ok(control.written < 200, `wrote ${control.written} pieces`)
  }
})

test("a call held to the tools' schemas that writes whitespace where only its own last `}` is left is the call, closed", async () => {
  const spaces = Array.from({ length: 4096 }, () => " ")
  const deck = {
    name: "add_cards",
    description: "",
    inputSchema: {
      type: "object",
      properties: {
        cards: {
          type: "array",
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              copies: { type: "integer" }
            },
            required: ["name", "copies"],
            additionalProperties: false
          }
        },
        board: { type: "string", enum: ["mainboard", "sideboard"] }
      },
      required: ["cards"],
      additionalProperties: false
    }
  }
  for (const [decisions, toolChoice] of [
    [["call a tool"], undefined],
    [[], "required"]
  ] as const) {
    control.decisions = [...decisions]
    // Gemini Nano (Chrome) leaves off the call's last `}`, and the constraint doesn't let the reply end there.
    const call =
      '{"name":"add_cards","arguments":{"cards":[{"name":"Command Tower","copies":1}]}'
    control.answers = [[call, ...spaces]]
    control.written = 0
    control.measures = []
    const chunks = await run({
      tools: [weather, deck],
      ...(toolChoice && { toolChoice }),
      threadId: `closed-${String(toolChoice)}`
    })
    assert.ok(!chunks.some((c) => c.type === "RUN_ERROR"), String(toolChoice))
    const end = chunks.find((c) => c.type === "TOOL_CALL_END")
    assert.equal(end?.toolCallName, "add_cards")
    assert.deepEqual(end?.input, {
      cards: [{ name: "Command Tower", copies: 1 }]
    })
    assert.equal(chunks.at(-1)?.finishReason, "tool_calls")
    // One call: arguments that went out as they were written aren't started again under another id.
    const starts = chunks.filter((c) => c.type === "TOOL_CALL_START")
    assert.equal(starts.length, 1, String(toolChoice))
    assert.ok(
      chunks
        .filter((c) => c.type === "TOOL_CALL_ARGS")
        .every((c) => c.toolCallId === starts[0]?.toolCallId),
      String(toolChoice)
    )
    assert.equal(end?.toolCallId, starts[0]?.toolCallId)
    assert.ok(control.written < 200, `wrote ${control.written} pieces`)
    // Its tokens are what the model wrote, whitespace and all, not the closed call.
    assert.ok(
      control.measures.some(
        (m) => typeof m.input === "string" && m.input.startsWith(`${call} `)
      ),
      String(toolChoice)
    )
  }
  // Closed, it would break the schema (a card without its copies): still a runaway.
  control.answers = [
    [
      '{"name":"add_cards","arguments":{"cards":[{"name":"Command Tower"}]}',
      ...spaces
    ]
  ]
  const unfit = await run({
    tools: [weather, deck],
    toolChoice: "required",
    threadId: "closed-unfit"
  })
  assert.equal(
    (unfit.at(-1)?.error as { code?: string } | undefined)?.code,
    "runaway"
  )
  // Whitespace with its arguments still open: they may go on (`,"board":"sideboard"`), so closing them could
  // run a call the model never wrote, though it fits the schema. Still a runaway, and nothing runs: its
  // arguments went out as they were written, but the call never ends.
  for (const open of [
    '{"name":"add_cards","arguments":{"cards":[{"name":"Opt","copies":1}]',
    '{"name":"add_cards","arguments":{"cards":[{"name":"Opt","copies":1}'
  ]) {
    control.answers = [[open, ...spaces]]
    const chunks = await run({
      tools: [weather, deck],
      toolChoice: "required",
      threadId: `closed-open-${open.length}`
    })
    assert.ok(!chunks.some((c) => c.type === "TOOL_CALL_END"), open)
    assert.equal(
      (chunks.at(-1)?.error as { code?: string } | undefined)?.code,
      "runaway",
      open
    )
  }
})

test("a reply the ask chose that writes a call fence after its text ends at its text: the fence is never shown, whatever it holds, nor its call run", async () => {
  control.decisions = ["reply"]
  control.pieces = [
    "Paris is sunny.\n",
    "```tool_call\n",
    '{"name": "get_weather", "arguments": {"city": "Paris"}}\n```',
    " and more"
  ]
  const chunks = await run({ tools: [weather] })
  assert.ok(!chunks.some((c) => c.type.startsWith("TOOL_CALL")))
  assert.equal(textIn(chunks), "Paris is sunny.")
  assert.equal(chunks.at(-1)?.finishReason, "stop")
  assert.equal(undecided().length, 1, "no call is asked for")
  for (const fence of [
    '```tool_call\n{"name": "lookup_weather_by_city", "arguments": {}}\n```',
    '<tool_call>{"name": "get_weather", "arguments": {"city": ',
    "```tool_code\nnot json\n```"
  ]) {
    control.decisions = ["reply"]
    control.pieces = ["Sunny. ", fence.slice(0, 5), fence.slice(5)]
    const cut = await run({ tools: [weather], threadId: fence })
    assert.ok(!cut.some((c) => c.type.startsWith("TOOL_CALL")), fence)
    assert.equal(textIn(cut), "Sunny.", fence)
  }
})

test("a call the ask chose that the browser can't hold to the tools' schemas is asked for again without them, and read out of the text", async () => {
  control.decisions = ["call a tool"]
  control.answerFailures = [new DOMException("invalid", "NotSupportedError")]
  control.pieces = [
    '```tool_call\n{"name": "get_weather", "arguments": {"city": "Paris"}}\n```'
  ]
  const chunks = await run({ tools: [weather] })
  assert.deepEqual(chunks.find((c) => c.type === "TOOL_CALL_END")?.input, {
    city: "Paris"
  })
  const replies = undecided()
  assert.equal(replies.length, 2)
  assert.ok(heldToSchema(replies[0]))
  assert.equal("responseConstraint" in replies[1].options, false)
  assert.equal(replies[0].session, replies[1].session, "the same clone")
})

test("only an unsupported constraint is dropped and asked again: any other failure, and a call the step must make, end the step", async () => {
  // Another failure of the call the ask chose.
  control.decisions = ["call a tool"]
  control.answerFailures = [new DOMException("busy", "UnknownError")]
  const other = await run({ tools: [weather] })
  assert.equal(other.at(-1)?.type, "RUN_ERROR")
  assert.equal(undecided().length, 1)
  // toolChoice required: the call is held to the tools' schemas, or there's none.
  control.prompts = []
  control.answerFailures = [new DOMException("invalid", "NotSupportedError")]
  const required = await run({
    tools: [weather],
    toolChoice: "required",
    threadId: "required"
  })
  assert.equal(required.at(-1)?.type, "RUN_ERROR")
  assert.equal(control.prompts.length, 1)
})

test("a decision that reaches maxOutputTokens leaves no reply, and the thread's session as it was: the next step sends the message again", async () => {
  const adapter = promptApiText("text")
  const told = { role: "user", content: "My color is teal." }
  control.decisions = ["reply"]
  const chunks = await step(adapter, [told], {
    tools: [weather],
    modelOptions: { maxOutputTokens: 1 }
  })
  assert.equal(chunks.at(-1)?.finishReason, "length")
  assert.equal(undecided().length, 0, "no reply was asked for")
  assert.ok(
    unasked().every((clone) => control.ended.includes(clone)),
    "the reply's clone read nothing: it ends"
  )
  assert.ok(!control.ended.includes(control.sessions[0]))
  control.decisions = ["reply"]
  control.prompts = []
  await step(adapter, [told, { role: "user", content: "What was my color?" }], {
    tools: [weather]
  })
  assert.deepEqual(undecided()[0].input, [
    told,
    { role: "user", content: "What was my color?" }
  ])
})

test("an abort while the ask whether to call is written ends its clone and the reply's: destroy() leaves no session", async () => {
  const controller = new AbortController()
  control.decisions = ["reply"]
  control.beforePiece = () => {
    if (deciding(control.prompts.at(-1)!)) controller.abort(new Error("stop"))
  }
  const adapter = promptApiText("text")
  const chunks = await step(adapter, [{ role: "user", content: "Hi" }], {
    tools: [weather],
    abortController: controller
  })
  assert.equal(
    (chunks.at(-1)?.error as { code?: string } | undefined)?.code,
    "aborted"
  )
  await adapter.destroy()
  const live = [...control.sessions, ...control.clones].filter(
    (s) => !control.ended.includes(s)
  )
  assert.deepEqual(live, [])
})

test("toolChoice none leaves the tools out of the prompt", async () => {
  await run({
    tools: [weather],
    toolChoice: "none",
    systemPrompts: ["Be brief."]
  })
  assert.deepEqual(control.creates[0].initialPrompts, [
    { role: "system", content: "Be brief." }
  ])
})

test("earlier calls are a tool_call fence and their results one tool_result message", async () => {
  await run({
    tools: [weather],
    messages: [
      { role: "user", content: "Weather in Paris and Rome?" },
      {
        role: "assistant",
        content: "Checking.",
        toolCalls: [
          {
            id: "c1",
            type: "function",
            function: { name: "get_weather", arguments: '{"city":"Paris"}' }
          },
          {
            id: "c2",
            type: "function",
            function: { name: "get_weather", arguments: '{"city":"Rome"}' }
          }
        ]
      },
      { role: "tool", toolCallId: "c1", content: '{"temp":12}' },
      { role: "tool", toolCallId: "c2", content: "", error: "offline" }
    ]
  })
  // The thread's session reads the conversation; the reply is asked of a clone (see below).
  assert.deepEqual(control.appends[0].input, [
    { role: "user", content: "Weather in Paris and Rome?" },
    // Text before the calls is a message of its own (messages.ts).
    { role: "assistant", content: "Checking." },
    {
      role: "assistant",
      content:
        '```tool_call\n{"name":"get_weather","arguments":{"city":"Paris"}}\n{"name":"get_weather","arguments":{"city":"Rome"}}\n```'
    },
    {
      role: "user",
      content:
        '```tool_result\n{"name":"get_weather","arguments":{"city":"Paris"},"result":{"temp":12},"error":false}\n{"name":"get_weather","arguments":{"city":"Rome"},"result":"offline","error":true}\n```'
    }
  ])
})

/** The browser's tool-use classes, as Chrome has them behind its tool-use flag: each keeps what it was made with. */
class FakeToolCall {
  constructor(readonly init: Record<string, unknown>) {}
  get name() {
    return this.init.name
  }
  get arguments() {
    return this.init.arguments
  }
  get callId() {
    return this.init.callId
  }
}
class FakeToolSuccess {
  constructor(readonly init: Record<string, unknown>) {}
}
class FakeToolError {
  constructor(readonly init: Record<string, unknown>) {}
}

/** Runs `body` in a browser with its own tool use. */
async function withToolUse(body: () => Promise<void>) {
  const g = globalThis as Record<string, unknown>
  Object.assign(g, {
    LanguageModelToolCall: FakeToolCall,
    LanguageModelToolSuccess: FakeToolSuccess,
    LanguageModelToolError: FakeToolError
  })
  try {
    await body()
  } finally {
    delete g.LanguageModelToolCall
    delete g.LanguageModelToolSuccess
    delete g.LanguageModelToolError
  }
}

test("with the browser's own tool use, the session declares the tools and the system prompt is the caller's alone", async () => {
  await withToolUse(async () => {
    control.pieces = [
      "Checking. ",
      {
        type: "tool-call",
        value: new FakeToolCall({
          callId: "",
          name: "get_weather",
          arguments: { city: "Paris" }
        })
      }
    ]
    const chunks = await run({ tools: [weather], systemPrompts: ["Be brief."] })
    const [create] = control.creates
    assert.deepEqual(create.tools, [
      {
        name: "get_weather",
        description: "Weather for a city",
        inputSchema: weather.inputSchema
      }
    ])
    assert.deepEqual(
      create.initialPrompts,
      [{ role: "system", content: "Be brief." }],
      "no tool_code prompt"
    )
    assert.deepEqual(create.expectedInputs, [
      { type: "text", languages: ["en"] },
      { type: "tool-call" },
      { type: "tool-response" }
    ])
    assert.deepEqual(create.expectedOutputs, [
      { type: "text", languages: ["en"] },
      { type: "tool-call" }
    ])
    assert.deepEqual(typesOf(chunks), [
      "RUN_STARTED",
      "TEXT_MESSAGE_START",
      "TEXT_MESSAGE_CONTENT",
      "TEXT_MESSAGE_END",
      "TOOL_CALL_START",
      "TOOL_CALL_ARGS",
      "TOOL_CALL_END",
      "RUN_FINISHED"
    ])
    assert.equal(textIn(chunks), "Checking.")
    const end = chunks.find((c) => c.type === "TOOL_CALL_END")
    assert.equal(end?.toolCallName, "get_weather")
    assert.deepEqual(end?.input, { city: "Paris" })
    assert.ok(
      String(end?.toolCallId).length > 0,
      "an id where the browser gave none"
    )
    assert.equal(chunks.at(-1)?.finishReason, "tool_calls")
    assert.equal(
      (control.prompts[0].options.signal as AbortSignal).aborted,
      false,
      "the turn runs to its end, so the reply's clone holds the call"
    )
    // A finished reply with the browser's own call goes on as the thread's session, as a text reply does.
    assert.equal(control.prompts[0].session, control.clones[0])
    assert.deepEqual(control.ended, [control.sessions[0]])
  })
})

test("the browser's own calls in one turn are each a tool call, with its id when it gives one", async () => {
  await withToolUse(async () => {
    control.pieces = [
      {
        type: "tool-call",
        value: new FakeToolCall({
          callId: "b1",
          name: "get_weather",
          arguments: { city: "Paris" }
        })
      },
      {
        type: "tool-call",
        value: new FakeToolCall({
          callId: "b2",
          name: "get_weather",
          arguments: { city: "Rome" }
        })
      }
    ]
    const chunks = await run({ tools: [weather] })
    const starts = chunks.filter((c) => c.type === "TOOL_CALL_START")
    assert.deepEqual(
      starts.map((c) => [c.toolCallId, c.index]),
      [
        ["b1", 0],
        ["b2", 1]
      ]
    )
  })
})

test("with the browser's own tool use, earlier calls are tool-call content and results one message of tool-response content", async () => {
  await withToolUse(async () => {
    await run({
      tools: [weather],
      messages: [
        { role: "user", content: "Weather in Paris and Rome?" },
        {
          role: "assistant",
          content: "Checking.",
          toolCalls: [
            {
              id: "c1",
              type: "function",
              function: { name: "get_weather", arguments: '{"city":"Paris"}' }
            },
            {
              id: "c2",
              type: "function",
              function: { name: "get_weather", arguments: '{"city":"Rome"}' }
            }
          ]
        },
        { role: "tool", toolCallId: "c1", content: '{"temp":12,"wind":null}' },
        { role: "tool", toolCallId: "c2", content: "", error: "offline" }
      ]
    })
    const [question, call, results] = control.prompts[0].input as Array<{
      role: string
      content: Array<{ type: string; value: { init: Record<string, unknown> } }>
    }>
    assert.deepEqual(question, {
      role: "user",
      content: "Weather in Paris and Rome?"
    })
    assert.equal(call.role, "assistant")
    assert.deepEqual(call.content[0], { type: "text", value: "Checking." })
    assert.ok(call.content[1].value instanceof FakeToolCall)
    assert.deepEqual(call.content[1].value.init, {
      callId: "c1",
      callID: "c1",
      name: "get_weather",
      arguments: { city: "Paris" }
    })
    assert.equal(results.role, "user")
    assert.deepEqual(
      results.content.map((part) => part.type),
      ["tool-response", "tool-response"]
    )
    assert.ok(results.content[0].value instanceof FakeToolSuccess)
    // JSON with a null goes as its text, as written: an object can't hold the null, and dropping it would lose it.
    assert.deepEqual(results.content[0].value.init, {
      callId: "c1",
      callID: "c1",
      name: "get_weather",
      result: [{ type: "text", value: '{"temp":12,"wind":null}' }]
    })
    assert.ok(results.content[1].value instanceof FakeToolError)
    assert.deepEqual(results.content[1].value.init, {
      callId: "c2",
      callID: "c2",
      name: "get_weather",
      errorMessage: "offline"
    })
  })
})

test("without the browser's own tool use, tools go by prompt", async () => {
  control.pieces = [
    '```tool_call\n{"name":"get_weather","arguments":{"city":"Paris"}}\n```'
  ]
  const chunks = await run({ tools: [weather] })
  assert.equal("tools" in control.creates[0], false)
  assert.equal(
    chunks.find((c) => c.type === "TOOL_CALL_END")?.toolCallName,
    "get_weather"
  )
})

test("images are loaded as Blobs, and the session expects them", async () => {
  await run({
    messages: [
      {
        role: "user",
        content: [
          { type: "text", content: "What's this?" },
          {
            type: "image",
            source: { type: "data", value: btoa("png"), mimeType: "image/png" }
          }
        ]
      }
    ]
  })
  assert.deepEqual(control.creates[0].expectedInputs, [
    { type: "text", languages: ["en"] },
    { type: "image" }
  ])
  const [message] = control.prompts[0].input as Array<{
    content: Array<{ type: string; value: unknown }>
  }>
  assert.equal(message.content[1].type, "image")
  assert.ok(message.content[1].value instanceof Blob)
})

test("a failure ends with RUN_ERROR, with the error's own message, and frees the session and the reply's clone", async () => {
  control.promptFailure = new DOMException("too long", "QuotaExceededError")
  const chunks = await run()
  assert.deepEqual(typesOf(chunks), ["RUN_STARTED", "RUN_ERROR"])
  assert.equal(chunks[1].message, "too long")
  assert.equal(control.prompts.length, 1, "asked once: no constraint to drop")
  assert.equal(control.prompts[0].session, control.clones[0])
  assert.deepEqual(
    control.ended,
    [control.clones[0], control.sessions[0]],
    "the clone that failed, then the thread's session"
  )

  control.promptFailure = undefined
  control.createFailure = new DOMException("click first", "NotAllowedError")
  assert.equal((await run()).at(-1)?.message, "click first")
})

test("an abort mid-reply ends with RUN_ERROR (code aborted): the reply's clone ends, and the thread's session goes on", async () => {
  for (const key of ["abortController", "request"] as const) {
    Object.assign(control, {
      written: 0,
      prompts: [],
      sessions: [],
      clones: [],
      ended: []
    })
    const controller = new AbortController()
    control.pieces = ["a", "b", "c"]
    // At the third piece: the stream reads one ahead, so the first is out by then; nothing written after it is forwarded.
    control.beforePiece = (index) => {
      if (index === 2) controller.abort(new Error("stop"))
    }
    const adapter = promptApiText("text")
    const asked = [{ role: "user", content: "Weather in Paris?" }]
    const chunks = await step(
      adapter,
      asked,
      key === "abortController"
        ? { abortController: controller }
        : { request: { signal: controller.signal } }
    )
    assert.equal(textIn(chunks), "a")
    assert.ok(!chunks.some((c) => c.type === "RUN_FINISHED"))
    assert.equal(
      (chunks.at(-1)?.error as { code?: string } | undefined)?.code,
      "aborted"
    )
    // The stopped reply was a clone's, which ends with it: the thread's session read nothing of the step.
    assert.equal(control.prompts[0].session, control.clones[0])
    assert.deepEqual(control.ended, [control.clones[0]])

    // The thread's session is still good: the next step asks another clone of it, with the message again.
    control.beforePiece = noop
    await step(adapter, asked)
    assert.equal(control.sessions.length, 1, "the same session")
    assert.equal(control.prompts[1].session, control.clones[1])
    assert.equal(control.parents.get(control.clones[1]), control.sessions[0])
    assert.deepEqual(control.prompts[1].input, asked)
  }
})

const schema = {
  type: "object",
  properties: { city: { type: "string" } },
  required: ["city"],
  additionalProperties: false
}
const structured = (extra: Record<string, unknown> = {}) => ({
  chatOptions: chatOptions(extra),
  outputSchema: schema
})

test("structured output: one prompt under responseConstraint, with the schema as given, of a clone that goes on as the thread's session", async () => {
  const result = await promptApiText("text").structuredOutput(structured())
  assert.deepEqual(result.data, { city: "Tokyo" })
  assert.equal(result.rawText, '{"city":"Tokyo"}')
  assert.equal(control.prompts.length, 1)
  assert.equal(control.prompts[0].options.responseConstraint, schema)
  assert.equal(control.clones.length, 1)
  assert.equal(control.prompts[0].session, control.clones[0])
  assert.equal(control.parents.get(control.clones[0]), control.sessions[0])
  assert.deepEqual(
    control.ended,
    [control.sessions[0]],
    "the session it was cloned from ends; the thread keeps the clone"
  )

  const value = await chat({
    adapter: promptApiText("text"),
    threadId: "structured",
    messages: [{ role: "user", content: "Largest city?" }],
    outputSchema: schema
  })
  assert.deepEqual(value, { city: "Tokyo" })
})

test("structured output fails on an answer that isn't JSON, the browser's error, and an abort", async () => {
  control.answer = "Tokyo"
  await assert.rejects(
    promptApiText("text").structuredOutput(structured()),
    SyntaxError
  )
  control.promptFailure = new DOMException(
    "unsupported schema",
    "NotSupportedError"
  )
  await assert.rejects(
    promptApiText("text").structuredOutput(structured()),
    /unsupported schema/
  )
  const controller = new AbortController()
  controller.abort(new Error("stopped"))
  await assert.rejects(
    promptApiText("text").structuredOutput(
      structured({ abortController: controller })
    ),
    /stopped/
  )
  // An answer that isn't JSON was its clone's, by then the thread's session; the browser's error left a clone
  // and its session; the abort came before any clone.
  assert.equal(control.sessions.length, 3)
  assert.equal(control.clones.length, 2)
  assert.equal(control.ended.length, 5)
  assert.deepEqual(
    new Set(control.ended),
    new Set([...control.sessions, ...control.clones]),
    "each failed session is freed, and each answer's clone, once"
  )
})

test("availability is the browser's answer for the adapter's languages and inputs", async () => {
  let asked: unknown
  const api = (
    globalThis as unknown as {
      LanguageModel: { availability: (o: unknown) => Promise<string> }
    }
  ).LanguageModel
  const original = api.availability
  api.availability = async (options) => {
    asked = options
    return "downloadable"
  }
  try {
    assert.equal(
      await promptApiText("text", {
        languages: ["ja"],
        inputs: ["audio"]
      }).availability(),
      "downloadable"
    )
    assert.deepEqual(asked, {
      expectedInputs: [{ type: "text", languages: ["ja"] }, { type: "audio" }],
      expectedOutputs: [{ type: "text", languages: ["ja"] }]
    })
  } finally {
    api.availability = original
  }
})

test("variant guesses the model from the browser and Chrome's tool-use classes, without making a session", async () => {
  const g = globalThis as unknown as {
    navigator?: unknown
    LanguageModelToolCall?: unknown
  }
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator")
  const browser = (brands: Array<string>, userAgent = "Mozilla/5.0") =>
    Object.defineProperty(globalThis, "navigator", {
      value: {
        userAgent,
        userAgentData: { brands: brands.map((brand) => ({ brand })) }
      },
      configurable: true
    })
  const api = (
    globalThis as unknown as {
      LanguageModel: { availability: () => Promise<string> }
    }
  ).LanguageModel
  const availability = api.availability
  const creates = control.creates.length
  try {
    browser(["Not)A;Brand", "Microsoft Edge", "Chromium"])
    assert.equal(await promptApiText().variant(), PromptApiVariant.aion1_1)
    browser(["Google Chrome", "Chromium"])
    assert.equal((await promptApiText().variant())?.displayName, "Gemini Nano")
    g.LanguageModelToolCall = class {}
    assert.equal(await promptApiText().variant(), PromptApiVariant.gemma4)
    browser(
      [],
      "Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/157.0.0.0 Safari/537.36 Edg/159.0.0.0"
    )
    assert.equal(
      await promptApiText().variant(),
      PromptApiVariant.aion1_1,
      "the user agent, without client hints"
    )
    delete g.LanguageModelToolCall
    browser(["Chromium"])
    assert.equal(
      await promptApiText().variant(),
      undefined,
      "a browser it can't tell"
    )
    browser(["Google Chrome"])
    api.availability = async () => "unavailable"
    assert.equal(
      await promptApiText().variant(),
      undefined,
      "the Prompt API can't run here"
    )
    assert.equal(control.creates.length, creates, "no session")
  } finally {
    api.availability = availability
    delete g.LanguageModelToolCall
    if (original) Object.defineProperty(globalThis, "navigator", original)
    else delete g.navigator
  }
})

test("availableInputModalities asks the browser about each kind of input: what it doesn't make unavailable", async () => {
  const asked: Array<unknown> = []
  const api = (
    globalThis as unknown as {
      LanguageModel: {
        availability: (o: {
          expectedInputs: Array<{ type: string }>
        }) => Promise<string>
      }
    }
  ).LanguageModel
  const original = api.availability
  // Images on the device, audio not on this one (it needs a GPU).
  api.availability = async (options) => {
    asked.push(options.expectedInputs)
    return options.expectedInputs.some((input) => input.type === "audio")
      ? "unavailable"
      : "available"
  }
  try {
    // As an app makes it: no inputs given.
    const adapter = promptApiText({ languages: ["ja"] })
    assert.deepEqual(await adapter.availableInputModalities(), [
      "text",
      "image"
    ])
    assert.deepEqual(asked, [
      [{ type: "text", languages: ["ja"] }],
      [{ type: "text", languages: ["ja"] }, { type: "image" }],
      [{ type: "text", languages: ["ja"] }, { type: "audio" }]
    ])
    // No model at all: nothing.
    api.availability = async () => "unavailable"
    assert.deepEqual(await adapter.availableInputModalities(), [])
  } finally {
    api.availability = original
  }
})

test("create reports the download between 0 and 1, then 1, to both listeners, and frees its session", async () => {
  control.progress = [0, 0.5, 1]
  const own: Array<number> = []
  const call: Array<number> = []
  const adapter = promptApiText("text", {
    onDownloadProgress: (p) => own.push(p)
  })
  assert.equal(
    await adapter.create({ onDownloadProgress: (p) => call.push(p) }),
    adapter
  )
  assert.deepEqual(own, [0.5, 1])
  assert.deepEqual(call, [0.5, 1])
  assert.equal(control.destroyed, 1)

  control.createFailure = new DOMException("no", "NotSupportedError")
  await assert.rejects(adapter.create(), /no/)
})

/** A step on `adapter`, with these messages. */
async function step(
  adapter: ReturnType<typeof promptApiText>,
  messages: Array<unknown>,
  extra: Record<string, unknown> = {}
) {
  const chunks: Array<Chunk> = []
  for await (const chunk of adapter.chatStream(
    chatOptions({ messages, ...extra })
  ))
    chunks.push(chunk as Chunk)
  return chunks
}

test("a thread's next step prompts a clone of its kept session with only the new messages", async () => {
  const adapter = promptApiText("text")
  const first = [{ role: "user", content: "Weather in Paris?" }]
  await step(adapter, first)
  await step(adapter, [
    ...first,
    { role: "assistant", content: "Hello there" },
    { role: "user", content: "And tomorrow?" }
  ])
  assert.equal(control.creates.length, 1, "one session for the thread")
  assert.deepEqual(control.prompts[1].input, [
    { role: "user", content: "And tomorrow?" }
  ])
  assert.equal(control.prompts[1].session, control.clones[1])
  // Each finished reply's clone took the thread over from the session it was cloned from.
  assert.deepEqual(control.ended, [control.sessions[0], control.clones[0]])
})

test("a reply ending in a code block is the kept session's: the next step sends only the new message", async () => {
  const adapter = promptApiText("text")
  const first = [{ role: "user", content: "Weather in Paris?" }]
  control.pieces = ["Here:\n", "```js\nsunny()\n```"]
  const replied = textIn(await step(adapter, first, { tools: [weather] }))
  assert.equal(replied, "Here:\n```js\nsunny()\n```")
  control.pieces = ["Rain."]
  await step(
    adapter,
    [
      ...first,
      { role: "assistant", content: replied },
      { role: "user", content: "And tomorrow?" }
    ],
    { tools: [weather] }
  )
  assert.equal(control.creates.length, 1, "one session for the thread")
  assert.deepEqual(undecided()[1].input, [
    { role: "user", content: "And tomorrow?" }
  ])
})

test("a finished reply's clone goes on as the thread's session: the next step asks a clone of that clone", async () => {
  const adapter = promptApiText("text")
  const first = [{ role: "user", content: "Weather in Paris?" }]
  await step(adapter, first)
  const [made] = control.sessions
  const [replied] = control.clones
  assert.equal(control.prompts[0].session, replied)
  assert.equal(control.parents.get(replied), made)
  assert.deepEqual(control.ended, [made], "the first session ends")
  // The adapter reads the clone as the thread's session.
  Object.assign(replied, { contextUsage: 300 })
  assert.equal(await adapter.contextUsage("thread"), 300)

  const second = [
    ...first,
    { role: "assistant", content: "Hello there" },
    { role: "user", content: "And tomorrow?" }
  ]
  await step(adapter, second)
  assert.equal(control.creates.length, 1, "no new session")
  assert.equal(control.clones.length, 2)
  assert.equal(control.prompts[1].session, control.clones[1])
  assert.equal(
    control.parents.get(control.clones[1]),
    replied,
    "a clone of the first reply's clone, which holds the conversation so far"
  )
  assert.deepEqual(control.prompts[1].input, [
    { role: "user", content: "And tomorrow?" }
  ])
  assert.equal(control.appends.length, 0)
  // The second reply's clone is the thread's now, and the first reply's ends in turn.
  assert.deepEqual(control.ended, [made, replied])
  assert.equal(
    control.ended.filter((session) => session === made).length,
    1,
    "the first session was destroyed once"
  )

  await step(adapter, [
    ...second,
    { role: "assistant", content: "Hello there" },
    { role: "user", content: "Thanks" }
  ])
  assert.equal(control.parents.get(control.clones[2]), control.clones[1])
  assert.deepEqual(control.prompts[2].input, [
    { role: "user", content: "Thanks" }
  ])
  assert.deepEqual(control.ended, [made, replied, control.clones[1]])
})

test("an edited conversation or new settings start the thread's session over", async () => {
  const adapter = promptApiText("text")
  await step(adapter, [{ role: "user", content: "Weather in Paris?" }])
  await step(adapter, [{ role: "user", content: "Weather in Rome?" }])
  assert.equal(control.creates.length, 2)
  // The thread's session was the first reply's clone: it ends, and a clone of the new session answers.
  assert.deepEqual(control.ended, [
    control.sessions[0],
    control.clones[0],
    control.sessions[1]
  ])
  assert.equal(control.prompts[1].session, control.clones[1])
  assert.equal(control.parents.get(control.clones[1]), control.sessions[1])
  assert.deepEqual(control.prompts[1].input, [
    { role: "user", content: "Weather in Rome?" }
  ])

  const rome = [
    { role: "user", content: "Weather in Rome?" },
    { role: "assistant", content: "Hello there" },
    { role: "user", content: "And tomorrow?" }
  ]
  await step(adapter, rome, { systemPrompts: ["Be brief."] })
  assert.equal(
    control.creates.length,
    3,
    "a new system prompt is a new session"
  )
  assert.equal(control.parents.get(control.clones[2]), control.sessions[2])
  assert.ok(
    control.ended.includes(control.clones[1]),
    "the thread's session before it ends"
  )
  assert.equal(
    (control.prompts[2].input as Array<unknown>).length,
    3,
    "the whole conversation"
  )
})

test("a step stopped at a tool call isn't in the session, so the next step sends it", async () => {
  const adapter = promptApiText("text")
  control.pieces = [
    '```tool_call\n{"name": "get_weather", "arguments": {"city": "Paris"}}\n```',
    " and more"
  ]
  const asked = [{ role: "user", content: "Weather in Paris?" }]
  const chunks = await step(adapter, asked, { tools: [weather] })
  assert.equal(chunks.at(-1)?.finishReason, "tool_calls")
  control.pieces = ["Sunny."]
  await step(
    adapter,
    [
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
      { role: "tool", toolCallId: "c1", content: '{"temperature":20}' }
    ],
    { tools: [weather] }
  )
  assert.equal(control.creates.length, 1, "the same session")
  const input = control.appends[0].input as Array<{
    role: string
    content: string
  }>
  assert.equal(control.appends[0].session, control.sessions[0])
  assert.deepEqual(
    input.map((m) => m.role),
    ["user", "assistant", "user"],
    "the question, the call and its result"
  )
  assert.match(input[2].content, /```tool_result/)
})

test("tools by prompt: a reply stopped at its call is a clone's, which ends there; the thread's session reads the step with the call's result", async () => {
  const adapter = promptApiText("text")
  control.pieces = [
    "Checking. ",
    '```tool_call\n{"name": "get_weather", "arguments": {"city": "Paris"}}\n```',
    "never read",
    "never read"
  ]
  const asked = { role: "user", content: "Weather in Paris?" }
  const chunks = await step(adapter, [asked], { tools: [weather] })
  assert.equal(chunks.at(-1)?.finishReason, "tool_calls")
  const [made] = control.sessions
  const [stopped] = unasked()
  assert.equal(undecided().length, 1)
  assert.equal(undecided()[0].session, stopped, "a clone is asked")
  assert.equal(control.parents.get(stopped), made)
  assert.equal((undecided()[0].options.signal as AbortSignal).aborted, true)
  // The stopped turn is nowhere the thread keeps: the clone that holds its prompt ends, and the session read nothing.
  assert.deepEqual(endedUnasked(), [stopped])
  assert.equal(control.appends.length, 0)

  control.pieces = ["Sunny."]
  const id = String(chunks.find((c) => c.type === "TOOL_CALL_END")?.toolCallId)
  await step(
    adapter,
    [
      asked,
      {
        role: "assistant",
        content: "Checking. ",
        toolCalls: [
          {
            id,
            type: "function",
            function: { name: "get_weather", arguments: '{"city":"Paris"}' }
          }
        ]
      },
      { role: "tool", toolCallId: id, content: '{"temperature":20}' }
    ],
    { tools: [weather] }
  )
  assert.equal(control.creates.length, 1, "the same session")
  // The session reads the question once, with the call as read and its result.
  assert.equal(control.appends.length, 1)
  assert.equal(control.appends[0].session, made)
  assert.deepEqual(control.appends[0].input, [
    asked,
    { role: "assistant", content: "Checking. " },
    {
      role: "assistant",
      content:
        '```tool_call\n{"name":"get_weather","arguments":{"city":"Paris"}}\n```'
    },
    {
      role: "user",
      content:
        '```tool_result\n{"name":"get_weather","result":{"temperature":20},"error":false}\n```'
    }
  ])
  // The reply after the results is another clone's, of the same session, which was never asked itself.
  assert.equal(control.parents.get(unasked()[1]), made)
  assert.ok(undecided().every((p) => p.session !== made))
  assert.ok(!endedUnasked().includes(made), "the thread's session goes on")
})

test("tools by prompt: a step after a tool's results asks for the reply, on a clone, so the thread's session holds no ask", async () => {
  const adapter = promptApiText("text")
  const asked = { role: "user", content: "Weather in Paris?" }
  const conversation = [
    asked,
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
    { role: "tool", toolCallId: "c1", content: '{"temperature":20}' }
  ]
  control.pieces = ["Sunny, 20 degrees."]
  const chunks = await step(adapter, conversation, { tools: [weather] })
  assert.equal(textIn(chunks), "Sunny, 20 degrees.")
  // The thread's session reads the step's messages, and a clone of it is asked for the reply, as a thinking step's is.
  assert.deepEqual(
    control.appends.map((a) => a.session),
    [control.sessions[0]]
  )
  assert.match(
    (control.appends[0].input as Array<{ content: string }>)[2].content,
    /```tool_result/
  )
  assert.deepEqual(undecided()[0].input, withWorkingNotes([], ""))
  assert.deepEqual(undecided()[0].input, [
    { role: "user", content: "Now reply." }
  ])
  assert.equal(undecided()[0].session, unasked()[0])
  assert.deepEqual(
    endedUnasked(),
    [unasked()[0]],
    "the clone ends with the reply, and the thread's session goes on"
  )
  for (const { input } of control.appends)
    assert.doesNotMatch(JSON.stringify(input), /Now reply/)

  // The next step goes on from the thread's session: a clone of it reads the reply (the ended clone's) and the
  // new message, and no ask.
  control.pieces = ["Rain tomorrow."]
  const next = [
    ...conversation,
    { role: "assistant", content: "Sunny, 20 degrees." },
    { role: "user", content: "And tomorrow?" }
  ]
  await step(adapter, next, { tools: [weather] })
  assert.equal(control.creates.length, 1, "the same session")
  assert.equal(undecided()[1].session, unasked()[1])
  assert.equal(control.parents.get(unasked()[1]), control.sessions[0])
  assert.deepEqual(undecided()[1].input, [
    { role: "assistant", content: "Sunny, 20 degrees." },
    { role: "user", content: "And tomorrow?" }
  ])
  // That reply finished, so its clone is the thread's session from here.
  assert.deepEqual(endedUnasked(), [unasked()[0], control.sessions[0]])
})

test("tools by prompt: a step after a user's message asks for nothing more", async () => {
  await run({ tools: [weather] })
  assert.equal(undecided().length, 1)
  assert.deepEqual(undecided()[0].input, [
    { role: "user", content: "Weather in Paris?" }
  ])
  assert.equal(unasked().length, 1, "the reply's clone only")
  assert.equal(undecided()[0].session, unasked()[0])
  assert.equal(control.appends.length, 0)
})

test("tools by prompt, where the browser has no append: the clone reads the step's messages, then the ask", async () => {
  const append = FakeSession.prototype.append
  delete (FakeSession.prototype as { append?: unknown }).append
  try {
    const conversation = [
      { role: "user", content: "Weather in Paris?" },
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
      { role: "tool", toolCallId: "c1", content: '{"temperature":20}' }
    ]
    const adapter = promptApiText("text")
    await step(adapter, conversation, { tools: [weather] })
    const input = undecided()[0].input as Array<{
      role: string
      content: string
    }>
    assert.equal(undecided()[0].session, unasked()[0])
    assert.deepEqual(
      input.map((m) => m.role),
      ["user", "assistant", "user", "user"]
    )
    assert.deepEqual(input.at(-1), { role: "user", content: "Now reply." })
    // The thread's session holds nothing of it: the next step sends the whole conversation again.
    await step(
      adapter,
      [
        ...conversation,
        { role: "assistant", content: "Hello there" },
        { role: "user", content: "Thanks" }
      ],
      { tools: [weather] }
    )
    assert.equal(control.creates.length, 1)
    assert.equal((undecided()[1].input as Array<unknown>).length, 5)
  } finally {
    FakeSession.prototype.append = append
  }
})

test("with the browser's own tool use, a step after a tool's results is prompted as it was, with no ask", async () => {
  await withToolUse(async () => {
    await run({
      tools: [weather],
      messages: [
        { role: "user", content: "Weather in Paris?" },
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
        { role: "tool", toolCallId: "c1", content: '{"temperature":20}' }
      ]
    })
    // No session reads the results apart from the reply: a clone of the thread's is prompted with them, as any
    // reply's is, and goes on as the thread's session.
    assert.equal(control.appends.length, 0)
    assert.equal(control.prompts.length, 1)
    assert.equal(control.clones.length, 1)
    assert.equal(control.prompts[0].session, control.clones[0])
    assert.equal((control.prompts[0].input as Array<unknown>).length, 3)
    assert.deepEqual(control.ended, [control.sessions[0]])
  })
})

test("a thread's session reports an overflow to onContextOverflow", async () => {
  const overflows: Array<string> = []
  await run({}, { onContextOverflow: (event) => overflows.push(event.type) })
  // The thread's session is its finished reply's clone.
  control.clones.at(-1)?.dispatchEvent(new Event("contextoverflow"))
  assert.deepEqual(overflows, ["contextoverflow"])
})

test("contextUsage and contextWindow are the thread's session's own; undefined without a session", async () => {
  const adapter = promptApiText("text")
  assert.equal(await adapter.contextUsage(), undefined)
  assert.equal(await adapter.contextWindow("a"), undefined)
  await step(adapter, [{ role: "user", content: "Hi" }], { threadId: "a" })
  await step(adapter, [{ role: "user", content: "Hi" }], { threadId: "b" })
  // Thread a's session is its reply's clone: the session it was cloned from has ended.
  Object.assign(control.sessions[0], { contextUsage: 500 })
  Object.assign(control.clones[0], { contextUsage: 300 })
  assert.equal(await adapter.contextUsage("a"), 300)
  assert.equal(await adapter.contextUsage(), 120, "the thread used last")
  assert.equal(await adapter.contextWindow("a"), 9216)
  assert.equal(await adapter.contextUsage("c"), undefined)
  // Thread a again: it's the thread used last, though its session was kept before b's.
  await step(
    adapter,
    [
      { role: "user", content: "Hi" },
      { role: "assistant", content: control.pieces.join("") },
      { role: "user", content: "Again" }
    ],
    { threadId: "a" }
  )
  Object.assign(control.clones[control.clones.length - 1] ?? {}, {
    contextUsage: 410
  })
  assert.equal(await adapter.contextUsage(), 410, "thread a, used last")
  assert.equal(await adapter.contextWindow(), 9216)
  await adapter.destroy()
  assert.equal(await adapter.contextUsage("a"), undefined)
  assert.equal(await adapter.contextUsage(), undefined)
})

test("destroyThread() closes one thread's session: the others stay, a step under way keeps its session until it ends, and the thread's next step starts anew", async () => {
  const adapter = promptApiText("text")
  await step(adapter, [{ role: "user", content: "Hi" }], { threadId: "a" })
  await step(adapter, [{ role: "user", content: "Hi" }], { threadId: "b" })
  const a = control.clones[0]
  const b = control.clones[1]
  assert.ok(a && b)
  await adapter.destroyThread("a")
  assert.ok(control.ended.includes(a), "a's session closed")
  assert.ok(!control.ended.includes(b), "b's session stays")
  assert.equal(await adapter.contextUsage("a"), undefined)
  assert.equal(await adapter.contextUsage(), 120, "b, the thread used last")
  await adapter.destroyThread("nothing")

  // Thread a's next step makes a session from its messages.
  const made = control.creates.length
  await step(
    adapter,
    [
      { role: "user", content: "Hi" },
      { role: "assistant", content: "Hello" },
      { role: "user", content: "Again" }
    ],
    { threadId: "a" }
  )
  assert.equal(control.creates.length, made + 1)

  // Thread a is now the thread used last; released, no thread is.
  await adapter.destroyThread("a")
  assert.equal(await adapter.contextUsage(), undefined)

  // Released mid-step: the step finishes on its session, which then closes.
  const held = control.clones.length
  const stream = adapter.chatStream(
    chatOptions({
      threadId: "b",
      messages: [
        { role: "user", content: "Hi" },
        { role: "assistant", content: control.pieces.join("") },
        { role: "user", content: "More" }
      ]
    })
  )
  const iterator = stream[Symbol.asyncIterator]()
  for (
    let next = await iterator.next();
    !next.done && (next.value as Chunk).type !== "TEXT_MESSAGE_CONTENT";
    next = await iterator.next()
  );
  await adapter.destroyThread("b")
  assert.ok(!control.ended.includes(b), "b's session is still in use")
  for (
    let next = await iterator.next();
    !next.done;
    next = await iterator.next()
  );
  assert.ok(control.ended.includes(b), "b's session closed once the step ended")
  assert.ok(control.clones.length > held)

  // Released once the reply is out: the reply's clone, the thread's session by then, closes with the step.
  const first = control.clones.length
  await step(adapter, [{ role: "user", content: "Hi" }], { threadId: "c" })
  const before = control.clones.length
  const reply = adapter
    .chatStream(
      chatOptions({
        threadId: "c",
        messages: [
          { role: "user", content: "Hi" },
          { role: "assistant", content: control.pieces.join("") },
          { role: "user", content: "More" }
        ]
      })
    )
    [Symbol.asyncIterator]()
  for (
    let next = await reply.next();
    !next.done && (next.value as Chunk).type !== "TEXT_MESSAGE_END";
    next = await reply.next()
  );
  await adapter.destroyThread("c")
  for (let next = await reply.next(); !next.done; next = await reply.next());
  assert.ok(control.clones.length > before, "the reply had its clone")
  for (const session of control.clones.slice(first))
    assert.ok(
      control.ended.includes(session),
      "every session of thread c closed"
    )

  // Released at RUN_STARTED: the step keeps no session, and the thread's next step starts anew.
  const fromD = control.clones.length
  await step(adapter, [{ role: "user", content: "Hi" }], { threadId: "d" })
  const follow = [
    { role: "user", content: "Hi" },
    { role: "assistant", content: control.pieces.join("") },
    { role: "user", content: "More" }
  ]
  const atStart = adapter
    .chatStream(chatOptions({ threadId: "d", messages: follow }))
    [Symbol.asyncIterator]()
  assert.equal(((await atStart.next()).value as Chunk).type, "RUN_STARTED")
  await adapter.destroyThread("d")
  for (let n = await atStart.next(); !n.done; n = await atStart.next());
  for (const session of control.clones.slice(fromD))
    assert.ok(
      control.ended.includes(session),
      "every session of thread d closed"
    )
  const creates = control.creates.length
  await step(adapter, follow, { threadId: "d" })
  assert.equal(
    control.creates.length,
    creates + 1,
    "d's next step starts a new session"
  )
  await adapter.destroy()
})

test("destroy() during a reply or a structured answer stops it: a run error, its clone ends, and every session ends once", async () => {
  const adapter = promptApiText("text")
  // Before the stream's third pull: the first piece is out, the second written (the stream reads one ahead) but not forwarded.
  control.beforePiece = (index) => {
    if (index === 2) void adapter.destroy()
  }
  const chunks: Array<Chunk> = []
  for await (const chunk of adapter.chatStream(chatOptions()))
    chunks.push(chunk as Chunk)
  assert.equal(textIn(chunks), "Hello", "nothing forwarded after destroy()")
  assert.equal(control.written, 2)
  assert.equal(chunks.at(-1)?.type, "RUN_ERROR")
  assert.equal(await adapter.contextUsage("thread"), undefined)
  await Promise.resolve()
  assert.deepEqual(control.ended, [control.clones[0], control.sessions[0]])

  Object.assign(control, {
    sessions: [],
    clones: [],
    ended: [],
    answers: [['{"city":', '"Tokyo"}']]
  })
  await assert.rejects(
    adapter.structuredOutput(structured()),
    (e: Error) => e.name === "AbortError"
  )
  assert.equal(await adapter.contextUsage("thread"), undefined)
  await Promise.resolve()
  assert.deepEqual(control.ended, [control.clones[0], control.sessions[0]])
  await adapter.destroy()
  assert.equal(
    control.ended.length,
    2,
    "nothing is left for destroy() to close"
  )
})

test("destroy() while a stream is paused at RUN_STARTED: resumed, it makes no session and ends in a run error", async () => {
  const adapter = promptApiText("text")
  const stream = adapter.chatStream(chatOptions())[Symbol.asyncIterator]()
  const first = await stream.next()
  assert.equal((first.value as Chunk).type, "RUN_STARTED")
  await adapter.destroy()
  const rest: Array<Chunk> = []
  for (let next = await stream.next(); !next.done; next = await stream.next())
    rest.push(next.value as Chunk)
  assert.deepEqual(typesOf(rest), ["RUN_ERROR"])
  assert.equal((rest[0].error as { code?: string }).code, "aborted")
  assert.equal(control.creates.length, 0)
  assert.equal(control.clones.length, 0)
  assert.equal(await adapter.contextUsage("thread"), undefined)
  assert.equal((adapter as unknown as { live: Set<unknown> }).live.size, 0)
})

test("destroy() while a structured stream is paused, at RUN_STARTED, in its reasoning or before its answer's events: resumed, it writes nothing more and ends in a run error (code aborted)", async () => {
  const live = (adapter: ReturnType<typeof promptApiText>) =>
    (adapter as unknown as { live: Set<unknown> }).live.size
  for (const [pause, extra, after] of [
    ["RUN_STARTED", {}, []],
    ["TEXT_MESSAGE_START", {}, []],
    [
      "REASONING_START",
      high,
      ["REASONING_MESSAGE_START", "REASONING_MESSAGE_END", "REASONING_END"]
    ],
    [
      "REASONING_MESSAGE_START",
      high,
      ["REASONING_MESSAGE_END", "REASONING_END"]
    ],
    [
      "REASONING_MESSAGE_CONTENT",
      high,
      ["REASONING_MESSAGE_END", "REASONING_END"]
    ]
  ] as const) {
    Object.assign(control, { creates: [], clones: [], drafts: [NOTES] })
    const adapter = promptApiText("text")
    const stream = adapter
      .structuredOutputStream(structured(extra))
      [Symbol.asyncIterator]()
    const seen: Array<Chunk> = []
    for (;;) {
      const next = await stream.next()
      seen.push(next.value as Chunk)
      if (next.done || (next.value as Chunk).type === pause) break
    }
    await adapter.destroy()
    const rest: Array<Chunk> = []
    for (let next = await stream.next(); !next.done; next = await stream.next())
      rest.push(next.value as Chunk)
    // The reasoning, if open, ends: no more of it, and no answer.
    assert.deepEqual(typesOf(rest), [...after, "RUN_ERROR"], pause)
    assert.deepEqual(errorCode(rest.at(-1)), ["aborted", "aborted"], pause)
    assert.equal(
      [...seen, ...rest].some((c) => c.name === "structured-output.complete"),
      false
    )
    assert.equal(await adapter.contextUsage("thread"), undefined)
    assert.equal(live(adapter), 0)
    if (pause === "RUN_STARTED") {
      assert.equal(control.creates.length, 0, "no session made")
      assert.equal(control.clones.length, 0)
    }
  }

  // A reply's reasoning too.
  control.drafts = [NOTES]
  const thinking = promptApiText("text")
  const stream = thinking.chatStream(chatOptions(high))[Symbol.asyncIterator]()
  for (;;) {
    const next = await stream.next()
    if (next.done || (next.value as Chunk).type === "REASONING_MESSAGE_START")
      break
  }
  await thinking.destroy()
  const rest: Array<Chunk> = []
  for (let next = await stream.next(); !next.done; next = await stream.next())
    rest.push(next.value as Chunk)
  assert.deepEqual(typesOf(rest), [
    "REASONING_MESSAGE_END",
    "REASONING_END",
    "RUN_ERROR"
  ])

  // Closed at RUN_STARTED: nothing is made, and nothing stays registered.
  Object.assign(control, { creates: [] })
  const adapter = promptApiText("text")
  for (let i = 0; i < 8; i++) {
    const stream = adapter
      .structuredOutputStream(structured())
      [Symbol.asyncIterator]()
    await stream.next()
    await stream.return?.()
  }
  assert.equal(control.creates.length, 0)
  assert.equal(live(adapter), 0)
})

test("a stream closed at its first event, or mid-reply, leaves no step under way", async () => {
  const adapter = promptApiText("text")
  const live = () => (adapter as unknown as { live: Set<unknown> }).live.size
  for (const after of ["RUN_STARTED", "TEXT_MESSAGE_CONTENT"]) {
    for (let i = 0; i < 8; i++) {
      const stream = adapter.chatStream(chatOptions())[Symbol.asyncIterator]()
      for (;;) {
        const next = await stream.next()
        if (next.done || (next.value as Chunk).type === after) break
      }
      await stream.return?.()
    }
    assert.equal(live(), 0, after)
  }
  // Once the stream is closed, its clone ends too.
  assert.equal(
    control.clones.every((clone) => control.ended.includes(clone)),
    true
  )
})

test("destroy() while a reply is paused at any of its events: resumed, nothing follows but a run error (code aborted)", async () => {
  const fence =
    '```tool_call\n{"name": "get_weather", "arguments": {"city": "Paris"}}\n```'
  for (const [pieces, pause] of [
    [["Checking. ", fence], "TEXT_MESSAGE_START"],
    [["Checking. ", fence], "TEXT_MESSAGE_CONTENT"],
    [["Checking. ", fence], "TEXT_MESSAGE_END"],
    [["Checking. ", fence], "TOOL_CALL_START"],
    [["Checking. ", fence], "TOOL_CALL_ARGS"],
    [["Checking. ", fence], "TOOL_CALL_END"],
    [["Hello ", "there"], "TEXT_MESSAGE_END"]
  ] as const) {
    control.pieces = [...pieces]
    const adapter = promptApiText("text")
    const stream = adapter
      .chatStream(chatOptions({ tools: [weather] }))
      [Symbol.asyncIterator]()
    for (;;) {
      const next = await stream.next()
      assert.equal(next.done, false, `${pause} never came`)
      if ((next.value as Chunk).type === pause) break
    }
    await adapter.destroy()
    const rest: Array<Chunk> = []
    for (let next = await stream.next(); !next.done; next = await stream.next())
      rest.push(next.value as Chunk)
    assert.deepEqual(typesOf(rest), ["RUN_ERROR"], pause)
    assert.equal((rest[0].error as { code?: string }).code, "aborted", pause)
  }
})

test("destroy() while a reply's events are left unread: no tool call follows, only a run error", async () => {
  const fence =
    '```tool_call\n{"name": "get_weather", "arguments": {"city": "Paris"}}\n```'
  // The call's text in the reply's first piece, or in its second.
  for (const pieces of [["Checking. ", fence], [`Checking. ${fence}`]]) {
    control.pieces = pieces
    const adapter = promptApiText("text")
    const chunks: Array<Chunk> = []
    for await (const chunk of adapter.chatStream(
      chatOptions({ tools: [weather] })
    )) {
      chunks.push(chunk as Chunk)
      if (chunk.type === "TEXT_MESSAGE_CONTENT" && chunks.length < 4)
        await adapter.destroy()
    }
    assert.equal(
      chunks.some((c) => c.type.startsWith("TOOL_CALL")),
      false,
      JSON.stringify(pieces)
    )
    assert.equal(chunks.at(-1)?.type, "RUN_ERROR")
    assert.equal(
      new Set(control.ended).size,
      control.ended.length,
      "every session ends once"
    )
  }
})

test("every thread keeps its session, however many: none closes until destroy() closes them all", async () => {
  const adapter = promptApiText("text")
  const threads = Array.from({ length: 12 }, (_, i) => `t${i}`)
  for (const thread of threads)
    await step(adapter, [{ role: "user", content: "Hi" }], { threadId: thread })
  // Each thread's session is its reply's clone, the session it was cloned from ended.
  const closed = () =>
    control.ended.filter((session) => control.clones.includes(session))
  assert.deepEqual(closed(), [], "no thread's session closed")
  // The first thread's next message goes to the session it kept: nothing new is made.
  const made = control.creates.length
  await step(
    adapter,
    [
      { role: "user", content: "Hi" },
      { role: "assistant", content: control.pieces.join("") },
      { role: "user", content: "Again" }
    ],
    { threadId: "t0" }
  )
  assert.equal(control.creates.length, made, "t0's session was still open")
  await adapter.destroy()
  assert.deepEqual(new Set(closed()), new Set(control.clones))
})

test("through chat(): a streamed call that isn't the whole call runs no tool, and the step fails; one that is runs once", async () => {
  const notes = async (json: string) => {
    const runs: Record<string, number> = { read_note: 0, delete_note: 0 }
    const tool = (name: string) => ({
      name,
      description: name,
      inputSchema: { type: "object", properties: { id: { type: "string" } } },
      execute: async () => {
        runs[name] = (runs[name] ?? 0) + 1
        return { ok: true }
      }
    })
    control.answers = [json.match(/[\s\S]{1,6}/g) ?? []]
    const chunks: Array<Chunk> = []
    for await (const chunk of chat({
      adapter: promptApiText("text"),
      threadId: `notes-${json}`,
      messages: [{ role: "user", content: "Read note 1." }],
      tools: [tool("read_note"), tool("delete_note")],
      toolChoice: "required",
      agentLoopStrategy: () => false,
      stream: true
    } as never) as unknown as AsyncIterable<Chunk>)
      chunks.push(chunk)
    return { runs, chunks }
  }
  // The name and arguments first written stream; JSON.parse keeps the last ones. Which the model meant can't be
  // told from the bytes, so nothing runs.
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
    const { runs, chunks } = await notes(json)
    assert.deepEqual(runs, { read_note: 0, delete_note: 0 }, json)
    assert.ok(!chunks.some((c) => c.type === "TOOL_CALL_END"), json)
    assert.match(
      String(chunks.find((c) => c.type === "RUN_ERROR")?.message),
      error,
      json
    )
  }
  const { runs } = await notes(
    '{"name": "read_note", "arguments": {"id": "1"}}'
  )
  assert.deepEqual(runs, { read_note: 1, delete_note: 0 })
})

test("a call is emitted as it parses: chat() checks its arguments", async () => {
  control.pieces = [
    '```tool_call\n{"name": "get_weather", "arguments": {"town": "Paris"}}\n```'
  ]
  const chunks = await run({ tools: [weather] })
  const end = chunks.find((c) => c.type === "TOOL_CALL_END")
  assert.equal(end?.toolCallName, "get_weather")
  assert.deepEqual(end?.input, { town: "Paris" })
  assert.equal(chunks.at(-1)?.finishReason, "tool_calls")
})

test("toolChoice none runs no tool, even when the model writes a call", async () => {
  let runs = 0
  const tool = { ...weather, execute: async () => ++runs }
  control.pieces = [
    '```tool_call\n{"name": "get_weather", "arguments": {"city": "Paris"}}\n```'
  ]
  const result = await chat({
    adapter: promptApiText("text"),
    threadId: "none",
    messages: [{ role: "user", content: "Weather in Paris?" }],
    tools: [tool],
    toolChoice: "none",
    stream: false
  })
  assert.equal(runs, 0)
  assert.match(result.text, /tool_call/, "the call is text")
})

test("a call to a tool the step doesn't offer is text, not a call", async () => {
  control.pieces = [
    '```tool_call\n{"name": "delete_files", "arguments": {}}\n```'
  ]
  const chunks = await run({ tools: [weather] })
  assert.ok(!chunks.some((c) => c.type.startsWith("TOOL_CALL")))
  assert.equal(chunks.at(-1)?.finishReason, "stop")
})

const clock = {
  name: "clock",
  description: "The time in a timezone",
  inputSchema: {
    type: "object",
    properties: { timezone: { type: "string" } },
    required: ["timezone"]
  }
}
/** The schema `responseConstraint` holds a call to `tool` to. */
const callTo = (tool: { name: string; inputSchema: object }) => ({
  type: "object",
  properties: {
    name: { type: "string", enum: [tool.name] },
    arguments: tool.inputSchema
  },
  required: ["name", "arguments"],
  additionalProperties: false
})

test("a named tool must be called: the reply is the call, held to that tool's schema, and only that tool is shown", async () => {
  control.answers = [
    ['{"name": "clock", ', '"arguments": {"timezone": "Asia/Tokyo"}}']
  ]
  const chunks = await run({
    tools: [weather, clock],
    toolChoice: { type: "tool", name: "clock" }
  })
  assert.deepEqual(typesOf(chunks), [
    "RUN_STARTED",
    "TOOL_CALL_START",
    "TOOL_CALL_ARGS",
    "TOOL_CALL_END",
    "RUN_FINISHED"
  ])
  const call = chunks.find((c) => c.type === "TOOL_CALL_END")
  assert.equal(call?.toolCallName, "clock")
  assert.deepEqual(call?.input, { timezone: "Asia/Tokyo" })
  assert.equal(chunks.at(-1)?.finishReason, "tool_calls")
  const [reply] = control.prompts
  assert.deepEqual(reply.options.responseConstraint, callTo(clock))
  assert.equal(reply.options.omitResponseConstraintInput, true)
  const system = JSON.stringify(control.creates[0])
  assert.match(system, /clock/)
  assert.doesNotMatch(system, /get_weather/, "only the chosen tool is shown")
})

test("toolChoice required: a call to any of the tools, held to their schemas; the reply's clone doesn't go on as the thread's session", async () => {
  const adapter = promptApiText("text")
  control.answers = [
    ['{"name": "get_weather", "arguments": {"city": "Paris"}}']
  ]
  const chunks = await step(
    adapter,
    [{ role: "user", content: "Weather in Paris?" }],
    {
      tools: [weather, clock],
      toolChoice: "required"
    }
  )
  const call = chunks.find((c) => c.type === "TOOL_CALL_END")
  assert.equal(call?.toolCallName, "get_weather")
  assert.deepEqual(call?.input, { city: "Paris" })
  assert.ok(!chunks.some((c) => c.type === "TEXT_MESSAGE_CONTENT"))
  assert.deepEqual(control.prompts[0].options.responseConstraint, {
    anyOf: [callTo(weather), callTo(clock)]
  })
  assert.ok(
    control.ended.includes(control.clones[0]),
    "the clone holds the call as JSON: the next step sends it"
  )
  // Without a toolChoice that must call, whether to call is asked, and a reply is text.
  await step(
    adapter,
    [
      { role: "user", content: "Weather in Paris?" },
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
      { role: "tool", toolCallId: "c1", content: '{"temperature":20}' }
    ],
    { tools: [weather, clock] }
  )
  assert.equal(control.prompts[1].options.responseConstraint, callDecision)
})

test("a call held to the tools' schemas goes out as it's written: its name once its arguments begin, then their text piece by piece", async () => {
  const adapter = promptApiText("text")
  const json =
    '{"name": "get_weather", "arguments": {"city": "Saint-Étienne-du-Rouvray"}}'
  control.answers = [json.match(/[\s\S]{1,4}/g) ?? []]
  const chunks = await step(
    adapter,
    [{ role: "user", content: "Weather in Saint-Étienne-du-Rouvray?" }],
    { tools: [weather, clock], toolChoice: "required" }
  )
  const types = typesOf(chunks).filter((type) => type.startsWith("TOOL_CALL"))
  assert.equal(types[0], "TOOL_CALL_START")
  assert.equal(types.at(-1), "TOOL_CALL_END")
  assert.equal(types.filter((type) => type === "TOOL_CALL_START").length, 1)
  const deltas = chunks.flatMap((c) =>
    c.type === "TOOL_CALL_ARGS" ? [c.delta] : []
  )
  assert.ok(deltas.length > 3, `${deltas.length} pieces`)
  assert.equal(deltas.join(""), '{"city": "Saint-Étienne-du-Rouvray"}')
  const start = chunks.find((c) => c.type === "TOOL_CALL_START")
  const end = chunks.find((c) => c.type === "TOOL_CALL_END")
  assert.equal(start?.toolCallName, "get_weather")
  assert.equal(end?.toolCallId, start?.toolCallId)
  assert.deepEqual(end?.input, { city: "Saint-Étienne-du-Rouvray" })
})

test("a held call whose arguments come before its name goes out whole at its end", async () => {
  const adapter = promptApiText("text")
  const json = '{"arguments": {"city": "Paris"}, "name": "get_weather"}'
  control.answers = [json.match(/[\s\S]{1,4}/g) ?? []]
  const chunks = await step(
    adapter,
    [{ role: "user", content: "Weather in Paris?" }],
    { tools: [weather, clock], toolChoice: "required" }
  )
  assert.deepEqual(
    typesOf(chunks).filter((type) => type.startsWith("TOOL_CALL")),
    ["TOOL_CALL_START", "TOOL_CALL_ARGS", "TOOL_CALL_END"]
  )
  assert.equal(
    chunks.find((c) => c.type === "TOOL_CALL_ARGS")?.delta,
    '{"city":"Paris"}'
  )
})

test("asked whether to call, a model that calls a tool: the reply is a call to any of the tools, held to their schemas, with no words before it", async () => {
  control.decisions = ["call a tool"]
  control.answers = [['{"name": "clock", "arguments": {}}']]
  const chunks = await run({ tools: [weather, clock] })
  assert.deepEqual(typesOf(chunks), [
    "RUN_STARTED",
    "TOOL_CALL_START",
    "TOOL_CALL_ARGS",
    "TOOL_CALL_END",
    "RUN_FINISHED"
  ])
  assert.equal(
    chunks.find((c) => c.type === "TOOL_CALL_END")?.toolCallName,
    "clock"
  )
  const [ask, reply] = control.prompts
  assert.equal(ask.options.responseConstraint, callDecision)
  assert.deepEqual(reply.options.responseConstraint, {
    anyOf: [callTo(weather), callTo(clock)]
  })
  assert.equal(reply.options.omitResponseConstraintInput, true)
})

test("an ask whether to call that fails or answers neither leaves the reply as it would be without it", async () => {
  control.decisions = ["maybe"]
  const chunks = await run({ tools: [weather] })
  assert.equal(textIn(chunks), "Hello there")
  assert.equal("responseConstraint" in undecided()[0].options, false)
  control.prompts = []
  control.decisions = [new DOMException("no", "UnknownError")]
  const failed = await run({ tools: [weather], threadId: "failed" })
  assert.equal(textIn(failed), "Hello there")
})

test("a call the step must make that the cap stops is no call", async () => {
  control.answers = [['{"name": ', '"get_weather", ', '"arguments": {}}']]
  const chunks = await run({
    tools: [weather],
    toolChoice: "required",
    modelOptions: { maxOutputTokens: 2 }
  })
  assert.ok(!chunks.some((c) => c.type.startsWith("TOOL_CALL")))
  assert.ok(!chunks.some((c) => c.type === "TEXT_MESSAGE_CONTENT"))
  assert.equal(chunks.at(-1)?.finishReason, "length")
})

test("with reasoning high, a call the step must make comes after its notes", async () => {
  control.drafts = [["Needs ", "the ", "weather."]]
  control.answers = [
    ['{"name": "get_weather", "arguments": {"city": "Paris"}}']
  ]
  const chunks = await run({
    reasoning: { level: "high", summary: true },
    tools: [weather],
    toolChoice: "required"
  })
  assert.equal(
    chunks
      .filter((c) => c.type === "REASONING_MESSAGE_CONTENT")
      .map((c) => c.delta)
      .join(""),
    "Needs the weather."
  )
  const types = typesOf(chunks)
  assert.ok(types.indexOf("REASONING_END") < types.indexOf("TOOL_CALL_START"))
  assert.equal("responseConstraint" in control.prompts[0].options, false)
  assert.deepEqual(
    control.prompts[1].options.responseConstraint,
    callTo(weather)
  )
})

test("with reasoning high, a call the draft writes doesn't end a step that must call: the notes end before it, and only the reply's call, held to the schema, is the step's", async () => {
  const cityWeather = {
    ...weather,
    inputSchema: { ...weather.inputSchema, required: ["city"] }
  }
  // The draft's call leaves out the required city.
  const early = '```tool_call\n{"name": "get_weather", "arguments": {}}\n```'
  for (const toolChoice of [
    "required",
    { type: "tool", name: "get_weather" }
  ] as const) {
    Object.assign(control, {
      prompts: [],
      creates: [],
      drafts: [["Needs the weather. ", early]],
      answers: [['{"name": "get_weather", "arguments": {"city": "Paris"}}']]
    })
    const chunks = await run({
      ...high,
      threadId: `must-call-${typeof toolChoice}`,
      tools: [cityWeather, clock],
      toolChoice
    })
    assert.equal(reasoningIn(chunks), "Needs the weather.")
    const calls = chunks.filter((c) => c.type === "TOOL_CALL_END")
    assert.equal(calls.length, 1, "one call: the reply's")
    assert.equal(calls[0].toolCallName, "get_weather")
    assert.deepEqual(calls[0].input, { city: "Paris" })
    assert.equal(control.prompts.length, 2, "the draft, then the reply")
    assert.deepEqual(
      control.prompts[1].options.responseConstraint,
      typeof toolChoice === "object"
        ? callTo(cityWeather)
        : { anyOf: [callTo(cityWeather), callTo(clock)] }
    )
    assert.equal(
      control.creates.length,
      1,
      "no arguments pass for a forced call"
    )
  }

  // Without a choice that must call, the draft's call is still the step's: no reply is asked for.
  Object.assign(control, {
    prompts: [],
    creates: [],
    drafts: [["Needs the weather. ", early]],
    answer: '{"city":"Paris"}'
  })
  const auto = await run({ ...high, threadId: "auto", tools: [cityWeather] })
  assert.equal(
    auto.filter((c) => c.type === "TOOL_CALL_END").length,
    1,
    "the draft's call"
  )
  assert.ok(
    !control.prompts.some(
      (p) => p.kind === "stream" && !heldToSchema(p) && p !== control.prompts[0]
    ),
    "no reply"
  )
})

test("with the browser's own tool use, toolChoice required isn't held to a schema: the browser's tool use decides", async () => {
  await withToolUse(async () => {
    await run({ tools: [weather], toolChoice: "required" })
    assert.equal("responseConstraint" in control.prompts[0].options, false)
  })
})

/** Every chunk of these steps, run at the same time. */
const together = (...steps: Array<AsyncIterable<unknown>>) =>
  Promise.all(
    steps.map(async (s) => {
      const chunks: Array<Chunk> = []
      for await (const chunk of s) chunks.push(chunk as Chunk)
      return chunks
    })
  )

test("overlapping steps on a warm thread get sessions of their own", async () => {
  const adapter = promptApiText("text")
  const first = [{ role: "user", content: "Weather in Paris?" }]
  await step(adapter, first)
  const next = [
    ...first,
    { role: "assistant", content: "Hello there" },
    { role: "user", content: "And tomorrow?" }
  ]
  await together(
    adapter.chatStream(chatOptions({ messages: next })),
    adapter.chatStream(chatOptions({ messages: next }))
  )
  assert.notEqual(
    control.prompts[1].session,
    control.prompts[2].session,
    "never the same session at once"
  )
  // One step has the thread's session, and asks a clone of it; the other's session is its own, asked itself.
  assert.equal(control.creates.length, 2)
  assert.equal(control.clones.length, 2)
  assert.equal(control.parents.get(control.clones[1]), control.clones[0])
  assert.deepEqual(
    new Set(control.prompts.slice(1).map((p) => p.session)),
    new Set([control.clones[1], control.sessions[1]])
  )
  await adapter.destroy()
  assert.equal(control.ended.length, 4)
  assert.deepEqual(
    new Set(control.ended),
    new Set([...control.sessions, ...control.clones]),
    "every session and clone closed, once"
  )
})

test("overlapping steps on a cold thread: destroy() closes every session", async () => {
  const adapter = promptApiText("text")
  await together(
    adapter.chatStream(chatOptions()),
    adapter.chatStream(chatOptions())
  )
  // The thread's step asked a clone, which is the thread's session now; the other step asked its own session.
  assert.equal(control.creates.length, 2)
  assert.equal(control.clones.length, 1)
  assert.deepEqual(
    new Set(control.ended),
    new Set(control.sessions),
    "the session the clone took over from, and the step's own"
  )
  await adapter.destroy()
  assert.equal(control.ended.length, 3)
  assert.equal(control.ended.at(-1), control.clones[0])
})

test("promptCache retention none closes the session after the step; a key names the session to keep", async () => {
  await run({ promptCache: { retention: "none" } })
  // A session no thread keeps is asked itself: no clone.
  assert.equal(control.clones.length, 0)
  assert.equal(control.prompts[0].session, control.sessions[0])
  assert.deepEqual(control.ended, [control.sessions[0]])

  const adapter = promptApiText("text")
  const first = [{ role: "user", content: "Weather in Paris?" }]
  const promptCache = { retention: "short", key: "shared" }
  await step(adapter, first, { threadId: "a", promptCache })
  await step(
    adapter,
    [
      ...first,
      { role: "assistant", content: "Hello there" },
      { role: "user", content: "And tomorrow?" }
    ],
    { threadId: "b", promptCache }
  )
  assert.equal(
    control.creates.length,
    2,
    "thread b goes on from the keyed session"
  )
})

test("a fence without a call is text, and the reply goes on", async () => {
  control.pieces = ["Hm. ", "```tool_call\nnope\n```", " Sunny."]
  const chunks = await run({ tools: [weather] })
  assert.equal(textIn(chunks), "Hm. ```tool_call\nnope\n``` Sunny.")
  assert.equal(chunks.at(-1)?.finishReason, "stop")
})

test("the model is optional: promptApiText() and promptApiText(config) are the browser's built-in model", () => {
  assert.equal(promptApiText().model, "text")
  assert.equal(promptApiText({ languages: ["en"] }).model, "text")
  assert.equal(promptApiText("text", {}).model, "text")
})

/** The fake session's count of an input: `measureContextUsage`. */
const measured = (input: unknown) => JSON.stringify(input).length
const usageOf = (chunk: Chunk | undefined) =>
  (
    chunk as
      | {
          usage?: {
            promptTokens: number
            completionTokens: number
            totalTokens: number
            promptTokensDetails?: { cachedTokens?: number }
          }
        }
      | undefined
  )?.usage

test("a reply reports its tokens: what the session held, and the prompt and the reply as the session measures them", async () => {
  const adapter = promptApiText("text")
  const step = async (messages: Array<Record<string, unknown>>) => {
    const chunks: Array<Chunk> = []
    for await (const chunk of adapter.chatStream(chatOptions({ messages })))
      chunks.push(chunk as Chunk)
    return usageOf(chunks.at(-1))
  }
  const first = [{ role: "user", content: "Weather in Paris?" }]
  const prompt = 120 + measured(first)
  // Less an empty message's count: the turn markers a session counts around any message.
  const reply = measured("Hello there") - measured("")
  // A new session read what it holds in this step: nothing cached, so no cached count (as TanStack reports it).
  assert.deepEqual(await step(first), {
    promptTokens: prompt,
    completionTokens: reply,
    totalTokens: prompt + reply
  })
  // The reply's clone, the thread's session now, measures them: the session it was cloned from has ended.
  assert.equal(control.measures.length, 3)
  assert.ok(control.measures.every((m) => m.session === control.clones[0]))

  // The thread's kept session (that clone) doesn't read what it holds again: only the new message.
  Object.assign(control.clones[0], { contextUsage: 300 })
  const next = [
    ...first,
    { role: "assistant", content: "Hello there" },
    { role: "user", content: "And tomorrow?" }
  ]
  const usage = await step(next)
  assert.equal(control.creates.length, 1, "the same session")
  assert.equal(
    usage?.promptTokens,
    300 + measured([{ role: "user", content: "And tomorrow?" }])
  )
  assert.deepEqual(usage?.promptTokensDetails, { cachedTokens: 300 })
})

test("a step stopped at a tool call counts everything the model wrote, the call included", async () => {
  control.pieces = [
    "Checking. ",
    '```tool_call\n{"name":"get_weather","arguments":{"city":"Paris"}}\n```'
  ]
  const chunks = await run({ tools: [weather] })
  assert.equal(chunks.at(-1)?.finishReason, "tool_calls")
  assert.equal(
    usageOf(chunks.at(-1))?.completionTokens,
    measured(control.pieces.join("")) - measured("")
  )
})

test("structured output reports its tokens too", async () => {
  const result = await promptApiText("text").structuredOutput(structured())
  assert.equal(
    result.usage?.completionTokens,
    measured('{"city":"Tokyo"}') - measured("")
  )
  assert.equal(
    result.usage?.promptTokens,
    120 + measured([{ role: "user", content: "Weather in Paris?" }])
  )
})

test("a browser that can't measure reports no usage, and the reply still ends", async () => {
  const measure = FakeSession.prototype.measureContextUsage
  FakeSession.prototype.measureContextUsage = async () => {
    throw new Error("measureContextUsage isn't supported")
  }
  try {
    const chunks = await run()
    assert.equal(chunks.at(-1)?.type, "RUN_FINISHED")
    assert.equal(usageOf(chunks.at(-1)), undefined)
    assert.equal(textIn(chunks), "Hello there")
  } finally {
    FakeSession.prototype.measureContextUsage = measure
  }
})

test("omitResponseConstraintInput: off by default, so the prompt gets the schema and the signal only", async () => {
  await promptApiText("text").structuredOutput(structured())
  const { options } = control.prompts[0]
  assert.equal(options.responseConstraint, schema)
  assert.equal("omitResponseConstraintInput" in options, false)
})

test("omitResponseConstraintInput: a request's option, or the adapter's, goes to the prompt next to the schema; a request's false wins", async () => {
  await promptApiText("text").structuredOutput(
    structured({
      threadId: "a",
      modelOptions: { omitResponseConstraintInput: true }
    })
  )
  assert.equal(
    control.prompts.at(-1)?.options.omitResponseConstraintInput,
    true
  )
  const omitting = promptApiText("text", { omitResponseConstraintInput: true })
  await omitting.structuredOutput(structured({ threadId: "b" }))
  assert.equal(
    control.prompts.at(-1)?.options.omitResponseConstraintInput,
    true
  )
  await omitting.structuredOutput(
    structured({
      threadId: "c",
      modelOptions: { omitResponseConstraintInput: false }
    })
  )
  assert.equal(
    "omitResponseConstraintInput" in (control.prompts.at(-1)?.options ?? {}),
    false
  )
})

test("omitResponseConstraintInput is never sent without a schema", async () => {
  const adapter = promptApiText("text", { omitResponseConstraintInput: true })
  for await (const _ of adapter.chatStream(
    chatOptions({ modelOptions: { omitResponseConstraintInput: true } })
  ))
    void _
  const stream = control.prompts.find((p) => p.kind === "stream")
  assert.ok(stream)
  assert.equal("omitResponseConstraintInput" in stream.options, false)
  assert.equal("responseConstraint" in stream.options, false)
})

test("omitResponseConstraintInput: streaming structured output sends it like the promise does", async () => {
  const chunks: Array<Chunk> = []
  for await (const chunk of chat({
    adapter: promptApiText("text"),
    threadId: "streamed",
    messages: [{ role: "user", content: "Largest city?" }],
    outputSchema: schema,
    stream: true,
    modelOptions: { omitResponseConstraintInput: true }
  } as never) as unknown as AsyncIterable<Chunk>)
    chunks.push(chunk)
  const constrained = control.prompts.find((p) => p.options.responseConstraint)
  assert.equal(constrained?.options.omitResponseConstraintInput, true)
  assert.ok(chunks.some((c) => c.type === "CUSTOM"))
})

test("omitResponseConstraintInput is a prompt's, not the session's: it doesn't carry over to the thread's next prompt", async () => {
  const adapter = promptApiText("text")
  await adapter.structuredOutput(
    structured({
      threadId: "kept",
      modelOptions: { omitResponseConstraintInput: true }
    })
  )
  await adapter.structuredOutput(
    structured({
      threadId: "kept",
      messages: [
        { role: "user", content: "Weather in Paris?" },
        { role: "assistant", content: '{"city":"Tokyo"}' },
        { role: "user", content: "And tomorrow?" }
      ]
    })
  )
  assert.equal(control.prompts.length, 2)
  assert.equal(control.creates.length, 1)
  assert.equal(
    control.parents.get(control.prompts[1].session),
    control.prompts[0].session,
    "the thread keeps the first answer's clone as its session: the second answer's is a clone of it"
  )
  assert.deepEqual(
    control.prompts[1].input,
    [{ role: "user", content: "And tomorrow?" }],
    "which holds the first answer"
  )
  assert.equal(control.prompts[0].options.omitResponseConstraintInput, true)
  assert.equal(
    "omitResponseConstraintInput" in control.prompts[1].options,
    false
  )
})

test("usage measures the input with the prompt's options: a schema Chrome writes into the input counts", async () => {
  await promptApiText("text").structuredOutput(
    structured({ modelOptions: { omitResponseConstraintInput: true } })
  )
  const measured = control.measures.find((m) => m.options?.responseConstraint)
  assert.ok(measured, "the input is measured with the schema")
  assert.equal(measured.options?.omitResponseConstraintInput, true)
})

test("a structured answer that runs away in whitespace is stopped, and asked again once", async () => {
  const runaway = [
    '{"cards":[{"name":"a"}',
    ...Array.from({ length: 20 }, () => "    \n"),
    "never read"
  ]
  control.answers = [runaway, ['{"city":', ' "Tokyo"}']]
  const result = await promptApiText("text").structuredOutput(structured())
  assert.deepEqual(result.data, { city: "Tokyo" })
  assert.equal(control.prompts.length, 2, "asked again once")
  assert.equal(
    (control.prompts[0].options.signal as AbortSignal).aborted,
    true,
    "the runaway was stopped"
  )
  // Twice: a clear error, with code "runaway".
  control.answers = [runaway, runaway]
  await assert.rejects(
    promptApiText("text").structuredOutput(structured({ threadId: "again" })),
    (e: Error & { code?: string }) =>
      e.code === "runaway" && /whitespace without end/.test(e.message)
  )
})

test("a runaway structured answer is asked again of another clone: the runaway's clone ends first", async () => {
  const runaway = [
    '{"cards":[{"name":"a"}',
    ...Array.from({ length: 20 }, () => "    \n"),
    "never read"
  ]
  control.answers = [runaway, ['{"city":', ' "Tokyo"}']]
  // What had ended when the second answer began.
  let endedBefore: Array<EventTarget> | undefined
  control.beforePiece = (index) => {
    if (control.prompts.length === 2 && index === 0)
      endedBefore = [...control.ended]
  }
  const adapter = promptApiText("text")
  const result = await adapter.structuredOutput(structured())
  assert.deepEqual(result.data, { city: "Tokyo" })
  const [made] = control.sessions
  const [first, second] = control.clones
  assert.equal(control.prompts.length, 2)
  assert.equal(control.clones.length, 2, "a clone for each ask")
  assert.equal(control.prompts[0].session, first)
  assert.equal(control.prompts[1].session, second)
  assert.equal(control.parents.get(first), made)
  assert.equal(
    control.parents.get(second),
    made,
    "a clone of the thread's session again, not of the runaway's"
  )
  assert.deepEqual(control.prompts[1].input, control.prompts[0].input)
  assert.deepEqual(
    endedBefore,
    [first],
    "the runaway's clone, which holds its stopped turn, ended before the second ask"
  )
  // The second answer finished: its clone is the thread's session, and the next step goes on from it.
  assert.deepEqual(control.ended, [first, made])
  control.beforePiece = noop
  await adapter.structuredOutput(
    structured({
      messages: [
        { role: "user", content: "Weather in Paris?" },
        { role: "assistant", content: '{"city": "Tokyo"}' },
        { role: "user", content: "And tomorrow?" }
      ]
    })
  )
  assert.equal(control.creates.length, 1)
  assert.equal(control.parents.get(control.clones[2]), second)
  assert.deepEqual(control.prompts[2].input, [
    { role: "user", content: "And tomorrow?" }
  ])

  // Twice: neither clone goes on, and the failed step frees the thread's session too.
  Object.assign(control, {
    sessions: [],
    clones: [],
    ended: [],
    answers: [runaway, runaway]
  })
  await assert.rejects(
    adapter.structuredOutput(structured({ threadId: "again" })),
    (e: Error & { code?: string }) => e.code === "runaway"
  )
  assert.equal(control.clones.length, 2)
  assert.deepEqual(control.ended, [...control.clones, control.sessions[0]])
})

test("promptCache retention none: the step's own session answers under the schema, with no clone; a runaway is asked again of a new session", async () => {
  const promptCache = { retention: "none" }
  const result = await promptApiText("text").structuredOutput(
    structured({ promptCache })
  )
  assert.deepEqual(result.data, { city: "Tokyo" })
  assert.equal(control.clones.length, 0)
  assert.equal(control.prompts[0].session, control.sessions[0])
  assert.deepEqual(
    control.ended,
    [control.sessions[0]],
    "closed after the step"
  )

  const runaway = [
    '{"cards":[{"name":"a"}',
    ...Array.from({ length: 20 }, () => "    \n"),
    "never read"
  ]
  Object.assign(control, {
    creates: [],
    prompts: [],
    sessions: [],
    ended: [],
    answers: [runaway, ['{"city":', ' "Tokyo"}']]
  })
  const again = await promptApiText("text").structuredOutput(
    structured({ promptCache })
  )
  assert.deepEqual(again.data, { city: "Tokyo" })
  const [made, fresh] = control.sessions
  assert.equal(control.clones.length, 0)
  assert.equal(control.creates.length, 2, "a new session for the second ask")
  assert.equal(control.prompts[0].session, made)
  assert.equal(
    control.prompts[1].session,
    fresh,
    "not the session holding the runaway's stopped turn"
  )
  assert.deepEqual(control.prompts[1].input, control.prompts[0].input)
  assert.deepEqual(control.ended, [fresh, made], "each ends once")
})

test("whitespace inside a string, and JSON's ordinary spacing, aren't a runaway", async () => {
  control.answers = [['{"city": "', " ".repeat(200), '",', "\n  ", '"x": 1}']]
  const result = await promptApiText("text").structuredOutput({
    chatOptions: chatOptions(),
    outputSchema: { type: "object" }
  } as never)
  assert.deepEqual(result.data, { city: " ".repeat(200), x: 1 })
  assert.equal(control.prompts.length, 1)
})

test("maxOutputTokens stops a reply at that many streamed pieces (a token each), finishing with length", async () => {
  control.pieces = Array.from({ length: 40 }, () => "word ")
  const events: Array<Chunk> = []
  for await (const event of promptApiText("text").chatStream(
    chatOptions({ modelOptions: { maxOutputTokens: 30 } })
  ))
    events.push(event as Chunk)
  const finished = events.find((e) => e.type === "RUN_FINISHED") as Chunk & {
    finishReason?: string
  }
  assert.equal(finished.finishReason, "length")
  assert.ok(control.written < 40, `${control.written} pieces read`)
  assert.equal(
    events.filter((e) => e.type === "TEXT_MESSAGE_CONTENT").length,
    30,
    "stopped at the 30th piece"
  )
  // The cap never measures mid-reply (Chrome would wait for the reply to end): only the usage's own measures.
  control.measures = []
  control.written = 0
  control.pieces = Array.from({ length: 40 }, () => "word ")
  for await (const _ of promptApiText("text", {
    maxOutputTokens: 30
  }).chatStream(chatOptions({ threadId: "short" })))
    void _
  assert.equal(
    control.measures.length,
    3,
    "the usage's three measures, after the reply"
  )
})

test("maxOutputTokens cuts a structured answer off with code length; the adapter's applies to every call", async () => {
  control.answers = [
    [
      '{"cities":[',
      ...Array.from({ length: 30 }, (_, i) => `"city${i}",`),
      '"last"]}'
    ]
  ]
  await assert.rejects(
    promptApiText("text", { maxOutputTokens: 20 }).structuredOutput({
      chatOptions: chatOptions(),
      outputSchema: { type: "object" }
    } as never),
    (e: Error & { code?: string }) =>
      e.code === "length" && /maxOutputTokens \(20\)/.test(e.message)
  )
})

test("the browser's own call stays the thread's history only as it was made: an edited call starts the session over", async () => {
  await withToolUse(async () => {
    const adapter = promptApiText("text")
    const first = [{ role: "user", content: "Weather in Paris?" }]
    control.pieces = [
      {
        type: "tool-call",
        value: new FakeToolCall({
          callId: "b1",
          name: "get_weather",
          arguments: { city: "Paris" }
        })
      }
    ]
    await step(adapter, first, { tools: [weather] })
    control.pieces = ["Sunny."]
    const call = (city: string) => ({
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: "b1",
          type: "function",
          function: { name: "get_weather", arguments: JSON.stringify({ city }) }
        }
      ]
    })
    // The call as made: the kept session goes on, with only the result.
    await step(
      adapter,
      [
        ...first,
        call("Paris"),
        { role: "tool", toolCallId: "b1", content: "18C" }
      ],
      { tools: [weather] }
    )
    assert.equal(control.creates.length, 1, "the same session")
    assert.equal(
      control.parents.get(control.prompts[1].session),
      control.prompts[0].session,
      "a clone of the clone that made the call, the thread's session since"
    )
    assert.equal(
      (control.prompts[1].input as Array<unknown>).length,
      1,
      "only the result"
    )
    // The call edited (Rome): what the session holds isn't the conversation, so it starts over.
    await step(
      adapter,
      [
        ...first,
        call("Rome"),
        { role: "tool", toolCallId: "b1", content: "21C" }
      ],
      { tools: [weather] }
    )
    assert.equal(control.creates.length, 2, "a new session")
    assert.equal(
      (control.prompts[2].input as Array<unknown>).length,
      3,
      "the whole conversation"
    )
  })
})

/** A step's working notes, in the pieces the draft's clone streams. */
const NOTES = ["Needs ", "the ", "weather."]
const high = { reasoning: { level: "high", summary: true } }
const reasoningIn = (chunks: Array<Chunk>) =>
  chunks
    .filter((c) => c.type === "REASONING_MESSAGE_CONTENT")
    .map((c) => c.delta)
    .join("")
/** The draft's instruction for the conversation, and the notes as the reply's prompt gets them. */
const instruction = (messages: Array<unknown>) =>
  draftInstruction(messages as never)
const notesMessage = (notes: string) => withWorkingNotes([], notes)[0]
const asked = { role: "user", content: "Weather in Paris?" }
/** At a user message: the draft's prompt (the message under the instruction), and the reply's after notes. */
const notesPrompt = (
  message: { role: string; content: string },
  reference = ""
) => draftPrompt(message as never, reference)
const keptReply = (
  message: { role: string; content: string },
  notes: string,
  reference = ""
) => keptNotesReply(notesPrompt(message, reference), notes, message as never)
/** An answer to the ask of what a message refers to. */
const refersTo = (reference: string) =>
  JSON.stringify({ what_in_the_conversation_the_message_refers_to: reference })

test("a message that follows a conversation is first asked what it refers to: of a clone, with the message as it is, held to the schema; the answer goes under the message in the notes' prompt, and so in the reply's, as the conversation spells it", async () => {
  const adapter = promptApiText("text")
  control.drafts = [NOTES, ["Paris, tomorrow."]]
  const first = await step(adapter, [asked], high)
  assert.equal(reasoningIn(first), "Needs the weather.")
  assert.equal(
    control.prompts.length,
    2,
    "a first message refers to nothing: not asked"
  )
  assert.deepEqual(control.prompts[0].input, [notesPrompt(asked)])

  control.answers = [[refersTo("paris")]]
  const tomorrow = { role: "user", content: "And tomorrow?" }
  const chunks = await step(
    adapter,
    [asked, { role: "assistant", content: "Hello there" }, tomorrow],
    high
  )
  const [ask, draft, reply] = control.prompts.slice(2)
  assert.deepEqual(ask.input, [tomorrow])
  assert.deepEqual(ask.options.responseConstraint, REFERENCE_CONSTRAINT)
  assert.equal(ask.options.omitResponseConstraintInput, true)
  assert.equal(
    ask.session,
    control.clones[2],
    "a clone, which ends with the ask"
  )
  assert.ok(control.ended.includes(control.clones[2]))
  assert.equal(
    (draft.input as Array<{ content: string }>)[0].content,
    `${notesPrompt(tomorrow).content}\n\nIt refers to:\nParis`
  )
  assert.deepEqual(
    reply.input,
    keptReply(tomorrow, "Paris, tomorrow.", "Paris")
  )
  // The answer isn't reasoning, and isn't text.
  assert.equal(reasoningIn(chunks), "Paris, tomorrow.")
  assert.equal(textIn(chunks), "Hello there")
})

test("an answer that isn't one (no JSON, another key, nothing, text the conversation doesn't hold, a runaway of whitespace) leaves the notes' prompt as it is", async () => {
  const tomorrow = { role: "user", content: "And tomorrow?" }
  for (const answer of [
    ["the weather"],
    ['{"city":"Paris"}'],
    [refersTo("  ")],
    // A tool's name, a topic: not in the conversation before the message.
    [refersTo("get_weather")],
    [refersTo("the weather in Paris")],
    [
      '{"what_in_the_conversation_the_message_refers_to": "Paris',
      ...Array(600).fill("\n")
    ]
  ]) {
    control.prompts = []
    control.drafts = [["Tomorrow now."]]
    control.answers = [answer]
    await run({
      ...high,
      threadId: JSON.stringify(answer).slice(0, 40),
      messages: [asked, { role: "assistant", content: "Hello there" }, tomorrow]
    })
    assert.deepEqual(control.prompts[1].input, [notesPrompt(tomorrow)])
    assert.deepEqual(
      control.prompts[2].input,
      keptReply(tomorrow, "Tomorrow now.")
    )
  }
})

test("the answer may be text of the conversation's tool calls and results too", async () => {
  const conversation = [
    asked,
    {
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: "c1",
          type: "function",
          function: { name: "get_weather", arguments: '{"city":"Lyon"}' }
        }
      ]
    },
    { role: "tool", toolCallId: "c1", content: '{"forecast":"drizzle"}' },
    { role: "assistant", content: "Sunny." }
  ]
  const tomorrow = { role: "user", content: "And tomorrow?" }
  for (const reference of ["Lyon", "drizzle"]) {
    control.prompts = []
    control.answers = [[refersTo(reference)]]
    control.drafts = [["Tomorrow now."]]
    await run({
      ...high,
      tools: [weather],
      threadId: reference,
      messages: [...conversation, tomorrow]
    })
    assert.deepEqual(
      (control.prompts[1].input as Array<unknown>).at(-1),
      notesPrompt(tomorrow, reference)
    )
  }
})

test("only a whole mention is a reference, handed on as the conversation spells it: not one inside another word", async () => {
  const conversation = [
    { role: "user", content: "what should I play?" },
    { role: "assistant", content: "Thoughtseize is a good option." }
  ]
  const again = { role: "user", content: "can you add one?" }
  for (const [answer, reference] of [
    ["Opt", ""],
    ["seize", ""],
    ["thoughtseize", "Thoughtseize"],
    ["a good option", "a good option"]
  ]) {
    control.prompts = []
    control.answers = [[refersTo(answer)]]
    control.drafts = [["Add it."]]
    await run({
      ...high,
      threadId: answer,
      messages: [...conversation, again]
    })
    assert.deepEqual(
      control.prompts[1].input,
      [notesPrompt(again, reference)],
      answer
    )
  }
})

const followUp = [
  asked,
  { role: "assistant", content: "Hello there" },
  { role: "user", content: "And tomorrow?" }
]
const callFence =
  '```tool_call\n{"name": "get_weather", "arguments": {"city": "Paris"}}\n```'

/** A follow-up whose ask writes `answer` under a cap of 1, with a draft that would call a tool: the step's chunks. */
async function cappedAsk(answer: Array<string>) {
  control.answers = [answer]
  control.drafts = [[callFence]]
  const chunks = await run({
    ...high,
    tools: [weather],
    messages: followUp,
    modelOptions: { maxOutputTokens: 1 }
  })
  assert.equal(control.prompts.length, 1, "the ask alone")
  assert.ok(!chunks.some((c) => c.type.startsWith("TOOL_CALL")))
  assert.equal(chunks.at(-1)?.type, "RUN_FINISHED")
  assert.equal(chunks.at(-1)?.finishReason, "length")
  return chunks
}

test("an ask that reaches maxOutputTokens ends the step at length: no notes are drafted, no call is made, and the unsent draft's prompt isn't in the usage", async () => {
  const chunks = await cappedAsk([refersTo("Paris")])
  assert.ok(usageOf(chunks.at(-1)), "a usage")
  assert.ok(
    !control.measures.some((m) =>
      JSON.stringify(m.input).includes("Instructions:")
    ),
    "no draft prompt measured"
  )
})

test("an ask's piece counts toward maxOutputTokens where it starts a runaway of whitespace", async () => {
  await cappedAsk(["{" + "\n".repeat(RUNAWAY_WHITESPACE + 1)])
})

test("an ask's pieces count toward maxOutputTokens where it fails after them: what's left is all the notes and the reply get", async () => {
  // A cap of 2: the ask's one piece before it fails leaves one for the notes, and none for the reply.
  control.answers = [
    ['{"what_in_the_conversation', '_the_message_refers_to": ""}']
  ]
  control.beforePiece = (index) => {
    if (control.prompts.length === 1 && index === 1) throw new Error("lost")
  }
  control.drafts = [["Tomorrow ", "now."]]
  const failed = await run({
    ...high,
    messages: followUp,
    modelOptions: { maxOutputTokens: 2 }
  })
  // The ask and the draft, which stopped at its first piece; no reply was asked for.
  assert.equal(control.prompts.length, 2)
  assert.equal(reasoningIn(failed), "Tomorrow")
  assert.equal(textIn(failed), "")
  assert.equal(failed.at(-1)?.finishReason, "length")
})

test("a reference is handed on in the answer's own case where the conversation has it; where only other cases are, it goes only if they're one spelling", async () => {
  const conversation = [
    { role: "user", content: "which file?" },
    {
      role: "assistant",
      content: "Archived config.json. The active file is CONFIG.json."
    }
  ]
  const again = { role: "user", content: "open it" }
  for (const [answer, reference] of [
    ["CONFIG.json", "CONFIG.json"],
    ["config.json", "config.json"],
    ["Config.json", ""],
    ["archived", "Archived"]
  ]) {
    control.prompts = []
    control.answers = [[refersTo(answer)]]
    control.drafts = [["Open it."]]
    await run({
      ...high,
      threadId: answer,
      messages: [...conversation, again]
    })
    assert.deepEqual(
      control.prompts[1].input,
      [notesPrompt(again, reference)],
      answer
    )
  }
})

test("an ask of what a message refers to that fails leaves the step without a reference; the caller's abort still ends it", async () => {
  const tomorrow = { role: "user", content: "And tomorrow?" }
  const messages = [
    asked,
    { role: "assistant", content: "Hello there" },
    tomorrow
  ]
  control.answerFailures = [
    new DOMException("No responseConstraint here.", "NotSupportedError")
  ]
  control.drafts = [["Tomorrow now."]]
  const chunks = await run({ ...high, messages })
  assert.ok(!chunks.some((c) => c.type === "RUN_ERROR"))
  assert.deepEqual(control.prompts[1].input, [notesPrompt(tomorrow)])
  assert.deepEqual(
    control.prompts[2].input,
    keptReply(tomorrow, "Tomorrow now.")
  )
  assert.equal(textIn(chunks), "Hello there")
  assert.equal(chunks.at(-1)?.finishReason, "stop")
  assert.ok(control.ended.includes(control.clones[0]), "the ask's clone ends")

  control.prompts = []
  const controller = new AbortController()
  // Aborted as the ask begins to answer.
  control.answers = [[refersTo("Paris")]]
  control.beforePiece = () => controller.abort(new Error("stop"))
  const stopped = await run({
    ...high,
    threadId: "stopped",
    messages,
    abortController: controller
  })
  assert.equal(control.prompts.length, 1, "nothing after the ask")
  assert.equal(
    (stopped.at(-1)?.error as { code?: string } | undefined)?.code,
    "aborted"
  )
})

test("what the ask of what a message refers to wrote counts toward maxOutputTokens and the step's completion tokens", async () => {
  const tomorrow = { role: "user", content: "And tomorrow?" }
  const answer = refersTo("Paris")
  control.answers = [[answer]]
  control.drafts = [["Tomorrow now."]]
  control.pieces = ["Rain ", "tomorrow ", "in ", "Paris."]
  const chunks = await run({
    ...high,
    messages: [asked, { role: "assistant", content: "Hello there" }, tomorrow],
    // The ask's piece, the notes' and two of the reply's.
    modelOptions: { maxOutputTokens: 4 }
  })
  assert.equal(textIn(chunks), "Rain tomorrow")
  assert.equal(chunks.at(-1)?.finishReason, "length")
  const usage = usageOf(chunks.at(-1))
  assert.equal(
    usage?.completionTokens,
    measured(answer + "Rain tomorrow ") -
      measured("") +
      measured("Tomorrow now.") -
      measured("")
  )
})

test("at a user message the instruction is above the message, in one prompt, and the reply's prompt keeps the notes as the model's turn, then the message again", () => {
  const above =
    "Instructions:\nWrite notes for yourself, not to the user, before replying to the user's message below: what they're asking, naming from the conversation anything it refers to without naming, what your instructions say to do about it, and what you will do: does that take a tool or just a reply? Don't call tools or write the reply yet.\n\nMessage:\n"
  assert.deepEqual(notesPrompt(asked), {
    role: "user",
    content: `${above}Weather in Paris?`
  })
  const image = { type: "image", value: new Blob() }
  assert.deepEqual(
    draftPrompt({
      role: "user",
      content: [{ type: "text", value: "What's this?" }, image]
    } as never),
    {
      role: "user",
      content: [
        { type: "text", value: above },
        { type: "text", value: "What's this?" },
        image
      ]
    },
    "images and audio stay, after the labels"
  )
  assert.deepEqual(keptReply(asked, "Check it."), [
    notesPrompt(asked),
    { role: "assistant", content: "Check it." },
    asked
  ])
})

test("after a tool's results the draft's instruction comes after them; the notes go back as a message that asks for the reply", () => {
  assert.deepEqual(instruction([asked]), {
    role: "user",
    content: `Instructions:\nWrite notes for yourself, not to the user, before replying to the user's message below: what they're asking, naming from the conversation anything it refers to without naming, what your instructions say to do about it, and what you will do: does that take a tool or just a reply? Don't call tools or write the reply yet.`
  })
  assert.deepEqual(
    instruction([
      asked,
      { role: "assistant", content: "" },
      { role: "tool", toolCallId: "c1", content: "20C" }
    ]),
    {
      role: "user",
      content:
        "Instructions:\nNow write notes for yourself, not to the user, before replying to the user's latest message: what the tool results above tell you, and whether the message asks for anything not yet done. Don't call tools or write the reply yet."
    }
  )
  assert.deepEqual(
    instruction([]),
    instruction([asked]),
    "the same for any conversation that doesn't end in a tool's result"
  )
  assert.deepEqual(notesMessage("Check it."), {
    role: "user",
    content: "Notes:\nCheck it.\nNow reply."
  })
  assert.deepEqual(
    withWorkingNotes([{ role: "user", content: "Hi" }], ""),
    [
      { role: "user", content: "Hi" },
      { role: "user", content: "Now reply." }
    ],
    "without notes, just the ask"
  )
})

test("reasoning high: the thread's session reads what came before the message, and a clone each drafts working notes and replies with them", async () => {
  control.drafts = [NOTES]
  const adapter = promptApiText("text")
  const chunks = await step(adapter, [asked], high)
  assert.deepEqual(typesOf(chunks), [
    "RUN_STARTED",
    "REASONING_START",
    "REASONING_MESSAGE_START",
    "REASONING_MESSAGE_CONTENT",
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
  assert.deepEqual(
    chunks
      .filter((c) => c.type === "REASONING_MESSAGE_CONTENT")
      .map((c) => c.delta),
    ["Needs", " the", " weather."],
    "as they're written, a space going out with the word after it"
  )
  assert.equal(textIn(chunks), "Hello there")
  const reasoningIds = new Set(
    chunks.filter((c) => c.type.startsWith("REASONING")).map((c) => c.messageId)
  )
  assert.equal(reasoningIds.size, 1)
  assert.ok(
    !reasoningIds.has(
      chunks.find((c) => c.type === "TEXT_MESSAGE_START")?.messageId
    ),
    "not the reply's message"
  )

  assert.deepEqual(
    control.appends,
    [],
    "nothing before the message: the message goes in the prompts"
  )
  const [draft, reply] = control.prompts
  assert.equal(control.prompts.length, 2)
  assert.equal(draft.session, control.clones[0], "the draft is a clone's")
  assert.deepEqual(draft.input, [notesPrompt(asked)])
  assert.equal("responseConstraint" in draft.options, false)
  assert.equal(reply.session, control.clones[1], "the reply is another clone's")
  assert.deepEqual(reply.input, keptReply(asked, "Needs the weather."))
  // The session is made as without reasoning: the system prompt has nothing about thinking.
  assert.equal("initialPrompts" in control.creates[0], false)
  assert.equal(control.destroyed, 2, "the two clones, not the thread's session")
  assert.equal(await adapter.contextUsage("thread"), 120, "kept for the thread")
})

test("every step thinks on the thread's kept session, which reads only what's new; turning reasoning off goes on from it too", async () => {
  const adapter = promptApiText("text")
  control.drafts = [NOTES, ["Tomorrow now."]]
  await step(adapter, [asked], high)
  const second = [
    asked,
    { role: "assistant", content: "Hello there" },
    { role: "user", content: "And tomorrow?" }
  ]
  const chunks = await step(adapter, second, high)
  assert.equal(reasoningIn(chunks), "Tomorrow now.")
  assert.equal(control.creates.length, 1, "one session for the thread")
  // The first step's message and reply were clones' only: the session reads them now, up to the new message.
  assert.deepEqual(control.appends, [
    {
      input: [asked, { role: "assistant", content: "Hello there" }],
      session: control.sessions[0]
    }
  ])
  const tomorrow = { role: "user", content: "And tomorrow?" }
  // A message that follows a conversation is first asked what it refers to (answered with nothing here).
  assert.deepEqual(control.prompts[2].input, [tomorrow])
  assert.deepEqual(control.prompts[3].input, [notesPrompt(tomorrow)])
  assert.deepEqual(
    control.prompts[4].input,
    keptReply(tomorrow, "Tomorrow now.")
  )
  assert.deepEqual(
    control.prompts.map((p) => p.session),
    control.clones,
    "every prompt is a clone's"
  )

  await step(adapter, [
    ...second,
    { role: "assistant", content: "Hello there" },
    { role: "user", content: "Thanks" }
  ])
  assert.equal(control.creates.length, 1, "the same session without reasoning")
  // Without reasoning the reply's clone reads the messages itself, and goes on as the thread's session.
  assert.equal(control.appends.length, 1, "nothing more is appended")
  assert.equal(control.prompts[5].session, control.clones[5])
  assert.equal(control.parents.get(control.clones[5]), control.sessions[0])
  assert.deepEqual(
    control.prompts[5].input,
    [
      tomorrow,
      { role: "assistant", content: "Hello there" },
      { role: "user", content: "Thanks" }
    ],
    "what it hasn't read"
  )
  assert.deepEqual(control.ended, [
    ...control.clones.slice(0, 5),
    control.sessions[0]
  ])
})

test("where the browser has no append, the clones read the step's messages themselves, and the next step sends them again", async () => {
  const append = FakeSession.prototype.append
  delete (FakeSession.prototype as { append?: unknown }).append
  try {
    const adapter = promptApiText("text")
    control.drafts = [NOTES, ["Tomorrow now."]]
    const chunks = await step(adapter, [asked], high)
    assert.equal(reasoningIn(chunks), "Needs the weather.")
    assert.equal(textIn(chunks), "Hello there")
    assert.deepEqual(control.prompts[0].input, [notesPrompt(asked)])
    assert.deepEqual(
      control.prompts[1].input,
      keptReply(asked, "Needs the weather.")
    )
    const second = [
      asked,
      { role: "assistant", content: "Hello there" },
      { role: "user", content: "And tomorrow?" }
    ]
    await step(adapter, second, high)
    assert.equal(
      control.creates.length,
      1,
      "the same session, which still holds nothing of the conversation"
    )
    assert.deepEqual(
      control.prompts[2].input,
      second,
      "asked what the message refers to: the conversation, then the message as it is"
    )
    assert.deepEqual(
      control.prompts[3].input,
      [
        asked,
        { role: "assistant", content: "Hello there" },
        notesPrompt({ role: "user", content: "And tomorrow?" })
      ],
      "the conversation before the message, then the message under the instruction"
    )
  } finally {
    FakeSession.prototype.append = append
  }
})

test("reasoning off, or none: one prompt, of the reply's clone, and no draft", async () => {
  for (const extra of [{}, { reasoning: { level: "off", summary: true } }]) {
    Object.assign(control, { prompts: [], clones: [] })
    const chunks = await run({ ...extra, threadId: JSON.stringify(extra) })
    assert.ok(!chunks.some((c) => c.type.startsWith("REASONING")))
    assert.equal(control.prompts.length, 1)
    assert.equal(control.clones.length, 1, "the reply's clone only")
    assert.equal(control.prompts[0].session, control.clones[0])
    assert.deepEqual(control.prompts[0].input, [asked])
    assert.equal(control.appends.length, 0)
  }
})

test("the blank lines a reply or its notes end with aren't streamed; those between words are", async () => {
  // Gemini Nano (Chrome 158) ends most of what it writes with "\n\n\n\n".
  control.drafts = [["Needs", " the weather.\n\n", "\n\n"]]
  control.pieces = ["Sunny", ".\n\n", "Warm.\n", "\n\n\n"]
  const chunks = await run({ ...high })
  assert.equal(reasoningIn(chunks), "Needs the weather.")
  assert.equal(textIn(chunks), "Sunny.\n\nWarm.")
  const contents = chunks.filter((c) => c.type === "TEXT_MESSAGE_CONTENT")
  assert.equal(contents.at(-1)?.content, "Sunny.\n\nWarm.")
  // The model's own notes, as it wrote them, are what its reply reads.
  assert.match(
    JSON.stringify(control.prompts.at(-1)?.input),
    /weather\.\\n\\n\\n\\n/
  )
})

test("a level the model doesn't have is the nearest it has: any thinking is high", async () => {
  control.drafts = [NOTES]
  assert.equal(
    reasoningIn(await run({ reasoning: { level: "low", summary: true } })),
    "Needs the weather."
  )
  assert.deepEqual(supportedReasoningLevels(PROMPT_API_MODEL_REASONING.text), [
    "off",
    "high"
  ])
})

test("notes, a tool call, then notes about its result, on the one session", async () => {
  const adapter = promptApiText("text")
  control.answer = '{"name":"get_weather","arguments":{"city":"Paris"}}'
  control.drafts = [["I need the weather tool."], ["It is 20 degrees."]]
  control.pieces = [
    '```tool_call\n{"name": "get_weather", "arguments": {"city": "Paris"}}\n```'
  ]
  const called = await step(adapter, [asked], { ...high, tools: [weather] })
  assert.equal(reasoningIn(called), "I need the weather tool.")
  assert.equal(called.at(-1)?.finishReason, "tool_calls")
  assert.ok(
    typesOf(called).indexOf("REASONING_END") <
      typesOf(called).indexOf("TOOL_CALL_START")
  )

  control.pieces = ["Sunny, 20 degrees."]
  const conversation = [
    asked,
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
    { role: "tool", toolCallId: "c1", content: '{"temperature":20}' }
  ]
  const answered = await step(adapter, conversation, {
    ...high,
    tools: [weather]
  })
  assert.equal(reasoningIn(answered), "It is 20 degrees.")
  assert.equal(textIn(answered), "Sunny, 20 degrees.")
  assert.equal(control.creates.length, 1, "the same session")
  // The session reads the message, the call and its result, which were the clones' of the step before; the draft is then asked about the result.
  assert.equal(control.appends.length, 1)
  const added = control.appends[0].input as Array<{
    role: string
    content: string
  }>
  assert.deepEqual(
    added.map((m) => m.role),
    ["user", "assistant", "user"]
  )
  assert.deepEqual(added[0], asked)
  assert.match(added[1].content, /```tool_call/)
  assert.match(added[2].content, /```tool_result/)
  // The turn's earlier notes come with it, and no earlier instruction.
  const draft = undecided()[3].input as Array<{
    role: string
    content: string
  }>
  assert.equal(draft.length, 2)
  // As the model's own turn: a user message labelled "Notes:" was once read as the user's latest message.
  assert.deepEqual(draft[0], {
    role: "assistant",
    content: "I need the weather tool."
  })
  assert.match(
    draft[1].content,
    /what the tool results above tell you, and whether the message asks for anything not yet done\. Don't call tools/
  )
  assert.doesNotMatch(draft[1].content, /what they're asking/)
  // The reply reads this step's notes alone, not the plan of the step before.
  assert.deepEqual(undecided()[4].input, [notesMessage("It is 20 degrees.")])
  // Nothing the thread's own session read was notes or an instruction.
  for (const { input } of control.appends)
    assert.doesNotMatch(
      JSON.stringify(input),
      /Notes:|Instructions:|write notes/
    )

  // The next turn reads none of that turn's notes.
  control.drafts = [["A new question."]]
  control.pieces = ["Rain tomorrow."]
  await step(
    adapter,
    [
      ...conversation,
      { role: "assistant", content: "Sunny, 20 degrees." },
      { role: "user", content: "And tomorrow?" }
    ],
    { ...high, tools: [weather] }
  )
  // After the ask of what the message refers to (prompts[5]).
  const later = undecided()[6].input as Array<{
    role: string
    content: string
  }>
  const tomorrow = { role: "user", content: "And tomorrow?" }
  assert.deepEqual(
    later,
    [notesPrompt(tomorrow)],
    "the message under the instruction"
  )
  assert.match(later[0].content, /what they're asking/)
  assert.deepEqual(undecided()[7].input, keptReply(tomorrow, "A new question."))
})

test("a tool call the draft writes is the step's call: the notes end before it, and no reply is asked for", async () => {
  control.answer = '{"name":"get_weather","arguments":{"city":"Paris"}}'
  control.drafts = [
    [
      "I should check ",
      "the weather.\n",
      '```tool_call\n{"name": "get_weather", "arguments": {"city": "Paris"}}\n```',
      " and more"
    ]
  ]
  const chunks = await run({ ...high, tools: [weather] })
  assert.equal(reasoningIn(chunks), "I should check the weather.")
  assert.equal(textIn(chunks), "")
  const types = typesOf(chunks)
  assert.deepEqual(types.slice(types.indexOf("REASONING_END") + 1), [
    "TOOL_CALL_START",
    "TOOL_CALL_ARGS",
    "TOOL_CALL_END",
    "RUN_FINISHED"
  ])
  const call = chunks.find((c) => c.type === "TOOL_CALL_END")
  assert.equal(call?.toolCallName, "get_weather")
  assert.deepEqual(call?.input, { city: "Paris" })
  assert.equal(chunks.at(-1)?.finishReason, "tool_calls")
  assert.equal(
    control.prompts.length,
    2,
    "the draft's prompt, and the arguments': no reply"
  )
  assert.equal(
    control.clones.length,
    2,
    "the draft's clone and the one asked for the arguments: none for a reply"
  )
  // The notes are the reasoning tokens, the call is written too (and its arguments again), and no reply prompt was read.
  const usage = usageOf(chunks.at(-1)) as ReturnType<typeof usageOf> & {
    completionTokensDetails?: { reasoningTokens?: number }
  }
  const reasoning = measured("I should check the weather.\n") - measured("")
  assert.deepEqual(usage?.completionTokensDetails, {
    reasoningTokens: reasoning
  })
  assert.equal(
    usage?.completionTokens,
    reasoning +
      measured(
        JSON.stringify({ name: "get_weather", arguments: { city: "Paris" } }) +
          control.answer
      ) -
      measured("")
  )
  assert.equal(
    usage?.promptTokens,
    120 + measured([notesPrompt(asked)]) + measured(control.prompts[1].input),
    "the draft's prompt, the message in it, and the prompt the arguments were asked with"
  )
})

test("with thinking, a call's arguments are asked for again of the step's session, without the notes, held to that tool's schema", async () => {
  const lyon =
    '```tool_call\n{"name": "get_weather", "arguments": {"city": "Lyon"}}\n```'
  const earlier = [
    asked,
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
    { role: "tool", toolCallId: "c1", content: '{"temperature":20}' },
    { role: "assistant", content: "Sunny, 20 degrees." },
    { role: "user", content: "And tomorrow there?" }
  ]
  control.drafts = [["Tomorrow's weather. "]]
  control.pieces = [lyon]
  control.answer = '{"name":"get_weather","arguments":{"city":"Paris"}}'
  const chunks = await step(promptApiText("text"), earlier, {
    ...high,
    systemPrompts: ["Be brief."],
    tools: [weather]
  })
  const call = chunks.find((c) => c.type === "TOOL_CALL_END")
  assert.deepEqual(call?.input, { city: "Paris" }, "asked for again")
  // No session of its own: a clone of the step's session, which read the system prompt, the tools and the conversation.
  assert.equal(control.creates.length, 1)
  const ask = undecided().at(-1)
  assert.equal(
    ask && control.parents.get(ask.session as never),
    control.sessions[0]
  )
  assert.ok(endedUnasked().includes(ask?.session as never))
  assert.deepEqual(ask?.options.responseConstraint, callTo(weather))
  assert.equal(ask?.options.omitResponseConstraintInput, true)
  // Prompted as a step without notes is: the user's message, and neither the instruction nor the notes.
  assert.deepEqual(ask?.input, [
    { role: "user", content: "And tomorrow there?" }
  ])

  // An ask that fails leaves the call as the model wrote it.
  Object.assign(control, {
    prompts: [],
    creates: [],
    drafts: [["Tomorrow's weather. "]],
    pieces: [lyon],
    answer: "not JSON"
  })
  const kept = await step(promptApiText("text"), earlier, {
    ...high,
    threadId: "failed-ask",
    tools: [weather]
  })
  assert.deepEqual(kept.find((c) => c.type === "TOOL_CALL_END")?.input, {
    city: "Lyon"
  })

  // Without notes, a call the model wrote readably is the model's: nothing is asked again.
  Object.assign(control, { prompts: [], creates: [], pieces: [lyon] })
  const off = await step(promptApiText("text"), earlier, {
    threadId: "no-thinking",
    tools: [weather]
  })
  assert.deepEqual(off.find((c) => c.type === "TOOL_CALL_END")?.input, {
    city: "Lyon"
  })
  assert.equal(control.creates.length, 1)
  assert.equal(undecided().length, 1)
})

test("a call that names its tool but can't be read is asked for again of the step's session, held to that tool's schema; where that fails, its fence is text", async () => {
  const cards = {
    name: "add_cards",
    description: "",
    inputSchema: {
      type: "object",
      properties: {
        cards: {
          type: "array",
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              quantity: { type: "number" },
              board: { type: "string" }
            }
          }
        }
      }
    }
  }
  // Gemini Nano (Chrome 158): the right card, then keys from another tool and a stray `]`.
  const fence =
    '```tool_call\n{"name": "add_cards", "arguments": { "cards": [{"name": "Thoughtseize", "quantity": 1, "board": "mainboard"}], "from": "deck", "to": "mainboard"}]}\n```'
  const written = {
    cards: [{ name: "Thoughtseize", quantity: 1, board: "mainboard" }]
  }
  control.pieces = [fence]
  control.answer = JSON.stringify({ name: "add_cards", arguments: written })
  const chunks = await run({ tools: [cards] })
  const end = chunks.find((c) => c.type === "TOOL_CALL_END")
  assert.equal(end?.toolCallName, "add_cards")
  assert.deepEqual(end?.input, written)
  assert.equal(chunks.at(-1)?.finishReason, "tool_calls")
  assert.equal(textIn(chunks), "")
  assert.deepEqual(
    control.prompts.at(-1)?.options.responseConstraint,
    callTo(cards)
  )
  assert.equal(control.creates.length, 1, "no session of its own")

  // The pass fails: no call, and the fence is the reply's text.
  Object.assign(control, {
    prompts: [],
    pieces: ["Adding. ", fence],
    answer: "not JSON"
  })
  const failed = await run({ tools: [cards], threadId: "failed" })
  assert.ok(!failed.some((c) => c.type === "TOOL_CALL_END"), "no call")
  assert.equal(textIn(failed), "Adding. " + fence)
  assert.equal(failed.at(-1)?.finishReason, "stop")
})

test("without notes, a call that lacks a property its schema requires is asked for again, held to that tool's schema: it never comes back as {}", async () => {
  // Gemini Nano (Chrome), its thinking off, at "what does thoughtseize do?".
  const lookup = {
    name: "lookup_mtg_cards_by_name",
    description: "",
    inputSchema: {
      type: "object",
      properties: { card_names: { type: "array", items: { type: "string" } } },
      required: ["card_names"],
      additionalProperties: false
    }
  }
  const asked = [{ role: "user", content: "what does thoughtseize do?" }]
  control.pieces = [
    '```tool_call\n{"name": "lookup_mtg_cards_by_name", "arguments": {}}\n```'
  ]
  control.answer = JSON.stringify({
    name: "lookup_mtg_cards_by_name",
    arguments: { card_names: ["Thoughtseize"] }
  })
  const chunks = await run({ tools: [lookup], messages: asked })
  const end = chunks.find((c) => c.type === "TOOL_CALL_END")
  assert.equal(end?.toolCallName, "lookup_mtg_cards_by_name")
  assert.deepEqual(end?.input, { card_names: ["Thoughtseize"] })
  assert.equal(chunks.at(-1)?.finishReason, "tool_calls")
  const ask = undecided().at(-1)
  assert.deepEqual(ask?.options.responseConstraint, callTo(lookup))
  assert.equal(ask?.options.omitResponseConstraintInput, true)
  // Prompted as the step was: its message, no notes.
  assert.deepEqual(ask?.input, asked)
  assert.equal(control.creates.length, 1, "no session of its own")

  // A call with the required property is the model's as written: nothing is asked again.
  Object.assign(control, {
    prompts: [],
    pieces: [
      '```tool_call\n{"name": "lookup_mtg_cards_by_name", "arguments": {"card_names": ["Duress"]}}\n```'
    ]
  })
  const written = await run({ tools: [lookup], messages: asked, threadId: "w" })
  assert.deepEqual(written.find((c) => c.type === "TOOL_CALL_END")?.input, {
    card_names: ["Duress"]
  })
  assert.equal(undecided().length, 1)
})

const editDeck = {
  name: "edit_deck",
  description: "",
  inputSchema: {
    type: "object",
    properties: {
      deck: { type: "string" },
      count: { type: "integer" },
      note: { type: "string" }
    },
    required: ["deck", "count"],
    additionalProperties: false
  }
}
const draftOnly =
  '```tool_call\n{"name": "edit_deck", "arguments": {"deck": "Draft"}}\n```'
const useDraft = [{ role: "user", content: "Use Draft. Add one." }]

test("a call that lacks required properties is asked again under its whole schema, its own values pinned; it keeps them, and goes as written unless the result passes the schema", async () => {
  control.pieces = [draftOnly]
  // The answer names another deck: only the missing count is taken.
  control.answer = JSON.stringify({
    name: "edit_deck",
    arguments: { deck: "Published", count: 1 }
  })
  const chunks = await run({ tools: [editDeck], messages: useDraft })
  assert.deepEqual(chunks.find((c) => c.type === "TOOL_CALL_END")?.input, {
    deck: "Draft",
    count: 1
  })
  assert.deepEqual(
    control.prompts.at(-1)?.options.responseConstraint,
    callTo({
      name: "edit_deck",
      inputSchema: {
        ...editDeck.inputSchema,
        allOf: [
          { properties: { deck: { const: "Draft" } }, required: ["deck"] }
        ]
      }
    })
  )

  // A filled count the schema refuses, or none: the call goes as written.
  for (const args of [{ deck: "Draft", count: "one" }, { note: "x" }]) {
    Object.assign(control, {
      prompts: [],
      answer: JSON.stringify({ name: "edit_deck", arguments: args })
    })
    const unfilled = await run({
      tools: [editDeck],
      messages: useDraft,
      threadId: JSON.stringify(args)
    })
    assert.deepEqual(
      unfilled.find((c) => c.type === "TOOL_CALL_END")?.input,
      { deck: "Draft" },
      JSON.stringify(args)
    )
  }
})

test("a call chat() repairs or refuses as written isn't asked again: a value of the wrong type, a value its schema refuses, an issue inside a property, a key no tool declares, or arguments that aren't an object", async () => {
  const asks = () => control.prompts.filter(heldToSchema).length
  // chat()'s own repair makes "1" the integer 1, and the tool runs with it; asked again, the model wrote 4.
  control.pieces = [
    '```tool_call\n{"name": "edit_deck", "arguments": {"deck": "Draft", "count": "1"}}\n```'
  ]
  control.answer = JSON.stringify({
    name: "edit_deck",
    arguments: { deck: "Draft", count: 4 }
  })
  const chunks = await run({ tools: [editDeck], messages: useDraft })
  assert.deepEqual(chunks.find((c) => c.type === "TOOL_CALL_END")?.input, {
    deck: "Draft",
    count: "1"
  })
  assert.equal(asks(), 0)
  let ran: unknown
  control.pieces = [
    '```tool_call\n{"name": "edit_deck", "arguments": {"deck": "Draft", "count": "1"}}\n```',
    "Done."
  ]
  await chat({
    adapter: promptApiText("text"),
    threadId: "repaired",
    messages: [{ role: "user", content: "Use Draft. Add one." }],
    tools: [{ ...editDeck, execute: async (input: unknown) => (ran = input) }],
    stream: false
  })
  assert.deepEqual(ran, { deck: "Draft", count: 1 })

  // One card's quantity is wrong: both cards stay as written, for chat() to refuse.
  const add = {
    name: "add_cards_to_deck",
    description: "",
    inputSchema: {
      type: "object",
      properties: {
        cards: {
          type: "array",
          items: {
            type: "object",
            properties: {
              card_name: { type: "string" },
              quantity: { type: "integer", minimum: 1 }
            },
            required: ["card_name", "quantity"]
          }
        }
      },
      required: ["cards"]
    }
  }
  const cards = [
    { card_name: "Thoughtseize", quantity: 0 },
    { card_name: "Opt", quantity: 1 }
  ]
  Object.assign(control, {
    prompts: [],
    pieces: [
      "```tool_call\n" +
        JSON.stringify({ name: "add_cards_to_deck", arguments: { cards } }) +
        "\n```"
    ],
    answer: JSON.stringify({
      name: "add_cards_to_deck",
      arguments: { cards: [{ card_name: "Lightning Bolt", quantity: 1 }] }
    })
  })
  const nested = await run({
    tools: [add],
    messages: [{ role: "user", content: "Add Thoughtseize and Opt." }],
    threadId: "nested"
  })
  assert.deepEqual(nested.find((c) => c.type === "TOOL_CALL_END")?.input, {
    cards
  })
  assert.equal(asks(), 0)

  // Too few cards: the one the call named stays, for chat() to refuse. Asked again, the tool ran with others.
  const pair = {
    ...add,
    inputSchema: {
      ...add.inputSchema,
      properties: {
        cards: { ...add.inputSchema.properties.cards, minItems: 2 }
      }
    }
  }
  const one = [{ card_name: "Thoughtseize", quantity: 1 }]
  Object.assign(control, {
    prompts: [],
    pieces: [
      "```tool_call\n" +
        JSON.stringify({
          name: "add_cards_to_deck",
          arguments: { cards: one }
        }) +
        "\n```"
    ],
    answer: JSON.stringify({
      name: "add_cards_to_deck",
      arguments: {
        cards: [
          { card_name: "Lightning Bolt", quantity: 1 },
          { card_name: "Shock", quantity: 1 }
        ]
      }
    })
  })
  const few = await run({
    tools: [pair],
    messages: [{ role: "user", content: "Add Thoughtseize." }],
    threadId: "few"
  })
  assert.deepEqual(few.find((c) => c.type === "TOOL_CALL_END")?.input, {
    cards: one
  })
  assert.equal(asks(), 0)

  // A null for an optional action: chat()'s repair takes it out, and the tool runs without one.
  const act = {
    name: "edit_deck",
    description: "",
    inputSchema: {
      type: "object",
      properties: {
        deck: { type: "string" },
        action: { enum: ["add", "remove"] }
      },
      required: ["deck"]
    }
  }
  Object.assign(control, {
    prompts: [],
    pieces: [
      '```tool_call\n{"name": "edit_deck", "arguments": {"deck": "Draft", "action": null}}\n```',
      "Done."
    ],
    answer: JSON.stringify({
      name: "edit_deck",
      arguments: { deck: "Draft", action: "remove" }
    })
  })
  let acted: unknown
  await chat({
    adapter: promptApiText("text"),
    threadId: "nulled",
    messages: [{ role: "user", content: "Use Draft." }],
    tools: [{ ...act, execute: async (input: unknown) => (acted = input) }],
    stream: false
  })
  assert.deepEqual(acted, { deck: "Draft" })
  assert.equal(asks(), 0)

  // A misspelled key no tool declares: it stays, for chat() to refuse. Dropped, the card went to the mainboard.
  const toBoard = {
    name: "add_cards_to_deck",
    description: "",
    inputSchema: {
      type: "object",
      properties: {
        cards: {
          type: "array",
          items: {
            type: "object",
            properties: { card_name: { type: "string" } },
            required: ["card_name"]
          }
        },
        board: { type: "string", enum: ["mainboard", "sideboard"] }
      },
      required: ["cards"],
      additionalProperties: false
    }
  }
  const misspelled = {
    cards: [{ card_name: "Thoughtseize" }],
    baord: "sideboard"
  }
  // Arguments that aren't an object: as written too. Asked again, the model wrote other cards.
  const bare = [{ card_name: "Thoughtseize", quantity: 1 }]
  for (const args of [misspelled, bare]) {
    Object.assign(control, {
      prompts: [],
      pieces: [
        "```tool_call\n" +
          JSON.stringify({ name: "add_cards_to_deck", arguments: args }) +
          "\n```"
      ],
      answer: JSON.stringify({
        name: "add_cards_to_deck",
        arguments: { cards: [{ card_name: "Lightning Bolt" }] }
      })
    })
    const written = await run({
      tools: [toBoard],
      messages: [
        { role: "user", content: "Add the Thoughtseize to my sideboard." }
      ],
      threadId: JSON.stringify(args)
    })
    assert.deepEqual(
      written.find((c) => c.type === "TOOL_CALL_END")?.input,
      args,
      JSON.stringify(args)
    )
    assert.equal(asks(), 0, JSON.stringify(args))
  }
})

test("without notes, a call with keys its schema doesn't allow that another tool declares is asked again, its sound properties pinned: another tool's from and to go, its cards stay as written", async () => {
  // Gemini Nano (Chrome), its thinking off, at "add them all" after a list of similar cards.
  const add = {
    name: "add_cards_to_deck",
    description: "",
    inputSchema: {
      type: "object",
      properties: {
        cards: {
          type: "array",
          items: {
            type: "object",
            properties: {
              card_name: { type: "string" },
              quantity: { type: "integer" },
              board: {
                type: "string",
                enum: ["mainboard", "sideboard", "maybeboard"]
              }
            },
            required: ["card_name", "quantity", "board"],
            additionalProperties: false
          }
        }
      },
      required: ["cards"],
      additionalProperties: false
    }
  }
  // The tool whose from and to the call borrowed.
  const move = {
    name: "move_cards_to_board",
    description: "",
    inputSchema: {
      type: "object",
      properties: {
        card_names: { type: "array", items: { type: "string" } },
        from: { type: "string" },
        to: { type: "string" }
      },
      required: ["card_names", "from", "to"]
    }
  }
  const cards = ["Duress", "Inquisition of Kozilek", "Divest"].map(
    (card_name) => ({ card_name, quantity: 1, board: "mainboard" })
  )
  const fenced = (args: unknown) =>
    "```tool_call\n" +
    JSON.stringify({ name: "add_cards_to_deck", arguments: args }) +
    "\n```"
  const addAll = [{ role: "user", content: "add them all" }]
  control.pieces = [fenced({ cards, from: "deck", to: "mainboard" })]
  // An answer with other cards: the call's own stay.
  control.answer = JSON.stringify({
    name: "add_cards_to_deck",
    arguments: { cards: cards.slice(0, 1) }
  })
  const chunks = await run({ tools: [add, move], messages: addAll })
  assert.deepEqual(chunks.find((c) => c.type === "TOOL_CALL_END")?.input, {
    cards
  })
  assert.deepEqual(
    undecided().at(-1)?.options.responseConstraint,
    callTo({
      name: "add_cards_to_deck",
      inputSchema: {
        ...add.inputSchema,
        allOf: [
          { properties: { cards: { const: cards } }, required: ["cards"] }
        ]
      }
    })
  )

  // An answer that keeps a key the schema refuses: the call goes as written, for chat() to report.
  Object.assign(control, {
    prompts: [],
    answer: JSON.stringify({
      name: "add_cards_to_deck",
      arguments: { cards, to: "mainboard" }
    })
  })
  const kept = await run({
    tools: [add, move],
    messages: addAll,
    threadId: "kept"
  })
  assert.deepEqual(kept.find((c) => c.type === "TOOL_CALL_END")?.input, {
    cards,
    from: "deck",
    to: "mainboard"
  })

  // A call its schema passes is the model's as written: nothing is asked again.
  Object.assign(control, { prompts: [], pieces: [fenced({ cards })] })
  const passed = await run({
    tools: [add, move],
    messages: addAll,
    threadId: "ok"
  })
  assert.deepEqual(passed.find((c) => c.type === "TOOL_CALL_END")?.input, {
    cards
  })
  assert.equal(undecided().length, 1)
})

test("an argument ask that fails after a piece leaves the call as written, and its piece counts in the step's completion tokens", async () => {
  control.pieces = [draftOnly]
  const piece = '{"name": "edit_deck", '
  control.answers = [[piece, '"arguments": {"count": 1}}']]
  control.beforePiece = (index) => {
    if (undecided().length === 2 && index === 1) throw new Error("lost")
  }
  const chunks = await run({ tools: [editDeck], messages: useDraft })
  assert.equal(undecided().length, 2, "the reply and the ask")
  assert.deepEqual(chunks.find((c) => c.type === "TOOL_CALL_END")?.input, {
    deck: "Draft"
  })
  assert.equal(
    usageOf(chunks.at(-1))?.completionTokens,
    measured(draftOnly + piece) - measured("")
  )
})

test("a malformed fence after an explanation stays text: only a standalone fence's named call is recovered", async () => {
  const label = {
    name: "set_label",
    description: "",
    inputSchema: { type: "object", properties: { label: { type: "string" } } }
  }
  control.pieces = [
    "Here is what malformed JSON looks like:\n",
    '```tool_call\n{"name": "set_label", "arguments": {"label": "x"]}\n```',
    "\nThat is just an example."
  ]
  control.answer = '{"label":"x"}'
  const chunks = await run({ tools: [label] })
  assert.ok(!chunks.some((c) => c.type === "TOOL_CALL_END"), "no call")
  assert.match(textIn(chunks), /```tool_call/)
  // The explanation in the next piece: still text, however the stream is cut.
  Object.assign(control, {
    pieces: [
      '```tool_call\n{"name": "set_label", "arguments": {"label": "x"]}\n```',
      "\nThis is only an example."
    ]
  })
  const split = await run({ tools: [label], threadId: "split" })
  assert.ok(!split.some((c) => c.type === "TOOL_CALL_END"), "no call")
  assert.match(textIn(split), /only an example/)
})

test("without notes, an argument only the system prompt settles is the model's as written", async () => {
  const region = {
    name: "set_region",
    description: "",
    inputSchema: { type: "object", properties: { region: { type: "string" } } }
  }
  control.pieces = [
    '```tool_call\n{"name": "set_region", "arguments": {"region": "west"}}\n```'
  ]
  control.answer = '{"region":"east"}'
  const chunks = await run({
    tools: [region],
    systemPrompts: ["Always use the west region."],
    messages: [{ role: "user", content: "Set my region." }]
  })
  assert.deepEqual(chunks.find((c) => c.type === "TOOL_CALL_END")?.input, {
    region: "west"
  })
})

test("a forced call's constraint keeps a tool schema's local $ref pointing at its $defs", async () => {
  const labelled = {
    name: "set_label",
    description: "",
    inputSchema: {
      type: "object",
      properties: { label: { $ref: "#/$defs/Label" } },
      $defs: { Label: { type: "string" } }
    }
  }
  const resolve = (root: unknown, ref: string) =>
    ref
      .slice(2)
      .split("/")
      .reduce<unknown>(
        (node, key) => (node as Record<string, unknown> | undefined)?.[key],
        root
      )
  const refsIn = (node: unknown): Array<string> =>
    node && typeof node === "object"
      ? Object.entries(node).flatMap(([key, value]) =>
          key === "$ref" && typeof value === "string" ? [value] : refsIn(value)
        )
      : []
  for (const toolChoice of [
    { type: "tool", name: "set_label" },
    "required"
  ] as const) {
    Object.assign(control, {
      prompts: [],
      answers: [['{"name": "set_label", "arguments": {"label": "x"}}']]
    })
    await run({
      tools: toolChoice === "required" ? [labelled, weather] : [labelled],
      toolChoice,
      threadId: String(toolChoice)
    })
    const constraint = control.prompts[0].options.responseConstraint
    const refs = refsIn(constraint)
    assert.equal(refs.length, 1)
    assert.deepEqual(resolve(constraint, refs[0]), { type: "string" }, refs[0])
  }
})

test("a forced call's constraint leaves a schema with its own $id, and data in const or enum, as they are", async () => {
  const own = {
    $id: "https://example.com/label",
    type: "object",
    properties: { label: { $ref: "#/$defs/Label" } },
    $defs: { Label: { type: "string" } }
  }
  const literal = {
    type: "object",
    properties: {
      kind: { const: { $ref: "#/literal" } },
      const: { $ref: "#/$defs/Kind" }
    },
    $defs: { Kind: { enum: [{ $ref: "#/x" }] } }
  }
  for (const [inputSchema, expected] of [
    [own, own],
    [
      literal,
      {
        ...literal,
        properties: {
          kind: { const: { $ref: "#/literal" } },
          const: { $ref: "#/properties/arguments/$defs/Kind" }
        }
      }
    ]
  ] as const) {
    Object.assign(control, {
      prompts: [],
      answers: [['{"name": "set_label", "arguments": {}}']]
    })
    await run({
      tools: [{ name: "set_label", description: "", inputSchema }],
      toolChoice: { type: "tool", name: "set_label" },
      threadId: JSON.stringify(inputSchema)
    })
    const constraint = control.prompts[0].options.responseConstraint as {
      properties: { arguments: unknown }
    }
    assert.deepEqual(constraint.properties.arguments, expected)
  }
})

test("an abort while a call's arguments are asked for again ends the reply's clone", async () => {
  const controller = new AbortController()
  // A call that names its tool but can't be read: its arguments are asked for once the reply has ended.
  control.pieces = [
    '```tool_call\n{"name": "get_weather", "arguments": {"city": "Paris"]}\n```'
  ]
  control.beforePiece = () => {
    if (undecided().at(-1)?.options.responseConstraint)
      controller.abort(new Error("stop"))
  }
  const chunks = await run({ tools: [weather], abortController: controller })
  assert.equal(
    (chunks.at(-1)?.error as { code?: string } | undefined)?.code,
    "aborted"
  )
  assert.ok(endedUnasked().includes(unasked()[0]), "the reply's clone ends")
})

test("promptCache retention none: a call that can't be read is asked for again of a new session, made as the step's was, that reads the whole step", async () => {
  // The step's own session was asked itself: it holds the reply, so it can't be asked again.
  control.pieces = [
    '```tool_call\n{"name": "get_weather", "arguments": {"city": "Paris"]}\n```'
  ]
  control.answer = '{"name":"get_weather","arguments":{"city":"Paris"}}'
  const chunks = await run({
    tools: [weather],
    systemPrompts: ["Be brief."],
    promptCache: { retention: "none" }
  })
  const end = chunks.find((c) => c.type === "TOOL_CALL_END")
  assert.equal(end?.toolCallName, "get_weather")
  assert.deepEqual(end?.input, { city: "Paris" })
  assert.equal(textIn(chunks), "")
  const [made, fresh] = control.sessions
  assert.equal(unasked().length, 0)
  assert.equal(control.creates.length, 2, "a new session for the arguments")
  assert.deepEqual(
    control.creates[1].initialPrompts,
    control.creates[0].initialPrompts,
    "with the system prompt and the tools"
  )
  assert.equal(undecided()[1].session, fresh)
  assert.deepEqual(undecided()[1].input, undecided()[0].input)
  assert.deepEqual(undecided()[1].options.responseConstraint, callTo(weather))
  assert.ok(endedUnasked().includes(fresh) && endedUnasked().includes(made))
})

test("a call's arguments asked for again stay within maxOutputTokens, and count in the step's usage", async () => {
  const fence = [
    '```tool_call\n{"name": "get_weather", ',
    '"arguments": {"city": "Paris"]}\n```'
  ]
  const answer = [
    '{"name":"get_weather",',
    '"arguments":',
    '{"city":',
    '"Paris"}}'
  ]
  // Two pieces of five went to the reply: three are left, and the arguments take four.
  control.pieces = fence
  control.answers = [[...answer]]
  const cut = await run({
    tools: [weather],
    modelOptions: { maxOutputTokens: 5 }
  })
  assert.ok(!cut.some((c) => c.type === "TOOL_CALL_END"), "no call")
  assert.equal(textIn(cut), fence.join(""))

  control.answers = [[...answer]]
  const whole = await run({
    tools: [weather],
    threadId: "whole",
    modelOptions: { maxOutputTokens: 7 }
  })
  assert.deepEqual(whole.find((c) => c.type === "TOOL_CALL_END")?.input, {
    city: "Paris"
  })
  assert.equal(
    usageOf(whole.at(-1))?.completionTokens,
    measured(fence.join("") + answer.join("")) - measured("")
  )
})

test("a forced call's constraint points a named anchor's reference at its own tool's schema", async () => {
  const anchored = (name: string, type: string) => ({
    name,
    description: "",
    inputSchema: {
      type: "object",
      properties: { label: { $ref: "#Label" } },
      $defs: { Label: { $anchor: "Label", type } }
    }
  })
  const resolve = (root: unknown, ref: string) =>
    ref
      .slice(2)
      .split("/")
      .reduce<unknown>(
        (node, key) => (node as Record<string, unknown> | undefined)?.[key],
        root
      )
  const refsIn = (node: unknown): Array<string> =>
    node && typeof node === "object"
      ? Object.entries(node).flatMap(([key, value]) =>
          key === "$ref" && typeof value === "string" ? [value] : refsIn(value)
        )
      : []
  control.answers = [['{"name": "set_label", "arguments": {"label": "x"}}']]
  await run({
    tools: [anchored("set_label", "string"), anchored("set_count", "number")],
    toolChoice: "required"
  })
  const constraint = control.prompts[0].options.responseConstraint
  const refs = refsIn(constraint)
  assert.equal(refs.length, 2)
  // Each tool's own `Label`: one schema can't hold the name twice, so the references are pointers.
  assert.deepEqual(resolve(constraint, refs[0]), { type: "string" }, refs[0])
  assert.deepEqual(resolve(constraint, refs[1]), { type: "number" }, refs[1])
  assert.doesNotMatch(JSON.stringify(constraint), /\$anchor/)
})

test("with thinking, the piece that closes the reply's call counts toward maxOutputTokens before the arguments are asked for", async () => {
  const notes = "Paris it is. "
  const fence =
    '```tool_call\n{"name": "get_weather", "arguments": {"city": "Paris"}}\n```'
  const answer = ['{"name":"get_weather",', '"arguments":', '{"city":"Paris"}}']
  // One piece of notes and one of reply, of four: two are left for the arguments.
  control.drafts = [[notes]]
  control.pieces = [fence]
  control.answers = [[...answer]]
  const chunks = await run({
    ...high,
    tools: [weather],
    modelOptions: { maxOutputTokens: 4 }
  })
  assert.equal(chunks.at(-1)?.finishReason, "tool_calls")
  assert.equal(
    usageOf(chunks.at(-1))?.completionTokens,
    measured(notes) -
      measured("") +
      measured(fence + answer[0] + answer[1]) -
      measured("")
  )
})

test("what the ask for a call's arguments reads counts in the step's prompt tokens: its prompt, and a new session's system prompt", async () => {
  const fence =
    '```tool_call\n{"name": "get_weather", "arguments": {"city": "Paris"]}\n```'
  control.pieces = [fence]
  control.answer = '{"name":"get_weather","arguments":{"city":"Paris"}}'
  // A thread's session: the ask is a clone's, which reads its prompt only, as the ask whether to call does.
  const kept = await run({ tools: [weather] })
  const [decision] = control.prompts.filter(deciding)
  assert.equal(
    usageOf(kept.at(-1))?.promptTokens,
    120 +
      measured(decision.input) +
      measured(undecided()[0].input) +
      measured(undecided()[1].input)
  )
  // No session kept: the ask is a new session's, which reads the system prompt again. The ask whether to
  // call is a clone's still: the step's session is unasked then.
  control.prompts = []
  const alone = await run({
    tools: [weather],
    threadId: "alone",
    promptCache: { retention: "none" }
  })
  assert.equal(
    usageOf(alone.at(-1))?.promptTokens,
    2 * (120 + measured(undecided()[0].input)) + measured(decision.input)
  )
})

test("a named anchor's pointer is a URI fragment: a name with a percent sign in it isn't read as another name", async () => {
  control.answers = [['{"name": "set_label", "arguments": {"label": "x"}}']]
  await run({
    tools: [
      {
        name: "set_label",
        description: "",
        inputSchema: {
          type: "object",
          properties: { label: { $ref: "#Text" } },
          $defs: {
            "foo%20bar": { $anchor: "Text", type: "string" },
            "foo bar": { type: "number" },
            "a/b~c#d": { $anchor: "Other", type: "boolean" }
          }
        }
      }
    ],
    toolChoice: { type: "tool", name: "set_label" }
  })
  const constraint = control.prompts[0].options.responseConstraint as {
    properties: { arguments: { properties: { label: { $ref: string } } } }
  }
  // As a validator reads it: percent-decoded, then each token unescaped.
  const resolved = decodeURIComponent(
    constraint.properties.arguments.properties.label.$ref.slice(2)
  )
    .split("/")
    .map((token) => token.replace(/~1/g, "/").replace(/~0/g, "~"))
    .reduce<unknown>(
      (node, key) => (node as Record<string, unknown> | undefined)?.[key],
      constraint
    )
  assert.deepEqual(resolved, { type: "string" })
})

test("toolChoice naming a tool the step doesn't offer fails before any session is made", async () => {
  const chunks = await run({
    tools: [weather],
    toolChoice: { type: "tool", name: "update" }
  })
  const error = chunks.at(-1)
  assert.equal(error?.type, "RUN_ERROR")
  assert.match(
    (error?.error as { message?: string } | undefined)?.message ?? "",
    /"update".*get_weather/
  )
  assert.equal(control.creates.length, 0, "no session")
  assert.equal(control.prompts.length, 0, "no prompt")
  // No tools at all: the same.
  const none = await run({
    threadId: "none",
    toolChoice: { type: "tool", name: "update" }
  })
  assert.equal(none.at(-1)?.type, "RUN_ERROR")
  assert.equal(control.prompts.length, 0)
})

test("a forced reply that isn't a call fails the step and ends the reply's clone", async () => {
  for (const [threadId, answer] of [
    ["not JSON", "not JSON"],
    ["another tool", '{"name": "get_time", "arguments": {}}']
  ]) {
    Object.assign(control, { clones: [], ended: [], answers: [[answer]] })
    const chunks = await run({
      tools: [weather],
      toolChoice: { type: "tool", name: "get_weather" },
      threadId
    })
    assert.equal(chunks.at(-1)?.type, "RUN_ERROR")
    assert.ok(!chunks.some((c) => c.type === "TOOL_CALL_END"), "no call")
    assert.ok(
      control.ended.includes(control.clones[0]),
      "the reply's clone ends"
    )
  }
})

test("a call in a fence the draft leaves open is the step's too; a call to a tool the step doesn't offer is notes", async () => {
  control.drafts = [
    [
      "Checking. ",
      '```tool_call\n{"name": "get_weather", "arguments": {"city": "Paris"}}'
    ]
  ]
  const open = await run({ ...high, tools: [weather] })
  assert.equal(reasoningIn(open), "Checking.")
  assert.equal(
    open.find((c) => c.type === "TOOL_CALL_END")?.toolCallName,
    "get_weather"
  )
  assert.equal(undecided().length, 2, "the draft, and the arguments")

  const other = '```tool_call\n{"name": "get_time", "arguments": {}}\n```'
  Object.assign(control, { prompts: [], drafts: [["Checking. ", other]] })
  const notes = await run({ ...high, threadId: "other", tools: [weather] })
  assert.equal(reasoningIn(notes), "Checking. " + other)
  assert.ok(!notes.some((c) => c.type === "TOOL_CALL_END"))
  assert.equal(textIn(notes), "Hello there")
  assert.equal(undecided().length, 2, "the reply follows")
})

test("with the browser's own tool use, a call the draft makes is the step's, with its id", async () => {
  await withToolUse(async () => {
    control.drafts = [
      [
        "Let me check. ",
        {
          type: "tool-call",
          value: new FakeToolCall({
            callId: "d1",
            name: "get_weather",
            arguments: { city: "Paris" }
          })
        }
      ]
    ]
    const chunks = await run({ ...high, tools: [weather] })
    assert.equal(reasoningIn(chunks), "Let me check.")
    const call = chunks.find((c) => c.type === "TOOL_CALL_END")
    assert.equal(call?.toolCallId, "d1")
    assert.equal(call?.toolCallName, "get_weather")
    assert.equal(chunks.at(-1)?.finishReason, "tool_calls")
    assert.equal(control.prompts.length, 1, "no reply prompt")
  })
})

test("maxOutputTokens covers the notes and the reply together", async () => {
  // The notes' three pieces leave the reply two.
  control.drafts = [NOTES]
  control.pieces = Array.from({ length: 10 }, () => "word ")
  const chunks = await run({ ...high, modelOptions: { maxOutputTokens: 5 } })
  assert.equal(reasoningIn(chunks), "Needs the weather.")
  assert.equal(
    chunks.filter((c) => c.type === "TEXT_MESSAGE_CONTENT").length,
    2
  )
  assert.equal(chunks.at(-1)?.finishReason, "length")

  // Notes that reach the cap are cut there, and nothing is replied.
  Object.assign(control, { prompts: [], clones: [], drafts: [NOTES] })
  const cut = await run({
    ...high,
    threadId: "cut",
    modelOptions: { maxOutputTokens: 2 }
  })
  assert.equal(reasoningIn(cut), "Needs the")
  assert.equal(textIn(cut), "")
  assert.equal(cut.at(-1)?.finishReason, "length")
  assert.equal(control.prompts.length, 1, "no reply prompt")
  assert.equal(control.clones.length, 1, "no clone for a reply")
})

test("budgetTokens stops the notes at that many streamed pieces, and the reply follows; a budget of none is no notes", async () => {
  control.drafts = [NOTES]
  const chunks = await run({
    reasoning: { level: "high", summary: true, budgetTokens: 2 }
  })
  assert.equal(reasoningIn(chunks), "Needs the")
  assert.equal(textIn(chunks), "Hello there")
  assert.equal(chunks.at(-1)?.finishReason, "stop")
  assert.deepEqual(control.prompts[1].input, keptReply(asked, "Needs the "))

  // The budget is the notes' alone: the output cap still covers both.
  Object.assign(control, {
    prompts: [],
    drafts: [NOTES],
    pieces: Array.from({ length: 10 }, () => "word ")
  })
  const both = await run({
    reasoning: { level: "high", summary: true, budgetTokens: 2 },
    threadId: "both",
    modelOptions: { maxOutputTokens: 5 }
  })
  assert.equal(reasoningIn(both), "Needs the")
  assert.equal(both.filter((c) => c.type === "TEXT_MESSAGE_CONTENT").length, 3)
  assert.equal(both.at(-1)?.finishReason, "length")

  Object.assign(control, {
    prompts: [],
    clones: [],
    appends: [],
    pieces: ["Hello ", "there"]
  })
  const none = await run({
    reasoning: { level: "high", summary: true, budgetTokens: 0 },
    threadId: "none"
  })
  assert.ok(!none.some((c) => c.type.startsWith("REASONING")))
  assert.equal(control.prompts.length, 1)
  assert.equal(control.clones.length, 1, "the reply's clone only: no draft's")
  assert.equal(control.prompts[0].session, control.clones[0])
  assert.deepEqual(control.prompts[0].input, [asked])
  assert.equal(control.appends.length, 0)
})

test("the notes' tokens are the reply's reasoning tokens; what the kept session held is cached on the next turn", async () => {
  const adapter = promptApiText("text")
  control.drafts = [NOTES, ["Tomorrow now."]]
  type Usage = ReturnType<typeof usageOf> & {
    completionTokensDetails?: { reasoningTokens?: number }
  }
  const first = usageOf((await step(adapter, [asked], high)).at(-1)) as Usage
  const reasoning = measured("Needs the weather.") - measured("")
  const reply = measured("Hello there") - measured("")
  assert.deepEqual(first?.completionTokensDetails, {
    reasoningTokens: reasoning
  })
  assert.equal(first?.completionTokens, reasoning + reply)
  // What the new session held, the reply's prompt (the message under the instruction, the notes and the message) and the draft's.
  assert.equal(
    first?.promptTokens,
    120 +
      measured(keptReply(asked, "Needs the weather.")) +
      measured([notesPrompt(asked)])
  )
  assert.equal(
    first?.promptTokensDetails,
    undefined,
    "a new session read all it holds"
  )

  Object.assign(control.sessions[0], { contextUsage: 300 })
  const second = [
    asked,
    { role: "assistant", content: "Hello there" },
    { role: "user", content: "And tomorrow?" }
  ]
  const next = usageOf((await step(adapter, second, high)).at(-1)) as Usage
  assert.deepEqual(
    next?.promptTokensDetails,
    { cachedTokens: 300 },
    "what the thread's session held isn't read again"
  )
  // The session reads what came before the new message (the first message and its reply, which were clones'), and the prompts
  // the rest: the reply's, the notes', and the message again where it was asked what it refers to.
  const tomorrow = second[2] as { role: string; content: string }
  assert.equal(
    next?.promptTokens,
    300 +
      measured([
        ...second.slice(0, 2),
        ...keptReply(tomorrow, "Tomorrow now.")
      ]) +
      measured([notesPrompt(tomorrow)]) +
      measured([tomorrow])
  )
})

test("an abort mid-draft ends the reasoning, then RUN_ERROR (code aborted): no reply, and the thread keeps its session", async () => {
  const controller = new AbortController()
  control.drafts = [NOTES]
  // At the third piece: the stream reads one ahead, so the first is out by then; nothing written after it is forwarded.
  control.beforePiece = (index) => {
    if (index === 2) controller.abort(new Error("stop"))
  }
  const adapter = promptApiText("text")
  const chunks = await step(adapter, [asked], {
    ...high,
    abortController: controller
  })
  assert.deepEqual(typesOf(chunks), [
    "RUN_STARTED",
    "REASONING_START",
    "REASONING_MESSAGE_START",
    "REASONING_MESSAGE_CONTENT",
    "REASONING_MESSAGE_END",
    "REASONING_END",
    "RUN_ERROR"
  ])
  assert.equal(
    (chunks.at(-1)?.error as { code?: string } | undefined)?.code,
    "aborted"
  )
  assert.equal(control.prompts.length, 1, "no reply prompt")
  assert.equal(control.destroyed, 1, "the draft's clone only")
  assert.equal(await adapter.contextUsage("thread"), 120)
})

test("empty notes are no reasoning, and the reply is just asked for", async () => {
  control.drafts = [[]]
  const chunks = await run(high)
  assert.ok(!chunks.some((c) => c.type.startsWith("REASONING")))
  assert.deepEqual(control.prompts[1].input, [
    asked,
    { role: "user", content: "Now reply." }
  ])
  assert.equal(textIn(chunks), "Hello there")
})

test("chat() takes reasoning for the model and streams its notes", async () => {
  control.drafts = [NOTES]
  const chunks: Array<Chunk> = []
  for await (const chunk of chat({
    adapter: promptApiText("text"),
    threadId: "chat-reasoning",
    messages: [{ role: "user", content: "Weather in Paris?" }],
    reasoning: { level: "high", budgetTokens: 64 },
    stream: true
  }))
    chunks.push(chunk as Chunk)
  assert.equal(reasoningIn(chunks), "Needs the weather.")
  assert.equal(textIn(chunks), "Hello there")
})

/** A structured answer as events, on `adapter`. */
async function structuredStream(
  adapter: ReturnType<typeof promptApiText>,
  extra: Record<string, unknown> = {}
) {
  const chunks: Array<Chunk> = []
  for await (const chunk of adapter.structuredOutputStream(structured(extra)))
    chunks.push(chunk as Chunk)
  return chunks
}
/** A RUN_ERROR's code, on the event and in its `error`. */
const errorCode = (chunk: Chunk | undefined) => [
  chunk?.code,
  (chunk?.error as { code?: string } | undefined)?.code
]

test("the instruction before a structured answer asks for the reasoning itself, ending with the answer, and nothing about tools", () => {
  assert.deepEqual(answerInstruction(), {
    role: "user",
    content:
      "Instructions:\nThe message above is from the user. Before replying to it, reason through the answer itself, step by step, in a few sentences, and end with the answer you'll give and why. Write only that. Don't write the reply yet."
  })
})

test("structured output with reasoning high: a clone drafts the notes, streamed as reasoning before the answer, and another answers under the schema with them", async () => {
  control.drafts = [NOTES]
  const adapter = promptApiText("text")
  const chunks = await structuredStream(adapter, high)
  assert.deepEqual(typesOf(chunks), [
    "RUN_STARTED",
    "REASONING_START",
    "REASONING_MESSAGE_START",
    "REASONING_MESSAGE_CONTENT",
    "REASONING_MESSAGE_CONTENT",
    "REASONING_MESSAGE_CONTENT",
    "REASONING_MESSAGE_END",
    "REASONING_END",
    "TEXT_MESSAGE_START",
    "TEXT_MESSAGE_CONTENT",
    "TEXT_MESSAGE_END",
    "CUSTOM",
    "RUN_FINISHED"
  ])
  assert.deepEqual(
    chunks
      .filter((c) => c.type === "REASONING_MESSAGE_CONTENT")
      .map((c) => c.delta),
    ["Needs", " the", " weather."],
    "as they're written, a space going out with the word after it"
  )
  assert.equal(textIn(chunks), '{"city":"Tokyo"}')
  const complete = chunks.find((c) => c.type === "CUSTOM")
  assert.equal(complete?.name, "structured-output.complete")
  assert.deepEqual(complete?.value, {
    object: { city: "Tokyo" },
    raw: '{"city":"Tokyo"}'
  })
  assert.equal(chunks.at(-1)?.finishReason, "stop")

  assert.deepEqual(
    control.appends,
    [{ input: [asked], session: control.sessions[0] }],
    "the message is the thread's session's, read once"
  )
  const [draft, answer] = control.prompts
  assert.equal(control.prompts.length, 2)
  assert.equal(draft.session, control.clones[0], "the draft is a clone's")
  assert.deepEqual(
    draft.input,
    [answerInstruction()],
    "the instruction alone: the clone holds the message"
  )
  assert.equal(
    "responseConstraint" in draft.options,
    false,
    "the notes aren't held to the schema"
  )
  assert.equal(
    answer.session,
    control.clones[1],
    "the answer is another clone's"
  )
  assert.deepEqual(answer.input, withWorkingNotes([], "Needs the weather."))
  assert.equal(answer.options.responseConstraint, schema)
  assert.equal(control.destroyed, 2, "the two clones, not the thread's session")

  // The notes are the answer's reasoning tokens; its prompt is the message, the notes and the draft's instruction.
  const usage = usageOf(chunks.at(-1)) as ReturnType<typeof usageOf> & {
    completionTokensDetails?: { reasoningTokens?: number }
  }
  const reasoning = measured("Needs the weather.") - measured("")
  assert.deepEqual(usage?.completionTokensDetails, {
    reasoningTokens: reasoning
  })
  assert.equal(
    usage?.completionTokens,
    reasoning + measured('{"city":"Tokyo"}') - measured("")
  )
  assert.equal(
    usage?.promptTokens,
    120 +
      measured([asked, notesMessage("Needs the weather.")]) +
      measured([answerInstruction()])
  )

  // The answer's clone read the notes, so it ended with the answer and the thread's session doesn't hold it:
  // the next step sends it, to a clone of that session.
  const next = [
    { role: "assistant", content: '{"city":"Tokyo"}' },
    { role: "user", content: "And tomorrow?" }
  ]
  await step(adapter, [asked, ...next])
  assert.equal(control.creates.length, 1, "the same session")
  assert.equal(control.prompts[2].session, control.clones[2])
  assert.equal(control.parents.get(control.clones[2]), control.sessions[0])
  assert.deepEqual(control.prompts[2].input, next)
})

test("structuredOutput() and chat() think first too; where the browser has no append, the clones read the step's messages themselves", async () => {
  control.drafts = [NOTES]
  const result = await promptApiText("text").structuredOutput(structured(high))
  assert.deepEqual(result.data, { city: "Tokyo" })
  assert.equal(control.prompts.length, 2, "the draft, then the answer")
  assert.deepEqual(
    control.prompts[1].input,
    withWorkingNotes([], "Needs the weather.")
  )
  assert.equal(
    (
      result.usage as
        { completionTokensDetails?: { reasoningTokens?: number } } | undefined
    )?.completionTokensDetails?.reasoningTokens,
    measured("Needs the weather.") - measured("")
  )

  Object.assign(control, { prompts: [], drafts: [NOTES] })
  const chunks: Array<Chunk> = []
  for await (const chunk of chat({
    adapter: promptApiText("text"),
    threadId: "chat-structured-reasoning",
    messages: [{ role: "user", content: "Weather in Paris?" }],
    outputSchema: schema,
    reasoning: "high",
    stream: true
  } as never) as unknown as AsyncIterable<Chunk>)
    chunks.push(chunk)
  assert.equal(reasoningIn(chunks), "Needs the weather.")
  const types = typesOf(chunks)
  assert.ok(
    types.indexOf("REASONING_END") < types.indexOf("TEXT_MESSAGE_START"),
    "the notes come before the answer"
  )
  assert.deepEqual(
    (
      chunks.find(
        (c) => c.type === "CUSTOM" && c.name === "structured-output.complete"
      )?.value as { object?: unknown }
    ).object,
    { city: "Tokyo" }
  )
  assert.equal(control.prompts.length, 2)
  assert.deepEqual(control.prompts[1].options.responseConstraint, schema)

  const append = FakeSession.prototype.append
  delete (FakeSession.prototype as { append?: unknown }).append
  try {
    Object.assign(control, { prompts: [], drafts: [NOTES] })
    await promptApiText("text").structuredOutput(structured(high))
    assert.deepEqual(control.prompts[0].input, [asked, answerInstruction()])
    assert.deepEqual(control.prompts[1].input, [
      asked,
      notesMessage("Needs the weather.")
    ])
    assert.equal(control.prompts[1].options.responseConstraint, schema)
  } finally {
    FakeSession.prototype.append = append
  }
})

test("chat() with tools and reasoning high: a structured answer after a tool's results is asked without notes, and its clone goes on as the thread's session, so the next step sends only what's new", async () => {
  const adapter = promptApiText("text")
  // The messages chat() gives the structured answer, to go on from.
  let finalized: Array<unknown> = []
  const structuredOutputStream = adapter.structuredOutputStream.bind(adapter)
  adapter.structuredOutputStream = (options) => {
    finalized = options.chatOptions.messages
    return structuredOutputStream(options)
  }
  // The first step's draft calls the tool; the second's notes are about its result, and the reply follows them.
  control.drafts = [
    [
      '```tool_call\n{"name": "get_weather", "arguments": {"city": "Paris"}}\n```'
    ],
    ["It is 20 degrees."]
  ]
  control.pieces = ["Sunny, 20 degrees."]
  const result = await chat({
    adapter,
    threadId: "chat-tools-structured-reasoning",
    messages: [asked],
    tools: [{ ...weather, execute: async () => ({ temperature: 20 }) }],
    outputSchema: schema,
    reasoning: "high"
  } as never)
  assert.deepEqual(result, { city: "Tokyo" })
  assert.equal(
    (finalized.at(-1) as { role?: string }).role,
    "tool",
    "the answer follows the tool's results"
  )
  // Without tools the answer's settings differ from the loop's, so the thread gets a session of its own for it.
  assert.equal(control.creates.length, 2)
  const answer = control.prompts.at(-1)
  assert.deepEqual(answer?.options.responseConstraint, schema)
  const answerer = control.clones.at(-1)
  assert.equal(
    answer?.session,
    answerer,
    "no notes: one clone, which answers the conversation itself"
  )
  assert.equal(
    answerer && control.parents.get(answerer),
    control.sessions[1],
    "a clone of the thread's new session"
  )
  assert.equal(
    (answer?.input as Array<unknown>).length,
    3,
    "the whole conversation"
  )
  assert.equal(
    control.ended.at(-1),
    control.sessions[1],
    "the session it was cloned from ends: the clone is the thread's"
  )
  assert.ok(answerer && !control.ended.includes(answerer))

  // That clone holds the answer and all before it, so a next step with its settings sends only the new message.
  const prompted = control.prompts.length
  const next = { role: "user", content: "And tomorrow?" }
  await step(
    adapter,
    [...finalized, { role: "assistant", content: '{"city":"Tokyo"}' }, next],
    { threadId: "chat-tools-structured-reasoning" }
  )
  assert.equal(control.creates.length, 2, "the same session")
  assert.equal(
    control.parents.get(control.prompts[prompted].session),
    answerer,
    "a clone of the answer's"
  )
  assert.deepEqual(control.prompts[prompted].input, [next])
})

test("structured output without reasoning, or with it off: one prompt under the schema, of a clone that goes on as the thread's session, and no draft", async () => {
  for (const extra of [{}, { reasoning: { level: "off", summary: true } }]) {
    Object.assign(control, { prompts: [], clones: [], ended: [] })
    const chunks = await structuredStream(promptApiText("text"), {
      ...extra,
      threadId: JSON.stringify(extra)
    })
    assert.deepEqual(typesOf(chunks), [
      "RUN_STARTED",
      "TEXT_MESSAGE_START",
      "TEXT_MESSAGE_CONTENT",
      "TEXT_MESSAGE_END",
      "CUSTOM",
      "RUN_FINISHED"
    ])
    assert.equal(textIn(chunks), '{"city":"Tokyo"}')
    assert.deepEqual(chunks.find((c) => c.type === "CUSTOM")?.value, {
      object: { city: "Tokyo" },
      raw: '{"city":"Tokyo"}'
    })
    assert.equal(control.prompts.length, 1)
    assert.equal(control.clones.length, 1, "the answer's clone only")
    assert.equal(control.prompts[0].session, control.clones[0])
    assert.equal(
      control.parents.get(control.clones[0]),
      control.sessions.at(-1),
      "a clone of the thread's session"
    )
    assert.deepEqual(control.prompts[0].input, [asked])
    assert.equal(control.prompts[0].options.responseConstraint, schema)
    assert.equal(control.appends.length, 0)
    assert.deepEqual(
      control.ended,
      [control.sessions.at(-1)],
      "the session it was cloned from ends; the thread keeps the clone"
    )
    const usage = usageOf(chunks.at(-1)) as ReturnType<typeof usageOf> & {
      completionTokensDetails?: unknown
    }
    assert.equal(usage?.promptTokens, 120 + measured([asked]))
    assert.equal(
      usage?.completionTokensDetails,
      undefined,
      "no reasoning tokens"
    )
  }
})

test("a structured answer's error keeps its code on RUN_ERROR, and through chat()", async () => {
  const runaway = [
    '{"cards":[{"name":"a"}',
    ...Array.from({ length: 20 }, () => "    \n"),
    "never read"
  ]
  control.answers = [runaway, runaway]
  const ran = await structuredStream(promptApiText("text"))
  assert.deepEqual(typesOf(ran), ["RUN_STARTED", "RUN_ERROR"])
  assert.deepEqual(errorCode(ran.at(-1)), ["runaway", "runaway"])
  assert.match(String(ran.at(-1)?.message), /whitespace without end/)

  // An answer that isn't JSON is TanStack's parse failure.
  control.answer = "Tokyo"
  const unparsed = await structuredStream(promptApiText("text"))
  assert.deepEqual(errorCode(unparsed.at(-1)), [
    "structured-output-parse-failed",
    "structured-output-parse-failed"
  ])
  control.answer = '{"city":"Tokyo"}'

  // The browser's own failure has no code of ours.
  control.promptFailure = new DOMException(
    "unsupported schema",
    "NotSupportedError"
  )
  const failed = await structuredStream(promptApiText("text"))
  assert.equal(failed.at(-1)?.type, "RUN_ERROR")
  assert.equal(failed.at(-1)?.message, "unsupported schema")
  assert.deepEqual(errorCode(failed.at(-1)), [undefined, undefined])
  control.promptFailure = undefined

  control.answers = [runaway, runaway]
  await assert.rejects(
    chat({
      adapter: promptApiText("text"),
      threadId: "chat-runaway",
      messages: [{ role: "user", content: "Largest city?" }],
      outputSchema: schema
    }),
    (e: Error & { code?: string }) =>
      e.code === "runaway" && /whitespace without end/.test(e.message)
  )
})

test("maxOutputTokens covers the notes and the structured answer together; notes that reach it fail with code length", async () => {
  // The notes' three pieces leave the answer two: its JSON is cut short.
  control.drafts = [NOTES]
  control.answers = [['{"city":', ' "Tok', 'yo"}']]
  const cut = await structuredStream(promptApiText("text"), {
    ...high,
    modelOptions: { maxOutputTokens: 5 }
  })
  assert.equal(reasoningIn(cut), "Needs the weather.")
  assert.deepEqual(typesOf(cut).slice(-2), ["REASONING_END", "RUN_ERROR"])
  assert.deepEqual(errorCode(cut.at(-1)), ["length", "length"])
  assert.match(String(cut.at(-1)?.message), /cut off at maxOutputTokens \(5\)/)
  assert.equal(
    (control.prompts[1].options.signal as AbortSignal).aborted,
    true,
    "the answer was stopped at its second piece"
  )

  // Notes that reach the cap are cut there, and no answer is asked for.
  Object.assign(control, {
    prompts: [],
    clones: [],
    drafts: [NOTES],
    answers: []
  })
  const capped = await structuredStream(promptApiText("text"), {
    ...high,
    threadId: "capped",
    modelOptions: { maxOutputTokens: 2 }
  })
  assert.equal(reasoningIn(capped), "Needs the")
  assert.deepEqual(errorCode(capped.at(-1)), ["length", "length"])
  assert.match(
    String(capped.at(-1)?.message),
    /working notes used up maxOutputTokens \(2\)/
  )
  assert.equal(control.prompts.length, 1, "the draft's prompt only")
  assert.equal(control.clones.length, 1, "no clone for an answer")

  // With room for both, the budget ends the notes and the answer follows.
  Object.assign(control, { prompts: [], drafts: [NOTES] })
  const result = await promptApiText("text").structuredOutput(
    structured({
      reasoning: { level: "high", summary: true, budgetTokens: 2 },
      threadId: "budget"
    })
  )
  assert.deepEqual(result.data, { city: "Tokyo" })
  assert.deepEqual(control.prompts[1].input, withWorkingNotes([], "Needs the "))
})

test("a call in a fence the token cap leaves open isn't repaired: cut mid-number, it would run with another number", async () => {
  const days = {
    name: "get_forecast",
    description: "Forecast",
    inputSchema: { type: "object", properties: { days: { type: "number" } } }
  }
  control.pieces = [
    "```tool_call\n",
    '{"name": "get_forecast", "arguments": {"days": 1',
    "0}}\n```"
  ]
  const cut = await run({ tools: [days], modelOptions: { maxOutputTokens: 2 } })
  assert.ok(!cut.some((c) => c.type === "TOOL_CALL_END"), "no call")
  assert.equal(cut.at(-1)?.finishReason, "length")
  assert.equal(
    textIn(cut),
    '```tool_call\n{"name": "get_forecast", "arguments": {"days": 1'
  )
  // The model's own end, short of the same brackets, is the call.
  control.pieces = [
    "```tool_call\n",
    '{"name": "get_forecast", "arguments": {"days": 1'
  ]
  const ended = await run({ tools: [days], threadId: "ended" })
  assert.deepEqual(ended.find((c) => c.type === "TOOL_CALL_END")?.input, {
    days: 1
  })
})

test("a call in a fence the notes' budget leaves open isn't repaired either", async () => {
  control.drafts = [
    ["```tool_call\n", '{"name": "get_weather", "arguments": {"city": "Par"}']
  ]
  const chunks = await run({
    reasoning: { level: "high", summary: true, budgetTokens: 2 },
    tools: [weather]
  })
  assert.ok(!chunks.some((c) => c.type === "TOOL_CALL_END"), "no call")
  assert.equal(
    chunks.at(-1)?.finishReason,
    "stop",
    "the reply follows the notes"
  )
})

test("clones report an overflow to onContextOverflow too: a reply after a tool's results is a clone's", async () => {
  const overflows: Array<string> = []
  control.beforePiece = () => {
    if (unasked().length > 0 && overflows.length === 0)
      unasked().at(-1)?.dispatchEvent(new Event("contextoverflow"))
  }
  await run(
    {
      tools: [weather],
      messages: [
        { role: "user", content: "Weather in Paris?" },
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
        { role: "tool", toolCallId: "c1", content: '{"temperature":20}' }
      ]
    },
    { onContextOverflow: (event) => overflows.push(event.type) }
  )
  assert.equal(undecided()[0].session, unasked()[0])
  assert.deepEqual(overflows, ["contextoverflow"])
})

test("a call read at the reply's end isn't what the thread keeps: the reply's clone ends, the thread's session goes on, and the next step sends the call as read", async () => {
  const adapter = promptApiText("text")
  const asked = { role: "user", content: "Weather in Paris?" }
  control.pieces = [
    "```tool_call\n",
    '{"name": "get_weather", "arguments": {"city": "Paris"}'
  ]
  control.answer = '{"city":"Paris"}'
  const chunks = await step(adapter, [asked], { tools: [weather] })
  const end = chunks.find((c) => c.type === "TOOL_CALL_END")
  assert.deepEqual(end?.input, { city: "Paris" })
  assert.equal(
    (undecided()[0].options.signal as AbortSignal).aborted,
    false,
    "the reply ran to its end"
  )
  assert.equal(undecided()[0].session, unasked()[0])
  assert.deepEqual(
    endedUnasked(),
    [unasked()[0]],
    "the clone holds the call as the model wrote it, so it ends; the thread's session isn't closed"
  )
  control.pieces = ["Sunny."]
  const id = String(end?.toolCallId)
  await step(
    adapter,
    [
      asked,
      {
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id,
            type: "function",
            function: { name: "get_weather", arguments: '{"city":"Paris"}' }
          }
        ]
      },
      { role: "tool", toolCallId: id, content: '{"temperature":20}' }
    ],
    { tools: [weather] }
  )
  assert.equal(control.creates.length, 1, "the same session")
  const sent = control.appends[0].input as Array<{
    role: string
    content: string
  }>
  // The thread's session read nothing of the first step: it reads the question, the call as read and its result.
  assert.equal(control.appends.length, 1)
  assert.equal(control.appends[0].session, control.sessions[0])
  assert.deepEqual(
    sent.map((m) => m.role),
    ["user", "assistant", "user"]
  )
  assert.deepEqual(sent[0], asked)
  assert.equal(
    sent[1].content,
    `\`\`\`tool_call\n{"name":"get_weather","arguments":{"city":"Paris"}}\n\`\`\``,
    "the call as read"
  )
  assert.match(sent[2].content, /```tool_result/)
  assert.equal(control.parents.get(unasked()[1]), control.sessions[0])
  assert.ok(!endedUnasked().includes(control.sessions[0]))

  // A whole call in a fence left open (Edge's Aion) is read at the reply's end too: the clone holds it without
  // its id, so it ends as well, and the thread's session goes on.
  Object.assign(control, { creates: [], sessions: [], clones: [], ended: [] })
  control.pieces = [
    "```tool_call\n",
    '{"name": "get_weather", "arguments": {"city": "Paris"}}'
  ]
  const whole = await step(adapter, [asked], {
    tools: [weather],
    threadId: "whole"
  })
  assert.equal(whole.at(-1)?.finishReason, "tool_calls")
  assert.equal(control.creates.length, 1)
  assert.deepEqual(endedUnasked(), [unasked()[0]])
  assert.equal(await adapter.contextUsage("whole"), 120, "kept for the thread")
})

test("promptCache retention none: a step after a tool's results asks the step's own session for the reply, with no clone", async () => {
  await run({
    tools: [weather],
    promptCache: { retention: "none" },
    messages: [
      { role: "user", content: "Weather in Paris?" },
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
      { role: "tool", toolCallId: "c1", content: '{"temperature":20}' }
    ]
  })
  assert.equal(unasked().length, 0)
  assert.equal(control.appends.length, 0)
  assert.equal(undecided()[0].session, control.sessions[0])
  const input = undecided()[0].input as Array<{
    role: string
    content: string
  }>
  assert.deepEqual(
    input.map((m) => m.role),
    ["user", "assistant", "user", "user"]
  )
  assert.deepEqual(input.at(-1), { role: "user", content: "Now reply." })
})
