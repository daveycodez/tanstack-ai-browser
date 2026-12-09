/**
 * A TanStack AI text adapter for the browser's built-in language model,
 * through the Prompt API (`LanguageModel`): Gemini Nano in Chrome,
 * Aion-1.1-Instruct in Edge. The browser downloads and runs the model itself;
 * nothing leaves the device. Hand it to `chat()` like any hosted model's
 * adapter: `chat()` runs tools and the agent loop, and each `chatStream`
 * call here is one step of the model, streamed back as AG-UI events.
 *
 * Each thread (`threadId`) keeps a session: a step prompts it with only the
 * messages it hasn't seen, and a conversation that changed (an edit, a new
 * system prompt) starts a new one. Tools use the browser's own tool calling
 * where it has it (the session declares them; calls and results are
 * `tool-call` and `tool-response` content), else they go by prompt
 * (`tools.ts`). Structured output prompts the thread's session under the
 * Prompt API's own `responseConstraint`. With `reasoning: "high"`, a step
 * drafts working notes before its reply (`reasoning.ts`), each on a clone of
 * the thread's session; a structured answer drafts them before its JSON too.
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

import { contentText, mediaIn, toLanguageModelMessages } from "./messages.js"
import {
  baseOptions,
  createSession,
  DEFAULT_LANGUAGES,
  MEDIA_INPUTS,
  promptApiAvailability
} from "./model.js"
import type { Availability, MediaInput } from "./model.js"
import { PROMPT_API_MODEL_REASONING } from "./model-meta.js"
import type {
  PromptApiChatModel,
  PromptApiModelReasoningByName
} from "./model-meta.js"
import {
  answerInstruction,
  draftInstruction,
  draftPrompt,
  earlierNotes,
  keptNotesReply,
  REFERENCE_CONSTRAINT,
  referenceOf,
  withWorkingNotes
} from "./reasoning.js"
import { RUNAWAY_WHITESPACE, tokenCap, whitespaceRun } from "./runaway.js"
import { differsFromStreamed, streamedCall } from "./streamed-call.js"
import {
  callDecision,
  closedCall,
  DECIDES,
  DATA_KEYWORDS,
  filledArguments,
  pinnedTool,
  soundArguments,
  NAMED_SCHEMAS,
  replyReader,
  textStart,
  toolCallReader,
  toolSystemPrompt
} from "./tools.js"
import { PromptApiVariant } from "./variant.js"
import { toolClasses } from "./types.js"
import type {
  DownloadProgressCallback,
  LanguageModelContent,
  LanguageModelInput,
  LanguageModelMessage,
  LanguageModelPromptOptions,
  LanguageModelSession,
  LanguageModelToolCall,
  SamplingMode
} from "./types.js"

export type PromptApiConfig = {
  /**
   * Languages the conversation is in, input and output: ["en"] by default.
   * Chrome's model takes "en", "es", "ja", "de" and "fr", and checks its
   * safety filters for the output language.
   */
  languages?: ReadonlyArray<string>
  /**
   * Kinds of input besides text the conversation will have ("image",
   * "audio"), for `availability()`: images need more of the device, audio a
   * GPU. Text only by default. Sessions expect what each conversation has.
   */
  inputs?: ReadonlyArray<MediaInput>
  /**
   * The browser's download of its model, 0 to 1, when a call starts it; then
   * 1 once a session has started. To download ahead of time, see `create`.
   */
  onDownloadProgress?: DownloadProgressCallback
  /**
   * Leave the JSON schema of structured output (`chat({ outputSchema })`) out
   * of the model's input. The default for every call (a request's
   * `modelOptions.omitResponseConstraintInput` overrides it). Off by default: Chrome then writes a description of
   * the schema into the model's input and also holds the reply to it. On,
   * Chrome still holds the reply to the schema but doesn't write it into the
   * input, which saves those tokens on every call, a lot for large schemas or
   * ones made per message. The model then sees no field names or allowed
   * values, so the prompt should describe the JSON it expects. Sent only with a
   * schema; a Chrome that doesn't know the option ignores it.
   */
  omitResponseConstraintInput?: boolean
  /** Most tokens a reply may write, for every call (`modelOptions.maxOutputTokens` overrides it). None by default. */
  maxOutputTokens?: number
  /**
   * Called when a thread's session overflows its context window (the
   * session's `contextoverflow` event): Chrome then drops the oldest
   * messages after the system prompt to make room.
   */
  onContextOverflow?: (event: Event) => void
}

/** Per-call `modelOptions`: the session's sampling. */
export type PromptApiTextModelOptions = {
  /**
   * Sampling preset, "most-predictable" to "most-creative" ("balanced" by
   * default). Chrome takes it on web pages only in its Sampling Parameters
   * origin trial.
   */
  samplingMode?: SamplingMode
  /** Raw sampling, for extensions (web pages ignore it). Chrome refuses it together with `samplingMode`. */
  temperature?: number
  topK?: number
  /**
   * This request's: leave the JSON schema of structured output (`chat({ outputSchema })`) out
   * of the model's input. Off by default (or the adapter's `omitResponseConstraintInput`): Chrome then writes a description of
   * the schema into the model's input and also holds the reply to it. On,
   * Chrome still holds the reply to the schema but doesn't write it into the
   * input, which saves those tokens on every call, a lot for large schemas or
   * ones made per message. The model then sees no field names or allowed
   * values, so the prompt should describe the JSON it expects. Sent only with a
   * schema; a Chrome that doesn't know the option ignores it.
   */
  omitResponseConstraintInput?: boolean
  /**
   * Most tokens this reply may write (or the adapter's `maxOutputTokens`): the
   * Prompt API has no cap, so the adapter stops the reply once it has
   * streamed this many pieces (a token each in Chrome 157, and at least one). A reply stopped there finishes
   * with "length"; a structured answer fails with code "length".
   */
  maxOutputTokens?: number
}

type MetadataByModality = {
  text: unknown
  image: unknown
  audio: unknown
  video: unknown
  document: unknown
}

/**
 * A thread's session (kept from the moment a step reserves it, while the
 * browser makes it), the settings it was made with, and the messages it holds.
 */
type Kept = {
  session: Promise<LanguageModelSession>
  settings: string
  seen: Array<string>
  busy: boolean
  /** Let go by `destroyThread()` while a step was using it: the step closes it when it ends. */
  released?: boolean
  /** The working notes of the turn in progress, a step's each: its later steps read them (see reasoning.ts). */
  notes?: Array<string>
}

/**
 * A step under way: `destroy()` aborts its signal (the caller's too, as one)
 * and ends the sessions it made for itself (clones, or a new session for a
 * retry), so a step that's stopped writes nothing more and emits no event.
 */
type Life = {
  signal: AbortSignal
  abort: AbortController
  sessions: Set<LanguageModelSession>
  /** The thread the step is for, and whether `destroyThread()` let it go since the step began: then it keeps no session. */
  key: string
  released: boolean
}

/** Sessions already destroyed: each ends once, whichever of a step and `destroy()` gets to it first. */
const destroyed = new WeakSet<LanguageModelSession>()
const destroySession = (session: LanguageModelSession) => {
  if (destroyed.has(session)) return
  destroyed.add(session)
  session.destroy()
}

/** Closes a session once it's made; one that failed to start has nothing to close. */
const close = (session: Promise<LanguageModelSession>) =>
  void session.then(destroySession, () => undefined)

/** A call's arguments as compared: their JSON as parsed, else the text. */
const argumentsKey = (text: string) => {
  try {
    return JSON.stringify(JSON.parse(text))
  } catch {
    return text
  }
}

/**
 * A message as compared with what a session holds. The model's own replies
 * go by their text and their calls (each one's id, name and arguments: a
 * native call is in the session too, so an edited one isn't what it holds).
 */
const messageKey = (m: ModelMessage) =>
  m.role === "assistant"
    ? JSON.stringify([
        "assistant",
        contentText(m.content).trim(),
        (m.toolCalls ?? []).map((call) => [
          call.id,
          call.function.name,
          argumentsKey(call.function.arguments)
        ])
      ])
    : JSON.stringify([m.role, m.content, m.toolCallId ?? null, m.error ?? null])

/** Whether a step must call a tool: `toolChoice: "required"`, or a tool named. */
const mustCall = ({ toolChoice }: TextOptions<PromptApiTextModelOptions>) =>
  toolChoice === "required" || typeof toolChoice === "object"

/**
 * The JSON schema of a call to one of `tools`, for the Prompt API's
 * `responseConstraint`: `{"name", "arguments"}`, the arguments held to the
 * tool's own schema (the call as the system prompt shows it, without its
 * fence). With more than one tool, a call to any of them.
 */
function callConstraint(tools: ReadonlyArray<Tool>): object {
  const calls = tools.map((tool, index) => ({
    type: "object",
    properties: {
      name: { type: "string", enum: [tool.name] },
      arguments: embedded(
        tool.inputSchema ?? { type: "object", properties: {} },
        `${tools.length === 1 ? "" : `/anyOf/${index}`}/properties/arguments`
      )
    },
    required: ["name", "arguments"],
    additionalProperties: false
  }))
  return calls.length === 1 ? calls[0] : { anyOf: calls }
}

/**
 * A tool's schema placed at `at` (a JSON pointer) in a larger one. Its local
 * references reach what they reached at the tool schema's own root:
 * - a pointer (`"$ref": "#/$defs/Label"`) points there;
 * - a named anchor's (`"$ref": "#Label"`, for `"$anchor": "Label"`) becomes
 *   the pointer to the schema the tool gave that name, and the anchor is left
 *   out: two tools may each name a `Label`, and one schema holds a name once.
 *
 * Not inside a schema with its own `$id` (its references resolve against it,
 * wherever it sits), nor in data (`const`, `enum`, `default`, `examples`)
 * rather than schemas.
 */
