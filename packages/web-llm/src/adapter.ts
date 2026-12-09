/**
 * A TanStack AI text adapter for WebLLM: MLC's models on WebGPU, in a Web
 * Worker. WebLLM answers OpenAI's Chat Completions API in the page, so this
 * is TanStack's Chat Completions adapter with WebLLM's engine as its client:
 * messages, tools, structured output and the stream (text, tool calls) are
 * TanStack's, and WebLLM writes the prompt with the model's conversation
 * template. This file adds what's WebLLM's own: loading the model with the
 * adapter's settings, its sampling options' names, its shape for JSON
 * Schema answers, and stopping a generation with its interrupt (its
 * requests take no AbortSignal).
 */
import type {
  ModelMessage,
  ModelReasoning,
  TextOptions,
  Tool
} from "@tanstack/ai"
import { resolveReasoning } from "@tanstack/ai/adapter-internals"
import { OpenAIBaseChatCompletionsTextAdapter } from "@tanstack/openai-base"
import type { OpenAIClientLike } from "@tanstack/openai-base"
import { ModelType } from "@mlc-ai/web-llm"
import type {
  AppConfig,
  ChatCompletionRequest,
  ChatCompletionRequestBase,
  MLCEngineConfig,
  ResponseFormat
} from "@mlc-ai/web-llm"

import { engineFor } from "./client.js"
import type {
  Availability,
  DownloadProgressCallback,
  EngineSlot,
  LoadSettings
} from "./client.js"
import {
  THINKING_SWITCH,
  WEB_LLM_MODEL_INPUT,
  WEB_LLM_MODEL_REASONING
} from "./catalog.js"
import type { WebLlmChatModel } from "./catalog.js"
import { differsFromStreamed, streamedCall } from "./streamed-call.js"
import {
  toolCallFence,
  toolCallReader,
  toolResultFence,
  toolResultLine,
  toolSystemPrompt
} from "./tools.js"
import type { ParsedToolCall } from "./tools.js"
import { thinkingSplitter } from "./thinking.js"

export type WebLlmConfig = {
  /**
   * Most tokens a chat may hold, prompt and reply together: WebLLM's
   * `context_window_size`. The model's own by default (its catalog entry's,
   * 4,096 for most). Changing it loads the model again.
   */
  contextLength?: number
  /**
   * WebLLM's model list, for a model its catalog doesn't have (a
   * `ModelRecord` with the model's weights and compiled library).
   * WebLLM's `prebuiltAppConfig` by default.
   */
  appConfig?: AppConfig
  /**
   * WebLLM's engine config (`MLCEngineConfig`), applied when this adapter's
   * model loads: `logLevel`, `initProgressCallback` (WebLLM's own reports,
   * with their text, through the download and the load) and `appConfig`
   * (the adapter's `appConfig` wins). WebLLM takes a
   * `logitProcessorRegistry` only inside the worker.
   */
  engineConfig?: MLCEngineConfig
  /**
   * A Web Worker of your own to run WebLLM in, in place of the one the
   * package starts: a module whose `onmessage` goes to WebLLM's
   * `WebWorkerMLCEngineHandler` (exported here too). It holds one model, so
   * adapters given the same worker take turns in it; `destroy()` unloads
   * the model and leaves the worker running.
   */
  worker?: Worker
  /**
   * The model's download progress, 0 to 1, when a call (`chat()`, say)
   * starts its download; then 1 once it's ready. To load it ahead of time
   * with progress, see `create`.
   */
  onDownloadProgress?: DownloadProgressCallback
}

/**
 * Per-call `modelOptions`: WebLLM's own request fields (OpenAI's names, and
 * its `repetition_penalty`, `ignore_eos` and `extra_body`), sent as given.
 * The fields the adapter writes from `chat()`'s own options (messages,
 * tools, the output schema, streaming) are left out. Sampling left out
 * comes from the model's own config in WebLLM's catalog.
 */
export type WebLlmTextModelOptions = Omit<
  ChatCompletionRequestBase,
  | "messages"
  | "model"
  | "stream"
  | "stream_options"
  | "tools"
  | "tool_choice"
  | "response_format"
