# @tanstack-ai-browser/transformers-js

[TanStack AI](https://tanstack.com/ai) text, embedding and transcription adapters for [Transformers.js](https://huggingface.co/docs/transformers.js) models that run in the browser, in a Web Worker: on WebGPU, or on the CPU through WebAssembly. The same text and embedding adapters run on a server (Node.js). It runs the official [`@huggingface/transformers`](https://www.npmjs.com/package/@huggingface/transformers) package through its public API.

```sh
npm install @tanstack-ai-browser/transformers-js @tanstack/ai
```

```ts
import { chat } from "@tanstack/ai"
import { transformersJsText } from "@tanstack-ai-browser/transformers-js"

const stream = chat({
  adapter: transformersJsText("onnx-community/LFM3-1.7B-ONNX"),
  messages,
  tools,
  reasoning: "high"
})
```

## Exports

- `@tanstack-ai-browser/transformers-js`: `transformersJsText(model, config?)`, `TransformersJsTextAdapter` (with `availability`, `create` and `destroy`), `transformersJsEmbedding(model?, config?)`, `TransformersJsEmbeddingAdapter`, `transformersJsTranscription(model?, config?)`, `TransformersJsTranscriptionAdapter`, `TransformersJsWorkerHandler` and `TransformersJsTranscriptionWorkerHandler` (for a worker of your own, below), and the types `TransformersJsConfig`, `TransformersJsTextModelOptions`, `TransformersJsEmbeddingConfig`, `TransformersJsEmbeddingModelOptions`, `TransformersJsTranscriptionConfig`, `TransformersJsTranscriptionModelOptions`, `Availability` and `DownloadProgressCallback`.
- The catalog, from the same root: `TRANSFORMERS_JS_CHAT_MODELS`, `TRANSFORMERS_JS_MODEL_META` and `TRANSFORMERS_JS_MODEL_REASONING`, with the types `TransformersJsChatModel`, `TransformersJsModelMeta` and `TransformersJsModelReasoningByName`.

## Models

`TRANSFORMERS_JS_CHAT_MODELS` lists the models this package knows; `TRANSFORMERS_JS_MODEL_META` has each one's size, capabilities, reasoning levels and whether it has CPU weights (`cpu`). Any other Hugging Face ONNX model works too: `transformersJsText("owner/model")`. Models load with `AutoModelForCausalLM` and their repo's latest version.

| Model                                  | Reasoning         | Without WebGPU |
| -------------------------------------- | ----------------- | -------------- |
| `onnx-community/LFM3-1.7B-ONNX`        | on/off            | no             |
| `onnx-community/LFM3-VL-2B-ONNX`       | on/off            | no             |
| `LiquidAI/LFM2.5-VL-3B-ONNX`           | none              | no             |
| `LiquidAI/LFM2.5-VL-450M-ONNX`         | none              | no             |
| `LiquidAI/LFM2.5-1.2B-Instruct-ONNX`   | none              | no             |
| `LiquidAI/LFM2.5-1.2B-Thinking-ONNX`   | always (`"high"`) | no             |
| `onnx-community/LFM2-1.2B-Tool-ONNX`   | none              | yes            |
| `LiquidAI/LFM2.5-350M-ONNX`            | none              | no             |
| `onnx-community/Qwen3.5-2B-ONNX-OPT`   | on/off            | no             |
| `onnx-community/Qwen3.5-0.8B-ONNX-OPT` | on/off            | yes            |

The older `onnx-community/Qwen3.5-2B-ONNX` and `onnx-community/Qwen3.5-0.8B-ONNX` are deprecated: they stay listed, with the same settings, for apps that name them, but read prompts far slower than the `-OPT` builds.

## Images

The Qwen3.5 models read images too (`supports.input` in their catalog entry, and the adapter's `inputModalities`): send image parts in a user message, as data (base64) or URLs. A model loads without its vision encoder, and loads again with it (Transformers.js's `AutoProcessor` and `AutoModelForImageTextToText`) once a chat sends its first image; it then stays loaded with it. Each image goes to the chat template in its place in the conversation, and the processor reads the images as `processor(text, images)`, as Qwen's processors take them (LFM2-VL's take them the other way round, so it isn't supported). A conversation with images doesn't reuse the previous generation's cache. Another model's `inputModalities` is `undefined`: the package doesn't know whether it reads images.

Liquid's vision models read images as well: LFM3-VL 2B, LFM2.5-VL 3B and LFM2.5-VL 450M. Transformers.js loads them only with their vision encoder, so they load with it from the start. LFM2.5-VL's are Liquid's own ONNX repositories, with a q4 decoder and the embedding and vision encoder in fp16 (the weights they publish). LFM3-VL's is onnx-community's export, because Liquid's ONNX repository for it isn't in Transformers.js's layout; for the same reason LFM2.5-VL 1.6B isn't listed.

For a vision model the package doesn't list, say so: `transformersJsText("HuggingFaceTB/SmolVLM-256M-Instruct", { vision: true, dtype: "fp32" })`. It loads with its processor and vision encoder from the start (a model like SmolVLM has no text-only form), its `inputModalities` has images, and every message (the system prompt and earlier replies too) goes to the chat template as parts, as such templates read them. The weights are the package's default unless you set `dtype`; SmolVLM's `q4f16` build writes nonsense about images on WebGPU, and its `fp32` build reads them. Processors called the other way round (`processor(images, text)`: LFM2-VL, LLaVA, PaliGemma) still aren't supported.

## Embeddings

```ts
import { embed } from "@tanstack/ai"
import { transformersJsEmbedding } from "@tanstack-ai-browser/transformers-js"

const { embeddings } = await embed({ adapter: transformersJsEmbedding(), input: ["a red guitar", "a blue drum kit"] })
```

`transformersJsEmbedding(model?, config?)` runs Transformers.js's own `feature-extraction` pipeline on the page, as browser-ai does; Transformers.js is imported the first time it's used. Any Hugging Face feature-extraction model with ONNX weights works; by default `onnx-community/all-MiniLM-L6-v2-ONNX` (30 MB in q4f16, 384 numbers a vector). `config` takes `device`, `dtype` and `onDownloadProgress`, Transformers.js's defaults otherwise. `config` also takes `maxTokens`: most tokens read of each text, the rest cut off; the model's own limit by default (512 for most), and never more than it. `modelOptions` are the pipeline's own options (`pooling`, `normalize`, `quantize`, `precision`), applied as the pipeline does over mean pooling and normalized vectors; `pooling: "none"` is refused, as it gives a vector a token rather than one a text. The result's `usage` counts the tokens read. `dimensions` isn't supported. The adapter has `availability()`, `create()` and `destroy()` like the text adapter's.

## Transcription

```ts
import { generateTranscription } from "@tanstack/ai"
import { transformersJsTranscription } from "@tanstack-ai-browser/transformers-js"

const { text } = await generateTranscription({ adapter: transformersJsTranscription(), audio: recording })
```

`transformersJsTranscription(model?, config?)` runs Whisper with Transformers.js's own `automatic-speech-recognition` pipeline on the page, as browser-ai does; Transformers.js is imported the first time it's used. Any Hugging Face Whisper model with ONNX weights works; by default `onnx-community/whisper-base`, as browser-ai uses (`onnx-community/whisper-tiny` is smaller and quicker, `onnx-community/whisper-small` more accurate). `audio` is a `Blob` or `File`, an `ArrayBuffer`, base64, or a URL; the browser decodes it (Web Audio) at Whisper's 16 kHz. `language` goes to Whisper; `responseFormat: "verbose_json"` adds timed `segments`. Audio is read in 30-second chunks, so long recordings work. `modelOptions` are the pipeline's own options (`task: "translate"`, `chunk_length_s`, …), sent as given. Whisper's pipeline takes no `prompt`. `config` takes `device`, `dtype`, `onDownloadProgress` and `worker` (below), Transformers.js's defaults otherwise; the adapter has `availability()`, `create()` and `destroy()` like the others. Whisper runs on the page unless it's given a worker; the page decodes the audio either way, as workers have no Web Audio.

## Config

- `device`: `"webgpu"` or `"wasm"` (the CPU). By default WebGPU where the browser gives a GPU adapter, else the CPU.
- `dtype`: the ONNX weights, by default `"q4f16"` on WebGPU and `"q4"` on the CPU.
- `onDownloadProgress`: the model's download progress, 0 to 1, whenever it loads (a `chat()` call or `create`), then 1 once it's ready.
- `vision`: the model reads images (see Images), for a model the package doesn't list.
- `worker`: a Web Worker of your own to run the model in (see A worker of your own).
- `localModelPath`, `cacheDir`: on a server, the folder local models load from and the folder downloads are kept in (see On a server).

## Options

`modelOptions` per call are Transformers.js's own `generate()` settings (its `GenerationConfig`), passed as given: `max_new_tokens` (4096 by default, 8192 while thinking), `do_sample` (false is greedy), `temperature`, `top_p`, `top_k`, `repetition_penalty` and its others. Left out, each listed model uses its card's recommended sampling, from the catalog: the LFM repos' `generation_config.json` doesn't carry it, and Qwen3.5's has its card's coding settings, not its text settings (the catalog has those, with and without thinking, in the same names, less the presence penalty Transformers.js doesn't have). A model the catalog doesn't list gets its repo's `generation_config.json`, which Transformers.js applies itself.

**Reasoning:** `chat({ reasoning })` sets the chat template's `enable_thinking` for a model that thinks (a model the package doesn't list gets the on/off switch). The thinking comes back as `REASONING_*` events, apart from the answer: what the model writes between `<think>` and `</think>`, including a thought the chat template opens in the prompt (Qwen3.5's) and Gemma's thinking channel.

The model reads its own thinking again for the turn in progress, and not after it: an assistant message after the last user message (a tool call the model thought about, on the step that brings its result) goes to the chat template with its thinking as `reasoning_content`, which the templates of thinking models write back as `<think>…</think>` (LFM3's and Qwen3.5's do). Earlier turns' messages go without it, as those templates would leave it out anyway. The history goes as TanStack replays it for this model (`transformMessagesForReplay`): another model's message (by its `metadata.tanstack.source`) goes with its thinking as its text, and a thinking block the provider redacted never goes back. Tool calls and their results stay for the whole conversation.

**Tools** go to the model through its chat template (`apply_chat_template({ tools })`), and earlier calls and results as the template's `tool_calls` and `tool` messages. The adapter reads the first call the model writes, in any of the common ways (a ```` ```tool_call ```` fence, `<tool_call>` JSON or Qwen3.5's `<function=…>` XML in it, Gemma's `<|tool_call>call:name{…}<tool_call|>`, LFM2's `<|tool_call_start|>[name(…)]<|tool_call_end|>`), stops the generation there and emits it as `TOOL_CALL_*` events for `chat()` to run. JSON is read before the other syntaxes, so call syntax inside a string argument stays an argument. Only a call to a permitted tool counts; any other is text. `toolChoice: "none"` sends no tools and reads no calls, and `{ type: "tool", name }` sends and permits only that tool.

**Events:** `RUN_STARTED`, the text as `TEXT_MESSAGE_*`, a tool call as `TOOL_CALL_*`, then `RUN_FINISHED` with `finishReason` (`"stop"`, `"tool_calls"`, or `"length"` when the reply used every token it could) and `usage` (prompt and completion tokens). A failure or an abort ends with `RUN_ERROR` (`code: "aborted"` for an abort).

**Structured output** (`chat({ outputSchema })`) holds the answer to the schema with Hugging Face's [`@huggingface/transformers-structured-output`](https://www.npmjs.com/package/@huggingface/transformers-structured-output) (4.4.0, matching the core package): its `StructuredOutputProcessor` goes to `generate()` as the `logits_processor` and masks every token that would break the schema, so the answer parses and matches. The schema's profile is that package's (JSON Schema 2020-12 for the most part); string `pattern` and `format` can't be enforced token by token, and fail with its error. The answer is generated without tools and without thinking, since the processor holds the whole reply. An answer cut off at `max_new_tokens` fails with the code `length`.

## Loading

- `adapter.availability()`: `"unavailable"` where the model can't run (without WebGPU for a listed model without CPU weights, or on a server that isn't Node.js), `"downloading"` while it loads, `"available"` once it's loaded or when its weights are kept (below), else `"downloadable"`.
- `adapter.create({ onDownloadProgress?, signal? })` loads the model ahead of time (`chat()` loads it otherwise). Aborting `signal` stops that wait, not the load. Resolves to the adapter.
- `adapter.destroy()` ends the package's worker if it holds this model, freeing its memory; its files stay cached. A worker of your own, or a server, frees the model and stays.

