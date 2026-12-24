# @tanstack-ai-browser/litert-lm

A [TanStack AI](https://tanstack.com/ai) adapter for [LiteRT-LM](https://developers.google.com/edge/litert-lm/js), Google's on-device LLM runtime, in the browser on WebGPU: Gemma 4 and other `.litertlm` models. It runs the official [`@litert-lm/core`](https://www.npmjs.com/package/@litert-lm/core) package (0.21.0), unmodified and through its public API.

It is a thin layer. The model, the engine's settings and the sampling are LiteRT-LM's own, passed as given, and tool calling is LiteRT-LM's own: the model's calls come back from the runtime as calls, with their arguments as values, not as text to read them from. `chat()` runs the tools (approvals included) and the adapter sends their results back as LiteRT-LM's tool responses.

The adapter adds two things: it stores a downloaded model in any browser with Cache Storage (LiteRT-LM's own model cache is on by default only in Chromium), and it keeps one engine for the page.

## Requirements

- A browser with WebGPU. LiteRT-LM's web API runs on WebGPU only.
- For Raon-1 nano's bundle, the page in front. In a hidden tab it wrote about a token a second (28 to 44 in front), and stopped altogether in a tab hidden for minutes; it goes on at full speed when the tab is shown. Gemma 4 kept its speed in a hidden tab.

## Install

```sh
npm install @tanstack-ai-browser/litert-lm @tanstack/ai
```

## Use

```ts
import { chat } from "@tanstack/ai"
import { litertLmText } from "@tanstack-ai-browser/litert-lm"

const adapter = litertLmText("litert-community/gemma-4-E2B-it-litert-lm")
if ((await adapter.availability()) !== "unavailable") {
  // Downloads the model if it isn't stored yet, and loads it.
  await adapter.create({
    onDownloadProgress: (progress) => console.log(progress)
  })
  const stream = chat({ adapter, threadId, messages, tools })
}
```

`availability()` is `"unavailable"` without WebGPU, `"available"` once the model's file is stored (or its engine loaded), `"downloading"` while this adapter downloads it, and `"downloadable"` otherwise. `create()` downloads the model where it isn't stored, with the download's progress from 0 to 1, loads its engine, and resolves to the adapter. `chat()` doesn't need it: the first response loads the model too. A load is shared by every call that asks for the same model meanwhile: stopping one call (its `signal`) ends that call's wait, and the load itself stops only once nobody waits for it.

`destroy()` deletes the model's engine and leaves its file stored; `remove()` deletes the file too. `contextSize()` is the engine's context length once the model is loaded.

## Models

A model goes by what LiteRT-LM loads it from:

- a Hugging Face repository, `owner/name`, short for LiteRT-LM's `hf://owner/name`: the runtime picks the repository's web model file;
- a `hf://` URI, to name a revision or a file: `hf://owner/name@main/file.litertlm`;
- the URL of a `.litertlm` file.

The catalog (`LITERT_LM_CHAT_MODELS`, `LITERT_LM_MODEL_META`, `LITERT_LM_MODEL_REASONING`) lists the models this adapter is known to run, with what the runtime doesn't say about them:

| Model                                       | Download | Tools | Thinking  | Context |
| ------------------------------------------- | -------- | ----- | --------- | ------- |
| `litert-community/gemma-4-E2B-it-litert-lm` | 2.34 GB  | yes   | on or off | 8,192   |
| `litert-community/gemma-4-E4B-it-litert-lm` | 3.31 GB  | yes   | on or off | 8,192   |
| `KRAFTON/Raon-1-nano-litert-lm`             | 1.82 GB  | no    | none      | 4,096   |

All three were run through this adapter (Chrome on a Mac). Raon-1 nano's bundle has no tools here because the web runtime hands its calls back as text (`<tool_call>…`), not as calls.

Any other model LiteRT-LM's web runtime takes loads too. For one the catalog doesn't list, `chat({ reasoning })` still sets the chat template's `enable_thinking`, which a template without it ignores. A gated model needs the `accessToken` of the user loading it (never your own, in a web page).

## Options

`litertLmText(model, config)`:

- `engineSettings`: LiteRT-LM's own [`EngineConfig`](https://developers.google.com/edge/litert-lm/js), without the model and how it's loaded (its cache, progress and `signal`, which are the adapter's: see `create`), as given: the context length (`maxNumTokens`), the backend, and so on. `benchmarkEnabled` is on unless you set it: a response's token counts come from it. The `backend` doesn't change which of a repository's files loads: that's LiteRT-LM's pick, a `-gpu.litertlm` file where there is one. A `-gpu.litertlm` file only runs on `Backend.GPU_ARTISAN`, its default: from a repository (not a plain URL), it fails with the code `unsupported-backend` for any other. For another file, name it: `hf://owner/name/file.litertlm`.
- `wasmPath`: the folder LiteRT-LM's WASM files load from (its `loadLiteRtLm`), to serve them yourself: the `wasm` folder of `@litert-lm/core`. By default the runtime loads them from its CDN (jsDelivr).
- `accessToken`: a Hugging Face access token for a gated or private model. It is sent when the model's name is resolved and with the download, and never stored.
- `onDownloadProgress`: hears the model's download, 0 to 1.
- `runtime`: a build of the runtime of your own, in place of the package.

`modelOptions` are LiteRT-LM's own, under their own names:

| `modelOptions`              | LiteRT-LM                                                                             |
| --------------------------- | ------------------------------------------------------------------------------------- |
| `samplerParams`             | `SessionConfig.samplerParams` (`type`, `temperature`, `k`, `p`, `seed`)               |
| `maxOutputTokens`           | `SessionConfig.maxOutputTokens`: thinking and the answer share it                     |
| `enableConstrainedDecoding` | `ConversationConfig.enableConstrainedDecoding`: tool calls held to the tools' schemas |
| `enableThinking`            | the chat template's `enable_thinking`, over `chat()`'s `reasoning`                    |

Left out, each is the model's own default.

## What a step is

LiteRT-LM keeps a conversation; `chat()` sends all of one at every step. So each step here is one LiteRT-LM conversation: the system prompt, the history and the tools are its preface, and the last message (a user's, or the step's tool results) is the turn sent to it. The conversation is closed when the response ends, and the next step reads the history again. On a Mac, Gemma 4 E2B read a step's 119 tokens and wrote its 19-token answer in 0.3 s, so nothing is kept between steps.

Events come out as `chat()` expects: thinking (the chunks' `channels`) as reasoning events, the answer as text events, the runtime's tool calls as tool call events, and `RUN_FINISHED` with the finish reason (`tool_calls`, `length` for a reply that used its whole `maxOutputTokens`, else `stop`) and the engine's token counts. Stopping a request cancels the generation.

`toolChoice: "none"` offers no tools, and a named tool offers only that one. LiteRT-LM has no way to make a model call a tool, so `"required"` is left to the model.

Messages are text. An image or audio part ends the run with the code `unsupported-input`: LiteRT-LM's web runtime reads them for Gemma 4, and this adapter doesn't pass them yet.

## Structured output

`chat({ outputSchema })` puts the schema into the system instruction, after yours, turns thinking off, and reads the answer as JSON. LiteRT-LM's web runtime holds tool calls to a schema, not answers, so nothing holds the model to yours: `chat()` checks the answer against it. An answer cut off at `maxOutputTokens` fails with the code `length`.

## Stored models

The adapter downloads a model once into the page's Cache Storage (the cache named `MODEL_CACHE`), reporting its progress, and loads the engine from there afterwards, offline too. The runtime gets the stored file's bytes, so its own model cache keeps no second copy. A model is stored whole or not at all, under the URL it came from; for a Hugging Face model that URL names the commit the repository was at. An interrupted download starts over.

`remove()` deletes the file and leaves a small record in the cache: the model's name, and its file's URL, with its size and hash when known. For a model given as a URL, that is the whole URL, a signed one's query included; deleting the `MODEL_CACHE` cache clears it, with every stored model.

Where a page has no Cache Storage, the runtime gets the model's URL and streams it itself.

## One engine

An engine holds a model on the GPU. The page keeps one: loading another model closes the engine before it. Adapters for the same model, with the same settings, share its engine.

## Measured

Chrome on a Mac, WebGPU, through this adapter:

- **Gemma 4 E2B**: the first load, with its 2.34 GB download, took 73 s; a load from the stored file answered in 1.4 s. A short reply took 0.3 s, a tool call with its result and the answer 0.8 s, and thinking wrote about 55 tokens a second.
- **Gemma 4 E4B**: the first load, with its 3.31 GB download, took 76 s. A tool call with its result and the answer took 1.3 s, and thinking wrote about 35 tokens a second.
- **Raon-1 nano**: the first load, with its 1.82 GB download, took 65 s. It wrote a 62-token answer in 2 s.

These are single runs, not a benchmark.