>

/** A model WebLLM's catalog lists, or any `model_id` of the adapter's `appConfig`. */
export type WebLlmModel = WebLlmChatModel | (string & {})

type MetadataByModality = {
  text: unknown
  image: unknown
  audio: unknown
  video: unknown
  document: unknown
}

/** The base adapter's conversion of a message part to a Chat Completions one. */
type ConvertContentPart =
  OpenAIBaseChatCompletionsTextAdapter<string>["convertContentPart"]

/** The base adapter's conversion of a message to a Chat Completions one. */
type ConvertMessage =
  OpenAIBaseChatCompletionsTextAdapter<string>["convertMessage"]

/** A Chat Completions request, as the base adapter writes it. */
type CreateParams = Parameters<
  OpenAIClientLike["chat"]["completions"]["create"]
>[0]

/** OpenAI's `response_format`, in WebLLM's shape: a JSON Schema goes as `json_object` with the schema as text. */
function toResponseFormat(format: unknown): ResponseFormat {
  const given = format as { type?: string; json_schema?: { schema?: unknown } }
  if (given.type !== "json_schema") return format as ResponseFormat
  return {
    type: "json_object",
    schema: JSON.stringify(given.json_schema?.schema)
  }
}

/**
/** Marks a request whose tools are in its system prompt, with their names: the client reads calls out of its reply. */
const PROMPT_TOOLS = Symbol("promptTools")

/** A Chat Completions message, as the base adapter writes it. */
type RequestMessage = {
  role: string
  content?: unknown
  tool_calls?: Array<{
    id: string
    type: "function"
    function: { name: string; arguments: string }
  }>
  tool_call_id?: string
}

/** A message's text: a string, or its text parts joined. */
const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((part: { text?: string }) => part.text ?? "").join("")
      : ""

/**
 * A message's thinking as the model reads it again: its blocks' text, without the blocks the provider
 * redacted (their content is opaque data for that provider, not thinking).
 */
const thinkingText = (message: ModelMessage): string =>
  (message.thinking ?? [])
    .filter((thought) => !thought.redacted)
    .map((thought) => thought.content)
    .join("")

/**
 * The model's thinking, back in the request for the turn in progress: on the assistant messages after the
 * last user message (a tool call's, on the step with its result), as the `<think>…</think>` the model wrote
 * before its text. `thoughts` holds the thinking `convertMessage` found on each request message, and
 * `users` the user messages it wrote (not the base adapter's messages with a tool result's images).
 * TanStack's adapter leaves a message's thinking out of the request, and WebLLM has no field for it and no
 * chat template that would drop earlier turns' thinking, so those go without it here.
 */
function withTurnThinking(
  request: Array<RequestMessage>,
  thoughts: WeakMap<object, string>,
  users: WeakSet<object>
): void {
  const lastUser = request
    .map((message) => users.has(message))
    .lastIndexOf(true)
  for (const message of request.slice(lastUser + 1)) {
    const thinking = thoughts.get(message)
    if (thinking)
      message.content = `<think>${thinking}</think>${textOf(message.content)}`
  }
}

/**
 * The conversation with tools by prompt: the tools in the system prompt,
 * earlier calls as the model writes them, and a step's results in one user
 * message (WebLLM takes `tool` messages only for its Hermes models).
 */
function withPromptTools(
  messages: Array<RequestMessage>,
  tools: ReadonlyArray<Tool>
): Array<RequestMessage> {
  const names = new Map<string, string>()
  const out: Array<RequestMessage> = []
  let results: Array<string> | undefined
  for (const message of messages) {
    if (message.role === "tool") {
      const id = message.tool_call_id ?? ""
      const line = toolResultLine(
        id,
        names.get(id) ?? "tool",
        textOf(message.content)
      )
      if (!results) {
        results = []
        out.push({ role: "user" })
      }
      results.push(line)
      out[out.length - 1] = { role: "user", content: toolResultFence(results) }
      continue
    }
    results = undefined
    if (message.role === "assistant" && message.tool_calls?.length) {
      for (const call of message.tool_calls)
        names.set(call.id, call.function.name)
      const content = [
        textOf(message.content),
        toolCallFence(message.tool_calls)
      ]
        .filter(Boolean)
        .join("\n")
      out.push({ role: "assistant", content })
    } else out.push(message)
  }
  const system = out.find((message) => message.role === "system")
  if (system) system.content = toolSystemPrompt(textOf(system.content), tools)
  else out.unshift({ role: "system", content: toolSystemPrompt("", tools) })
  return out
}