The page has one worker with one model (and each worker of your own has one): loading another replaces it. A call whose prompt continues the previous call's (its tokens start with every token the last generation held) reuses that generation's cache.

In a browser, Transformers.js and ONNX Runtime are set up through their own public settings before the first model loads (the chat, embedding and transcription adapters alike), until Transformers.js does this itself ([#27](https://github.com/daveycodez/tanstack-ai-browser/issues/27) tracks each of these):

- Downloads are kept in the origin's private file system (OPFS), through `env.customCache`. Transformers.js 4.4.0 holds a downloaded file in memory about twice before caching it, so the first download of LFM2.5 1.2B's 760 MB of weights killed an iPhone Safari tab ([huggingface/transformers.js#1827](https://github.com/huggingface/transformers.js/issues/1827)). Here each ONNX file is written to OPFS piece by piece, and Transformers.js reads it from there. Models already in Transformers.js's own Cache Storage are read from it, not downloaded again. The cache downloads files itself only during the adapter's own loads, where `env.allowRemoteModels` is on and `env.allowLocalModels` is off; otherwise Transformers.js loads, downloads or refuses under its own rules (local files first). A cache of your own (`env.useCustomCache`) is left as it is.
- In a worker (the package's, or one of yours), a model's external weights (`.onnx_data`) are never held whole in memory: they go to ONNX Runtime as `session_options.externalData` (with `use_external_data_format: false`), as an object that reads each tensor's bytes from the OPFS file when ONNX Runtime asks for them. Transformers.js would hold the whole file in memory while it's put on the GPU, which for LFM3 1.7B (1.09 GB) is over an iPhone tab's 2 GB. The files are the ones Transformers.js lists for the model (`ModelRegistry.get_model_files`), and each is downloaded when its session loads, so a text-only load doesn't download a vision encoder's. This relies on ONNX Runtime 1.31.1 (the version Transformers.js 4.4.0 pins) reading external data a tensor at a time through `subarray()`; if it reads it any other way, the load falls back to Transformers.js's own reading.
- Otherwise (on the page, or for a file Transformers.js reads itself), the copy of a file Transformers.js read is freed when the load ends (its buffer detached): Safari doesn't garbage-collect it, so an iPhone tab held LFM2.5's weights twice and was killed at the first reply. For this, models load without Transformers.js's progress callback: `onDownloadProgress` follows the downloads of the ONNX files, and reaches 1 when the model is ready.
- Where the browser has JSPI (Chrome, Safari 27), ONNX Runtime runs its JSPI WebAssembly build in place of the Asyncify build Transformers.js picks ([huggingface/transformers.js#1835](https://github.com/huggingface/transformers.js/issues/1835)), from the same release: less memory, and faster in Safari. `wasmPaths` of your own are left as they are.

A long prompt is read into the cache in passes, and `generate()` reads the rest and answers (text prompts; a prompt with images is read in one pass). Two limits size them:

- Time: Safari kills its GPU process when a WebGPU command buffer hasn't completed 3 s after it was submitted, and ONNX Runtime submits a whole pass at once, so its last command buffers wait behind the first ([microsoft/onnxruntime#33753](https://github.com/microsoft/onnxruntime/issues/33753)). On an iPhone, LFM3's 521-token prompt in one pass crossed 3 s and the page lost its GPU. Each pass is sized from how long the passes so far took, to take about a second: the first is 128 tokens, and a fast GPU reads the rest in one more (on a Mac, Chrome, LFM3 read a 2,060-token prompt at 3,827 tokens/s), a phone in passes of about a second.
- Memory: a model exported without a `num_logits_to_keep` input (LFM2.5 1.2B's ONNX, the older Qwen3.5 builds) returns logits for every token a pass reads, so its passes are 512 tokens at most: in one pass, a 2,048-token prompt took about 1.35 GB of GPU memory for them. Those passes cost speed where one pass would fit: on a Mac (Chrome, LFM2.5 1.2B, 2,060 tokens), 3,493 prompt tokens/s against 4,034 in one pass.

If a pass fails, or `generate()` does on the cache the passes left, before any of the reply, the whole prompt is read again in one pass without a cache.

On an iPhone 16 Pro Max (Safari, iOS 27.2, 2 GB a tab), LFM3 1.7B and LFM2.5 1.2B load and answer, with prompts of 2,048 tokens too:

| Model (q4f16) | Prompt | Prompt speed | Writing |
| --- | --- | --- | --- |
| LFM3 1.7B | 521 tokens | 146 tokens/s | 34.3 tokens/s |
| LFM3 1.7B | 2,058 tokens | 121 tokens/s | 24.6 tokens/s |
| LFM2.5 1.2B | 523 tokens | 159 tokens/s | 53.5 tokens/s |
| LFM2.5 1.2B | 2,060 tokens | 153 tokens/s | 40.8 tokens/s |

The worker is started with `new Worker(new URL("./worker.js", import.meta.url))`, which Vite and webpack 5 bundle for you. With Vite, set `worker: { format: "es" }` and leave the package out of dependency pre-bundling (`optimizeDeps.exclude`).

## A worker of your own

To run the model in a worker you start (bundled your way, or shared with your own code), write the worker with the package's handler and give it to the adapter:

```ts
// worker.ts
import { TransformersJsWorkerHandler } from "@tanstack-ai-browser/transformers-js"

const handler = new TransformersJsWorkerHandler()
self.onmessage = (event) => handler.onmessage(event)
```

```ts
const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" })
const adapter = transformersJsText("onnx-community/LFM3-1.7B-ONNX", { worker })
```

The worker holds one model: adapters given the same worker share it, and loading another model replaces the one there. `destroy()` stops the generation, frees the model and leaves the worker running.

Whisper has a handler of its own, `TransformersJsTranscriptionWorkerHandler`, written the same way and given to `transformersJsTranscription(model, { worker })`; give it a worker apart from the chat model's.

## On a server

On Node.js, which has no Web Worker, the text adapter runs the model in the server's own process, with the same `chat()` call:

```ts
const adapter = transformersJsText("HuggingFaceTB/SmolLM2-135M-Instruct", { cacheDir: "./models" })
const stream = chat({ adapter, messages, threadId })
```

Transformers.js runs there on ONNX Runtime's native build: the CPU by default (`device: "wasm"` means the CPU there too), with `"q4"` weights unless `dtype` says otherwise. `cacheDir` and `localModelPath` are Transformers.js's `env` settings of those names, set when the model loads. `availability()` doesn't read the server's file cache, so a model that's downloaded but not loaded is `"downloadable"`. The embedding adapter runs on a server as it does on a page; transcription needs the browser's Web Audio.

**Status:** early (0.x); the API may change.