function embedded(schema: unknown, at: string): unknown {
  const anchors = new Map<string, string>()
  // Once to find the anchors, wherever they are; again for the references to them.
  const placed = rescoped(schema, at, anchors, "")
  return anchors.size > 0 ? rescoped(schema, at, anchors, "") : placed
}

/** `embedded`'s walk: `path` is the pointer to `schema` in the tool's own, and `anchors` the names found so far. */
function rescoped(
  schema: unknown,
  at: string,
  anchors: Map<string, string>,
  path: string
): unknown {
  if (Array.isArray(schema))
    return schema.map((item, index) =>
      rescoped(item, at, anchors, `${path}/${index}`)
    )
  if (!schema || typeof schema !== "object" || "$id" in schema) return schema
  return Object.fromEntries(
    Object.entries(schema).flatMap(([key, value]) => {
      const under = `${path}/${pointerToken(key)}`
      if (key === "$anchor" && typeof value === "string") {
        if (!anchors.has(value)) anchors.set(value, path)
        return []
      }
      if (
        key === "$ref" &&
        typeof value === "string" &&
        value.startsWith("#")
      ) {
        const to =
          value === "#" || value.startsWith("#/")
            ? value.slice(1)
            : anchors.get(value.slice(1))
        return [[key, to === undefined ? value : `#${at}${to}`]]
      }
      if (DATA_KEYWORDS.has(key)) return [[key, value]]
      if (NAMED_SCHEMAS.has(key) && value && typeof value === "object")
        return [
          [
            key,
            Object.fromEntries(
              Object.entries(value).map(([name, sub]) => [
                name,
                rescoped(sub, at, anchors, `${under}/${pointerToken(name)}`)
              ])
            )
          ]
        ]
      return [[key, rescoped(value, at, anchors, under)]]
    })
  )
}

/**
 * A key as a token of a JSON pointer in a `$ref`: escaped as a pointer's
 * (`~0`, `~1`), then as a URI fragment's, which a validator decodes first
 * (a key `foo%20bar` would otherwise be read as `foo bar`).
 */