type Chunk = {
  choices?: Array<{
    index?: number
    delta?: Record<string, unknown>
    finish_reason?: string | null
  }>
  usage?: unknown
}

/**
 * A streamed reply with its tool call read out of the text: the text
 * around it as content, then the call as OpenAI `tool_calls` deltas, which
 * end the reply (`interrupt` stops the generation; later text is dropped).
 * A call written as the prompt asks, `{"name": …, "arguments": {…}}`, to one
 * of `names`, goes out as it's written: its name once its arguments begin,
 * then their text piece by piece (an app can show a tool's input while it's
 * generated). Any other call goes out whole once its fence closes.
 */
async function* withToolCalls(
  stream: AsyncIterable<Chunk>,
  interrupt: () => void,
  names: ReadonlySet<string>
): AsyncIterable<Chunk> {
  const reader = toolCallReader()
  const streaming = streamedCall(names)
  // The streamed call's id, once its name has gone out, and its arguments' text so far.
  let id: string | undefined
  let streamedArgs = ""
  // Why the run fails, for a call that isn't the one that streamed.
  let failure: string | undefined
  const choice = (
    chunk: Chunk,
    delta: Record<string, unknown>,
    finish: string | null = null
  ): Chunk => ({
    ...chunk,
    choices: [{ index: 0, delta, finish_reason: finish }]
  })
  /** The streamed call's name once its arguments begin, then each new piece of their text. */
  const streamedChunks = function* (chunk: Chunk): Generator<Chunk> {
    const body = reader.body
    if (body === undefined) return
    const { start, delta } = streaming.push(body)
    if (start !== undefined) {
      id = `call_${Date.now().toString(36)}`
      yield choice(chunk, {
        tool_calls: [
          {
            index: 0,
            id,
            type: "function",
            function: { name: start, arguments: "" }
          }
        ]
      })
    }
    if (id && delta) {
      streamedArgs += delta
      yield choice(chunk, {
        tool_calls: [{ index: 0, function: { arguments: delta } }]
      })
    }
  }
  /** A call as an OpenAI `tool_calls` delta (the streamed one has gone out already), ending the reply. */
  const callChunks = function* (
    chunk: Chunk,
    call: ParsedToolCall
  ): Generator<Chunk> {
    yield* streamedChunks(chunk)
    // A call whose arguments streamed runs as it streamed: one that isn't the whole call (see differsFromStreamed)
    // fails the run once the stream has ended, and a failed run ends no call, so nothing runs.
    failure =
      id === undefined
        ? undefined
        : differsFromStreamed(
            { name: streaming.name, arguments: streamedArgs },
            call
          )
    if (failure) return
    if (id === undefined) {
      const toolCall = {
        index: 0,
        id: `call_${Date.now().toString(36)}`,
        type: "function",
        function: {
          name: call.name,
          arguments: JSON.stringify(call.arguments ?? {})
        }
      }
      yield choice(chunk, { tool_calls: [toolCall] })
    }
    yield choice(chunk, {}, "tool_calls")
  }
  for await (const chunk of stream) {
    if (reader.call) {
      // Only the usage that ends the stream.
      if (chunk.usage) yield { ...chunk, choices: [] }
      continue
    }
    const first = chunk.choices?.[0]
    const text =
      typeof first?.delta?.content === "string" ? first.delta.content : ""
    if (!text && !first?.finish_reason) {
      yield chunk
      continue
    }
    if (text) {
      const shown = reader.push(text)
      if (shown) yield choice(chunk, { ...first?.delta, content: shown })
      // (Set by push above.)
      const call = reader.call as ParsedToolCall | undefined
      if (call) {
        interrupt()
        yield* callChunks(chunk, call)
        continue
      }
      yield* streamedChunks(chunk)
    }
    if (first?.finish_reason) {
      const rest = reader.end()
      if (rest) yield choice(chunk, { content: rest })
      // (Set by end above: a fence the reply left open.)
      const call = reader.call as ParsedToolCall | undefined
      if (call) yield* callChunks(chunk, call)
      else yield choice(chunk, {}, first.finish_reason)
    }
  }
  if (failure) throw new Error(failure)
}

