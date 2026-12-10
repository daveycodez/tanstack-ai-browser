/**
 * A TanStack AI text adapter for webgllm: LFM3, LFM2.5 and Qwen3.5 in a Web
 * Worker, on WebGPU where the browser has it and WebGL 2 elsewhere (Firefox
 * on Android, for one), reading images where the model has a vision
 * encoder. webgllm answers
 * OpenAI's Chat Completions API in the page, so this is TanStack's Chat
 * Completions adapter with the page's `WebGLLM` instance as its client (or
 * the one for the adapter's own `worker`):
 * messages, tools, structured output and the stream (text, thinking, tool
 * calls) are TanStack's. This file adds what's webgllm's own: loading the
 * model before each request (in its client, as the wllama adapter does),
 * its reasoning levels and thinking budget, and its speed prediction.
 */
import type { ModelMessage, ModelReasoning, TextOptions } from "@tanstack/ai"
import { resolveReasoning } from "@tanstack/ai/adapter-internals"
import { OpenAIBaseChatCompletionsTextAdapter } from "@tanstack/openai-base"
import type { OpenAIClientLike } from "@tanstack/openai-base"
import { predictSpeed, WebGLLM } from "webgllm"
import type {
  ChatCompletionCreateParamsBase,
  LoadProgress,
  PredictSpeedOptions,
  SpeedPrediction
} from "webgllm"

import { modelMeta, WEBGLLM_MODEL_META } from "./catalog.js"
import type {
  WebGllmChatModel,
  WebGllmModelReasoningByName
} from "./catalog.js"

/**
 * Where a model stands in this browser, with the Prompt API's values
 * (`LanguageModel.availability()`).
 */
export type Availability =
  "unavailable" | "downloadable" | "downloading" | "available"

/** A download's progress, from 0 to 1. */
export type DownloadProgressCallback = (progress: number) => void

/** Where models run: webgllm's `webgpu` option ("auto", the default: WebGPU where the browser has it; false: WebGL 2). */
export type WebGllmBackend = "auto" | false

/** A `WebGLLM` (running in `worker`, if given, and on `webgpu`'s backend), and the models downloading in it, from its events. */
function createEngine(worker?: Worker, webgpu?: WebGllmBackend) {
  const webgllm = new WebGLLM({
    ...(worker && { worker }),
    ...(webgpu !== undefined && { webgpu })
  })
  const downloading = new Set<string>()
  webgllm.addEventListener("progress", ({ model, phase, cached }) => {
    if (phase === "download" && !cached) downloading.add(model)
  })
  for (const type of ["load", "error", "unload"] as const) {
    webgllm.addEventListener(type, ({ model }) => downloading.delete(model))
  }
  return { webgllm, downloading }
}

type Engine = ReturnType<typeof createEngine>

/** The page's engine, shared by every adapter without a worker of its own (and on the default backend). */
const pageEngine = createEngine()

/** The page's `WebGLLM`. Exported for tests. */
export const webgllm = pageEngine.webgllm

/** The page's engines by backend: webgllm reads `webgpu` once, so adapters set to WebGL 2 share one of their own. */
const pageEngines = new Map<WebGllmBackend, Engine>([["auto", pageEngine]])

/** The engines in the callers' own workers, with their backend: one a worker, as each worker's handler holds one model. */
const workerEngines = new WeakMap<
  Worker,
  { engine: Engine; webgpu: WebGllmBackend }
>()

/**
 * An adapter's engine: its own worker's (shared by every adapter given that
 * worker, which must agree on `webgpu`), else the page's for its backend.
 */
export function engineFor(
  worker: Worker | undefined,
  webgpu: WebGllmBackend = "auto"
): Engine {
  if (!worker) {
    let engine = pageEngines.get(webgpu)
    if (!engine)
      pageEngines.set(webgpu, (engine = createEngine(undefined, webgpu)))
    return engine
  }
  const held = workerEngines.get(worker)
  if (held) {
    if (held.webgpu !== webgpu)
      throw new Error(
        `Adapters given the same worker share its WebGLLM: one asked for webgpu ${JSON.stringify(held.webgpu)}, this one for ${JSON.stringify(webgpu)}.`
      )
    return held.engine
  }
  const engine = createEngine(worker, webgpu)
  workerEngines.set(worker, { engine, webgpu })
  return engine
}

/** webgllm's `predictSpeed`, as adapters call it. Exported for tests. */
export const speed = { predict: predictSpeed }

let supported: boolean | undefined
/** Whether the engine runs here, checked once: webgllm's check makes a WebGL context. */
export const engineRuns = () => (supported ??= WebGLLM.isSupported())