const pointerToken = (key: string) => {
  const token = key.replace(/~/g, "~0").replace(/\//g, "~1")
  try {
    return encodeURI(token).replace(/#/g, "%23")
  } catch {
    // A lone surrogate, which no URI holds: the token as it is.
    return token
  }
}

/** The call in a reply held to `callConstraint(tools)`: `id` is the one its streamed arguments went out under. */
function forcedCall(
  written: string,
  tools: ReadonlyArray<Tool>,
  id?: string
): StepCall {
  const call = JSON.parse(written) as { name?: unknown; arguments?: unknown }
  if (!tools.some((tool) => tool.name === call.name))
    throw new Error(
      `The model called "${String(call.name)}", which isn't one of the tools`
    )
  return {
    id: id ?? nextId("call"),
    name: call.name as string,
    arguments: call.arguments ?? {}
  }
}

/** The tools a step offers: none for `toolChoice: "none"`, only the chosen one for a named choice. */
function offeredTools(
  options: TextOptions<PromptApiTextModelOptions>
): ReadonlyArray<Tool> {
  const { toolChoice, tools = [] } = options
  if (toolChoice === "none") return []
  if (typeof toolChoice === "object")
    return tools.filter((tool) => tool.name === toolChoice.name)
  return tools
}

/**
 * A step's system prompt and the settings its session is made with: with the
 * browser's own tool use (`native`), the caller's system prompt as given and
 * the tools declared on the session; else the caller's, then the tools by
 * prompt.
 */
function sessionSettings(
  options: TextOptions<PromptApiTextModelOptions>,
  tools: ReadonlyArray<Tool>,
  native: boolean
) {
  const caller = normalizeSystemPrompts(options.systemPrompts)
    .map((p) => p.content)
    .join("\n\n")
  const system = native ? caller : toolSystemPrompt(caller, tools)
  const declared = native
    ? tools.map((tool) => [tool.name, tool.description, tool.inputSchema])
    : null
  const { samplingMode, temperature, topK } = options.modelOptions ?? {}
  return {
    system,
    settings: JSON.stringify([
      system,
      declared,
      samplingMode,
      temperature,
      topK,
      mediaIn(options.messages)
    ])
  }
}

/**
 * A step's thinking, for `reasoning: "high"` (any level of thinking is the
 * model's one): its token budget, if it has one. Undefined for a step that
 * doesn't think: reasoning off or none, or a budget of no tokens.
 */
function thinkingOf(
  options: TextOptions<PromptApiTextModelOptions>,
  model: PromptApiChatModel
) {
  const reasoning = resolveReasoning(
    options.reasoning,
    PROMPT_API_MODEL_REASONING[model]
  )
  if (reasoning?.level !== "high") return undefined
  if (reasoning.budgetTokens !== undefined && reasoning.budgetTokens <= 0)
    return undefined
  return { budget: reasoning.budgetTokens }
}

/**
 * Text as it streams, without the whitespace it ends with: each piece's
 * trailing whitespace is held back and goes out with the next text, so what
 * the model writes last, if only whitespace, is never streamed. Gemini Nano
 * (Chrome 158) ends most replies and notes with "\n\n\n\n".
 */
const untrailed = () => {
  let held = ""
  return (piece: string) => {
    const text = held + piece
    const shown = text.trimEnd()
    held = text.slice(shown.length)
    return shown
  }
}

/** A piece of a reply as text: a string, or `text` content. */
const pieceText = (piece: string | LanguageModelContent) =>
  typeof piece === "string"
    ? piece
    : piece.type === "text"
      ? String(piece.value)
      : ""

/** Whether a conversation (its messages' keys) goes on from what a kept session holds, with its settings. */
const goesOnFrom = (held: Kept, settings: string, keys: Array<string>) =>
  !held.busy &&
  held.settings === settings &&
  held.seen.length < keys.length &&
  held.seen.every((key, i) => key === keys[i])

let ids = 0
const nextId = (prefix: string) =>
  `${prefix}_${Date.now().toString(36)}_${(ids++).toString(36)}`

/** A tool call a step ends with. */
type StepCall = { id: string; name: string; arguments: unknown }

/** What a draft ends with: its notes, the pieces they took, whether the output cap stopped them, and any tool call it made. */
type Drafted = {
  notes: string
  pieces: number
  capped: boolean
  calls: Array<StepCall>
}

/** The browser's own call as a step's, with its id when it gives one. */
const stepCall = (call: LanguageModelToolCall): StepCall => ({
  id: call.callId || call.callID || nextId("call"),
  name: call.name,
  arguments: call.arguments
})

/** The caller's signal: the legacy `abortController` first, then `request`. */
const signalOf = (options: TextOptions<PromptApiTextModelOptions>) =>
  options.abortController?.signal ??
  (options.request as RequestInit | undefined)?.signal ??
  undefined

export class PromptApiTextAdapter extends BaseTextAdapter<
  PromptApiChatModel,
  PromptApiTextModelOptions,
  readonly ["text", "image", "audio"],
  MetadataByModality,
  ReadonlyArray<string>,
  unknown,
  never,
  PromptApiModelReasoningByName[PromptApiChatModel]
> {
  override readonly kind = "text" as const
  readonly name = "prompt-api" as const
  override readonly provider = "prompt-api" as const
  override readonly api = "prompt-api" as const
  override readonly inputModalities = ["text", "image", "audio"] as const
  private readonly languages: ReadonlyArray<string>
  private readonly inputs: ReadonlyArray<MediaInput>
  private readonly onDownloadProgress: DownloadProgressCallback | undefined
  private readonly onContextOverflow: ((event: Event) => void) | undefined
  /**
   * Each thread's session, as many as the threads: Chrome sets no limit of
   * its own. A session holds its conversation in the model's memory (about
   * 84 MB for 4,300 tokens in Chrome 158, Mac: 30 sessions open at once all
   * still held theirs), freed only by `destroy()`.
   */
  private readonly kept = new Map<string, Kept>()
  /** The thread used last, for `contextUsage()` and `contextWindow()` without one. */
  private last: string | undefined
  /** The steps under way, for `destroy()` to stop. */
  private readonly live = new Set<Life>()

  constructor(config: PromptApiConfig, model: PromptApiChatModel) {
    super({}, model)
    this.languages = config.languages ?? DEFAULT_LANGUAGES
    this.inputs = config.inputs ?? []
    this.onDownloadProgress = config.onDownloadProgress
    this.onContextOverflow = config.onContextOverflow
    this.omitResponseConstraintInput = config.omitResponseConstraintInput
    this.maxOutputTokens = config.maxOutputTokens
  }

  private readonly omitResponseConstraintInput: boolean | undefined
  private readonly maxOutputTokens: number | undefined

  /**
   * The browser's own `LanguageModel.availability()` for this adapter's
   * `languages` and `inputs`: "available" (on the device), "downloadable"
   * or "downloading" (it downloads when a session starts, or at `create`),
   * or "unavailable" (no Prompt API, or the device can't run it).
   */
  availability(): Promise<Availability> {
    return promptApiAvailability(baseOptions(this.languages, this.inputs))
  }

  /**
   * Which model the browser's Prompt API runs ("Gemini Nano", "Gemma 4",
   * "Aion-1.1-Instruct" as `displayName`), compared by identity:
   * `variant === PromptApiVariant.gemma4`. An informed guess from the browser
   * and Chrome's tool-use classes (see PromptApiVariant), before or after the
   * download: nothing is downloaded or run. Undefined where the Prompt API
   * can't run, or in a browser it can't tell.
   */
  async variant(): Promise<PromptApiVariant | undefined> {
    return (await this.availability()) === "unavailable"
      ? undefined
      : PromptApiVariant.ofBrowser()
  }

  /**
   * The kinds of input the browser's model takes here, of the
   * `inputModalities` the Prompt API has: each kind the browser's
   * `LanguageModel.availability()` doesn't call "unavailable" for this
   * adapter's `languages` (images need more of the device, audio a GPU).
   * Empty where there's no model. Sessions expect what each conversation has.
   */
  async availableInputModalities(): Promise<Array<"text" | MediaInput>> {
    if (
      (await promptApiAvailability(baseOptions(this.languages))) ===
      "unavailable"
    )
      return []
    const media = await Promise.all(
      MEDIA_INPUTS.map(async (kind) =>
        (await promptApiAvailability(baseOptions(this.languages, [kind]))) ===
        "unavailable"
          ? []
          : [kind]
      )
    )
    return ["text", ...media.flat()]
  }

  /**
   * Downloads the browser's model if it isn't on the device and starts it,
   * with the download's progress, 0 to 1, then 1 once it's ready. Resolves
   * to this adapter; rejects if it can't start (fine to leave unawaited).
   * `chat()` doesn't need it, but the browser asks for a click on the page
   * before a download: call it from the click that turns the model on.
   * Aborting `signal` aborts the browser's `create()`.
   */
  create(
    options: {
      onDownloadProgress?: DownloadProgressCallback
      signal?: AbortSignal
    } = {}
  ): Promise<this> {
    const listeners = [
      this.onDownloadProgress,
      options.onDownloadProgress
    ].filter((l) => !!l)
    const ready = createSession(
      baseOptions(this.languages),
      options.signal,
      (progress) => {
        for (const listener of listeners) listener(progress)
      }
    ).then((session) => {
      session.destroy()
      return this
    })
    // Callers may leave it: an unawaited failure isn't an unhandled rejection.
    ready.catch(() => undefined)
    return ready
  }

  /**
   * Tokens a thread's session holds (the session's `contextUsage`): the
   * system prompt, the tools and the conversation so far. The thread is
   * `chat()`'s `threadId` (or its `promptCache.key`); left out, the thread
   * used last. Undefined where the thread keeps no session.
   */
  async contextUsage(threadId?: string): Promise<number | undefined> {
    return (await this.keptSession(threadId))?.contextUsage
  }

  /**
   * Tokens a thread's session can hold (the session's `contextWindow`), for
   * the thread as `contextUsage` takes it. Undefined where the thread keeps
   * no session.
   */
  async contextWindow(threadId?: string): Promise<number | undefined> {
    return (await this.keptSession(threadId))?.contextWindow
  }

  /** A thread's kept session, or the last used thread's; undefined if there's none, or it failed to start. */
  private keptSession(
    threadId?: string
  ): Promise<LanguageModelSession | undefined> {
    const key = threadId ?? this.last
    const kept = key === undefined ? undefined : this.kept.get(key)
    return kept
      ? kept.session.catch(() => undefined)
      : Promise.resolve(undefined)
  }

  /**
   * Closes one thread's session (`chat()`'s `threadId`, or its
   * `promptCache.key`), as `destroy()` closes them all: for an app whose
   * adapter outlives a chat, when the chat is deleted. A step under way in it
   * goes on, and its session closes when the step ends. The thread's next
   * step starts a new session from its messages.
   */
  async destroyThread(threadId: string): Promise<void> {
    // A step under way for the thread, from before its RUN_STARTED: it keeps no session.
    for (const life of this.live)
      if (life.key === threadId) life.released = true
    const kept = this.kept.get(threadId)
    if (!kept) return
    this.kept.delete(threadId)
    if (this.last === threadId) this.last = undefined
    if (kept.busy) kept.released = true
    else close(kept.session)
  }

  /**
   * Closes every thread's session, and stops the steps under way: their
   * generation is aborted, the clones they hold end, and they emit no more
   * than a run error. The browser keeps the model.
   */
  async destroy(): Promise<void> {
    for (const life of this.live) {
      life.abort.abort(
        new DOMException("The adapter was destroyed.", "AbortError")
      )
      for (const session of life.sessions) destroySession(session)
    }
    this.live.clear()
    for (const kept of this.kept.values()) close(kept.session)
    this.kept.clear()
    this.last = undefined
  }

  /** A step's life, under way until `this.live.delete(life)`: its signal is the caller's and `destroy()`'s. */
  private life(options: TextOptions<PromptApiTextModelOptions>): Life {
    const caller = signalOf(options)
    const abort = new AbortController()
    const life: Life = {
      signal: caller ? AbortSignal.any([caller, abort.signal]) : abort.signal,
      abort,
      sessions: new Set(),
      key: options.promptCache?.key ?? options.threadId,
      released: false
    }
    this.live.add(life)
    return life
  }

  /** Keeps a thread's session, as the thread used last. */
  private keep(threadId: string, kept: Kept) {
    this.kept.set(threadId, kept)
    this.last = threadId
  }

  /** Closes a thread's session, unless a step is using it. */
  private drop(threadId: string) {
    const kept = this.kept.get(threadId)
    if (!kept || kept.busy) return
    close(kept.session)
    this.kept.delete(threadId)
  }

  /**
   * A session for this call, holding the system prompt, that reports an
   * overflow; with `tools`, declaring them for the browser's own tool use.
   */
  private async session(
    options: TextOptions<PromptApiTextModelOptions>,
    system: string,
    signal: AbortSignal | undefined,
    tools?: ReadonlyArray<Tool>
  ): Promise<LanguageModelSession> {
    const { samplingMode, temperature, topK } = options.modelOptions ?? {}
    const session = await createSession(
      {
        ...baseOptions(this.languages, mediaIn(options.messages), !!tools),
        ...(tools && {
          tools: tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema ?? { type: "object", properties: {} }
          }))
        }),
        ...(system && {
          initialPrompts: [{ role: "system", content: system }]
        }),
        ...(samplingMode !== undefined && { samplingMode }),
        ...(temperature !== undefined && { temperature }),
        ...(topK !== undefined && { topK })
      },
      signal,
      this.onDownloadProgress
    )
    if (this.onContextOverflow)
      session.addEventListener("contextoverflow", this.onContextOverflow)
    return session
  }

  /** A clone of a session for a step, which reports its own overflow to `onContextOverflow` as the session does. */
  private async clone(session: LanguageModelSession, life: Life) {
    const clone = await session.clone({ signal: life.signal })
    life.sessions.add(clone)
    if (this.onContextOverflow)
      clone.addEventListener("contextoverflow", this.onContextOverflow)
    return clone
  }

  /**
   * The step's session and the messages to prompt it with: the thread's
   * kept session if the conversation goes on from what it holds (only the
   * new messages), else a new one with the whole conversation. The session
   * is reserved before anything is awaited, so a second step on a busy
   * thread gets a session of its own (`kept` undefined), closed after it.
   * Threads go by `promptCache.key`; retention "none" keeps no session.
   */
  private async begin(
    options: TextOptions<PromptApiTextModelOptions>,
    life: Life
  ) {
    const { key, signal } = life
    const thinking = thinkingOf(options, this.model)
    // A thread let go since the step began keeps no session: the step's ends with it.
    const retain = options.promptCache?.retention !== "none" && !life.released
    const tools = offeredTools(options)
    // The browser's own tool use where it has it, else tools by prompt.
    const native = tools.length > 0 ? toolClasses() : undefined
    const { system, settings } = sessionSettings(options, tools, !!native)
    const keys = options.messages.map(messageKey)
    const held = retain ? this.kept.get(key) : undefined
    const goesOn = !!held && goesOnFrom(held, settings, keys)
    let kept: Kept | undefined
    if (goesOn) kept = held
    else if (retain && !held?.busy) {
      this.drop(key)
      kept = {
        session: this.session(options, system, signal, native && tools),
        settings,
        seen: [],
        busy: false
      }
    }
    if (kept) {
      kept.busy = true
      this.keep(key, kept)
    }
    const pending =
      kept?.session ?? this.session(options, system, signal, native && tools)
    try {
      const session = await pending
      const input = await toLanguageModelMessages(
        options.messages,
        goesOn ? held.seen.length : 0,
        native
      )
      return {
        key,
        session,
        kept,
        keys,
        input,
        tools,
        native: !!native,
        goesOn,
        thinking,
        /** A new session as the step's was made, holding the system prompt only. */
        fresh: () => this.session(options, system, signal, native && tools)
      }
    } catch (error) {
      // A session that goes on still holds the thread; a new one is dropped.
      this.end(key, pending, kept, !goesOn)
      throw error
    }
  }

  /** Frees a step's session: a kept one stays for the thread unless the step failed (or left it stale: `failed` too). */
  private end(
    key: string,
    session: Promise<LanguageModelSession>,
    kept: Kept | undefined,
    failed: boolean
  ) {
    if (!kept) return close(session)
    // Let go mid-step: the session the thread holds now ends, the reply's clone where the step adopted it.
    if (kept.released) {
      close(kept.session)
      return close(session)
    }
    kept.busy = false
    if (failed && this.kept.get(key) === kept) this.drop(key)
  }

  /**
   * A step's token counts, which the Prompt API doesn't report, from the
   * session's own: the tokens it held before the prompt, the prompt as the
   * session measures it, and the reply measured the same way, less an empty
   * message's tokens (the turn markers the session counts around any
   * message). What a kept session held is cached: it isn't read again. A
   * new session read what it holds (the system prompt) in this step. A
   * step's `draft` adds its own prompt, where it was sent (the step's messages and the draft's
   * instruction, read by the session's clone) and the notes it wrote, which
   * are also reported as the reply's reasoning tokens. What was `asked`
   * for a call's arguments (`reasked`) adds its prompt, each time it was
   * read, and what a new session made for it held (the system prompt, read
   * again). Nothing where the browser can't measure.
   */
  private async usage(
    session: LanguageModelSession,
    held: number,
    goesOn: boolean,
    // The reply's prompt; undefined when none was sent (the draft made the step's tool call).
    input: LanguageModelInput | undefined,
    reply: string,
    // The prompt's own options: a schema Chrome writes into the input counts as input.
    promptOptions?: LanguageModelPromptOptions,
    draft?: { input?: LanguageModelInput; notes: string },
    asked?: { input: LanguageModelInput; times: number; held: number },
    // What the ask whether to call read (`decide`): its prompt, and the question Chrome writes into it.
    decided?: LanguageModelInput
  ): Promise<TokenUsage | undefined> {
    try {
      const [
        read,
        written,
        markers,
        draftRead,
        draftWritten,
        askRead,
        decidedRead
      ] = await Promise.all([
        input ? session.measureContextUsage(input, promptOptions) : 0,
        session.measureContextUsage(reply),
        session.measureContextUsage(""),
        draft?.input ? session.measureContextUsage(draft.input) : 0,
        draft ? session.measureContextUsage(draft.notes) : 0,
        asked?.times ? session.measureContextUsage(asked.input) : 0,
        decided
          ? session.measureContextUsage(decided, {
              responseConstraint: callDecision
            })
          : 0
      ])
      const asks = asked ? asked.times * askRead + asked.held : 0
      const counts = [
        held,
        read,
        written,
        markers,
        draftRead,
        draftWritten,
        asks,
        decidedRead
      ]
      if (!counts.every((count) => Number.isFinite(count))) return undefined
      const promptTokens = held + read + draftRead + asks + decidedRead
      const reasoningTokens = draft ? Math.max(0, draftWritten - markers) : 0
      const completionTokens = Math.max(0, written - markers) + reasoningTokens
      return {
        ...buildBaseUsage({
          promptTokens,
          completionTokens,
          totalTokens: promptTokens + completionTokens
        }),
        // What a kept session held, as TanStack reports cached tokens: left out for none (a new session read all of it).
        ...(goesOn &&
          held > 0 && { promptTokensDetails: { cachedTokens: held } }),
        ...(draft && { completionTokensDetails: { reasoningTokens } })
      }
    } catch {
      return undefined
    }
  }

  /** A call's token cap: its modelOptions', else the adapter's. */
  private capOf(options: TextOptions<PromptApiTextModelOptions>) {
    const cap = options.modelOptions?.maxOutputTokens ?? this.maxOutputTokens
    return typeof cap === "number" && cap > 0 ? cap : undefined
  }

  /**
   * A structured answer, streamed so it can be stopped: on a runaway of
   * whitespace (see runaway.ts), or at the token cap. Returns its text, and
   * why it stopped early if it did. Every piece counts toward the cap, a
   * runaway's too; `progress` holds the text and pieces so far as they
   * arrive, for a caller that goes on after the answer fails.
   */
  private async constrained(
    session: LanguageModelSession,
    input: Parameters<LanguageModelSession["prompt"]>[0],
    constraint: LanguageModelPromptOptions,
    signal: AbortSignal | undefined,
    max: number | undefined,
    progress: { text: string; pieces: number } = { text: "", pieces: 0 }
  ): Promise<{ text: string; pieces: number; stopped?: "runaway" | "length" }> {
    const stop = new AbortController()
    const generation = signal
      ? AbortSignal.any([signal, stop.signal])
      : stop.signal
    const whitespace = whitespaceRun()
    const cap = tokenCap(max)
    let text = ""
    let stopped: "runaway" | "length" | undefined
    try {
      for await (const raw of session.promptStreaming(input, {
        ...constraint,
        signal: generation
      })) {
        const piece = pieceText(raw)
        text += piece
        const reached = cap.reached()
        progress.text = text
        progress.pieces = cap.pieces
        if (whitespace.push(piece) > RUNAWAY_WHITESPACE) stopped = "runaway"
        else if (reached) stopped = "length"
        if (stopped) {
          stop.abort()
          break
        }
      }
    } catch (error) {
      if (!stop.signal.aborted || signal?.aborted) throw error
    }
    return { text, pieces: cap.pieces, ...(stopped && { stopped }) }
  }

  /**
   * A call's arguments asked for again, of the step's session: the one that
   * read the system prompt, the tools and the conversation (`ask` makes a
   * clone of it, or a new session that reads the whole step), prompted as a
   * step without notes is (`plain`), its reply held to a call to that tool
   * (`callConstraint`), as a named `toolChoice` holds it. For a call the
   * reply wrote after working notes (Gemini Nano's notes read "can you add
   * one?" as "add any card", and the call followed them), and for a call
   * that named its tool but couldn't be read. The tool stays the one the
   * model chose. For a call without notes that its schema refuses, the
   * properties the schema's check finds nothing wrong with are `kept`: the
   * ask is held to the tool's whole schema with those pinned (`pinnedTool`),
   * the call keeps them, and it changes only where the result passes the
   * schema (`filledArguments`). Returns the call (as it was where the ask
   * fails, runs away or reaches `max`), with what the ask wrote and the
   * pieces it took, a failed ask's too; an abort is thrown on.
   */
  private async reasked(
    call: StepCall,
    tools: ReadonlyArray<Tool>,
    ask: () => Promise<LanguageModelSession>,
    plain: Array<LanguageModelMessage>,
    signal: AbortSignal,
    max: number | undefined,
    kept?: Record<string, unknown>
  ): Promise<{ call: StepCall; text: string; pieces: number }> {
    const tool = tools.find((t) => t.name === call.name)
    if (!tool) return { call, text: "", pieces: 0 }
    let asker: LanguageModelSession | undefined
    const progress = { text: "", pieces: 0 }
    try {
      asker = await ask()
      const written = await this.constrained(
        asker,
        plain,
        {
          responseConstraint: callConstraint([
            kept ? pinnedTool(tool, kept) : tool
          ]),
          omitResponseConstraintInput: true
        },
        signal,
        max,
        progress
      )
      if (!written.stopped) {
        const asked = JSON.parse(written.text) as {
          name?: unknown
          arguments?: unknown
        }
        // Not the call it was held to: the call as it was.
        if (asked.name === tool.name && asked.arguments !== undefined) {
          const args = kept
            ? filledArguments(tool, kept, asked.arguments)
            : asked.arguments
          if (args !== undefined) call = { ...call, arguments: args }
        }
      }
    } catch (error) {
      if (signal.aborted) throw error
    } finally {
      if (asker) destroySession(asker)
    }
    return { call, text: progress.text, pieces: progress.pieces }
  }

  /**
   * Whether a reply calls a tool, asked before any of it is streamed: a clone
   * of the step's session (`ask`) reads what the reply would (`input`, its
   * working notes too), its answer held to `{"reply_or_call_a_tool": "reply"
   * | "call a tool"}` (`callDecision`), shown to the model. Gemini Nano
   * (Chrome 158) wrote words before about 1 call in 25 however the tools block
   * put it, describing a card it hadn't looked up; held to a call or text from
   * its first word, it ended the reply where it meant to call, and the call
   * was lost. Returns "reply", "call", or undefined where the ask fails, runs
   * away or reaches `max`; an abort is thrown on.
   */
  private async decide(
    ask: () => Promise<LanguageModelSession>,
    input: LanguageModelInput,
    signal: AbortSignal,
    max: number | undefined,
    progress: { text: string; pieces: number }
  ): Promise<"reply" | "call" | undefined> {
    let asker: LanguageModelSession | undefined
    try {
      asker = await ask()
      const written = await this.constrained(
        asker,
        input,
        // Shown to the model: its name and answers are the question.
        {
          responseConstraint: callDecision,
          omitResponseConstraintInput: false
        },
        signal,
        max,
        progress
      )
      if (written.stopped) return undefined
      const answer = (JSON.parse(written.text) as Record<string, unknown>)[
        DECIDES
      ]
      return answer === "call a tool"
        ? "call"
        : answer === "reply"
          ? "reply"
          : undefined
    } catch (error) {
      if (signal.aborted) throw error
      return undefined
    } finally {
      if (asker) destroySession(asker)
    }
  }

  /**
   * A step's working notes, drafted before its reply (see reasoning.ts): a
   * clone of the step's session reads `input` (the draft's instruction, after
   * the step's messages where the session doesn't hold them yet) and writes
   * the notes, so the step's session holds nothing of the draft. Yields the notes as they're written; returns them,
   * the pieces they took (a token each, as `tokenCap` counts) and whether the
   * output cap (`max`) stopped them. The thinking `budget` stops them too:
   * the notes end where they are, and the reply follows.
   *
   * Asked not to, the model sometimes calls a tool in its draft all the same
   * (Gemini Nano in Chrome 157: one draft in seven of a question that needs a
   * search; with the call left in its notes, its reply then made up the
   * tool's result). Such a call is the step's: the notes end before it, and
   * `calls` has it (by prompt, read by `reader` as in a reply; or the
   * browser's own).
   */
  private async *draft(
    session: LanguageModelSession,
    input: LanguageModelInput,
    life: Life,
    budget: number | undefined,
    max: number | undefined,
    reader: ReturnType<typeof toolCallReader> | undefined
  ): AsyncGenerator<string, Drafted> {
    const { signal } = life
    const stop = new AbortController()
    const generation = AbortSignal.any([signal, stop.signal])
    const clone = await this.clone(session, life)
    const cap = tokenCap(max)
    const budgeted = tokenCap(budget)
    const calls: Array<StepCall> = []
    // The notes as the model wrote them, for the reply to read; streamed without the whitespace they end with.
    let notes = ""
    const untrail = untrailed()
    let pieces = 0
    let capped = false
    // The budget stopped the notes: the model didn't end them.
    let spent = false
    try {
      for await (const raw of clone.promptStreaming(input, {
        signal: generation
      })) {
        pieces++
        if (typeof raw !== "string" && raw.type === "tool-call") {
          calls.push(stepCall(raw.value as LanguageModelToolCall))
        } else {
          const piece = pieceText(raw)
          const shown = reader ? reader.push(piece) : piece
          notes += shown
          const out = untrail(shown)
          if (out) yield out
        }
        capped = cap.reached()
        spent = budgeted.reached()
        if (reader?.call || capped || spent) {
          stop.abort()
          break
        }
      }
    } catch (error) {
      if (!stop.signal.aborted || signal.aborted) throw error
    } finally {
      // Also when the stream is left unread: the clone stops writing.
      stop.abort()
      destroySession(clone)
    }
    // Stopped by `destroy()` while the stream was left unread: no notes, and no call.
    signal.throwIfAborted()
    if (reader) {
      // What the reader held back: text, unless it's a call in a fence the draft left open.
      // Not repaired where the cap or the budget stopped it.
      const rest = reader.end(capped || spent)
      notes += rest
      const out = untrail(rest)
      if (out) yield out
      if (reader.call) calls.push({ id: nextId("call"), ...reader.call })
    }
    return { notes, pieces, capped, calls }
  }

  /**
   * A draft's notes as reasoning events, as they're written; none for a draft
   * that writes nothing. Returns what the draft ends with. The reasoning is
   * ended before a failure of the draft's is thrown on. Nothing more is
   * forwarded once the step's `signal` is aborted (`destroy()` while these
   * events were left unread): the reasoning ends, and the abort is thrown.
   */
  private async *reasoned(
    draft: AsyncGenerator<string, Drafted>,
    signal: AbortSignal
  ): AsyncGenerator<AdapterYieldChunk, Drafted> {
    const model = this.model
    const messageId = nextId("reasoning")
    let opened = false
    const closing = (): Array<AdapterYieldChunk> =>
      opened
        ? [
            {
              type: EventType.REASONING_MESSAGE_END,
              messageId,
              model,
              timestamp: Date.now()
            },
            {
              type: EventType.REASONING_END,
              messageId,
              model,
              timestamp: Date.now()
            }
          ]
        : []
    let next: IteratorResult<string, Drafted>
    try {
      while (!(next = await draft.next()).done) {
        signal.throwIfAborted()
        if (!opened) {
          opened = true
          yield {
            type: EventType.REASONING_START,
            messageId,
            model,
            timestamp: Date.now()
          }
          // Not checked between the two: the reasoning's ending pairs with its message's start.
          yield {
            type: EventType.REASONING_MESSAGE_START,
            messageId,
            role: "reasoning",
            model,
            timestamp: Date.now()
          }
          signal.throwIfAborted()
        }
        yield {
          type: EventType.REASONING_MESSAGE_CONTENT,
          messageId,
          delta: next.value,
          model,
          timestamp: Date.now()
        }
      }
    } catch (error) {
      yield* closing()
      throw error
    } finally {
      // Left unread: the notes stop being written.
      await draft.return({ notes: "", pieces: 0, capped: false, calls: [] })
    }
    yield* closing()
    return next.value
  }

  async *chatStream(
    options: TextOptions<PromptApiTextModelOptions>
  ): AsyncIterable<AdapterYieldChunk> {
    const runId = options.runId ?? nextId("run")
    const { threadId } = options
    const messageId = nextId("msg")
    const model = this.model
    const timestamp = () => Date.now()
    let step: Awaited<ReturnType<typeof this.begin>> | undefined
    let failed = false
    // Stops the generation once a tool call is read.
    const stop = new AbortController()
    // Under way from here: destroy() stops a stream paused at RUN_STARTED too, and closing it there unregisters it (finally).
    const life = this.life(options)
    const { signal } = life
    try {
      yield {
        type: EventType.RUN_STARTED,
        runId,
        threadId,
        model,
        timestamp: timestamp(),
        ...(options.parentRunId && { parentRunId: options.parentRunId })
      }
      // Resumed after destroy() (or the caller's abort): no session is made.
      signal.throwIfAborted()
      // A named tool the step doesn't offer (a middleware changed the tools, say) is a misconfiguration: with no
      // tool left to hold the reply to, it would be a reply in words. No session is made, and nothing is asked.
      const { toolChoice } = options
      if (
        typeof toolChoice === "object" &&
        !options.tools?.some((tool) => tool.name === toolChoice.name)
      )
        throw new Error(
          `toolChoice names "${toolChoice.name}", which isn't one of the step's tools (${
            options.tools?.map((tool) => tool.name).join(", ") || "none"
          })`
        )
      step = await this.begin(options, life)
      const { session, kept, keys, tools, native, goesOn } = step
      // What the session holds before this step's prompts.
      const held = session.contextUsage
      const max = this.capOf(options)
      // A call the step must make (`toolChoice: "required"`, or a tool named), tools by prompt: the reply is the
      // call itself, its JSON held to the offered tools' schemas.
      const forced =
        tools.length > 0 && !native && mustCall(options)
          ? callConstraint(tools)
          : undefined
      // With reasoning, the working notes first: streamed as reasoning, then
      // the last message of the reply's prompt. A tool call the draft made is
      // the step's, and nothing more is asked; unless the step must call: the
      // draft's call isn't held to the schemas, so the notes end before it and
      // the call is the reply's. No `input` where no draft was sent (the ask before it used up the cap).
      let draft: ({ input?: LanguageModelInput } & Drafted) | undefined
      let input: Array<LanguageModelMessage> = step.input
      // What the session itself reads in this step, for its token counts.
      let read: Array<LanguageModelMessage> | undefined = step.input
      // The session the reply is asked of: a clone of the thread's, or the step's own.
      let replier = session
      // The reply's clone holds the step's messages too: it goes on as the thread's session if its reply finishes.
      let successor = false
      // What a step without notes would prompt the session with: a call's arguments can be asked for again
      // with it (`reasked`), of another clone, or of a new session where the step's own was asked itself.
      let plain: Array<LanguageModelMessage> | undefined
      // What the asks read, for the step's usage: the prompt each time, and what a new session held.
      const asks = { times: 0, held: 0 }
      // What the model wrote when asked what the message refers to: written, though not text.
      let referred = ""
      if (step.thinking) {
        // The thread's session reads the step's messages once (`append`) and
        // stays the thread's: the draft and the reply each go on from a clone
        // of it, so it holds neither the instruction nor the notes, and the
        // next turn goes on from what it holds. The reply isn't in it: the
        // next step sends that. Where the browser has no `append`, the clones
        // read the step's messages themselves, and the next step sends them again.
        // At the user's message the session reads the messages before it: the
        // message goes in the draft's prompt, under the instruction, and again
        // in the reply's (see reasoning.ts), so the next step sends it too.
        const appends = typeof session.append === "function"
        const message =
          options.messages.at(-1)?.role === "user" &&
          step.input.at(-1)?.role === "user"
            ? step.input.at(-1)
            : undefined
        const head = message ? step.input.slice(0, -1) : step.input
        if (appends) {
          if (head.length > 0)
            await session.append?.(head, signal ? { signal } : undefined)
          if (kept) kept.seen = message ? keys.slice(0, -1) : keys
        }
        const before = appends ? [] : head
        // A step that brings a tool's results goes on a turn: it reads the notes of the turn's earlier steps,
        // after its own messages. (Not their instructions: those were only ever a clone's.)
        const earlier =
          options.messages.at(-1)?.role === "tool" ? (kept?.notes ?? []) : []
        plain = message ? [...before, message] : withWorkingNotes(before, "")
        // A message that follows a conversation: what it refers to there is asked first, of a clone prompted
        // as a step without notes is, and goes under the message in the notes' prompt (`draftPrompt`).
        // The ask is optional: where it fails (a browser without `responseConstraint`, say), the step goes on
        // without a reference. Its pieces count toward the output cap as they arrive, however it ends: where
        // they reach it, the step ends there, at "length", and no draft is sent.
        let reference = ""
        const progress = { text: "", pieces: 0 }
        if (message && options.messages.length > 1) {
          let asker: LanguageModelSession | undefined
          asks.times++
          try {
            asker = await this.clone(session, life)
            const asked = await this.constrained(
              asker,
              plain,
              {
                responseConstraint: REFERENCE_CONSTRAINT,
                omitResponseConstraintInput: true
              },
              signal,
              max,
              progress
            )
            if (!asked.stopped)
              reference = referenceOf(
                asked.text,
                options.messages
                  .slice(0, -1)
                  .flatMap((m) => [
                    contentText(m.content),
                    ...(m.toolCalls ?? []).map(
                      (call) => call.function.arguments
                    )
                  ])
                  .join("\n")
              )
          } catch (error) {
            // The caller's abort and `destroy()` end the step; anything else leaves it without a reference.
            if (signal.aborted) throw error
          } finally {
            if (asker) destroySession(asker)
          }
        }
        referred = progress.text
        const referring = progress.pieces
        const exhausted = max !== undefined && referring >= max
        const prompt = message
          ? draftPrompt(message, reference)
          : draftInstruction(options.messages)
        const draftInput = [...before, ...earlierNotes(earlier), prompt]
        const draftReader =
          tools.length > 0 && !native ? toolCallReader(tools) : undefined
        // An ask that used up the cap leaves nothing for the notes or the reply: no draft is begun.
        const ended: Drafted = exhausted
          ? { notes: "", pieces: 0, capped: true, calls: [] }
          : yield* this.reasoned(
              this.draft(
                session,
                draftInput,
                life,
                step.thinking.budget,
                max === undefined ? undefined : max - referring,
                draftReader
              ),
              signal
            )
        // A draft that was never sent has no prompt for the step's usage to count.
        draft = {
          ...(!exhausted && { input: draftInput }),
          ...ended,
          pieces: ended.pieces + referring
        }
        const noted = draft.notes ? [...earlier, draft.notes] : earlier
        if (kept) kept.notes = noted
        input =
          message && draft.notes
            ? [...before, ...keptNotesReply(prompt, draft.notes, message)]
            : // The reply reads this step's notes alone: the earlier steps' were
              // plans the draft has read and moved past ("I need the weather
              // tool"), and handed to the reply, Gemini Nano acted on them and
              // called the tool again after its own notes said it was done.
              withWorkingNotes(
                message ? [...before, message] : before,
                draft.notes
              )
        const replied = !draft.capped && (draft.calls.length === 0 || !!forced)
        // Nothing where the session read nothing and no reply was asked for (the draft made the call at the first message).
        const reads = appends
          ? [...head, ...(replied ? input : [])]
          : replied
            ? input
            : []
        read = reads.length > 0 ? reads : undefined
        if (replied) replier = await this.clone(session, life)
      } else if (!native && options.messages.at(-1)?.role === "tool") {
        // Tools by prompt, a step that brings a tool's results: the reply is
        // asked for, as a thinking step's is (`withWorkingNotes`, without
        // notes). The results are a user message, a ```tool_result fence, and
        // without the ask Gemini Nano (Chrome) read them as the user speaking
        // and called one tool after another, to the agent loop's cap. The ask
        // is a clone's, as a thinking step's is: the thread's session reads
        // the step's messages (`append`) and stays the thread's, holding no ask.
        // A session no thread keeps is the step's alone: asked itself, no clone.
        const appends = !!kept && typeof session.append === "function"
        if (appends) {
          if (step.input.length > 0)
            await session.append?.(step.input, signal ? { signal } : undefined)
          if (kept) kept.seen = keys
        }
        input = withWorkingNotes(appends ? [] : step.input, "")
        read = appends ? [...step.input, ...input] : input
        if (kept) {
          replier = await this.clone(session, life)
          plain = input
        }
      } else if (kept) {
        // A thread's session is never asked itself. Chrome keeps the prompt of
        // a turn that's stopped (at a tool call by prompt, at the token cap,
        // by the caller), though `contextUsage` doesn't count it, and the next
        // step sends those messages again: the model then read them twice.
        // So a clone is asked: one stopped ends there, and one whose reply
        // finishes goes on as the thread's session (below).
        replier = await this.clone(session, life)
        successor = true
        plain = input
      }
      // A session no thread keeps (`promptCache` retention "none", a second step on a busy thread) is asked
      // itself: it holds the reply, so it can't be asked again. A new one, made as it was, reads the whole step.
      const itself = !step.thinking && !kept
      if (itself) plain = input
      const { fresh } = step
      const ask = async () => {
        const asker = itself ? await fresh() : await this.clone(session, life)
        asks.times++
        if (itself) {
          life.sessions.add(asker)
          asks.held += asker.contextUsage
        }
        return asker
      }
      // Tools by prompt: calls are read out of the text. Without tools, or with
      // the browser's own tool use, the text is all text.
      // A call that names its tool but can't be read gets its arguments written (below).
      const reader =
        tools.length > 0 && !native
          ? toolCallReader(tools, { named: true })
          : undefined
      // The browser's own calls, as they come.
      const nativeCalls: Array<LanguageModelToolCall> = []
      let text = ""
      // All the text the caller is given, the whitespace held back between pieces included (the kept session's key).
      let streamed = ""
      const shown = untrailed()
      // Every event from here is checked against the signal first: once `destroy()` (or the caller) has
      // stopped the step, even with its events left unread, it emits nothing but its run error.
      const textEvents = function* (
        piece: string
      ): Generator<AdapterYieldChunk> {
        streamed += piece
        const delta = shown(piece)
        if (!delta) return
        signal.throwIfAborted()
        if (!text)
          yield {
            type: EventType.TEXT_MESSAGE_START,
            messageId,
            role: "assistant",
            model,
            timestamp: timestamp()
          }
        text += delta
        signal.throwIfAborted()
        yield {
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId,
          delta,
          content: text,
          model,
          timestamp: timestamp()
        }
      }
      const generation = AbortSignal.any([signal, stop.signal])
      // All the model writes in its reply (a tool call's text too).
      let written = ""
      let capped = !!draft?.capped
      // The draft's own tool call ends the step: no reply is asked for. Not where the step must call (above).
      const drafted = draft?.calls.length && !forced ? draft.calls : undefined
      // Tools by prompt: whether the reply calls a tool is asked first (`decide`), and the answer stands.
      // "call": the reply is a call, held to the tools' calls, as `toolChoice` "required" holds it, so no words
      // come before it. "reply": the reply is text, streamed as written, and no call in it is ever run. A call's
      // own fence or delimiters (```tool_call, …) end it, whatever they hold, and aren't shown (`replyReader`):
      // Gemini Nano (Chrome 158), told "reply" after a tool's result, sometimes wrote another call all the same,
      // its notes saying there was nothing left to do (an empty lookup, an undo of the card just added, a tool
      // that doesn't exist). A reply that opens with one is asked again, its first character held off a fence's
      // (`textStart`). Other fences, ```json too, and Markdown are text. Where the ask fails, the reply is as it
      // would be without it.
      const decided = { text: "", pieces: 0 }
      let decision: "reply" | "call" | undefined
      // The reply is a call's JSON, not text: a call the step must make, or one the ask chose.
      let callOnly: object | undefined = forced
      // What reads calls out of the reply's text: none for a reply the ask chose, which `replying` reads.
      let calling = reader
      let replying: ReturnType<typeof replyReader> | undefined
      // The cap covers the notes, the ask and the reply together: what reached it leaves no reply.
      let cap = tokenCap(
        max === undefined ? undefined : max - (draft?.pieces ?? 0)
      )
      // Not text, but written all the same: counted as its JSON.
      if (drafted)
        written = drafted
          .map((call) =>
            JSON.stringify({ name: call.name, arguments: call.arguments })
          )
          .join("")
      // The reply was asked for: a clone that never read it holds none of the step, so it's not the thread's.
      let prompted = false
      // The reply ran to its own end: not stopped at a call or the cap, nor failed.
      let finished = false
      // A reply held to the tools' calls is JSON: whitespace without end outside its strings means it's stuck (see runaway.ts).
      const whitespace = whitespaceRun()
      // A call held to the tools' calls goes out as it's written: its name once its arguments begin, then their
      // text piece by piece (an app can show a tool's input while it's generated). Its end waits for the whole call.
      const streaming = streamedCall(new Set(tools.map((tool) => tool.name)))
      let streamedId: string | undefined
      let streamedArgs = ""
      let runaway = false
      // The step's session is unasked yet, its own one too (`itself`): a clone of it reads what the reply would.
      const decidedInput =
        reader && !forced && !drafted && !capped ? input : undefined
      try {
        if (decidedInput) {
          decision = await this.decide(
            () => this.clone(session, life),
            decidedInput,
            signal,
            max === undefined ? undefined : max - (draft?.pieces ?? 0),
            decided
          )
          if (decision === "call") callOnly = callConstraint(tools)
          if (decision === "reply") {
            calling = undefined
            replying = replyReader()
          }
          cap = tokenCap(
            max === undefined
              ? undefined
              : max - (draft?.pieces ?? 0) - decided.pieces
          )
          if (max !== undefined && (draft?.pieces ?? 0) + decided.pieces >= max)
            capped = true
        }
        const replies = async function* () {
          prompted = true
          let given = false
          try {
            for await (const raw of replier.promptStreaming(input, {
              signal: generation,
              // The tools are in the system prompt already: Chrome needn't describe the schema too.
              ...(callOnly && {
                responseConstraint: callOnly,
                omitResponseConstraintInput: true
              })
            })) {
              given = true
              yield raw
            }
          } catch (error) {
            // A browser that took the ask's schema but can't hold the reply to the tools' calls: the reply is as
            // it would be without the ask. Not a call the step must make (`toolChoice`), nor any other failure.
            if (
              given ||
              forced ||
              !callOnly ||
              generation.aborted ||
              (error as Error | undefined)?.name !== "NotSupportedError"
            )
              throw error
            callOnly = undefined
            yield* replier.promptStreaming(input, { signal: generation })
          }
        }
        for await (const raw of capped || drafted ? [] : replies()) {
          // A native call: the turn goes on to its end, so the session holds the call.
          if (typeof raw !== "string" && raw.type === "tool-call") {
            const call = raw.value as LanguageModelToolCall
            nativeCalls.push(call)
            // Not text, but written all the same: counted as its JSON.
            written += JSON.stringify({
              name: call.name,
              arguments: call.arguments
            })
            continue
          }
          const piece = pieceText(raw)
          written += piece
          if (callOnly && whitespace.push(piece) > RUNAWAY_WHITESPACE) {
            runaway = true
            stop.abort()
            break
          }
          // A call the step must make is JSON, not text: its arguments go out as they're written, and the call is
          // read once it's whole.
          if (callOnly && !text) {
            const { start, delta } = streaming.push(written)
            if (start !== undefined) {
              streamedId = nextId("call")
              signal.throwIfAborted()
              yield {
                type: EventType.TOOL_CALL_START,
                toolCallId: streamedId,
                toolCallName: start,
                parentMessageId: messageId,
                index: 0,
                model,
                timestamp: timestamp()
              }
            }
            if (streamedId !== undefined && delta) {
              streamedArgs += delta
              signal.throwIfAborted()
              yield {
                type: EventType.TOOL_CALL_ARGS,
                toolCallId: streamedId,
                delta,
                args: streamedArgs,
                model,
                timestamp: timestamp()
              }
            }
          }
          if (!callOnly)
            yield* textEvents(
              replying
                ? replying.push(piece)
                : calling
                  ? calling.push(piece)
                  : piece
            )
          // Counted before a call ends the reply: its piece is one of the step's too.
          const reached = cap.reached()
          if ((!callOnly && calling?.call) || replying?.fenced) {
            stop.abort()
            break
          }
          if (reached) {
            capped = true
            stop.abort()
            break
          }
        }
        finished = prompted && !stop.signal.aborted && !signal.aborted
      } catch (error) {
        if (!stop.signal.aborted || signal.aborted) throw error
      } finally {
        // The reply's clone ends with the reply, unless it may go on as the thread's session (below).
        if (replier !== session && !(successor && finished))
          destroySession(replier)
      }
      // Stopped (by the caller, or `destroy()`) while the stream was left unread: no call.
      signal.throwIfAborted()
      // Whitespace where only the call's own last `}` was left (`closedCall`): the call, closed. Read as a call
      // stopped at its end is: its clone is gone, so the next step sends it. What was written stays as written,
      // whitespace and all: those are the tokens the model made.
      const closed =
        runaway && callOnly ? closedCall(written, callOnly) : undefined
      if (runaway && !closed)
        throw Object.assign(
          new Error(
            `The browser's model wrote whitespace without end (more than ${RUNAWAY_WHITESPACE} characters of it outside strings) in a tool call held to the tools' schemas`
          ),
          { code: "runaway" }
        )
      // A reply the ask chose that opened with a call fence, so nothing was shown: asked once more, of a session
      // that never read it, its first character held off a fence's. What it writes is read as that reply was,
      // within what the cap leaves.
      if (replying?.fenced && !streamed.trim() && decidedInput) {
        const left =
          max === undefined
            ? undefined
            : max - (draft?.pieces ?? 0) - decided.pieces - cap.pieces
        replying = replyReader()
        if (left === undefined || left > 0) {
          const again = replying
          const capAgain = tokenCap(left)
          const ended = new AbortController()
          const asking = AbortSignal.any([signal, ended.signal])
          let asker: LanguageModelSession | undefined
          try {
            asker = await ask()
            const answering = asker
            const answers = async function* () {
              let given = false
              try {
                for await (const raw of answering.promptStreaming(
                  decidedInput,
                  {
                    signal: asking,
                    responseConstraint: textStart,
                    omitResponseConstraintInput: true
                  }
                )) {
                  given = true
                  yield raw
                }
              } catch (error) {
                // A browser that can't hold a reply to a pattern: asked without it.
                if (
                  given ||
                  asking.aborted ||
                  (error as Error | undefined)?.name !== "NotSupportedError"
                )
                  throw error
                yield* answering.promptStreaming(decidedInput, {
                  signal: asking
                })
              }
            }
            for await (const raw of answers()) {
              const piece = pieceText(raw)
              written += piece
              yield* textEvents(again.push(piece))
              const reached = capAgain.reached()
              if (again.fenced) {
                ended.abort()
                break
              }
              if (reached) {
                capped = true
                ended.abort()
                break
              }
            }
          } catch (error) {
            // Stopped here at a fence or the cap: the reply ends there. Any other failure is the step's.
            if (signal.aborted || !ended.signal.aborted) throw error
          } finally {
            if (asker) destroySession(asker)
          }
        }
      }
      // The reply's last text: what the reader held back, and text after a call in the piece that closed it.
      // A reply the cap stopped isn't the model's end: its open fence isn't repaired.
      const ending = replying
        ? [replying.end()]
        : calling && !callOnly
          ? [calling.end(capped), calling.trailing]
          : []
      const readerCall =
        calling?.call && !callOnly
          ? { id: nextId("call"), ...calling.call }
          : undefined
      const unread = !drafted && calling?.unread
      let calls: Array<StepCall>
      try {
        calls = drafted ?? [
          ...nativeCalls.map(stepCall),
          ...(callOnly
            ? finished
              ? [forcedCall(written, tools, streamedId)]
              : closed
                ? [forcedCall(closed, tools, streamedId)]
                : []
            : readerCall
              ? [readerCall]
              : [])
        ]
        // A call whose arguments streamed must be the call that streamed (see differsFromStreamed): else the step
        // fails, and nothing runs.
        const sent = calls.find((call) => call.id === streamedId)
        const differs =
          sent &&
          differsFromStreamed(
            { name: streaming.name, arguments: streamedArgs },
            sent
          )
        if (differs) throw new Error(differs)
        // Tools by prompt: the model chose the tool. A call written after working notes, and one that named its
        // tool but couldn't be read, get their arguments from the step's session without notes (`reasked`). A
        // call its schema refuses only for a missing property or another tool's key (it could only be refused)
        // is asked again, the properties the schema's check finds nothing wrong with pinned as written. Any
        // other call a reply without notes wrote is the model's as written. Not a call held to a schema: it was held to it already. What the ask writes is the step's
        // too: within the cap, and in its usage.
        written += decided.text
        if (calling && !callOnly && plain) {
          let left =
            max === undefined
              ? undefined
              : max - (draft?.pieces ?? 0) - decided.pieces - cap.pieces
          for (const [index, call] of calls.entries()) {
            const whole = !!step.thinking || !!unread
            const tool = tools.find((t) => t.name === call.name)
            const kept =
              whole || !tool
                ? undefined
                : soundArguments(
                    tool,
                    call.arguments,
                    tools.filter((other) => other !== tool)
                  )
            if (!whole && !kept) continue
            if (left !== undefined && left <= 0) break
            const asked = await this.reasked(
              call,
              tools,
              ask,
              plain,
              signal,
              left,
              kept
            )
            calls[index] = asked.call
            written += asked.text
            if (left !== undefined) left -= asked.pieces
          }
        }
      } catch (error) {
        // A forced reply that isn't a call, or a stop while the arguments were asked for: a finished reply's
        // clone, kept for the thread above, ends here.
        if (replier !== session) destroySession(replier)
        throw error
      }
      // A call that named its tool but couldn't be read, whose arguments couldn't be written either: its fence is text.
      if (unread && calls.at(-1) === readerCall) {
        calls.pop()
        ending.splice(1, 0, unread)
      }
      // The thread's session from here, for the step's token counts.
      let thread = session
      if (successor && finished) {
        // A finished reply is in its clone, a native call included: the clone
        // goes on as the thread's session, and the one it was cloned from
        // ends. Not with a call by prompt read at the reply's end (its fence
        // left open, or its closing brackets added): the clone holds it as the
        // model wrote it, without the call's id. Like a reply stopped at its
        // call, or one a clone wrote after notes or a tool's results, it's in
        // no session the thread keeps: the next step sends it. Nor once the
        // thread's session is gone (`destroy()` during the reply).
        if (
          kept &&
          this.kept.get(step.key) === kept &&
          !(reader && calls.length > 0)
        ) {
          const toolCalls = calls.map((call) => ({
            id: call.id,
            type: "function" as const,
            function: {
              name: call.name,
              arguments: JSON.stringify(call.arguments)
            }
          }))
          kept.session = Promise.resolve(replier)
          kept.seen = [
            ...keys,
            messageKey({
              role: "assistant",
              content: streamed + ending.join(""),
              ...(toolCalls.length && { toolCalls })
            })
          ]
          destroySession(session)
          thread = replier
        } else destroySession(replier)
      }
      for (const delta of ending) yield* textEvents(delta)
      signal.throwIfAborted()
      if (text)
        yield {
          type: EventType.TEXT_MESSAGE_END,
          messageId,
          model,
          timestamp: timestamp()
        }
      // A reply without a call ends the turn: its notes are no later turn's.
      if (kept && calls.length === 0) kept.notes = undefined
      for (const [index, call] of calls.entries()) {
        signal.throwIfAborted()
        const toolCallId = call.id
        const args = JSON.stringify(call.arguments)
        // A call whose arguments went out as they were written: only its end is left.
        const started = toolCallId === streamedId
        if (!started)
          yield {
            type: EventType.TOOL_CALL_START,
            toolCallId,
            toolCallName: call.name,
            parentMessageId: messageId,
            index,
            model,
            timestamp: timestamp()
          }
        signal.throwIfAborted()
        if (!started)
          yield {
            type: EventType.TOOL_CALL_ARGS,
            toolCallId,
            delta: args,
            args,
            model,
            timestamp: timestamp()
          }
        signal.throwIfAborted()
        yield {
          type: EventType.TOOL_CALL_END,
          toolCallId,
          toolCallName: call.name,
          args,
          input: call.arguments,
          model,
          timestamp: timestamp()
        }
      }
      const usage = await this.usage(
        thread,
        held,
        goesOn,
        read,
        referred + written,
        undefined,
        draft,
        plain && { input: plain, ...asks },
        decidedInput
      )
      signal.throwIfAborted()
      yield {
        type: EventType.RUN_FINISHED,
        runId,
        threadId,
        model,
        timestamp: timestamp(),
        finishReason:
          calls.length > 0 ? "tool_calls" : capped ? "length" : "stop",
        ...(usage && { usage })
      }
    } catch (error) {
      // An abort keeps the thread's session: the stopped reply was a clone's.
      const aborted = signal.aborted
      failed = !aborted
      options.logger.errors("prompt-api chatStream failed", {
        error,
        source: "prompt-api.chatStream"
      })
      const message = error instanceof Error ? error.message : String(error)
      // The adapter's own codes ("runaway"); a DOMException's numeric `code` isn't one.
      const own = (error as { code?: unknown } | undefined)?.code
      const code = aborted
        ? "aborted"
        : typeof own === "string"
          ? own
          : undefined
      yield {
        type: EventType.RUN_ERROR,
        runId,
        model,
        timestamp: timestamp(),
        message,
        ...(code && { code }),
        error: { message, ...(code && { code }) }
      }
    } finally {
      this.live.delete(life)
      if (step)
        this.end(step.key, Promise.resolve(step.session), step.kept, failed)
    }
  }

  /**
   * Structured output as events, for `chat({ outputSchema })`, streaming or not:
   * the events chat() would make around `structuredOutput()` itself, with the
   * working notes of a thinking answer as reasoning events before it, and with
   * the error's code. chat() keeps a run error's code only from its RUN_ERROR
   * event, and its own wrapper keeps only a parse failure's
   * ("structured-output-parse-failed"), so without this "runaway" and "length"
   * lost theirs.
   */
  async *structuredOutputStream(
    options: StructuredOutputOptions<PromptApiTextModelOptions>
  ): AsyncIterable<AdapterYieldChunk> {
    const { chatOptions } = options
    const runId = chatOptions.runId ?? nextId("run")
    const { threadId } = chatOptions
    const messageId = nextId("msg")
    const model = this.model
    // Under way from RUN_STARTED to RUN_FINISHED, as a reply's stream is (see chatStream): destroy() stops it at
    // any event, and closing it unregisters it (finally).
    const life = this.life(chatOptions)
    const { signal } = life
    try {
      yield {
        type: EventType.RUN_STARTED,
        runId,
        threadId,
        model,
        timestamp: Date.now()
      }
      // Resumed after destroy() (or the caller's abort): no session is made.
      signal.throwIfAborted()
      // With reasoning, the working notes come first, as reasoning events.
      const result = yield* this.answerStructured(options, life)
      const events: Array<AdapterYieldChunk> = [
        {
          type: EventType.TEXT_MESSAGE_START,
          messageId,
          role: "assistant",
          model,
          timestamp: Date.now()
        },
        {
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId,
          delta: result.rawText,
          model,
          timestamp: Date.now()
        },
        {
          type: EventType.TEXT_MESSAGE_END,
          messageId,
          model,
          timestamp: Date.now()
        },
        {
          type: EventType.CUSTOM,
          name: "structured-output.complete",
          value: { object: result.data, raw: result.rawText },
          model,
          timestamp: Date.now()
        },
        {
          type: EventType.RUN_FINISHED,
          runId,
          threadId,
          model: result.model ?? model,
          timestamp: Date.now(),
          finishReason: "stop",
          ...(result.usage && { usage: result.usage })
        }
      ]
      for (const event of events) {
        // Nothing more once destroy() has stopped the stream, its events left unread.
        signal.throwIfAborted()
        yield event
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const own = (error as { code?: unknown } | undefined)?.code
      const parseFailed =
        error instanceof SyntaxError ||
        (error instanceof Error && error.cause instanceof SyntaxError)
      // Stopped (by the caller, or destroy()): "aborted", as a reply's run error has it.
      const code = signal.aborted
        ? "aborted"
        : typeof own === "string"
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
    } finally {
      this.live.delete(life)
    }
  }

  /**
   * A JSON answer for `chat({ outputSchema })`: the thread's session
   * answers the conversation under the Prompt API's `responseConstraint`,
   * which holds the model to the schema as given (written into its input too,
   * unless `omitResponseConstraintInput`).
   */
  async structuredOutput(
    options: StructuredOutputOptions<PromptApiTextModelOptions>
  ): Promise<StructuredOutputResult<unknown>> {
    // The notes of a thinking answer aren't streamed here: structuredOutputStream() has them.
    const steps = this.answerStructured(options)
    for (;;) {
      const step = await steps.next()
      if (step.done) return step.value
    }
  }

  /**
   * A structured answer's steps. Without reasoning, one prompt under the
   * schema, of a clone of the thread's session (or of the step's own session
   * where no thread keeps one). With `reasoning: "high"`, working notes
   * first, which come as reasoning events (see reasoning.ts): the step's
   * session reads the step's messages, a clone of it drafts the notes, and
   * the answer comes under the schema with the notes in hand, as a reply's does.
   */
  private async *answerStructured(
    options: StructuredOutputOptions<PromptApiTextModelOptions>,
    // The stream's, which unregisters it itself; else the answer's own.
    outer?: Life
  ): AsyncGenerator<AdapterYieldChunk, StructuredOutputResult<unknown>> {
    const { chatOptions, outputSchema } = options
    const life = outer ?? this.life(chatOptions)
    const { signal } = life
    let step: Awaited<ReturnType<typeof this.begin>> | undefined
    let failed = false
    try {
      step = await this.begin(chatOptions, life)
      const { session, kept, keys, goesOn } = step
      const held = session.contextUsage
      const max = this.capOf(chatOptions)
      // The schema, and whether Chrome leaves it out of the input: a per-prompt
      // option, so it never carries over to another call of a kept session.
      const omit =
        chatOptions.modelOptions?.omitResponseConstraintInput ??
        this.omitResponseConstraintInput
      const constraint: LanguageModelPromptOptions = {
        responseConstraint: outputSchema,
        ...(omit && { omitResponseConstraintInput: true })
      }
      let draft: ({ input: LanguageModelInput } & Drafted) | undefined
      let input: Array<LanguageModelMessage> = step.input
      // What the session itself reads in this step, for its token counts.
      let read: Array<LanguageModelMessage> = step.input
      // The session the answer is asked of: a clone of the thread's, or the step's own.
      let answerer: LanguageModelSession | undefined
      // The instruction is about the user's message above it: an answer that follows anything else (a tool's
      // results, after chat()'s agent loop) is asked for without notes.
      const thinking =
        chatOptions.messages.at(-1)?.role === "user" ? step.thinking : undefined
      if (thinking) {
        // As a reply's thinking (see chatStream): the thread's session reads
        // the step's messages once and holds neither the instruction nor the
        // notes, and where the browser has no `append` the clones read the
        // messages themselves.
        const appends = typeof session.append === "function"
        if (appends) {
          if (step.input.length > 0)
            await session.append?.(step.input, signal ? { signal } : undefined)
          if (kept) kept.seen = keys
        }
        const before = appends ? [] : step.input
        const draftInput = [...before, answerInstruction()]
        // No tool reader: a structured answer has no tools, so all the draft writes is notes.
        const ended = yield* this.reasoned(
          this.draft(
            session,
            draftInput,
            life,
            thinking.budget,
            max,
            undefined
          ),
          signal
        )
        draft = { input: draftInput, ...ended }
        // The cap covers the notes and the answer together: notes that reached it leave no answer.
        if (draft.capped) {
          throw Object.assign(
            new Error(
              `The working notes used up maxOutputTokens (${max}): none are left for the structured answer`
            ),
            { code: "length" }
          )
        }
        input = withWorkingNotes(before, draft.notes)
        read = appends ? [...step.input, ...input] : input
      }
      const left = max === undefined ? undefined : max - (draft?.pieces ?? 0)
      let answer: Awaited<ReturnType<typeof this.constrained>>
      // The answer's clone holds the step's messages and the answer, nothing else: it goes on as the thread's session.
      let adopted = false
      try {
        // A thread's session is never asked itself: a clone answers, as a
        // reply's does (see chatStream). A session no thread keeps is the
        // step's alone: asked itself, no clone.
        answerer = kept ? await this.clone(session, life) : session
        answer = await this.constrained(
          answerer,
          input,
          constraint,
          signal,
          left
        )
        if (answer.stopped === "runaway") {
          // Asked again once. Chrome keeps the prompt of a turn that's
          // stopped, so not of the session that ran away: of another clone,
          // or of a new session that reads all the answer's session had read.
          if (answerer !== session) destroySession(answerer)
          answerer = undefined
          let again: LanguageModelInput = input
          if (kept) answerer = await this.clone(session, life)
          else {
            answerer = await step.fresh()
            life.sessions.add(answerer)
            again = read
          }
          answer = await this.constrained(
            answerer,
            again,
            constraint,
            signal,
            left
          )
        }
        // Stopped by `destroy()`: no answer.
        signal.throwIfAborted()
        // Not an answer after notes: its clone read them, and the next step sends the answer.
        // Nor once the thread's session is gone (`destroy()` during the answer).
        if (
          kept &&
          this.kept.get(step.key) === kept &&
          !thinking &&
          !answer.stopped
        ) {
          kept.session = Promise.resolve(answerer)
          kept.seen = [
            ...keys,
            messageKey({ role: "assistant", content: answer.text })
          ]
          adopted = true
        }
      } finally {
        // The answer's clone ends with the answer, unless it's the thread's session now: then the one it was cloned from ends.
        if (adopted) destroySession(session)
        else if (answerer && answerer !== session) destroySession(answerer)
      }
      if (answer.stopped === "runaway") {
        throw Object.assign(
          new Error(
            `The browser's model wrote whitespace without end (more than ${RUNAWAY_WHITESPACE} characters of it outside strings), twice: the schema likely forbids what it wanted to write next`
          ),
          { code: "runaway" }
        )
      }
      if (answer.stopped === "length") {
        throw Object.assign(
          new Error(
            `The structured answer was cut off at maxOutputTokens (${max}) before its JSON was complete`
          ),
          { code: "length" }
        )
      }
      const rawText = answer.text
      const data = JSON.parse(rawText) as unknown
      const usage = await this.usage(
        adopted && answerer ? answerer : session,
        held,
        goesOn,
        read,
        rawText,
        constraint,
        draft
      )
      return { data, rawText, model: this.model, ...(usage && { usage }) }
    } catch (error) {
      failed = true
      throw error
    } finally {
      if (!outer) this.live.delete(life)
      if (step)
        this.end(step.key, Promise.resolve(step.session), step.kept, failed)
    }
  }
}

/**
 * A TanStack AI text adapter for the browser's built-in model, through the
 * Prompt API: Gemini Nano in Chrome, Aion-1.1-Instruct in Edge. The model is
 * whichever the browser has ("text", as other Prompt API libraries name it), so naming it is optional.
 *
 * @example
 * ```ts
 * const adapter = promptApiText()
 * if ((await adapter.availability()) !== "unavailable") {
 *   chat({ adapter, messages, tools })
 * }
 * ```
 */
export function promptApiText(config?: PromptApiConfig): PromptApiTextAdapter
export function promptApiText(
  model: PromptApiChatModel,
  config?: PromptApiConfig
): PromptApiTextAdapter
export function promptApiText(
  modelOrConfig?: PromptApiChatModel | PromptApiConfig,
  config: PromptApiConfig = {}
): PromptApiTextAdapter {
  return typeof modelOrConfig === "string"
    ? new PromptApiTextAdapter(config, modelOrConfig)
    : new PromptApiTextAdapter(modelOrConfig ?? {}, "text")
}