/**
 * A streamed reply with its thinking (between `<think>` and `</think>`) as
 * `reasoning_content` deltas, which `extractReasoning` reads, and the rest
 * as content.
 */
async function* withThinking(
  stream: AsyncIterable<Chunk>
): AsyncIterable<Chunk> {
  const splitter = thinkingSplitter()
  const out = (chunk: Chunk, pieces: ReturnType<typeof splitter.push>) =>
    pieces.map((piece) => ({
      ...chunk,
      choices: [
        {
          index: 0,
          delta: piece.thinking
            ? { reasoning_content: piece.text }
            : { content: piece.text },
          finish_reason: null
        }
      ]
    }))
  for await (const chunk of stream) {
    const first = chunk.choices?.[0]
    const text =
      typeof first?.delta?.content === "string" ? first.delta.content : ""
    if (!text && !first?.finish_reason) {
      yield chunk
      continue
    }
    if (text) yield* out(chunk, splitter.push(text))
    if (first?.finish_reason) {
      yield* out(chunk, splitter.end())
      yield {
        ...chunk,
        choices: [{ index: 0, delta: {}, finish_reason: first.finish_reason }]
      }
    }
  }
}

/**
 * WebLLM's engine as an OpenAI client: each request waits for the engine to
 * itself, loads the model with the adapter's settings (at once when it's
 * loaded with them) and goes to WebLLM's `chat.completions.create`. WebLLM
 * takes no AbortSignal: the caller's signal stops the generation with the
 * engine's `interruptGenerate`. A request fails if the engine's worker does.
 */
function clientFor(
  chatEngine: EngineSlot,
  model: WebLlmModel,
  settings: LoadSettings,
  onDownloadProgress?: DownloadProgressCallback
): OpenAIClientLike {
  const create = async (
    body: Record<string, unknown>,
    options?: { signal?: AbortSignal | null }
  ) => {
    const signal = options?.signal ?? undefined
    // The engine is this request's from its load to its reply's end: a
    // cancel while it waits for its turn never reaches the engine.
    const release = await chatEngine.acquire(signal)
    let interrupt = () => undefined as void
    const done = () => {
      signal?.removeEventListener("abort", interrupt)
      release()
    }
    let streaming = false
    try {
      const engine = await chatEngine.loadModel(model, settings, {
        ...(onDownloadProgress && { onDownloadProgress }),
        ...(signal && { signal })
      })
      const promptTools = PROMPT_TOOLS in body
      const fields: Record<string | symbol, unknown> = { ...body }
      delete fields[PROMPT_TOOLS]
      const request = {
        ...fields,
        ...(body.response_format !== undefined && {
          response_format: toResponseFormat(body.response_format)
        })
      } as unknown as ChatCompletionRequest
      interrupt = () => engine.interruptGenerate()
      signal?.throwIfAborted()
      signal?.addEventListener("abort", interrupt, { once: true })
      // (WebLLM never notices its worker failing: the slot ends the wait.)
      const result = await chatEngine.guard(
        engine,
        engine.chat.completions.create(request)
      )
      if (!request.stream) return result
      const split = withThinking(
        chatEngine.guardStream(engine, result as AsyncIterable<Chunk>)
      )
      const stream = promptTools
        ? withToolCalls(
            split,
            interrupt,
            new Set(
              (body as Record<symbol, unknown>)[PROMPT_TOOLS] as Array<string>
            )
          )
        : split
      streaming = true
      return (async function* () {
        try {
          yield* stream
        } finally {
          done()
        }
      })()
    } finally {
      if (!streaming) done()
    }
  }
  return {
    baseURL: "web-llm:",
    chat: { completions: { create } }
  } as unknown as OpenAIClientLike
}