/** The download's share of webgllm's load progress (downloading is its first 90%). */
export const downloadShare = ({
  progress,
  loadedBytes,
  totalBytes
}: LoadProgress) =>
  totalBytes
    ? Math.min((loadedBytes ?? 0) / totalBytes, 1)
    : Math.min(progress / 0.9, 1)

/**
 * Loads `model` in `engine` for `contextLength`; webgllm returns at once when
 * it's loaded for it, and shares a load between its callers. Reports the
 * download's progress, 0 to 1 (1 as soon as its files are stored and the
 * model goes into the GPU), then 1 again once it's ready.
 */
async function loadIn(
  engine: Engine,
  model: string,
  contextLength: number | undefined,
  signal: AbortSignal | null | undefined,
  report: DownloadProgressCallback
) {
  let downloaded = false
  await engine.webgllm.loadModel(model, {
    ...(contextLength !== undefined && { contextLength }),
    ...(signal && { signal }),
    onProgress: (progress) => {
      if (progress.cached) return
      if (progress.phase === "download") report(downloadShare(progress))
      // Downloaded: the rest of the load (the GPU's) has a progress of its own.
      else if (!downloaded) {
        downloaded = true
        report(1)
      }
    }
  })
  report(1)
}

/**
 * The engine as an OpenAI client: each request loads the model with the
 * adapter's settings (at once when it's loaded with them), then goes to
 * webgllm's own `chat.completions.create`.
 */
function clientFor(
  engine: Engine,
  load: (signal?: AbortSignal | null) => Promise<void>
): OpenAIClientLike {
  const create = async (
    body: Record<string, unknown>,
    options?: { signal?: AbortSignal | null }
  ) => {
    await load(options?.signal)
    return engine.webgllm.chat.completions.create(
      body as never,
      (options ?? {}) as never
    )
  }
  return {
    baseURL: "webgllm:",
    chat: { completions: { create } }
  } as unknown as OpenAIClientLike
}

/**
 * Per-call `modelOptions`: webgllm's own request fields (OpenAI's names,
 * llama.cpp's such as `top_k`, `min_p` and `chat_template_kwargs`, and
 * webgllm's `repair_tool_calls`), sent as given. The fields the adapter writes from `chat()`'s own options
 * (messages, tools, the output schema, streaming, reasoning) are left out.
 */
export type WebGllmTextModelOptions = Omit<
  ChatCompletionCreateParamsBase,
  | "model"
  | "messages"
  | "stream"
  | "stream_options"
  | "tools"
  | "tool_choice"
  | "response_format"
  | "reasoning_effort"
  | "reasoning"
>

/** Options for `webgllmText`. */
export type WebGllmConfig = {
  /**
   * Most tokens a chat may hold, prompt and reply together: the model's
   * whole context length by default, never more. A smaller limit takes less
   * memory and refuses longer chats sooner. Changing it loads the model again.
   */
  contextLength?: number
  /**
   * A Web Worker of your own to run the model in, in place of the ones
   * webgllm starts (webgllm's `worker` option): a module whose `onmessage`
   * goes to webgllm's `WebGLLMWorkerHandler` (exported here too). It holds
   * one model, so adapters given the same worker share it and loading
   * another model replaces the one there; `destroy()` frees the model and
   * leaves the worker running.
   */
  worker?: Worker
  /**
   * The model's download progress, 0 to 1, when a call (`chat()`, say)
   * starts its download; then 1 once it's ready. To load it ahead of time
   * with progress, see `create`.
   */
  onDownloadProgress?: DownloadProgressCallback
  /**
   * Where the model runs (webgllm's `webgpu` option): "auto", the default,
   * on WebGPU where the browser has it and WebGL 2 elsewhere; false, on
   * WebGL 2 even where there's WebGPU. Anything else throws. Adapters set to
   * WebGL 2 share a `WebGLLM` of their own in the page; adapters given the
   * same `worker` must agree on it. `predictSpeed` measures on it too.
   */
  webgpu?: WebGllmBackend
}

/** Options for an adapter's `predictSpeed`: webgllm's, its backend the adapter's `webgpu`. */
export type WebGllmPredictSpeedOptions = Omit<PredictSpeedOptions, "webgpu">

/** A model's reasoning levels: a listed model's, none for a listed one that doesn't reason, else the switch. */
type ResolveReasoning<TModel extends string> =
  TModel extends keyof WebGllmModelReasoningByName
    ? WebGllmModelReasoningByName[TModel]
    : TModel extends WebGllmChatModel
      ? never
      : { levels: "off" | "high"; budget: false }

/** A model the catalog lists, any Hugging Face repo webgllm can resolve, or the URL of a `.gguf` file or `.onnx` graph. */
export type WebGllmModel = WebGllmChatModel | (string & {})

