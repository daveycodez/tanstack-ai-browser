/**
 * A TanStack AI text adapter for Apple's on-device model, through the
 * Foundation Models framework itself: the Capacitor plugin on iOS, or any
 * host that implements `AfmNative`. Hand it to `chat()` like any
 * other adapter: `chat()` runs the tools and the agent loop, and each
 * `chatStream` call here is one step of the model, streamed as AG-UI events.
 *
 * Tools are the framework's own, so the model's arguments always fit their
 * parameters, and it calls several at once. The framework runs a tool in the
 * middle of a response; here the call is reported to `chat()` (the step ends
 * with `tool_calls`) while the native response waits, and the next step hands
 * it the results: the response goes on where it was, without the session
 * reading the conversation again.
 *
 * Each thread (`threadId`) keeps a session: a step prompts it with only the
 * new message. A conversation that changed (an edit, other tools, a new
 * system prompt) starts a new session from the messages.
 *
 * With `reasoning: "high"`, a step that answers a message drafts working
 * notes before its reply (`reasoning.ts`), in the thread's own session, so
 * what the session has read is reused from turn to turn.
 */
import { buildBaseUsage, EventType, normalizeSystemPrompts } from "@tanstack/ai"
import type {
  AdapterYieldChunk,
  ModelMessage,
  TextOptions,
  TokenUsage,
  Tool
} from "@tanstack/ai"
import { resolveReasoning } from "@tanstack/ai/adapter-internals"
import { BaseTextAdapter } from "@tanstack/ai/adapters"
import type {
  StructuredOutputOptions,
  StructuredOutputResult
} from "@tanstack/ai/adapters"

import {
  callsWithoutControlTokens,
  controlTokenFilter,
  controlTokensIn,
  withoutControlTokens
} from "./control-tokens.js"
import { contentText, toNativeMessages, withToolsAsText } from "./messages.js"
import { AFM_MODEL_REASONING } from "./model-meta.js"
import type { AfmChatModel, AfmModelReasoningByName } from "./model-meta.js"
import { Afm } from "./native.js"
import type {
  AfmGuardrails,
  AfmNative,
  AfmSampling,
  NativeEvent,
  NativeGenerationSchema,
  NativeMessage,
  NativeSchema,
  NativeUsage,
  UnavailableReason
} from "./native.js"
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
import { answerIn, jsonAsk, underLabel } from "./repair.js"
import { toNativeSchema } from "./schema.js"
import * as SystemLanguageModel from "./system-language-model.js"
import { TURN_HEADER, turnBoundary } from "./turn-boundary.js"
import {
  distinctCalls,
  NO_ARGUMENTS_KEY,
  WrittenCallStream
} from "./written-calls.js"
import type { WrittenCall } from "./written-calls.js"

export type AfmConfig = {
  /**
   * The native side. By default `window.afm` where a host put it there
   * (Electron, with `serveAfm()` in the main process), else the Capacitor
   * plugin (`Afm`).
   */
  native?: AfmNative
  /**
   * Apple's guardrails: "default" (the default), or "permissiveContentTransformations",
   * for text the default ones block out of context, such as a card game's card
   * names. A request's `modelOptions.guardrails` overrides it.
   */
  guardrails?: AfmGuardrails
  /**
   * How responses pick their tokens: "greedy", `{ topK, seed? }` or `{ topP, seed? }`.
   * Left out, Apple's default. A request's `modelOptions.sampling` overrides it.
   * "greedy" steadies short answers such as structured output's small enums.
   */
  sampling?: AfmSampling
  /**
   * Whether structured output's schema is written into the model's prompt
   * (Apple's `includeSchemaInPrompt`): true by default. False leaves it out,
   * which saves its tokens on every call (about 450 for DeckGen's schemas);
   * the framework still holds the answer to the schema, but the model doesn't
   * read its field names or allowed values (nor described enum values), so
   * the prompt should name them. A request's `modelOptions` overrides it.
   */
  includeSchemaInPrompt?: boolean
  /**
   * Whether a thinking turn's notes come out of the session once its reply is
   * done (`chat({ reasoning })`): true by default. A later turn then reads the
   * conversation as a chat history without reasoning does. Taking them out
   * costs the cache of the turn they were in: the next turn reads that turn
   * again, and what came before it stays cached (on a Mac, 232 of 457 prompt
   * tokens cached at a chat's third turn, against 490 of 614 with them left
   * in; a whole turn took about 4 seconds either way). False leaves them in.
   */
  trimThinking?: boolean
  /**
   * How long, in milliseconds, a response may go without sending anything before it's stopped (see
   * `STALL_TIMEOUT`): 60,000 by default. A chat step that has sent nothing yet is then asked once more, in a new
   * session; otherwise the request fails with the code "stalled". Tool calls and structured answers come once
   * they're whole, so this should be longer than the model takes to write the longest one expected. 0 turns it off.
   */
  stallTimeout?: number
}

/** Per-call `modelOptions`: the response's sampling and length, and the guardrails. */
export type AfmTextModelOptions = {
  temperature?: number
  /** Most tokens to generate. */
  maximumResponseTokens?: number
  /** Apple's guardrails for this request's session, over the adapter's `guardrails`. */
  guardrails?: AfmGuardrails
  /** How this response picks its tokens, over the adapter's `sampling`. */
  sampling?: AfmSampling
  /** Whether this structured answer's schema is written into the prompt, over the adapter's `includeSchemaInPrompt`. */
  includeSchemaInPrompt?: boolean
}

export type Availability =
  "unavailable" | "downloadable" | "downloading" | "available"

type MetadataByModality = {
  text: unknown
  image: unknown
  audio: unknown
  video: unknown
  document: unknown
}

/** The error `EventQueue.next` throws when nothing came in time (see `STALL_TIMEOUT`). */
const stallError = (timeout: number) =>
  Object.assign(new Error(`The model sent nothing for ${timeout / 1000} s`), {
    code: "stalled"
  })

const stalled = (error: unknown) =>
  (error as { code?: unknown } | undefined)?.code === "stalled"

/** Events of one native response, as they come. */
class EventQueue {
  private readonly events: Array<NativeEvent> = []
  private wake: (() => void) | undefined

  /** `timeout`: how long `next` waits for an event before it throws `stallError` (0: as long as it takes). */
  constructor(private readonly timeout = 0) {}

  push(event: NativeEvent) {
    this.events.push(event)
    this.wake?.()
    this.wake = undefined
  }

  async next(
    signal: AbortSignal | undefined,
    timeout = this.timeout
  ): Promise<NativeEvent> {
    // Stopped: not even an event already here (a buffered done) goes out.
    signal?.throwIfAborted()
    const until = timeout > 0 ? Date.now() + timeout : Infinity
    while (this.events.length === 0) {
      signal?.throwIfAborted()
      const left = until - Date.now()
      if (left <= 0) throw stallError(timeout)
      await new Promise<void>((resolve, reject) => {
        let timer: ReturnType<typeof setTimeout> | undefined
        const abort = () => {
          clearTimeout(timer)
          reject(signal?.reason ?? new DOMException("Aborted", "AbortError"))
        }
        this.wake = () => {
          clearTimeout(timer)
          signal?.removeEventListener("abort", abort)
          resolve()
        }
        // Woken without an event: the loop finds the time up.
        if (left !== Infinity)
          timer = setTimeout(() => {
            const wake = this.wake
            this.wake = undefined
            wake?.()
          }, left)
        signal?.addEventListener("abort", abort, { once: true })
      })
    }
    return this.events.shift() as NativeEvent
  }
}

/** A thread's native session, and its response in progress (waiting at tool calls). */
type Thread = {
  sessionId: string
  settings: string
  /** The session's tools that take no arguments and were given a key (see `keyedParameters`): their calls get `{}`. */
  keyed?: ReadonlySet<string>
  /** The conversation the session holds, by message key. */
  seen: Array<string>
  turn: number
  /** The response in progress: set from `respond` until `done` or an error. */
  queue: EventQueue | undefined
  /** The response's text as the native side wrote it, over all its steps: what was shown and any text held back. */
  native: string
  /** Tool calls reported to `chat()` that wait for results. */
  waiting: Set<string>
  busy: boolean
  /** Let go by `destroyThread()` while a step was using it: the session ends with the step. */
  released?: boolean
  /**
   * A thinking turn, until its reply is done: how many prompts the session's
   * conversation has for it (each time it thought, the notes' and the ask for
   * the reply, or one holding the notes), and the user's message they stand for
   * (none for a turn that began with a tool's result).
   */
  thought?: {
    prompts: number
    message: string | undefined
    /** Notes that stand before the turn's first prompt, their own prompt taken out (`rewriteResponse`). */
    notes?: number
  }
  /** Calls waiting for results whose control tokens came out: their arguments as `chat()` got them, by call id. */
  repaired: Map<string, string>
  /**
   * Results this turn handed to the session with notes after them (see the
   * notes about a tool's results): each one's output as the tool gave it, by
   * call id, put back in its place once the turn's reply is done.
   */
  handed: Map<string, string>
  /**
   * Whether the response under way answers `callSchema`: a call it must make where the framework can't make it.
   * The response's, not a step's: one that calls a tool first goes on in the step with the result, and its answer
   * is still the call.
   */
  forced?: boolean
  /** The `maximumResponseTokens` of the response under way: one asked again (see `FORCED_CALL_RETRIES`, `CONTEXT_FULL`) gets the same. */
  tokens?: number
}

/** A native side that changes no session's conversation (see `AfmTextAdapter.able`). */
const NONE = { edits: false, restores: false, retexts: false, removes: false }

/** A message, as the session holds it: an assistant's text and its tool calls (ids, names, arguments). */
const messageKey = (m: ModelMessage) =>
  m.role === "assistant"
    ? JSON.stringify([
        "assistant",
        contentText(m.content).trim(),
        (m.toolCalls ?? []).map((call) => [
          call.id,
          call.function.name,
          call.function.arguments
        ])
      ])
    : JSON.stringify([m.role, contentText(m.content), m.toolCallId ?? null])

/** A tool's arguments as the framework takes them: its input schema, `{ type: "object" }` where it gives none. */
const parametersOf = (tool: Tool): NativeGenerationSchema =>
  toNativeSchema(
    tool.inputSchema ?? { type: "object", properties: {} },
    tool.name
  )

/** Keys beside a `$ref` that declare nothing about the value: the schema's own definitions and annotations. */
const REF_ANNOTATIONS = new Set([
  "$ref",
  "$defs",
  "definitions",
  "$schema",
  "$id",
  "$comment",
  "title",
  "description",
  "default",
  "examples",
  "deprecated",
  "readOnly",
  "writeOnly"
])

/**
 * A JSON Schema's root, through `$ref`s to its `$defs` (or `definitions`). Undefined where a `$ref` has anything
 * beside it that declares more (properties, constraints): the root is then more than what it references.
 */
function schemaRoot(schema: unknown): unknown {
  const isRecord = (v: unknown): v is Record<string, unknown> =>
    typeof v === "object" && v !== null && !Array.isArray(v)
  if (!isRecord(schema)) return schema
  const defs = {
    ...(isRecord(schema.definitions) ? schema.definitions : {}),
    ...(isRecord(schema.$defs) ? schema.$defs : {})
  }
  let at: unknown = schema
  for (
    let depth = 0;
    depth < 32 && isRecord(at) && typeof at.$ref === "string";
    depth++
  ) {
    if (Object.keys(at).some((key) => !REF_ANNOTATIONS.has(key)))
      return undefined
    const target = /^#\/(?:\$defs|definitions)\/(.+)$/.exec(at.$ref)?.[1]
    if (target === undefined) return undefined
    at = defs[target]
  }
  return at
}

/**
 * Whether a tool takes no arguments: its input schema (none, or its root through `$ref`s) is one of the shapes that
 * declare none, and the framework gets it as an object with no properties. Those shapes: `type: "object"` (or no
 * type), `properties` empty or left out, `additionalProperties: false` or left out, `required` empty or left out,
 * and annotations. Any other keyword (`propertyNames`, `patternProperties`, `minProperties`, `anyOf`, ...) may
 * declare an argument, so the arguments stay for the tool's schema to check.
 */
const takesNoArguments = (tool: Tool) => {
  const root = schemaRoot(
    tool.inputSchema ?? { type: "object", properties: {} }
  )
  if (typeof root !== "object" || root === null || Array.isArray(root))
    return false
  const json = root as Record<string, unknown>
  const empty = (value: unknown) =>
    value === undefined ||
    (Array.isArray(value)
      ? value.length === 0
      : typeof value === "object" &&
        value !== null &&
        Object.keys(value).length === 0)
  const known = Object.entries(json).every(([key, value]) => {
    if (key === "type") return value === "object"
    if (key === "properties" || key === "required") return empty(value)
    if (key === "additionalProperties") return value === false
    return REF_ANNOTATIONS.has(key) && key !== "$ref"
  })
  return known && emptyObjectOf(parametersOf(tool)) !== undefined
}