/** What a model reads: text, and images for a vision model. */
function inputOf(
  model: string,
  appConfig: AppConfig | undefined
): ReadonlyArray<"text" | "image"> {
  const record = appConfig?.model_list.find((entry) => entry.model_id === model)
  if (record)
    return record.model_type === ModelType.VLM ? ["text", "image"] : ["text"]
  return WEB_LLM_MODEL_INPUT[model] ?? ["text"]
}

/** The settings a model loads with, from the adapter's config. */
const loadSettings = ({
  contextLength,
  engineConfig,
  appConfig = engineConfig?.appConfig
}: WebLlmConfig): LoadSettings => ({
  ...(contextLength !== undefined && {
    chatOptions: { context_window_size: contextLength }
  }),
  ...(appConfig && { appConfig }),
  ...(engineConfig && { engineConfig })
})

export class WebLlmTextAdapter<
  TModel extends WebLlmModel
> extends OpenAIBaseChatCompletionsTextAdapter<
  TModel,
  WebLlmTextModelOptions,
  ReadonlyArray<"text" | "image">,
  MetadataByModality,
  ReadonlyArray<string>
> {
  override readonly name = "web-llm"
  override readonly api = "web-llm"
  /** Text, and images for a vision model (its catalog entry's, or its `appConfig` entry's, `model_type`). */
  override readonly inputModalities: ReadonlyArray<"text" | "image">

  private readonly settings: LoadSettings
  private readonly onDownloadProgress: DownloadProgressCallback | undefined
  /** The engine the model loads in: the package's for chat, or the adapter's own worker's. */
  private readonly engine: EngineSlot
  /** Each assistant request message's thinking, as `convertMessage` found it on the message TanStack replays. */
  private readonly thoughts = new WeakMap<object, string>()
  /** The user request messages `convertMessage` wrote. */
  private readonly users = new WeakSet<object>()

  constructor(config: WebLlmConfig, model: TModel) {
    const settings = loadSettings(config)
    const engine = engineFor("chat", config.worker)
    super(
      model,
      "web-llm",
      clientFor(engine, model, settings, config.onDownloadProgress),
      { strictFallbackWarning: false }
    )
    this.engine = engine
    this.settings = settings
    this.onDownloadProgress = config.onDownloadProgress
    this.inputModalities = inputOf(model, settings.appConfig)
  }

  /**
   * Where the model stands in this browser, with the Prompt API's values:
   * "unavailable" without WebGPU, "downloading" while this page downloads
   * it, "available" when it's loaded or in WebLLM's cache
   * (`hasModelInCache`), else "downloadable".
   */
  availability(): Promise<Availability> {
    return this.engine.availability(this.model, this.settings.appConfig)
  }

  /**
   * Downloads the model if it isn't stored and loads it with this adapter's
   * settings, with the download's progress, 0 to 1, then 1 once it's ready.
   * Resolves to this adapter; rejects if it can't load (fine to leave
   * unawaited). `chat()` doesn't need it: its first call loads the model.
   */
  create(
    options: {
      onDownloadProgress?: DownloadProgressCallback
      signal?: AbortSignal
    } = {}
  ): Promise<this> {
    const own = this.onDownloadProgress
    const theirs = options.onDownloadProgress
    // It takes the engine's turn, like a request, so it never reloads the
    // engine under another request's reply.
    const ready = (async () => {
      const release = await this.engine.acquire(options.signal)
      try {
        await this.engine.loadModel(this.model, this.settings, {
          onDownloadProgress: (progress) => {
            own?.(progress)
            theirs?.(progress)
          },
          ...(options.signal && { signal: options.signal })
        })
        return this
      } finally {
        release()
      }
    })()
    ready.catch(() => undefined)
    return ready
  }

  /** Unloads the model, freeing its GPU memory, once the running reply ends. It stays in WebLLM's cache. */
  async destroy(): Promise<void> {
    const release = await this.engine.acquire()
    try {
      await this.engine.unloadModel(this.model)
    } finally {
      release()
    }
  }

  /**
   * The request, with `modelOptions` as given, thinking on or off (WebLLM's
   * `extra_body.enable_thinking`; left out when not asked, so the model
   * thinks as it would), and tools by prompt (see tools.ts).
   */
  protected override mapOptionsToRequest(
    options: TextOptions
  ): CreateParams & { stream: true } {
    const modelOptions = options.modelOptions as
      WebLlmTextModelOptions | undefined
    const tools = options.toolChoice === "none" ? [] : (options.tools ?? [])
    const thinking = resolveReasoning(
      options.reasoning,
      this.modelReasoning(this.model)
    )?.value
    const request = super.mapOptionsToRequest({
      ...options,
      tools: [],
      reasoning: undefined
    })
    withTurnThinking(
      request.messages as unknown as Array<RequestMessage>,
      this.thoughts,
      this.users
    )
    if (thinking !== undefined) {
      Object.assign(request, {
        extra_body: {
          ...modelOptions?.extra_body,
          enable_thinking: thinking === "true"
        }
      })
    }
    if (tools.length === 0) return request
    const messages = withPromptTools(
      request.messages as unknown as Array<RequestMessage>,
      tools
    )
    return Object.assign(request, {
      messages,
      [PROMPT_TOOLS]: tools.map((tool) => tool.name)
    }) as typeof request
  }

  /**
   * A model's reasoning levels: the catalog's (thinking on and off where its
   * chat template has the switch, else none), and the switch for a model
   * the catalog doesn't list (an `appConfig` model).
   */
  protected override modelReasoning(model: string) {
    return (
      model in WEB_LLM_MODEL_REASONING
        ? WEB_LLM_MODEL_REASONING[model]
        : THINKING_SWITCH
    ) as ModelReasoning | undefined
  }

  /** Thinking, as `withThinking` split it out of the text. */
  protected override extractReasoning(chunk: unknown) {
    const text = (chunk as Chunk).choices?.[0]?.delta?.reasoning_content
    return typeof text === "string" && text ? { text } : undefined
  }

  /**
   * A message as the base adapter writes it, noting an assistant message's thinking for `withTurnThinking`.
   * The base adapter calls this with the messages TanStack's replay keeps: another model's message comes
   * with its thinking already turned into its text and taken off, so only this model's own thinking (and a
   * message's that says no source) is noted, and a block the provider redacted never is.
   */
  protected override convertMessage(
    message: ModelMessage
  ): ReturnType<ConvertMessage> {
    const converted = super.convertMessage(message)
    if (message.role === "user") this.users.add(converted)
    const thinking = message.role === "assistant" ? thinkingText(message) : ""
    if (thinking) this.thoughts.set(converted, thinking)
    return converted
  }

  /** An image as OpenAI's `image_url`, without its `detail`, which WebLLM refuses. */
  protected override convertContentPart(
    part: Parameters<ConvertContentPart>[0]
  ): ReturnType<ConvertContentPart> {
    const converted = super.convertContentPart(part)
    if (converted?.type !== "image_url") return converted
    return { type: "image_url", image_url: { url: converted.image_url.url } }
  }

  /** Schemas as given: WebLLM's grammar takes any JSON Schema, without OpenAI's strict-mode rewrite. */
  protected override makeStructuredOutputCompatible(
    schema: Record<string, unknown>
  ) {
    return schema
  }
}

/**
 * A TanStack AI text adapter for a model that WebLLM runs in the browser,
 * on WebGPU.
 *
 * @example
 * ```ts
 * chat({ adapter: webLlmText("Qwen3-1.7B-q4f16_1-MLC"), messages, threadId })
 * ```
 */
export function webLlmText<TModel extends WebLlmModel>(
  model: TModel,
  config: WebLlmConfig = {}
): WebLlmTextAdapter<TModel> {
  return new WebLlmTextAdapter(config, model)
}