/** The switch for a model the catalog doesn't list: webgllm's `reasoning_effort`, a hint it ignores where it can't apply. */
const UNLISTED_REASONING = {
  levels: { off: "none", high: "high" },
  budget: false
} as const

const listed = (model: string): model is WebGllmChatModel =>
  Object.prototype.hasOwnProperty.call(WEBGLLM_MODEL_META, model)

/**
 * Whether an assistant turn that only calls tools goes back with a space for
 * its text: LFM3's chat template (`toolFormat` "lfm3", the VL builds too).
 * With no text, the template writes it as `<think></think><tool_call>…`, as
 * LFM3 writes a call itself, and after a tool result LFM3 then always called
 * a tool again instead of replying. DeckGen's Gen with LFM3 1.7B called
 * again 6 of 6 times on three threads. Written `<think></think> <tool_call>…`,
 * it replied 6 of 6. Other text did no better: `.`, newlines, `null`, and
 * thinking with no text still looped. Real words worked, but they put words
 * in the model's mouth.
 */
const spaceBeforeCalls = (model: string) =>
  listed(model) && modelMeta(model).toolFormat === "lfm3"

type MetadataByModality = {
  text: unknown
  image: unknown
  audio: unknown
  video: unknown
  document: unknown
}

/** A Chat Completions request, as the base adapter writes it. */
type CreateParams = Parameters<
  OpenAIClientLike["chat"]["completions"]["create"]
>[0]

/**
 * The request's tools as given: each tool's own JSON Schema, as the chat
 * template and the tool-call grammar read it. TanStack's Chat Completions
 * base writes them for OpenAI's strict mode (`additionalProperties: false`,
 * `strict: true`), which OpenAI needs to hold arguments to a schema and
 * this engine doesn't.
 */
const toolsAsGiven = ({ tools }: TextOptions) =>
  tools && {
    tools: tools.map(({ name, description, inputSchema }) => ({
      type: "function" as const,
      function: {
        name,
        description,
        parameters: inputSchema ?? { type: "object", properties: {} }
      }
    }))
  }

export class WebGllmTextAdapter<
  TModel extends WebGllmModel
> extends OpenAIBaseChatCompletionsTextAdapter<
  TModel,
  WebGllmTextModelOptions,
  ReadonlyArray<"text" | "image">,
  MetadataByModality,
  ReadonlyArray<string>,
  ResolveReasoning<TModel>