/** The object with no properties a native schema's root is, or names. */
const emptyObjectOf = (parameters: NativeGenerationSchema) => {
  const { root, definitions } = parameters
  const object =
    root.kind === "reference"
      ? definitions.find((d) => d.kind === "object" && d.name === root.name)
      : root
  return object?.kind === "object" && object.properties.length === 0
    ? object
    : undefined
}

/**
 * The arguments of a tool that takes none (see `takesNoArguments`), as the framework gets them before iOS/macOS 27:
 * the object with no properties (the root, or the definition a root reference names, which stays a reference: the
 * same type at the root too is a duplicate the framework refuses) with one optional string property,
 * `NO_ARGUMENTS_KEY`. The call reaches chat() with `{}`.
 */
const keyedParameters = (tool: Tool): NativeGenerationSchema => {
  const parameters = parametersOf(tool)
  const object = emptyObjectOf(parameters)
  if (!object) return parameters
  const keyed: NativeSchema = {
    ...object,
    properties: [
      { name: NO_ARGUMENTS_KEY, optional: true, schema: { kind: "string" } }
    ]
  }
  return parameters.root.kind === "reference"
    ? {
        ...parameters,
        definitions: parameters.definitions.map((d) =>
          d === object ? keyed : d
        )
      }
    : { ...parameters, root: keyed }
}

function offeredTools(
  options: TextOptions<AfmTextModelOptions>
): ReadonlyArray<Tool> {
  const { toolChoice, tools = [] } = options
  if (toolChoice === "none") return []
  if (typeof toolChoice === "object")
    return tools.filter((tool) => tool.name === toolChoice.name)
  return tools
}

/** The framework's tool-calling mode for a step: "required" when a tool must be called ("required", or the one tool named). */
const toolCallingModeOf = (options: TextOptions<AfmTextModelOptions>) =>
  options.toolChoice === "required" || typeof options.toolChoice === "object"
    ? ("required" as const)
    : undefined

/**
 * The schema of a call to one of `tools`: `{ name, arguments }`, the arguments held
 * to the tool's own schema; with more than one tool, a call to any of them. For a
 * step that must call a tool where the framework has no tool-calling mode to hold
 * the model to one (before iOS/macOS 27): its answer is the call, as the Prompt API
 * and ML Kit adapters force calls. Without it, AFM 2 Core (an iPad Pro, iOS 26)
 * answered DeckGen's "can you add one?" under `toolChoice: "required"` by asking
 * which card, 3 times in 3, calling nothing.
 */
function callSchema(
  tools: ReadonlyArray<Tool>
): NativeGenerationSchema | undefined {
  if (tools.length === 0) return undefined
  const definitions: Array<NativeSchema> = []
  const calls = tools.map((tool, index): NativeSchema => {
    const args = toNativeSchema(
      tool.inputSchema ?? { type: "object", properties: {} },
      tool.name
    )
    // Every type of a tool's, nested ones and its definitions included, under a name of the tool's own: the
    // framework resolves types by name, and two tools' `$defs.Item` (or their `Item.details`) are two types.
    // References name definitions, which are renamed alike. ("c1_" can't begin a name of "c11_"'s.)
    const own = (name: string) => `c${index}_${name}`
    const rename = (schema: NativeSchema): NativeSchema => {
      switch (schema.kind) {
        case "reference":
          return { ...schema, name: own(schema.name) }
        case "object":
          return {
            ...schema,
            name: own(schema.name),
            properties: schema.properties.map((p) => ({
              ...p,
              schema: rename(p.schema)
            }))
          }
        case "anyOf":
          return {
            ...schema,
            name: own(schema.name),
            choices: schema.choices.map(rename)
          }
        case "array":
          return { ...schema, items: rename(schema.items) }
        default:
          return schema
      }
    }
    definitions.push(...args.definitions.map(rename))
    return {
      kind: "object",
      name: `${tool.name}Call`,
      properties: [
        {
          name: "name",
          optional: false,
          schema: { kind: "string", constant: tool.name }
        },
        { name: "arguments", optional: false, schema: rename(args.root) }
      ]
    }
  })
  return {
    root:
      calls.length === 1
        ? (calls[0] as NativeSchema)
        : { kind: "anyOf", name: "ToolCall", choices: calls },
    definitions
  }
}

/**
 * How many times a forced call (see `callSchema`) is asked again when the framework fails to decode its answer
 * (`decodingFailure`), before the step fails with that error. Uncapped calls only: on iOS 26 a capped one's failure
 * comes as "length" (see the bridge's `run`).
 */
const FORCED_CALL_RETRIES = 2

/**
 * How many calls in a row may repeat earlier ones of their batch, name and arguments, before the native side ends the
 * response as "repeatedCalls" and the step makes each different call once. A batch comes once it's whole, so one that
 * never ends is silent: AFM 3 Core (an iPhone, iOS 27), asked by an app with ten tools, nine of them without
 * parameters, to "put in a lightning bolt and then take it back out", at times wrote `editCards {}` and then `undo {}`
 * until the context was full, 695 calls in 153 seconds. At that rate this many take about 5. A batch that ends with
 * more is made as it is: this is checked while it's written. When the adapter can tell chat() may run some of the
 * different calls without the others (see `recovered`), none is made: with no text sent, the step asks once more, as
 * for a full context.
 */
const REPEATED_CALLS = 24

/**
 * The codes of a response that filled the context: iOS/macOS 27's, and 26's. With nothing sent by then, the step asks
 * once more, of a new session: a native side without `maximumRepeatedCalls` ends a batch that never ends this way.
 */
const CONTEXT_FULL: ReadonlySet<string> = new Set([
  "contextSizeExceeded",
  "exceededContextWindowSize"
])

/**
 * How long a response may send nothing before it's stopped, by default (`AfmConfig.stallTimeout`). A chat step that
 * has sent nothing yet is asked once more, of a new session, as for a full context; otherwise it fails as "stalled".
 *
 * In December 2026 an app's agent step that had to call its one tool (DeckGen's `addCardsByDescription`, for "add a
 * red creature with 20 power that costs one mana", `toolChoice: "required"`) at times sent nothing at all, about 1
 * run in 5 to 10 on AFM 3 Core (an iPhone, iOS 27): no text, call or error for over 300 seconds. Calls come once
 * they're whole, so a call the model never ends is silent until the context is full, minutes later (see
 * `REPEATED_CALLS`, `NOTES_TOKENS`), and `maximumRepeatedCalls` only ends a batch of repeated calls, not one call
 * whose arguments run on: guided generation doesn't bound an integer's digits (AFM 3 Core Advanced on a Mac took
 * "add 99999999999999999999999999999999999999999999999999 red creatures" as `"quantity": 1e+50`, 4 times in 6), nor a
 * string's length. A response that stops making progress at all is silent for good.
 *
 * Stopped (the session ended), the Mac's response stopped writing at once, and a new session's first token came 0.37 s
 * later. The same Mac wrote one call of 2,322 characters of arguments (521 tokens) in 11.6 s: a minute is more than
 * a call or a structured answer takes, and much less than a full context.
 */
const STALL_TIMEOUT = 60_000

/**
 * Whether a response failed for the system underneath the framework: an error that is none of the framework's own
 * cases (the bridge's "systemError"), not one it names (a guardrail, the context, the language, a rate limit, a
 * timeout, its assets). A chat step that has sent nothing yet is then asked once more, of a new session, as for a
 * full context, while the model still says it can run (see `canRun`), and a structured answer is asked again too.
 *
 * In December 2026 DeckGen's reply after its agent had emptied a deck failed on AFM 3 Core (an iPhone, iOS 27), 11
 * seconds in, with Apple's generic "FoundationModels.LanguageModelError error -1", over another -1, over
 * ModelManagerServices' ModelManagerError 1041 (undocumented; Apple's forums show others, 1026 and 1019, under the same
 * -1). The same test then passed 8 times in 8. The codes under it aren't read: Apple documents none of them, and
 * those that mean the model can't run (1026, "no underlying assets") show in its availability.
 */
const systemFailure = (error: { code?: unknown }) =>
  error.code === "systemError"

/**
 * How long a stalled response's native side is given to say what it was doing once it's stopped, at most the stall's
 * own timeout (see `stopStalled`). The Mac's stopped at once.
 */
const STALL_ACCOUNT_WAIT = 2_000

/** A step under way in a thread, from before its RUN_STARTED (see the adapter's `active`). */
type Active = { released: boolean; thread?: Thread }

/** The thread a step's session is kept for: its `promptCache.key`, else its `threadId`. */
const keyOf = (options: TextOptions<AfmTextModelOptions>) =>
  options.promptCache?.key ?? options.threadId

/**
 * What a step without notes prompts its session with: its message, or after a tool's results `resultsReplyPrompt`.
 * A step that must call a tool isn't asked for a reply: its prompt is empty, and the conversation says what's left
 * to do. On iOS 27 an app's agent step (DeckGen's) holds the calls and results of the chat above it and must call
 * one of its own tools. Asked "(The tool's results are above.)", AFM 3 Core (an iPhone 16 Pro Max) made the right
 * first call 26 times in 36 across five such conversations: after a read of the deck's name, its card agent made
 * "blue slayer" (the deck's new name) the commander 5 times in 6, and its metadata agent wrote the cards into the
 * description 5 times in 12. Asked nothing, 33 in 36 (12 of 12 for the metadata agent); asked the user's message
 * again, or with the calls and results as text (as before iOS 27), it did worse. (Those agents took a `prompt`
 * argument; with agents that take none, 23 of 30 either way.) Before iOS 27 such a step holds
 * them as text, its results in the prompt (`conversationOf`), so this doesn't reach it.
 */
const askOf = (
  options: TextOptions<AfmTextModelOptions>,
  prompt: string | undefined,
  edits: boolean
) =>
  !prompt && options.messages.at(-1)?.role === "tool"
    ? toolCallingModeOf(options) === "required"
      ? ""
      : resultsReplyPrompt(edits)
    : (prompt ?? "")

/** The session's instructions: the caller's system prompts, as given (when to call tools is the caller's to say). */
const instructionsOf = (options: TextOptions<AfmTextModelOptions>) =>
  normalizeSystemPrompts(options.systemPrompts)
    .map((p) => p.content)
    .filter(Boolean)
    .join("\n\n")

const AVAILABILITY: Record<UnavailableReason, Availability> = {
  deviceNotEligible: "unavailable",
  appleIntelligenceNotEnabled: "unavailable",
  unsupportedOS: "unavailable",
  unavailable: "unavailable",
  // Apple Intelligence is on, and its model is still downloading.
  modelNotReady: "downloading"
}

const usageOf = (usage: NativeUsage | undefined): TokenUsage | undefined =>
  usage && {
    ...buildBaseUsage({
      promptTokens: usage.inputTokens,
      completionTokens: usage.outputTokens,
      totalTokens: usage.inputTokens + usage.outputTokens
    }),
    // The prompt tokens the framework reused, as TanStack reports them: left out for none, or where the framework can't say.
    ...(usage.cachedTokens
      ? { promptTokensDetails: { cachedTokens: usage.cachedTokens } }
      : {}),
    // Before iOS/macOS 26.4 the native side can only estimate the tokens: said to be an estimate.
    ...(usage.estimated && { providerUsageDetails: { estimated: true } })
  }

/**
 * A thinking step's tokens: its two responses' together (the draft's, then
 * the reply's), the draft's output as the reply's reasoning tokens.
 */
const thinkingUsageOf = (
  draft: NativeUsage | undefined,
  reply: NativeUsage | undefined
): TokenUsage | undefined => {
  if (!draft || !reply) return usageOf(draft ?? reply)
  const cachedTokens = (draft.cachedTokens ?? 0) + (reply.cachedTokens ?? 0)
  return {
    ...usageOf({
      inputTokens: draft.inputTokens + reply.inputTokens,
      outputTokens: draft.outputTokens + reply.outputTokens,
      ...(cachedTokens > 0 && { cachedTokens }),
      ...((draft.estimated || reply.estimated) && { estimated: true })
    }),
    completionTokensDetails: { reasoningTokens: draft.outputTokens }
  } as TokenUsage
}

/**
 * The notes' budget when `reasoning` gives none. At times a schema's answer
 * stops growing partway through its text while the model goes on using
 * tokens, until the 8,192-token context is full (AFM 3 Core Advanced, a Mac:
 * Lofi Agent's weather chat, 3 of about 100 runs, 3 to 4 minutes each). Each
 * stood in a sentence saying it has no preferences of its own ("As an AI, I
 * don't experience emotions or preferences, so I can't "). Asked for
 * notes on that chat's sixth message 40 times, it did so 3 times, and the cap
 * ended each in about 38 seconds as cut off: the step replies without them.
 */