> {
  override readonly name = "webgllm"
  override readonly api = "webgllm"
  /**
   * What the model reads, from webgllm's catalog: images too for a model
   * with a vision encoder (Qwen3.5's ONNX build). Not known for a model the
   * catalog doesn't list (webgllm's `models.retrieve()` says, once loaded).
   */
  override readonly inputModalities: ReadonlyArray<"text" | "image"> | undefined

  /** Loads the model with this adapter's settings, reporting its download to the adapter's listener and `progress`. */
  private readonly load: (
    signal?: AbortSignal | null,
    progress?: DownloadProgressCallback
  ) => Promise<void>
  /** The `WebGLLM` the model loads in: the page's, or the adapter's own worker's. */
  private readonly engine: Engine
  /** The adapter's backend (`webgpu`), for `predictSpeed`. */
  private readonly webgpu: WebGllmBackend | undefined

  constructor(config: WebGllmConfig, model: TModel) {
    const engine = engineFor(config.worker, config.webgpu)
    const onDownloadProgress = config.onDownloadProgress
    const load = (
      signal?: AbortSignal | null,
      progress?: DownloadProgressCallback
    ) =>
      loadIn(engine, model, config.contextLength, signal, (value) => {
        onDownloadProgress?.(value)
        progress?.(value)
      })
    super(model, "webgllm", clientFor(engine, load), {
      strictFallbackWarning: false
    })
    this.load = load
    this.engine = engine
    this.webgpu = config.webgpu
    this.inputModalities = listed(model)
      ? modelMeta(model).supports.input
      : undefined
  }

  /**
   * Where the model stands in this browser, with the Prompt API's values:
   * "unavailable" where the engine can't run (WebGL 2 with float render
   * targets, in a worker), "downloading" while this page downloads it,
   * "available" when it's loaded or its files are in webgllm's storage,
   * else "downloadable". It reads storage only.
   */
  async availability(): Promise<Availability> {
    const { webgllm, downloading } = this.engine
    if (!engineRuns()) return "unavailable"
    if (downloading.has(this.model)) return "downloading"
    const stored = await webgllm.models
      .downloaded(this.model)
      .catch(() => false)
    return stored ? "available" : "downloadable"
  }

  /**
   * Loads the model for this adapter's `contextLength` (downloading it the
   * first time), with the download's progress, 0 to 1, then 1 once it's
   * ready. Resolves to this adapter; rejects if it can't load (fine to leave
   * unawaited). `chat()` doesn't need it: its first call loads the model.
   */
  create(
    options: {
      onDownloadProgress?: DownloadProgressCallback
      signal?: AbortSignal
    } = {}
  ): Promise<this> {
    const ready = this.load(options.signal, options.onDownloadProgress).then(
      () => this
    )
    ready.catch(() => undefined)
    return ready
  }

  /**
   * How fast the model reads prompts and writes on this device, in tokens
   * per second (webgllm's `predictSpeed`), on the adapter's backend: timed
   * on synthetic weights of the model's shape before its weights download,
   * so an app can pick a local model or a cloud one first. The answer is
   * remembered for this device and engine version (`force` measures again);
   * `decode: false` times the prompt alone, faster. Rejects where the
   * engine can't run, or if `signal` aborts.
   */
  predictSpeed(
    options: WebGllmPredictSpeedOptions = {}
  ): Promise<SpeedPrediction> {
    return speed.predict(this.model, {
      ...options,
      ...(this.webgpu !== undefined && { webgpu: this.webgpu })
    })
  }

  /** Unloads the model, freeing its GPU memory. Its files stay. Never rejects. */
  destroy(): Promise<void> {
    return this.engine.webgllm.unloadModel(this.model).catch(() => undefined)
  }

  /**
   * An assistant message with its thinking, as `reasoning_content`. TanStack's adapter reads that field from
   * the stream and keeps it on the message, but leaves it out of the request, so the model's chat template
   * had no thinking to write back. Which of it the model reads is the template's to say (LFM3's and
   * Qwen3.5's: the turn in progress, so a tool call's thinking on the step with its result; earlier turns' not).
   * For LFM3, an assistant turn that only calls tools goes back with a space for its text (see spaceBeforeCalls).
   */
  protected override convertMessage(
    message: ModelMessage
  ): CreateParams["messages"][number] {
    const converted = super.convertMessage(message)
    const thinking =
      message.role === "assistant"
        ? (message.thinking ?? []).map((thought) => thought.content).join("")
        : ""
    if (thinking) Object.assign(converted, { reasoning_content: thinking })
    if (
      spaceBeforeCalls(this.model) &&
      message.role === "assistant" &&
      message.toolCalls?.length &&
      !(converted as { content?: unknown }).content
    )
      Object.assign(converted, { content: " " })
    return converted
  }

  /** The request, with `modelOptions` and the tools as given, the thinking budget and the prompt cache. */
  protected override mapOptionsToRequest(
    options: TextOptions
  ): CreateParams & { stream: true } {
    const request = super.mapOptionsToRequest(options)
    const resolved = resolveReasoning(
      options.reasoning,
      this.modelReasoning(this.model)
    )
    const budget =
      resolved?.value === "high" ? resolved.budgetTokens : undefined
    return Object.assign(request, toolsAsGiven(options), {
      ...(budget !== undefined && { reasoning: { max_tokens: budget } }),
      ...(options.promptCache?.retention === "none" && { cache_prompt: false })
    })
  }

  protected override modelReasoning(model: string) {
    return (listed(model) ? modelMeta(model).reasoning : UNLISTED_REASONING) as
      ModelReasoning | undefined
  }

  /** webgllm streams thinking as `reasoning_content`. */
  protected override extractReasoning(chunk: unknown) {
    const text = (
      chunk as { choices?: Array<{ delta?: { reasoning_content?: string } }> }
    ).choices?.[0]?.delta?.reasoning_content
    return text ? { text } : undefined
  }

  /**
   * Schemas as given (webgllm constrains to any JSON Schema): no OpenAI strict-mode
   * rewrite of the output schema, and so no widened nulls to undo in tool
   * calls' arguments.
   */
  protected override makeStructuredOutputCompatibleWithMap(
    schema: Record<string, unknown>
  ) {
    return { schema, nullWideningMap: undefined }
  }
}

/**
 * A TanStack AI text adapter for a webgllm model, on WebGPU where the
 * browser has it and WebGL 2 elsewhere (Firefox on Android, for one).
 *
 * @example
 * ```ts
 * chat({ adapter: webgllmText("LiquidAI/LFM3-1.7B-GGUF"), messages, threadId })
 * ```
 */
export function webgllmText<TModel extends WebGllmModel>(
  model: TModel,
  config?: WebGllmConfig
): WebGllmTextAdapter<TModel> {
  return new WebGllmTextAdapter(config ?? {}, model)
}