const NOTES_TOKENS = 2048

/**
 * A step's thinking, for `reasoning: "high"` (any level of thinking is the
 * model's one): its token budget, `NOTES_TOKENS` if it gives none. Undefined
 * for a step that doesn't think: reasoning off or none, or a budget of no
 * tokens.
 */
function thinkingOf(
  options: TextOptions<AfmTextModelOptions>,
  model: AfmChatModel
) {
  const reasoning = resolveReasoning(
    options.reasoning,
    AFM_MODEL_REASONING[model]
  )
  if (reasoning?.level !== "high") return undefined
  if (reasoning.budgetTokens !== undefined && reasoning.budgetTokens <= 0)
    return undefined
  return { budget: reasoning.budgetTokens ?? NOTES_TOKENS }
}

let ids = 0
const nextId = (prefix: string) =>
  `${prefix}_${Date.now().toString(36)}_${(ids++).toString(36)}`

/** The strings in a text that's JSON (a tool's result, a call's arguments), decoded; none for other text. */
function decodedStrings(text: string): Array<string> {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return []
  }
  // Walked with a stack of its own, not by recursion: JSON nested deeper than the call stack is still JSON.
  const found: Array<string> = []
  const left: Array<unknown> = [parsed]
  while (left.length > 0) {
    const value = left.pop()
    if (typeof value === "string") found.push(value)
    else if (Array.isArray(value)) for (const item of value) left.push(item)
    else if (value && typeof value === "object")
      for (const [key, item] of Object.entries(value)) {
        // A key is text a tool returned too: a directory listing keyed by path.
        found.push(key)
        left.push(item)
      }
  }
  return found
}

/** A conversation's text, its tool calls' arguments, and the strings of its JSON (keys and values), decoded. */
// The system prompt and the offered tools' descriptions and schemas (their enums, their defaults) are the caller's text too.
function conversationStrings(options: TextOptions<AfmTextModelOptions>) {
  const texts = [
    instructionsOf(options),
    ...offeredTools(options).flatMap((tool) => [
      tool.description ?? "",
      JSON.stringify(tool.inputSchema ?? {})
    ]),
    ...options.messages.flatMap((m) => [
      contentText(m.content),
      ...(m.role === "assistant"
        ? (m.toolCalls ?? []).map((call) => call.function.arguments)
        : [])
    ])
  ]
  return [...texts, ...texts.flatMap(decodedStrings)]
}

/** What a conversation holds that a call's values keep: its strings (see `conversationStrings`), and its control tokens. */
function heldBy(options: TextOptions<AfmTextModelOptions>) {
  const all = conversationStrings(options)
  return {
    values: (value: string) => all.some((text) => text.includes(value)),
    tokens: controlTokensIn(all.join("\n"))
  }
}

/** The control tokens a conversation holds itself: the caller's, the user's or a tool's, not a leak. */
const suppliedTokens = (options: TextOptions<AfmTextModelOptions>) =>
  controlTokensIn(conversationStrings(options).join("\n"))

/** The model's tool calls, as the events `chat()` runs them from. */
function* toolCallChunks(
  calls: ReadonlyArray<{ id: string; name: string; arguments: string }>,
  parentMessageId: string,
  model: string
): Generator<AdapterYieldChunk> {
  for (const [index, call] of calls.entries()) {
    yield {
      type: EventType.TOOL_CALL_START,
      toolCallId: call.id,
      toolCallName: call.name,
      parentMessageId,
      index,
      model,
      timestamp: Date.now()
    }
    yield {
      type: EventType.TOOL_CALL_ARGS,
      toolCallId: call.id,
      delta: call.arguments,
      args: call.arguments,
      model,
      timestamp: Date.now()
    }
    yield {
      type: EventType.TOOL_CALL_END,
      toolCallId: call.id,
      toolCallName: call.name,
      args: call.arguments,
      input: parse(call.arguments),
      model,
      timestamp: Date.now()
    }
  }
}

/** A failed or stopped step's RUN_ERROR, with the error's code (`aborted` for a stop). */
function runError(
  error: unknown,
  aborted: boolean,
  runId: string,
  model: string
): AdapterYieldChunk {
  const message = error instanceof Error ? error.message : String(error)
  const code = aborted ? "aborted" : (error as { code?: unknown })?.code
  return {
    type: EventType.RUN_ERROR,
    runId,
    model,
    timestamp: Date.now(),
    message,
    // At the top too: chat() puts only this one on the error it throws.
    ...(typeof code === "string" && { code }),
    error: { message, ...(typeof code === "string" && { code }) }
  }
}

const signalOf = (options: TextOptions<AfmTextModelOptions>) =>
  options.abortController?.signal ??
  (options.request as RequestInit | undefined)?.signal ??
  undefined

const parse = (json: string): unknown => {
  try {
    return JSON.parse(json)
  } catch {
    return {}
  }
}

export class AfmTextAdapter extends BaseTextAdapter<
  AfmChatModel,
  AfmTextModelOptions,
  readonly ["text"],
  MetadataByModality,
  ReadonlyArray<string>,
  unknown,
  never,
  AfmModelReasoningByName[AfmChatModel]
> {
  override readonly kind = "text" as const
  readonly name = "afm" as const
  override readonly provider = "afm" as const
  override readonly api = "afm" as const
  override readonly inputModalities = ["text"] as const
  private readonly native: AfmNative
  private readonly threads = new Map<string, Thread>()
  private readonly queues = new Map<string, Thread>()
  /**
   * Responses waiting for tool results in sessions no thread keeps (prompt
   * cache retention "none"), by thread: the next step resumes them.
   */
  private readonly paused = new Map<string, Thread>()
  /**
   * Steps under way, by thread key, from before their RUN_STARTED to their
   * end: `destroyThread()` marks each, and its thread once it has one. A
   * marked step's session isn't kept or paused, and ends with the step.
   */
  private readonly active = new Map<string, Set<Active>>()
  private listening: ReturnType<AfmNative["addListener"]> | undefined

  constructor(config: AfmConfig, model: AfmChatModel) {
    super({}, model)
    this.native =
      config.native ?? (globalThis as { afm?: AfmNative }).afm ?? Afm
    this.guardrails = config.guardrails
    this.sampling = config.sampling
    this.includeSchemaInPrompt = config.includeSchemaInPrompt
    this.trimThinking = config.trimThinking ?? true
    this.stallTimeout = config.stallTimeout ?? STALL_TIMEOUT
  }

  private readonly trimThinking: boolean
  /** See `AfmConfig.stallTimeout`. */
  private readonly stallTimeout: number

  private readonly sampling: AfmSampling | undefined
  private abilities:
    | Promise<{
        edits: boolean
        restores: boolean
        retexts: boolean
        removes: boolean
      }>
    | undefined

  /** The framework's tool-calling modes here (see `forcesCalls`, `switchesModes`), asked once. */
  private modes: Promise<{ forces: boolean; switches: boolean }> | undefined

  /** What the native side can do to a session's conversation, asked once. */
  private able() {
    const trims = typeof this.native.trimTranscript === "function"
    const rewrites = typeof this.native.rewriteTurn === "function"
    const retexts = typeof this.native.rewriteResponse === "function"
    if (this.abilities) return this.abilities
    const abilities: NonNullable<AfmTextAdapter["abilities"]> =
      trims || rewrites || retexts
        ? this.asked(
            this.native.availability(
              this.guardrails ? { guardrails: this.guardrails } : undefined
            ),
            () => {
              // Only this answer: `destroy()` and a later request may have asked again since.
              if (this.abilities === abilities) this.abilities = undefined
            }
          ).then(
            (answer) => {
              const sets =
                retexts &&
                answer.editsTranscript === true &&
                answer.rewritesResponses === true
              return {
                edits: trims && answer.editsTranscript === true,
                restores: rewrites && answer.rewritesToolOutputs === true,
                retexts: sets,
                removes: sets && answer.removesAnsweredPrompts === true
              }
            },
            (error: unknown) => {
              if (stalled(error)) throw error
              return NONE
            }
          )
        : Promise.resolve(NONE)
    this.abilities = abilities
    return abilities
  }

  /** The framework's tool-calling modes here, asked once (a step that sets none needs neither answer). */
  private toolCallingModes() {
    if (this.modes) return this.modes
    const modes: NonNullable<AfmTextAdapter["modes"]> = this.asked(
      this.native.availability(
        this.guardrails ? { guardrails: this.guardrails } : undefined
      ),
      () => {
        if (this.modes === modes) this.modes = undefined
      }
    ).then(
      (answer) => ({
        // A native side older than `toolCallingModes` sets the mode from iOS/macOS 27, which `editsTranscript` says.
        forces:
          answer.toolCallingModes === true || answer.editsTranscript === true,
        switches: answer.toolCallingModes === true
      }),
      (error: unknown) => {
        if (stalled(error)) throw error
        return { forces: false, switches: false }
      }
    )
    this.modes = modes
    return modes
  }

  /** Whether the framework holds the model to calling a tool ("required"): iOS/macOS 27. */
  private async forcesCalls(signal: AbortSignal | undefined) {
    return (await this.within(this.toolCallingModes(), signal)).forces
  }

  /** Whether a response waiting for tool results can go on in another tool-calling mode (`submitToolResult`). */
  private async switchesModes(signal: AbortSignal | undefined) {
    return (await this.within(this.toolCallingModes(), signal)).switches
  }

  /** Whether the native side takes entries back out of a session's own conversation (iOS/macOS 27). */
  private async editsTranscript(signal: AbortSignal | undefined) {
    return (await this.within(this.able(), signal)).edits
  }

  /** Whether `rewriteTurn` puts a tool's output back in its result's place (`outputs`). */
  private async restoresToolOutputs(signal: AbortSignal | undefined) {
    return (await this.within(this.able(), signal)).restores
  }

  /** Whether `rewriteResponse` sets a session's last response (iOS/macOS 27). */
  private async rewritesResponses(signal: AbortSignal | undefined) {
    return (await this.within(this.able(), signal)).retexts
  }

  /** Whether `rewriteResponse` also takes out the prompt that response answered. */
  private async removesAnsweredPrompts(signal: AbortSignal | undefined) {
    return (await this.within(this.able(), signal)).removes
  }
  private readonly includeSchemaInPrompt: boolean | undefined

  private readonly guardrails: AfmGuardrails | undefined

  /** A request's sampling: its own, else the adapter's (left out: Apple's default). */
  private samplingOf(options: TextOptions<AfmTextModelOptions>) {
    return options.modelOptions?.sampling ?? this.sampling
  }

  /** A request's guardrails: its own, else the adapter's (left out: the host's, else Apple's default). */
  private guardrailsOf(options: TextOptions<AfmTextModelOptions>) {
    return options.modelOptions?.guardrails ?? this.guardrails
  }

  /** Whether Apple's model can run here: "downloading" while Apple Intelligence gets it. */
  async availability(): Promise<Availability> {
    try {
      const answer = await this.native.availability(
        this.guardrails ? { guardrails: this.guardrails } : undefined
      )
      return answer.available
        ? "available"
        : AVAILABILITY[answer.reason ?? "unavailable"]
    } catch {
      return "unavailable"
    }
  }

  /** Tokens a session holds (iOS/macOS 26.0 and later). */
  async contextSize(): Promise<number | undefined> {
    try {
      return (
        await this.native.availability(
          this.guardrails ? { guardrails: this.guardrails } : undefined
        )
      ).contextSize
    } catch {
      return undefined
    }
  }

  /**
   * Which Apple model runs here, as Apple's guide "Detecting available Apple
   * Foundation Models" checks it (natively, on iOS and in Electron): one of
   * `SystemLanguageModel.Variant`'s constants, so `===` compares like Swift's
   * `==`. Undefined when the model can't run here.
   */
  async variant(): Promise<SystemLanguageModel.Variant | undefined> {
    try {
      const answer = await this.native.availability(
        this.guardrails ? { guardrails: this.guardrails } : undefined
      )
      return answer.available
        ? SystemLanguageModel.Variant.fromNative(answer)
        : undefined
    } catch {
      return undefined
    }
  }

  /** Resolves to this adapter if the model can run here, else rejects. */
  async create(options: { signal?: AbortSignal } = {}): Promise<this> {
    options.signal?.throwIfAborted()
    const answer = await this.native.availability()
    options.signal?.throwIfAborted()
    if (!answer.available)
      throw new Error(
        `Apple's on-device model is unavailable here (${answer.reason ?? "unavailable"})`
      )
    return this
  }

  /**
   * Ends every session: the threads', responses waiting for tool results, and
   * responses streaming now (structured output's, and those of sessions no
   * thread keeps), each once. Then stops listening to the native side, which
   * would otherwise keep sending this adapter every later adapter's events;
   * used again, the adapter listens again.
   */
  async destroy(): Promise<void> {
    const all = new Set([
      ...this.threads.values(),
      ...this.paused.values(),
      ...this.queues.values()
    ])
    for (const thread of all) this.close(thread)
    this.threads.clear()
    this.paused.clear()
    this.destroyed += 1
    const listening = this.listening
    this.listening = undefined
    await listening?.then((handle) => handle.remove()).catch(() => undefined)
  }

  /**
   * Ends one thread's session (`chat()`'s `threadId`, or its
   * `promptCache.key`), as `destroy()` ends them all: for an app whose adapter
   * outlives a chat, when the chat is deleted. A step under way in it goes on,
   * and its session ends when the step does. The thread's next step starts a
   * new session from its messages.
   */
  async destroyThread(threadId: string): Promise<void> {
    const found = new Set(
      [this.threads.get(threadId), this.paused.get(threadId)].filter(
        (thread): thread is Thread => thread !== undefined
      )
    )
    this.threads.delete(threadId)
    this.paused.delete(threadId)
    for (const step of this.active.get(threadId) ?? []) {
      step.released = true
      if (step.thread) step.thread.released = true
    }
    for (const thread of found) {
      if (thread.busy) thread.released = true
      else this.close(thread)
    }
  }

  /**
   * How many times `destroy()` has run. A step that began before the last one
   * is over: a session it was still making ends as soon as it's made, and no
   * response is asked of any session of its own (`alive`). Nothing would hear
   * the response, and its stream would never end.
   */
  private destroyed = 0

  /** Fails, as a closed session's response does, for a step that began before `destroy()` ran (`since`). */
  private alive(since: number) {
    if (this.destroyed !== since)
      throw Object.assign(new Error("The session was closed"), {
        code: "closed"
      })
  }

  /** Routes the native events to their thread's response. Listens once, until `destroy()`. */
  private listen(signal: AbortSignal | undefined) {
    if (!this.listening) {
      // Given up on (`stallTimeout`), a registration forwards nothing from then on, and one the native side makes
      // later is removed then: the next request's own listener is the only one, and no event comes twice.
      // Nor once `destroy()` begins: a native side may forward events before the registration resolves, and the
      // adapter used again registers its own.
      let live = true
      const since = this.destroyed
      const registering = this.native.addListener("event", (event) => {
        if (!live || this.destroyed !== since) return
        const thread = this.queues.get(event.sessionId)
        if (thread && event.turn === thread.turn) thread.queue?.push(event)
      })
      this.listening = this.asked(registering, (kept) => {
        live = false
        // Only this registration: `destroy()` and a later request may have registered another since.
        if (this.listening === kept) this.listening = undefined
        void registering.then(
          (handle) => handle.remove(),
          () => undefined
        )
      })
    }
    return this.within(this.listening, signal)
  }

  /**
   * A native answer the adapter keeps for every request (what the native side can do, its listener): given
   * `stallTimeout`, after which it fails as "stalled" and `forget` drops it, so the next request asks again rather
   * than wait on one that never comes.
   */
  private asked<T>(
    promise: Promise<T>,
    forget: (kept: Promise<T>) => void
  ): Promise<T> {
    const kept: Promise<T> = this.within(promise, undefined).catch(
      (error: unknown) => {
        if (stalled(error)) forget(kept)
        throw error
      }
    )
    return kept
  }

  /** Ends a session. A response still streaming from it ends with an error. */
  private close(thread: Thread) {
    this.queues.delete(thread.sessionId)
    thread.queue?.push({
      type: "error",
      code: "closed",
      message: "The session was closed",
      sessionId: thread.sessionId,
      turn: thread.turn
    })
    thread.queue = undefined
    void this.native
      .deleteSession({ sessionId: thread.sessionId })
      .catch(() => undefined)
  }

  /**
   * Whether the model still says it can run, under the request's guardrails: a response that failed in the system
   * (see `systemFailure`) is asked again only then. One whose assets are going, or that isn't ready, fails as it did.
   */
  private async canRun(options: TextOptions<AfmTextModelOptions>) {
    const guardrails = this.guardrailsOf(options)
    const signal = signalOf(options)
    try {
      return (
        await this.within(
          this.native.availability(guardrails ? { guardrails } : undefined),
          signal
        )
      ).available
    } catch (error) {
      // A native side that doesn't say within `stallTimeout` can't run; a stopped request stops here.
      if (signal?.aborted) throw error
      return false
    }
  }

  /**
   * `promise`, a native call, given `stallTimeout` (see `STALL_TIMEOUT`) to answer, after which it fails as
   * "stalled" (with no timeout it's waited for), and ended by an abort: a native side that's stuck never answers.
   */
  private within<T>(
    promise: Promise<T>,
    signal: AbortSignal | undefined
  ): Promise<T> {
    signal?.throwIfAborted()
    const timeout = this.stallTimeout
    return new Promise<T>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const settle = (then: () => void) => {
        clearTimeout(timer)
        signal?.removeEventListener("abort", abort)
        then()
      }
      const abort = () =>
        settle(() =>
          reject(signal?.reason ?? new DOMException("Aborted", "AbortError"))
        )
      if (timeout > 0)
        timer = setTimeout(
          () => settle(() => reject(stallError(timeout))),
          timeout
        )
      signal?.addEventListener("abort", abort, { once: true })
      promise.then(
        (value) => settle(() => resolve(value)),
        (error: unknown) => settle(() => reject(error))
      )
    })
  }

  /**
   * Stops a thread's response that sent nothing for `stallTimeout` (see `STALL_TIMEOUT`), and reads what it was doing
   * from its native side's "cancelled" error, given `STALL_ACCOUNT_WAIT` to come (a native side that's stuck may never
   * send it): the tokens it wrote and the calls they went to. The error the step goes on with, as an event.
   */
  private async stopStalled(
    thread: Thread,
    queue: EventQueue,
    signal: AbortSignal | undefined,
    logger: TextOptions<AfmTextModelOptions>["logger"]
  ): Promise<Extract<NativeEvent, { type: "error" }>> {
    // The deadline starts before the stop is asked for, which isn't waited on: a native side that's stuck may
    // never answer it.
    const until = Date.now() + Math.min(STALL_ACCOUNT_WAIT, this.stallTimeout)
    void this.native
      .cancel({ sessionId: thread.sessionId })
      .catch(() => undefined)
    let account: Extract<NativeEvent, { type: "error" }> | undefined
    try {
      while (!account) {
        const event = await queue.next(signal, Math.max(1, until - Date.now()))
        if (event.type === "error") account = event
      }
    } catch (error) {
      if (!stalled(error)) throw error
    }
    const tokens = account?.usage?.outputTokens
    // The calls' names and how much of their arguments was written: what the arguments say is the user's, and
    // goes only to the logger's provider category, off unless asked for.
    const writing = (account?.writing ?? []).map(({ name, length }) => ({
      name,
      length
    }))
    if (account?.writing?.length)
      logger.provider("afm stalled response's calls, as written so far", {
        writing: account.writing,
        source: "afm.chatStream"
      })
    const message = [
      stallError(this.stallTimeout).message,
      ...(tokens ? [`while it wrote ${tokens} tokens`] : []),
      ...writing.map(
        (call) =>
          `writing ${call.name} (${call.length} characters of arguments so far)`
      )
    ].join(", ")
    return {
      type: "error",
      code: "stalled",
      message,
      sessionId: thread.sessionId,
      turn: thread.turn,
      ...(account?.usage && { usage: account.usage }),
      ...(account?.writing && { writing })
    }
  }

  /**
   * Keeps a thread's session, as many as the threads: none is ended for
   * another. macOS 27.2 and iOS 27 (an iPhone 16 Pro Max) held 64 at once,
   * all waiting on tool calls together, each still holding its own
   * conversation. A session the system refuses fails its step with the
   * system's error.
   */
  private keep(key: string, thread: Thread) {
    this.threads.set(key, thread)
  }

  /** A new native session for a thread, holding `messages`. */
  private async open(
    options: TextOptions<AfmTextModelOptions>,
    tools: ReadonlyArray<Tool>,
    settings: string,
    messages: Array<NativeMessage>
  ): Promise<Thread> {
    const thread: Thread = {
      sessionId: nextId("session"),
      settings,
      seen: [],
      turn: 0,
      queue: undefined,
      native: "",
      waiting: new Set(),
      repaired: new Map(),
      handed: new Map(),
      busy: true
    }
    const instructions = instructionsOf(options)
    const since = this.destroyed
    // Before iOS/macOS 27, a tool that takes no arguments gets a key (see `keyedParameters`).
    const keys =
      tools.some(takesNoArguments) &&
      !(await this.forcesCalls(signalOf(options)))
        ? new Set(tools.filter(takesNoArguments).map((tool) => tool.name))
        : undefined
    if (keys) thread.keyed = keys
    // A request stopped, or an adapter destroyed, while the native side was asked what it can do makes no session.
    signalOf(options)?.throwIfAborted()
    this.alive(since)
    const creating = this.native.createSession({
      sessionId: thread.sessionId,
      ...(instructions && { instructions }),
      tools: tools.map((tool) => ({
        name: tool.name,
        description: tool.description ?? "",
        parameters: keys?.has(tool.name)
          ? keyedParameters(tool)
          : parametersOf(tool)
      })),
      messages,
      ...(this.guardrailsOf(options) && {
        guardrails: this.guardrailsOf(options)
      })
    })
    try {
      await this.within(creating, signalOf(options))
    } catch (error) {
      // Given up on (`stallTimeout`, or the request stopped), a session the native side makes later is ended then.
      void creating.then(
        () =>
          this.native
            .deleteSession({ sessionId: thread.sessionId })
            .catch(() => undefined),
        () => undefined
      )
      throw error
    }
    // A session made while `destroy()` ran isn't one it ended: it ends here.
    if (this.destroyed !== since) {
      void this.native
        .deleteSession({ sessionId: thread.sessionId })
        .catch(() => undefined)
      this.alive(since)
    }
    return thread
  }

  /**
   * What a new session for the step holds, and the prompt it's sent: the conversation before its last user message,
   * and that message. Before iOS/macOS 27, a session that offers no tools (where the framework can't keep the model
   * from calling one), and a step that must call a tool (its answer is the call, held to `callSchema`), hold the
   * conversation's tool calls and results as text (see `withToolsAsText`); from iOS/macOS 27 they hold them as they
   * are.
   *
   * A forced call over a conversation holding calls: AFM 2 Core (an iPad, iOS 26) answered DeckGen's mutateDeckCards
   * agent (four tools, the last `mutateCommander`, after a call to `mutateDeckCards` and its result, for "add a Force
   * of Will then remove it") with `mutateCommander`, and in 5 of 12 runs made the call natively instead of answering
   * the schema; in 3 of 12 the framework failed with GenerationError -1 (GenerativeError 6010000). With the calls
   * and results as text, it answered `removeCards` through the schema, 12 of 12, with no native call and no error.
   */
  private async conversationOf(
    options: TextOptions<AfmTextModelOptions>,
    tools: ReadonlyArray<Tool>
  ) {
    const messages =
      (tools.length === 0 || toolCallingModeOf(options) === "required") &&
      options.messages.some(
        (m) => m.role === "tool" || (m.toolCalls?.length ?? 0) > 0
      ) &&
      !(await this.forcesCalls(signalOf(options)))
        ? withToolsAsText(options.messages)
        : options.messages
    const last = messages.at(-1)
    const prompted = last?.role === "user"
    return {
      history: toNativeMessages(prompted ? messages.slice(0, -1) : messages),
      prompt: prompted ? contentText(last.content) : ""
    }
  }

  /**
   * Moves a thread to a new native session holding the step's conversation (see `conversationOf`), and ends the one
   * it had. Returns what the new session is asked: the conversation's last message, or after a tool's results
   * `resultsReplyPrompt`. Both come from one `conversationOf`: a step that resumed a response has no prompt of its
   * own, and a conversation held as text puts the request and the results in the prompt.
   */
  private async renew(
    thread: Thread,
    options: TextOptions<AfmTextModelOptions>
  ) {
    const { history, prompt } = await this.conversationOf(
      options,
      offeredTools(options)
    )
    const fresh = await this.open(
      options,
      offeredTools(options),
      thread.settings,
      history
    )
    this.queues.delete(thread.sessionId)
    thread.queue = undefined
    void this.native
      .deleteSession({ sessionId: thread.sessionId })
      .catch(() => undefined)
    thread.sessionId = fresh.sessionId
    thread.turn = 0
    thread.native = ""
    return askOf(options, prompt, await this.editsTranscript(signalOf(options)))
  }

  /**
   * The step's thread, and what it sends: the results of the tool calls its
   * response waits on, a new prompt to its session, or (for a conversation the
   * session doesn't hold) a new session and the last message as its prompt.
   */
  private async begin(
    options: TextOptions<AfmTextModelOptions>,
    active: Active
  ) {
    const key = keyOf(options)
    await this.listen(signalOf(options))
    const retain = options.promptCache?.retention !== "none"
    const tools = offeredTools(options)
    const { temperature, maximumResponseTokens } = options.modelOptions ?? {}
    const settings = JSON.stringify([
      instructionsOf(options),
      tools.map((tool) => [tool.name, tool.description, tool.inputSchema]),
      temperature,
      maximumResponseTokens,
      // A response waiting for tool results goes on in the mode of the step that sends them (required, then
      // auto: `submitToolResult`'s `toolCallingMode`). A native side that can't change it keeps the mode the
      // response started with, and a step with another mode starts a new session: resumed, a response started
      // under "required" calls a tool again after every result, and never answers.
      toolCallingModeOf(options) &&
      !(await this.switchesModes(signalOf(options)))
        ? toolCallingModeOf(options)
        : undefined,
      // A session's guardrails are its model's: other guardrails, another session.
      // None named isn't "default": the host's (serveAfm's) may be permissive.
      this.guardrailsOf(options) ?? "inherited"
    ])
    const keys = options.messages.map(messageKey)
    // A kept session, or one whose response waits for tool results. None for a step let go since it began: what
    // the thread holds now is a newer step's, and this one goes on in a session of its own.
    const held = active.released
      ? undefined
      : ((retain ? this.threads.get(key) : undefined) ?? this.paused.get(key))
    const holds =
      !!held &&
      !held.busy &&
      held.settings === settings &&
      held.seen.every((k, i) => k === keys[i])

    // The results of the tool calls the session's response waits on.
    if (holds && held.queue && held.waiting.size > 0) {
      const results = options.messages
        .slice(held.seen.length)
        .filter(
          (m) =>
            m.role === "tool" &&
            !!m.toolCallId &&
            held.waiting.has(m.toolCallId)
        )
      // A call whose control tokens came out isn't resumed: the session holds the model's arguments, and a
      // new session holds the conversation as chat() has it, with the arguments the tool got.
      const rewrites = [...held.waiting].some((id) => held.repaired.has(id))
      if (results.length === held.waiting.size && !rewrites) {
        held.busy = true
        this.paused.delete(key)
        return {
          key,
          thread: held,
          kept: this.threads.get(key) === held,
          keys,
          results
        }
      }
      // Not resumed: the session is let go, and ended below.
    }
    // A new message to the session's finished response.
    const last = options.messages.at(-1)
    if (
      holds &&
      !held.queue &&
      keys.length === held.seen.length + 1 &&
      last?.role === "user"
    ) {
      held.busy = true
      return {
        key,
        thread: held,
        kept: true,
        keys,
        prompt: contentText(last.content)
      }
    }
    // A new session for the conversation, prompted with its last message.
    if (held && !held.busy) {
      this.close(held)
      if (this.threads.get(key) === held) this.threads.delete(key)
      if (this.paused.get(key) === held) this.paused.delete(key)
    }
    const conversation = await this.conversationOf(options, tools)
    const thread = await this.open(
      options,
      tools,
      settings,
      conversation.history
    )
    // Let go by destroyThread() since the step began: not kept.
    const kept = retain && !active.released && !this.threads.get(key)?.busy
    if (kept) this.keep(key, thread)
    return {
      key,
      thread,
      kept,
      keys,
      prompt: conversation.prompt
    }
  }

  async *chatStream(
    options: TextOptions<AfmTextModelOptions>
  ): AsyncIterable<AdapterYieldChunk> {
    const runId = options.runId ?? nextId("run")
    const { threadId } = options
    const messageId = nextId("msg")
    const model = this.model
    const signal = signalOf(options)
    const timestamp = () => Date.now()
    // Before the first event: a `destroy()` while the caller holds that event ends this step too (`alive`).
    const since = this.destroyed
    let step: Awaited<ReturnType<typeof this.begin>> | undefined
    // Tracked from here, before its RUN_STARTED, until it ends (closed at RUN_STARTED too): see `active`.
    const key = keyOf(options)
    const active: Active = { released: false }
    this.active.set(key, (this.active.get(key) ?? new Set()).add(active))
    let paused = false
    // A session the step ended itself (see the notes that use the cap up).
    let discarded = false
    try {
      yield {
        type: EventType.RUN_STARTED,
        runId,
        threadId,
        model,
        timestamp: timestamp(),
        ...(options.parentRunId && { parentRunId: options.parentRunId })
      }
      // A stopped request starts no native work (and one stopped meanwhile ends here).
      signal?.throwIfAborted()
      this.alive(since)
      step = await this.begin(options, active)
      active.thread = step.thread
      if (active.released) step.thread.released = true
      signal?.throwIfAborted()
      const { thread, keys, key: stepKey } = step
      // A thinking step's draft: its tokens, and a tool call it ended with, read first below.
      let draftUsage: NativeUsage | undefined
      let first: NativeEvent | undefined
      const thinking = thinkingOf(options, model)
      const { temperature, maximumResponseTokens: max } =
        options.modelOptions ?? {}
      // A new message starts a new turn: nothing of an earlier turn's thinking is left to take out.
      if (!step.results) thread.thought = undefined
      // A response of the session's to `prompt`, as events.
      const respond = async (
        prompt: string,
        tokens: number | undefined,
        toolCallingMode: "required" | "disallowed" | undefined,
        schema?: NativeGenerationSchema
      ) => {
        // A tool the model must call, where the framework has no mode to make it (before iOS/macOS 27): the
        // answer is the call itself, held to the offered tools' schemas (see `callSchema`).
        const call =
          !schema &&
          toolCallingMode === "required" &&
          !(await this.forcesCalls(signalOf(options)))
            ? callSchema(offeredTools(options))
            : undefined
        // A request stopped while its session was set up (a forced call asked again opens a new one) starts no response.
        signal?.throwIfAborted()
        thread.forced = !!call
        thread.tokens = tokens
        schema ??= call
        this.alive(since)
        const queue = new EventQueue(this.stallTimeout)
        thread.turn += 1
        thread.native = ""
        thread.queue = queue
        this.queues.set(thread.sessionId, thread)
        if (thread.thought) thread.thought.prompts += 1
        await this.within(
          this.native.respond({
            sessionId: thread.sessionId,
            turn: thread.turn,
            prompt,
            options: {
              ...(temperature !== undefined && { temperature }),
              ...(tokens !== undefined && { maximumResponseTokens: tokens }),
              ...(this.samplingOf(options) && {
                sampling: this.samplingOf(options)
              }),
              ...(toolCallingMode && { toolCallingMode }),
              // The notes call no tools.
              ...(toolCallingMode !== "disallowed" && {
                maximumRepeatedCalls: REPEATED_CALLS
              }),
              // The notes' schema stays out of the prompt (see `thinkingSchema`), and a call's: the session's
              // instructions hold the tools.
              ...(schema && { includeSchemaInPrompt: false })
            },
            ...(schema && { schema })
          }),
          signal
        )
        return queue
      }

      // With reasoning (see reasoning.ts), the step thinks before it replies: working
      // notes first, streamed as reasoning, then the reply, both from the thread's
      // session. It thinks at a new message, and again at each tool's results. The
      // notes stay in the session while the turn goes on, and all come out of it once
      // the turn's reply is done (`thread.thought`).
      const reasoningId = nextId("reasoning")
      let notes = ""
      // The notes as the model wrote them (`notes`), and as they're shown and handed on: without control
      // tokens (control-tokens.ts), but for those the conversation holds itself. (A step without notes
      // has none to look for.)
      const supplied: ReadonlySet<string> = thinking
        ? suppliedTokens(options)
        : new Set()
      const shown = controlTokenFilter(supplied)
      const handed = (text: string) => withoutControlTokens(text, supplied)
      const showNote = function* (delta: string): Generator<AdapterYieldChunk> {
        if (!delta) return
        yield {
          type: EventType.REASONING_MESSAGE_CONTENT,
          messageId: reasoningId,
          delta,
          model,
          timestamp: timestamp()
        }
      }
      const noteEvents = function* (
        delta: string
      ): Generator<AdapterYieldChunk> {
        if (!delta) return
        if (!notes) {
          yield {
            type: EventType.REASONING_START,
            messageId: reasoningId,
            model,
            timestamp: timestamp()
          }
          yield {
            type: EventType.REASONING_MESSAGE_START,
            messageId: reasoningId,
            role: "reasoning",
            model,
            timestamp: timestamp()
          }
        }
        notes += delta
        yield* showNote(shown.push(delta))
      }
      const endNotes = function* (): Generator<AdapterYieldChunk> {
        if (!notes) return
        yield* showNote(shown.flush())
        yield {
          type: EventType.REASONING_MESSAGE_END,
          messageId: reasoningId,
          model,
          timestamp: timestamp()
        }
        yield {
          type: EventType.REASONING_END,
          messageId: reasoningId,
          model,
          timestamp: timestamp()
        }
      }
      type Drafted = Extract<NativeEvent, { type: "done" | "toolCalls" }>
      /** A response read as notes: to its end, or to the tool calls it makes instead. */
      const readNotes = async function* (
        queue: EventQueue,
        read: (text: string) => string = (text) => text
      ): AsyncGenerator<AdapterYieldChunk, Drafted> {
        let ended: Drafted | undefined
        try {
          while (!ended) {
            const event = await queue.next(signal)
            if (event.type === "delta") yield* noteEvents(event.text)
            else if (event.type === "error")
              throw Object.assign(new Error(event.message), {
                code: event.code
              })
            else {
              // Any of the notes not sent as deltas (a schema's answer sends none: its notes are read out of it).
              const text = event.type === "done" ? read(event.text) : ""
              if (event.type === "done" && text.startsWith(notes))
                yield* noteEvents(text.slice(notes.length))
              ended = event
            }
          }
        } catch (error) {
          yield* endNotes()
          throw error
        }
        yield* endNotes()
        return ended
      }
      // The budget caps the notes; `maximumResponseTokens` covers the notes and the reply together.
      const draftTokens = !thinking
        ? max
        : max === undefined
          ? thinking.budget
          : Math.min(thinking.budget, max)
      // Which OS's wording the notes get (see reasoning.ts): iOS/macOS 27's, where the session's own
      // conversation can be changed, or the one before it. On both the notes stay in the session for the reply,
      // as its own turn, and the turn's clean-up takes them out once it's done.
      const takes = thinking
        ? await this.editsTranscript(signalOf(options))
        : false
      let drafted: Drafted | undefined
      let message: string | undefined
      // Notes that used the cap up leave no reply. Their session holds the draft's prompt and the notes, and no
      // reply to take them out around: it ends, as a failed step's does, and the next step starts anew.
      const cutOff = (
        used: NativeUsage | undefined
      ): Array<AdapterYieldChunk> => {
        this.close(thread)
        if (this.threads.get(key) === thread) this.threads.delete(key)
        if (this.paused.get(key) === thread) this.paused.delete(key)
        discarded = true
        // The step ends at its notes: every token it wrote is reasoning.
        const usage =
          used &&
          ({
            ...usageOf(used),
            completionTokensDetails: { reasoningTokens: used.outputTokens }
          } as TokenUsage)
        return [
          {
            type: EventType.RUN_FINISHED,
            runId,
            threadId,
            model,
            timestamp: timestamp(),
            finishReason: "length",
            ...(usage && { usage })
          }
        ]
      }
      if (step.results) {
        // Notes about a tool's results are drafted in a session of their own, holding the conversation so far,
        // and handed to the waiting response after the last result: it goes on from the results and the notes
        // as it would from the results alone, and can still make another call (see reasoning.ts).
        //
        // With `maximumResponseTokens` the step writes no notes: the waiting response keeps the cap it started
        // with, which can't be changed now, and the notes would be written on top of it.
        let after = ""
        if (thinking && max === undefined) {
          const side = await this.open(
            options,
            offeredTools(options),
            "",
            toNativeMessages(options.messages)
          )
          try {
            this.alive(since)
            const queue = new EventQueue(this.stallTimeout)
            side.turn = 1
            side.queue = queue
            this.queues.set(side.sessionId, side)
            await this.within(
              this.native.respond({
                sessionId: side.sessionId,
                turn: 1,
                prompt: draftPrompt(
                  undefined,
                  draftInstruction(options.messages, takes)
                ),
                options: {
                  ...(temperature !== undefined && { temperature }),
                  ...(draftTokens !== undefined && {
                    maximumResponseTokens: draftTokens
                  }),
                  ...(this.samplingOf(options) && {
                    sampling: this.samplingOf(options)
                  }),
                  toolCallingMode: "disallowed"
                }
              }),
              signal
            )
            // A call the notes' response made all the same (before iOS/macOS 27 the framework can't be told
            // not to) is left in that session: the waiting response gets the results alone.
            const ended = yield* readNotes(queue)
            draftUsage = ended.usage
            if (ended.type === "done") after = handed(notes)
          } catch (error) {
            // Notes the guardrails refused, cut off, that stopped coming (see `STALL_TIMEOUT`; their session
            // ends below, which stops them) or failed in the system (`systemFailure`): the waiting response gets the results alone, and replies under its own
            // guardrails. The tool has run, and its result isn't lost with the notes.
            const code = (error as { code?: unknown }).code
            if (
              code !== "guardrailViolation" &&
              code !== "length" &&
              !stalled(error) &&
              !systemFailure(error as { code?: unknown })
            )
              throw error
          } finally {
            this.close(side)
          }
        }
        const switches = await this.switchesModes(signalOf(options))
        for (const [index, result] of step.results.entries()) {
          const callId = result.toolCallId as string
          const output = contentText(result.content)
          const notesAfter = after && index === step.results.length - 1
          this.alive(since)
          thread.waiting.delete(callId)
          if (notesAfter) thread.handed.set(callId, output)
          await this.within(
            this.native.submitToolResult({
              sessionId: thread.sessionId,
              callId,
              output: notesAfter ? afterResults(output, after, takes) : output,
              // The response goes on in this step's mode, not the one it started in (see `begin`).
              ...(switches && {
                toolCallingMode: toolCallingModeOf(options) ?? "allowed"
              })
            }),
            signal
          )
        }
      } else if (!thinking) {
        await respond(
          askOf(
            options,
            step.prompt,
            await this.editsTranscript(signalOf(options))
          ),
          max,
          toolCallingModeOf(options)
        )
      } else {
        message = step.prompt || undefined
        thread.thought = { prompts: 0, message }
        try {
          // From iOS/macOS 27 the notes at a message are an answer to a schema, prompted with the message as it is
          // (reasoning.ts). A conversation that ends in a tool's result has no message: its notes are asked about the
          // results, in a prompt.
          drafted =
            takes && message !== undefined
              ? yield* readNotes(
                  await respond(
                    message,
                    draftTokens,
                    "disallowed",
                    thinkingSchema
                  ),
                  thinkingIn
                )
              : yield* readNotes(
                  await respond(
                    draftPrompt(
                      message,
                      draftInstruction(options.messages, takes)
                    ),
                    draftTokens,
                    "disallowed"
                  )
                )
        } catch (error) {
          // Notes the guardrails refused, a schema's answer cut off by the budget, or notes that stopped coming
          // (see `STALL_TIMEOUT`; the new session ends their response) or failed in the system (`systemFailure`):
          // the step goes on without them, as one
          // without thinking, in a new session that holds the conversation as chat() has it. Asked
          // in the session the notes failed in, the reply to a cut-off schema's answer wrote the schema out as
          // its text (AFM 3 Core Advanced, a Mac: 5 times in 5), and once went on until the context was full.
          //
          // A cut-off answer used its cap, which counts against `maximumResponseTokens` like any notes. (The
          // error carries no token counts, and a refusal's are counted as none.)
          const code = (error as { code?: unknown }).code
          if (
            code !== "guardrailViolation" &&
            code !== "length" &&
            !stalled(error) &&
            !systemFailure(error as { code?: unknown })
          )
            throw error
          const left =
            max === undefined
              ? undefined
              : max - (code === "length" ? (draftTokens ?? 0) : 0)
          // The step's usage counts them too, as reasoning tokens: an estimate, the cap they reached.
          if (code === "length" && draftTokens !== undefined)
            draftUsage = {
              inputTokens: 0,
              outputTokens: draftTokens,
              estimated: true
            }
          if (left !== undefined && left <= 0) {
            yield* cutOff(draftUsage)
            return
          }
          thread.thought = undefined
          await respond(
            await this.renew(thread, options),
            left,
            toolCallingModeOf(options)
          )
        }
      }
      if (drafted?.type === "toolCalls") {
        // A call the notes' response made all the same (before iOS/macOS 27 the framework can't be told not to) is the step's.
        first = drafted
      } else if (drafted) {
        draftUsage = drafted.usage
        const left =
          max === undefined
            ? undefined
            : max - (drafted.usage?.outputTokens ?? 0)
        if (left !== undefined && left <= 0) {
          yield* cutOff(drafted.usage)
          return
        }
        // The notes stay in the session as its own turn, and the reply is asked for after them. Taken out and
        // handed back under the message, notes AFM 3 Core wrote from memory were trusted as facts, and AFM 2 Core
        // (an iPad on iOS 26) did far worse with them handed back than left as its own turn (6 of 42 cases to 25).
        //
        // Notes that are a schema's answer sit in the session as its JSON, and the reply then wrote that JSON back
        // (AFM 3 Core Advanced, a Mac: Lofi Agent's "hey!" and "thanks!" with no system prompt). They become the
        // text they hold first, and the prompt they answered (the message) is taken out: the message then stands
        // once in the conversation, after the notes, and asks for the reply (see reasoning.ts).
        if (
          takes &&
          message !== undefined &&
          this.native.rewriteResponse &&
          (await this.rewritesResponses(signalOf(options)))
        ) {
          await this.native.rewriteResponse({
            sessionId: thread.sessionId,
            text: notes
          })
          // A native side that left the notes' prompt in (older than this adapter) has the message twice, as
          // before, and both prompts are the turn's to take out.
          if (
            thread.thought &&
            (await this.removesAnsweredPrompts(signalOf(options)))
          ) {
            thread.thought.prompts -= 1
            thread.thought.notes = 1
          }
        }
        await respond(keptReply(message), left, toolCallingModeOf(options))
      }

      // This step's text (its assistant message), and the events that write it.
      let text = ""
      const textEvents = function* (
        delta: string
      ): Generator<AdapterYieldChunk> {
        if (!delta) return
        if (!text)
          yield {
            type: EventType.TEXT_MESSAGE_START,
            messageId,
            role: "assistant",
            model,
            timestamp: timestamp()
          }
        text += delta
        yield {
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId,
          delta,
          content: text,
          model,
          timestamp: timestamp()
        }
      }
      const endText = function* (): Generator<AdapterYieldChunk> {
        if (text)
          yield {
            type: EventType.TEXT_MESSAGE_END,
            messageId,
            model,
            timestamp: timestamp()
          }
      }
      // Calls the reply writes out as text, not made (written-calls.ts): call-shaped text waits until it's known,
      // and a complete written call is the step's call, the reply ending there. The stream reads the response as
      // the native side wrote it (`thread.native`, over all its steps), only this step's part: a step that resumes
      // after tool results doesn't show the text before them again, and its first character starts a line, so a
      // call it writes straight after the results stands alone.
      const writing = offeredTools(options)
      let start = thread.native.length
      const reader = () =>
        writing.length > 0
          ? new WrittenCallStream(
              writing,
              suppliedTokens(options),
              thread.keyed,
              new Set(writing.filter(takesNoArguments).map((tool) => tool.name))
            )
          : undefined
      let stream = reader()
      const own = () => thread.native.slice(start)
      // A turn header the reply writes ends it there (turn-boundary.ts): the turn the model makes up after it,
      // a result no tool gave and an answer to it, is never shown, nor read for written calls. It's looked for
      // with tools or without, but not in a conversation that holds the header's text itself.
      const turns = !conversationStrings(options).some((s) =>
        s.includes(TURN_HEADER.slice(0, TURN_HEADER.indexOf(">") + 1))
      )
      // How much of this step's text was passed on with no stream to read it.
      let passed = 0
      // This step's text so far as it can be shown now, the calls it writes out, and whether it ended at a header.
      const read = (final: boolean) => {
        const all = own()
        const cut = turns ? turnBoundary(all, final) : { safe: all.length }
        const ended = "at" in cut
        const seen = all.slice(0, ended ? cut.at : cut.safe)
        if (stream)
          return {
            ...(ended || final ? stream.end(seen) : stream.push(seen)),
            ended
          }
        const piece = seen.slice(passed)
        passed = seen.length
        return { text: piece, calls: [] as Array<WrittenCall>, ended }
      }
      const endsHere = function* (
        this: AfmTextAdapter,
        written: ReadonlyArray<WrittenCall>,
        nativeUsage: NativeUsage | undefined,
        before: string
      ): Generator<AdapterYieldChunk> {
        // The session holds the calls as text, or a turn it made up (or is still writing after them): it ends,
        // which stops its response, and the next step's session holds the calls as calls and the reply as the
        // text shown. It ends before anything is yielded, the text before included, so a caller that stops
        // reading leaves no response running.
        thread.thought = undefined
        thread.handed.clear()
        this.close(thread)
        if (this.threads.get(stepKey) === thread) this.threads.delete(stepKey)
        if (this.paused.get(stepKey) === thread) this.paused.delete(stepKey)
        discarded = true
        yield* textEvents(before)
        yield* endText()
        const calls = written.map((call) => ({
          id: nextId("call"),
          name: call.name,
          arguments: JSON.stringify(call.arguments)
        }))
        yield* toolCallChunks(calls, messageId, model)
        const usage = thinkingUsageOf(draftUsage, nativeUsage)
        yield {
          type: EventType.RUN_FINISHED,
          runId,
          threadId,
          model,
          timestamp: timestamp(),
          finishReason: calls.length > 0 ? "tool_calls" : "stop",
          ...(usage && { usage })
        }
      }.bind(this)
      type MadeCalls = Extract<NativeEvent, { type: "toolCalls" }>["calls"]
      /** The model's calls, with the arguments chat() gets. */
      const asMade = (made: MadeCalls): MadeCalls => {
        // In a turn with notes, the calls' arguments without the control tokens the notes leaked (control-tokens.ts):
        // tokens the conversation doesn't hold, and wrappers the notes draft as a call's delimiters around the
        // same value. Values the conversation holds as they are (the user's, a tool's result) stay.
        // Only this step's notes: a call is checked against the draft it followed, not an earlier step's.
        const held =
          notes && made.some((call) => call.arguments.includes("ctrl"))
            ? heldBy(options)
            : undefined
        // Each drafted call is the evidence for at most one call of the batch.
        const repairs =
          held &&
          callsWithoutControlTokens(made, held.values, {
            tokens: held.tokens,
            notes: [notes]
          })
        return made.map((call, index) => {
          // A tool that takes no arguments, given a key: its call gets none. The session holds the call as
          // the model wrote it, and is resumed (the key isn't an argument the tool reads).
          if (thread.keyed?.has(call.name)) return { ...call, arguments: "{}" }
          const args = repairs?.[index] ?? call.arguments
          if (args === call.arguments) return call
          thread.repaired.set(call.id, args)
          return { ...call, arguments: args }
        })
      }
      /**
       * What a response ended for repeating its calls (see `REPEATED_CALLS`) comes to: the text before them and each
       * different call once, compared as chat() gets them. chat() runs the rest of a batch when it turns one call
       * away, an undo after a failed edit say, so undefined when the adapter can tell that may happen: one isn't a
       * call its tool takes (the framework leaves out of the schema what it can't hold arguments to, as `minLength`),
       * or there are several and one has arguments, which a rule of the tool's own schema (zod's `refine`) that isn't
       * in the JSON Schema the adapter gets can turn away. Such a rule on a tool without parameters can still turn its
       * call away: those are made as a batch the model made itself would be. After a turn header, they're the made-up
       * turn's, and none is made either.
       */
      const recovered = (made: MadeCalls = []) => {
        const shown = read(true)
        if (shown.ended) return { text: shown.text, calls: [] }
        const calls = distinctCalls(asMade(made), writing)
        if (!calls?.length) return undefined
        const bare = (call: WrittenCall) =>
          writing.some(
            (tool) => tool.name === call.name && takesNoArguments(tool)
          )
        return calls.length === 1 || calls.every(bare)
          ? { text: shown.text, calls }
          : undefined
      }
      let queue = thread.queue as EventQueue
      // Forced calls (see `callSchema`) asked again after the framework failed to decode one.
      let reasked = 0
      // Whether a response that filled the context (see `CONTEXT_FULL`), sent nothing (`STALL_TIMEOUT`), or repeated
      // calls that can't be made, was asked again.
      let refilled = false
      for (;;) {
        let next: NativeEvent
        try {
          next = first ?? (await queue.next(signal))
        } catch (error) {
          // Nothing for `stallTimeout` (see `STALL_TIMEOUT`): the response is stopped, and the step goes on as for an
          // error of its own.
          if (!stalled(error)) throw error
          next = await this.stopStalled(thread, queue, signal, options.logger)
        }
        const event = next
        first = undefined
        const repeats = event.type === "error" && event.code === "repeatedCalls"
        const stall = event.type === "error" && event.code === "stalled"
        // A failure of the system underneath the framework (see `systemFailure`), the first in this step and before
        // anything was sent, while the model can still run.
        const failed =
          event.type === "error" &&
          !text &&
          !refilled &&
          systemFailure(event) &&
          (await this.canRun(options))
        const recovery = repeats ? recovered(event.calls) : undefined
        if (event.type === "delta") {
          thread.native += event.text
          const shown = read(false)
          if (shown.calls.length > 0 || shown.ended) {
            yield* endsHere(shown.calls, undefined, shown.text)
            return
          }
          yield* textEvents(shown.text)
        } else if (event.type === "toolCalls") {
          // Text held back as a possible written call wasn't one: the real calls follow it. After a turn header,
          // they're the made-up turn's, and none is made.
          const shown = read(true)
          if (shown.ended) {
            yield* endsHere([], event.usage, shown.text)
            return
          }
          yield* textEvents(shown.text)
          yield* endText()
          for (const call of event.calls) thread.waiting.add(call.id)
          const calls = asMade(event.calls)
          yield* toolCallChunks(calls, messageId, model)
          // The response waits for the results, which the next step sends.
          thread.seen = keys
          paused = true
          // A session no thread keeps is still found by the step with the results.
          if (!step.kept && !thread.released) this.paused.set(step.key, thread)
          // The tokens of the pass that made the calls (the next step's pass reads their results), with a draft's before it.
          const usage = thinkingUsageOf(draftUsage, event.usage)
          yield {
            type: EventType.RUN_FINISHED,
            runId,
            threadId,
            model,
            timestamp: timestamp(),
            finishReason: "tool_calls",
            ...(usage && { usage })
          }
          return
        } else if (recovery && event.type === "error") {
          // The model made the same calls over and over (see `REPEATED_CALLS`): each different one is the step's, once.
          // The session holds none of them: it ends, and the step with their results starts a new one, which does.
          // Asked again instead, AFM 3 Core did it again in about half of the runs that did it once.
          options.logger.warn("afm response repeated its calls", {
            message: event.message,
            source: "afm.chatStream"
          })
          yield* endsHere(recovery.calls, event.usage, recovery.text)
          return
        } else if (event.type === "done" && thread.forced) {
          // A call the step had to make, as the schema's answer: the step's call. The session holds it as a
          // structured answer, not a call: it ends, and the step with the call's result starts a new one, which
          // holds it as a call.
          thread.queue = undefined
          thread.forced = false
          this.queues.delete(thread.sessionId)
          let call: WrittenCall
          try {
            const answer = JSON.parse(event.text) as Partial<WrittenCall>
            call = {
              name: String(answer.name),
              arguments: answer.arguments ?? {}
            }
          } catch (error) {
            throw new Error(
              `The model's call (toolChoice "required") wasn't JSON: ${event.text}`,
              { cause: error }
            )
          }
          yield* endsHere([call], event.usage, "")
          return
        } else if (event.type === "done") {
          // Any of the response not sent as deltas.
          if (event.text.startsWith(thread.native)) thread.native = event.text
          const shown = read(true)
          if (shown.calls.length > 0 || shown.ended) {
            thread.queue = undefined
            this.queues.delete(thread.sessionId)
            yield* endsHere(shown.calls, event.usage, shown.text)
            return
          }
          yield* textEvents(shown.text)
          yield* endText()
          thread.queue = undefined
          this.queues.delete(thread.sessionId)
          thread.seen = [
            ...keys,
            messageKey({ role: "assistant", content: text })
          ]
          // A thinking turn's notes, out of the session's conversation: the message as the user sent it, the
          // tool calls and their results as the tools gave them, then the reply. (A native side that can't
          // take them out leaves them in, as they were.) Notes in a result that the native side can't put
          // back, or a rewrite that fails, end the session: the next turn's reads the conversation as chat()
          // has it, without them.
          const {
            prompts = 0,
            message,
            notes: before = 0
          } = thread.thought ?? {}
          let ends = false
          const outputs = Object.fromEntries(thread.handed)
          const handedSome = thread.handed.size > 0
          thread.thought = undefined
          thread.handed.clear()
          // (A session no thread keeps ends with the step: nothing to take out of it. With `trimThinking` false
          // they stay, and the turn stays cached.)
          if (this.trimThinking && step.kept && (prompts > 0 || handedSome)) {
            const rewritten =
              (!handedSome ||
                (await this.restoresToolOutputs(signalOf(options)))) &&
              (await this.native
                .rewriteTurn?.({
                  sessionId: thread.sessionId,
                  prompts,
                  ...(message !== undefined && { prompt: message }),
                  ...(handedSome && { outputs }),
                  ...(before > 0 && { notes: before })
                })
                ?.then(
                  () => true,
                  () => false
                ))
            if (rewritten === false || (handedSome && !rewritten)) ends = true
          }
          if (ends && step.kept) {
            this.close(thread)
            if (this.threads.get(step.key) === thread)
              this.threads.delete(step.key)
            if (this.paused.get(step.key) === thread)
              this.paused.delete(step.key)
            discarded = true
          }
          const usage = thinkingUsageOf(draftUsage, event.usage)
          yield {
            type: EventType.RUN_FINISHED,
            runId,
            threadId,
            model,
            timestamp: timestamp(),
            finishReason: "stop",
            ...(usage && { usage })
          }
          return
        } else if (
          thread.forced &&
          event.code === "decodingFailure" &&
          !text &&
          reasked < FORCED_CALL_RETRIES
        ) {
          // A call the step had to make whose answer the framework failed to decode: asked again of a new session
          // that holds the conversation as chat() has it, under the same schema. The step still makes a call, and
          // the caller doesn't get the framework's error. AFM 2 Core (an iPad, iOS 26) threw it now and then at
          // DeckGen's "can you add one?" under `toolChoice: "required"` ("Failed to extract content"); the same call
          // passed on other runs. Only an uncapped call: with `maximumResponseTokens` set, iOS 26's bridge reports any
          // failure to decode a structured answer as "length" (it has no token counts to tell a cut-off from anything
          // else), and a cut-off isn't asked again: it would be cut off again.
          reasked += 1
          thread.thought = undefined
          thread.handed.clear()
          queue = await respond(
            await this.renew(thread, options),
            thread.tokens,
            "required"
          )
        } else if (
          (repeats || stall || failed || CONTEXT_FULL.has(event.code)) &&
          !text &&
          !refilled
        ) {
          // Nothing of this step was sent: it's asked again of a new session that holds the conversation as chat()
          // has it (its notes left out, as for a forced call). A step that resumed a response after its tools'
          // results too: those calls are in the conversation with their results, and aren't made again. Text held
          // back as a possible written call goes with the response.
          refilled = true
          // The new session doesn't hold the notes: its calls aren't checked against them.
          notes = ""
          options.logger.warn(
            repeats
              ? "afm response repeated calls that can't be made, asked again"
              : stall
                ? "afm response sent nothing, stopped and asked again"
                : failed
                  ? "afm response failed in the system, asked again"
                  : "afm response filled the context, asked again",
            {
              code: event.code,
              message: event.message,
              ...(stall && event.usage && { usage: event.usage }),
              ...(event.domain !== undefined && {
                domain: event.domain,
                errorCode: event.errorCode,
                underlying: event.underlying
              }),
              source: "afm.chatStream"
            }
          )
          thread.thought = undefined
          thread.handed.clear()
          const forced = thread.forced
          queue = await respond(
            await this.renew(thread, options),
            thread.tokens,
            forced ? "required" : toolCallingModeOf(options)
          )
          start = 0
          passed = 0
          stream = reader()
        } else {
          const message = repeats
            ? `${event.message}. None was made: they couldn't be checked as a whole.`
            : (stall || CONTEXT_FULL.has(event.code)) && !text && refilled
              ? `The model sent no text and no tool call, asked twice. ${event.message}`
              : event.message
          throw Object.assign(new Error(message), { code: event.code })
        }
      }
    } catch (error) {
      const aborted = !!signal?.aborted
      if (step) {
        if (aborted)
          void this.native
            .cancel({ sessionId: step.thread.sessionId })
            .catch(() => undefined)
        // A stopped or failed response leaves the session behind: the next step starts a new one.
        this.close(step.thread)
        if (this.threads.get(step.key) === step.thread)
          this.threads.delete(step.key)
        if (this.paused.get(step.key) === step.thread)
          this.paused.delete(step.key)
      }
      options.logger.errors("afm chatStream failed", {
        error,
        source: "afm.chatStream"
      })
      yield runError(error, aborted, runId, model)
    } finally {
      const steps = this.active.get(key)
      steps?.delete(active)
      if (steps?.size === 0) this.active.delete(key)
      if (step) {
        step.thread.busy = false
        // A session no thread keeps ends with its step, unless its response waits for tools; one let go
        // by destroyThread() ends with it, waiting or not.
        if (step.thread.released || (!step.kept && !paused && !discarded))
          this.close(step.thread)
      }
    }
  }

  /**
   * Structured output as events, for `chat({ outputSchema })`, streaming or not:
   * the events chat() would make around `structuredOutput()` itself, but with the
   * error's code. chat() keeps a run error's code only from its RUN_ERROR event,
   * and its own wrapper keeps only a parse failure's ("structured-output-parse-failed"),
   * so without this a guardrail violation lost its code.
   */
  async *structuredOutputStream(
    options: StructuredOutputOptions<AfmTextModelOptions>
  ): AsyncIterable<AdapterYieldChunk> {
    const { chatOptions } = options
    const runId = chatOptions.runId ?? nextId("run")
    const { threadId } = chatOptions
    const messageId = nextId("msg")
    const model = this.model
    // Before the first event, as in `chatStream`.
    const since = this.destroyed
    yield {
      type: EventType.RUN_STARTED,
      runId,
      threadId,
      model,
      timestamp: Date.now()
    }
    let result: StructuredOutputResult<unknown>
    try {
      // With reasoning, the working notes come first, as reasoning events.
      result = yield* this.answerStructured(options, since)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const own = (error as { code?: unknown } | undefined)?.code
      const parseFailed =
        error instanceof SyntaxError ||
        (error instanceof Error && error.cause instanceof SyntaxError)
      const code =
        typeof own === "string"
          ? own
          : parseFailed
            ? "structured-output-parse-failed"
            : undefined
      yield {
        type: EventType.RUN_ERROR,
        runId,
        threadId,
        model,
        timestamp: Date.now(),
        message,
        ...(code && { code }),
        error: { message, ...(code && { code }) }
      }
      return
    }
    yield {
      type: EventType.TEXT_MESSAGE_START,
      messageId,
      role: "assistant",
      model,
      timestamp: Date.now()
    }
    yield {
      type: EventType.TEXT_MESSAGE_CONTENT,
      messageId,
      delta: result.rawText,
      model,
      timestamp: Date.now()
    }
    yield {
      type: EventType.TEXT_MESSAGE_END,
      messageId,
      model,
      timestamp: Date.now()
    }
    yield {
      type: EventType.CUSTOM,
      name: "structured-output.complete",
      value: { object: result.data, raw: result.rawText },
      model,
      timestamp: Date.now()
    }
    yield {
      type: EventType.RUN_FINISHED,
      runId,
      threadId,
      model: result.model ?? model,
      timestamp: Date.now(),
      finishReason: "stop",
      ...(result.usage && { usage: result.usage })
    }
  }

  /**
   * A JSON answer for `chat({ outputSchema })`: a session holding the
   * conversation answers its last message, held to the schema by the
   * framework, and the answer comes back as the framework wrote it.
   */
  async structuredOutput(
    options: StructuredOutputOptions<AfmTextModelOptions>
  ): Promise<StructuredOutputResult<unknown>> {
    // The notes of a thinking answer aren't streamed here: structuredOutputStream() has them.
    const steps = this.answerStructured(options)
    for (;;) {
      const step = await steps.next()
      if (step.done) return step.value
    }
  }

  /**
   * A structured answer's steps. With `reasoning: "high"` and a message to
   * answer, the session first drafts working notes about it, which come as
   * reasoning events; the answer, held to the schema, is then asked for with
   * the notes in hand, as a reply is (see reasoning.ts). The session is the
   * answer's own and has no tools.
   */
  private async *answerStructured(
    options: StructuredOutputOptions<AfmTextModelOptions>,
    // The `destroy()` count the step began at (`alive`): the caller's, where it gave an event out first.
    since = this.destroyed
  ): AsyncGenerator<AdapterYieldChunk, StructuredOutputResult<unknown>> {
    const { chatOptions, outputSchema } = options
    const signal = signalOf(chatOptions)
    signal?.throwIfAborted()
    this.alive(since)
    await this.listen(signalOf(chatOptions))
    const model = this.model
    // A structured answer's session offers no tools.
    const { history: earlier, prompt: message } = await this.conversationOf(
      chatOptions,
      []
    )
    // A request stopped while the native side was asked what it can do starts no session.
    signal?.throwIfAborted()
    this.alive(since)
    const thread = await this.open(chatOptions, [], "", earlier)
    try {
      const { temperature, maximumResponseTokens: max } =
        chatOptions.modelOptions ?? {}
      const include =
        chatOptions.modelOptions?.includeSchemaInPrompt ??
        this.includeSchemaInPrompt
      /** A response of the session's to `prompt`, as events; with a `schema`, held to it. */
      const respond = async (
        prompt: string,
        tokens: number | undefined,
        schema?: ReturnType<typeof toNativeSchema>
      ) => {
        // A request stopped while its session was set up starts no response.
        signal?.throwIfAborted()
        this.alive(since)
        const queue = new EventQueue(this.stallTimeout)
        thread.turn += 1
        thread.queue = queue
        this.queues.set(thread.sessionId, thread)
        await this.within(
          this.native.respond({
            sessionId: thread.sessionId,
            turn: thread.turn,
            prompt,
            ...(schema !== undefined && { schema }),
            options: {
              ...(temperature !== undefined && { temperature }),
              ...(tokens !== undefined && { maximumResponseTokens: tokens }),
              ...(this.samplingOf(chatOptions) && {
                sampling: this.samplingOf(chatOptions)
              }),
              ...(schema !== undefined &&
                include === false && { includeSchemaInPrompt: false })
            }
          }),
          signal
        )
        return queue
      }

      const thinking = thinkingOf(chatOptions, model)
      let draft: NativeUsage | undefined
      let prompt = message
      // What a session that holds nothing of this step would be asked for the same answer (see `repaired`).
      let whole = message
      let left = max
      // Notes that failed in the system (see `systemFailure`): the answer is asked for without them.
      let notesFailed = false
      if (thinking && message) {
        const takes = await this.editsTranscript(signalOf(chatOptions))
        const reasoningId = nextId("reasoning")
        // The budget caps the notes; `maximumResponseTokens` covers the notes and the answer together.
        const draftTokens =
          max === undefined ? thinking.budget : Math.min(thinking.budget, max)
        const queue = await respond(
          draftPrompt(message, answerInstruction(takes)),
          draftTokens
        )
        let notes = ""
        // The notes as the model wrote them (`notes`), and as they're shown and handed on: without control
        // tokens (control-tokens.ts), but for those the conversation holds itself.
        const supplied = suppliedTokens(chatOptions)
        const shown = controlTokenFilter(supplied)
        const showNote = function* (
          delta: string
        ): Generator<AdapterYieldChunk> {
          if (!delta) return
          yield {
            type: EventType.REASONING_MESSAGE_CONTENT,
            messageId: reasoningId,
            delta,
            model,
            timestamp: Date.now()
          }
        }
        const noteEvents = function* (
          delta: string
        ): Generator<AdapterYieldChunk> {
          if (!delta) return
          if (!notes) {
            yield {
              type: EventType.REASONING_START,
              messageId: reasoningId,
              model,
              timestamp: Date.now()
            }
            yield {
              type: EventType.REASONING_MESSAGE_START,
              messageId: reasoningId,
              role: "reasoning",
              model,
              timestamp: Date.now()
            }
          }
          notes += delta
          yield* showNote(shown.push(delta))
        }
        const endNotes = function* (): Generator<AdapterYieldChunk> {
          if (!notes) return
          yield* showNote(shown.flush())
          yield {
            type: EventType.REASONING_MESSAGE_END,
            messageId: reasoningId,
            model,
            timestamp: Date.now()
          }
          yield {
            type: EventType.REASONING_END,
            messageId: reasoningId,
            model,
            timestamp: Date.now()
          }
        }
        try {
          for (;;) {
            const event = await queue.next(signal)
            if (event.type === "delta") yield* noteEvents(event.text)
            else if (event.type === "error")
              throw Object.assign(new Error(event.message), {
                code: event.code
              })
            else if (event.type === "done") {
              // Any of the notes not sent as deltas.
              if (event.text.startsWith(notes))
                yield* noteEvents(event.text.slice(notes.length))
              draft = event.usage
              break
            }
          }
        } catch (error) {
          if (!systemFailure(error as { code?: unknown })) {
            yield* endNotes()
            throw error
          }
          // As a chat step's notes: the tool has nothing to lose, and the answer is asked for as the message in a
          // session of its own, which holds nothing of the failed notes.
          chatOptions.logger.warn(
            "afm answer's notes failed in the system, answered without them",
            {
              code: (error as { code?: unknown }).code,
              message: (error as Error).message,
              source: "afm.structuredOutput"
            }
          )
          notesFailed = true
          draft = undefined
        }
        yield* endNotes()
        if (!notesFailed) {
          left =
            max === undefined ? undefined : max - (draft?.outputTokens ?? 0)
          if (left !== undefined && left <= 0)
            throw Object.assign(
              new Error(
                "The notes used up maximumResponseTokens: none are left for the answer"
              ),
              { code: "length" }
            )
          // The notes and their prompt come out where the session's conversation can be changed, and the answer is
          // to the message with the notes; elsewhere they stay, and the answer is asked for after them.
          if (takes)
            await this.native.trimTranscript?.({
              sessionId: thread.sessionId,
              entries: 2
            })
          const handed = withoutControlTokens(notes, supplied)
          prompt = takes ? thoughtsPrompt(message, handed) : REPLY_PROMPT
          whole = thoughtsPrompt(message, handed)
        }
      }

      const schema = toNativeSchema(outputSchema, "Answer")
      let ended = notesFailed
        ? await this.reasked(
            chatOptions,
            earlier,
            whole,
            schema,
            left,
            signal,
            since
          )
        : await ending(await respond(prompt, left, schema), signal)
      // A prompt the framework took for an unsupported language is asked once more under a label in English,
      // in a session of its own (repair.ts).
      if (
        ended.type === "error" &&
        ended.code === "unsupportedLanguageOrLocale" &&
        whole &&
        underLabel(whole) !== whole
      ) {
        whole = underLabel(whole)
        ended = await this.reasked(
          chatOptions,
          earlier,
          whole,
          schema,
          left,
          signal,
          since
        )
      }
      // An answer that failed in the system (see `systemFailure`) is asked once more, in a session of its own.
      // (Not after notes that failed so: the answer was already asked for in a session of its own.)
      if (
        ended.type === "error" &&
        systemFailure(ended) &&
        !notesFailed &&
        (await this.canRun(chatOptions))
      ) {
        chatOptions.logger.warn(
          "afm answer failed in the system, asked again",
          {
            code: ended.code,
            message: ended.message,
            source: "afm.structuredOutput"
          }
        )
        ended = await this.reasked(
          chatOptions,
          earlier,
          whole,
          schema,
          left,
          signal,
          since
        )
      }
      if (ended.type === "done") {
        const usage = draft
          ? thinkingUsageOf(draft, ended.usage)
          : usageOf(ended.usage)
        // The answer as the framework held it to the schema (a SyntaxError, TanStack's parse failure, if it isn't JSON).
        return {
          data: JSON.parse(ended.text) as unknown,
          rawText: ended.text,
          model,
          ...(usage && { usage })
        }
      }
      // An answer the guardrails refused is asked for once more as text, where they are the permissive ones (repair.ts).
      if (
        ended.code === "guardrailViolation" &&
        this.guardrailsOf(chatOptions) === "permissiveContentTransformations"
      ) {
        const repair = await this.repaired(
          chatOptions,
          earlier,
          whole,
          outputSchema,
          left,
          signal,
          since
        )
        if (repair) {
          const usage = draft
            ? thinkingUsageOf(draft, repair.usage)
            : usageOf(repair.usage)
          return {
            data: repair.data,
            rawText: JSON.stringify(repair.data),
            model,
            ...(usage && { usage })
          }
        }
      }
      throw Object.assign(new Error(ended.message), { code: ended.code })
    } finally {
      this.close(thread)
    }
  }

  /**
   * The same structured answer asked of a session of its own (it holds the
   * conversation, and nothing of the step that failed): how its response ends.
   */
  private async reasked(
    chatOptions: TextOptions<AfmTextModelOptions>,
    earlier: Array<NativeMessage>,
    prompt: string,
    schema: ReturnType<typeof toNativeSchema>,
    tokens: number | undefined,
    signal: AbortSignal | undefined,
    since: number
  ): Promise<Ended> {
    // The step's `destroy()` count (`alive`): none since, before the session and before its response.
    this.alive(since)
    const thread = await this.open(chatOptions, [], "", earlier)
    try {
      this.alive(since)
      const queue = new EventQueue(this.stallTimeout)
      thread.turn = 1
      thread.queue = queue
      this.queues.set(thread.sessionId, thread)
      const { temperature } = chatOptions.modelOptions ?? {}
      const include =
        chatOptions.modelOptions?.includeSchemaInPrompt ??
        this.includeSchemaInPrompt
      await this.within(
        this.native.respond({
          sessionId: thread.sessionId,
          turn: 1,
          prompt,
          schema,
          options: {
            ...(temperature !== undefined && { temperature }),
            ...(tokens !== undefined && { maximumResponseTokens: tokens }),
            ...(this.samplingOf(chatOptions) && {
              sampling: this.samplingOf(chatOptions)
            }),
            ...(include === false && { includeSchemaInPrompt: false })
          }
        }),
        signal
      )
      return await ending(queue, signal)
    } finally {
      this.close(thread)
    }
  }

  /**
   * A structured answer the guardrails refused, asked for as text of a session
   * of its own (it holds the conversation, and nothing of the refused step):
   * `prompt`, then the answer's outline, the schema and an ask for JSON alone.
   * The answer read out of the text, where it fits the schema. Text that
   * doesn't fit is asked for once more, in another session: the model writes
   * something else the second time more often than not. Nothing where neither
   * fits, or where the text is refused too.
   */
  private async repaired(
    chatOptions: TextOptions<AfmTextModelOptions>,
    earlier: Array<NativeMessage>,
    prompt: string,
    outputSchema: StructuredOutputOptions<AfmTextModelOptions>["outputSchema"],
    tokens: number | undefined,
    signal: AbortSignal | undefined,
    since: number
  ): Promise<{ data: unknown; usage: NativeUsage | undefined } | undefined> {
    const { temperature } = chatOptions.modelOptions ?? {}
    for (let attempt = 0; attempt < 2; attempt++) {
      // The step's `destroy()` count (`alive`): none since, before each retry's session and its response.
      this.alive(since)
      const thread = await this.open(chatOptions, [], "", earlier)
      try {
        this.alive(since)
        const queue = new EventQueue(this.stallTimeout)
        thread.turn = 1
        thread.queue = queue
        this.queues.set(thread.sessionId, thread)
        await this.within(
          this.native.respond({
            sessionId: thread.sessionId,
            turn: 1,
            prompt: [prompt, jsonAsk(outputSchema)]
              .filter(Boolean)
              .join("\n\n"),
            options: {
              ...(temperature !== undefined && { temperature }),
              ...(tokens !== undefined && { maximumResponseTokens: tokens }),
              ...(this.samplingOf(chatOptions) && {
                sampling: this.samplingOf(chatOptions)
              })
            }
          }),
          signal
        )
        for (;;) {
          const event = await queue.next(signal)
          // Text that is refused too isn't asked for again.
          if (event.type === "error") return undefined
          if (event.type === "done") {
            const data = answerIn(event.text, outputSchema)
            if (data !== undefined) return { data, usage: event.usage }
            break
          }
        }
      } finally {
        this.close(thread)
      }
    }
    return undefined
  }
}

/** How a response ends: done, or with an error. */
type Ended = Extract<NativeEvent, { type: "done" | "error" }>

/** Reads a response to its end. */
async function ending(
  queue: EventQueue,
  signal: AbortSignal | undefined
): Promise<Ended> {
  for (;;) {
    const event = await queue.next(signal)
    if (event.type === "done" || event.type === "error") return event
  }
}

/**
 * A TanStack AI text adapter for Apple's on-device model, through the
 * Foundation Models framework (the Capacitor plugin on iOS, by default).
 * The model is Apple's system model ("system"), so naming it is optional.
 *
 * @example
 * ```ts
 * const adapter = afmText()
 * if ((await adapter.availability()) === "available") {
 *   chat({ adapter, messages, tools })
 * }
 * ```
 */
export function afmText(config?: AfmConfig): AfmTextAdapter
export function afmText(model: AfmChatModel, config?: AfmConfig): AfmTextAdapter
export function afmText(
  modelOrConfig?: AfmChatModel | AfmConfig,
  config: AfmConfig = {}
): AfmTextAdapter {
  return typeof modelOrConfig === "string"
    ? new AfmTextAdapter(config, modelOrConfig)
    : new AfmTextAdapter(modelOrConfig ?? {}, "system")
}
