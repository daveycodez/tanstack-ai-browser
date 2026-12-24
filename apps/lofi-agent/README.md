# lofi-agent

The demo app for [tanstack-ai-browser](../../README.md).

A chat app that runs small language models entirely in your browser. Models are downloaded from Hugging Face once, stored on your device, and run on the GPU in a Web Worker (through the app's own WebGL 2 engine, or WebGPU), so your prompts and replies are never sent to a server. It is built to work in Safari on iPhone, not just on desktop, and can also talk to Apple's on-device Foundation Model on a Mac and to the browser's own built-in model (Gemini Nano in Chrome). The models can call tools: a built-in web search and any MCP servers you add.

## Why it's different

- **Private.** In-browser models run on your device. The app has no backend and no accounts: the Cloudflare Worker only serves the pages, prerendered or rendered without any of your data. Sessions, settings and MCP server details stay in your browser's IndexedDB.
- **Runs on iPhone.** The default model runs on webgllm, on WebGPU where the browser has it and on WebGL 2 elsewhere, and the runtimes are tuned to stay inside iPhone Safari's memory and GPU limits. The wllama and WebGLLM models hold their whole context window per session, prompt and reply together; on iPhone and iPad, 8,192 tokens.
- **Download once.** Model weights (about 0.8 to 1.1 GB per model) are saved to the browser's Origin Private File System and loaded from disk on later visits.
- **Reuses work between runs.** The model keeps what it has already read, so a follow-up message, the next step after a tool call, or a new session with the same system prompt only reads what's new. The system prompt and tools are also saved to disk, so they aren't read again after a reload.

What does leave your device: calls to MCP servers (Exa's web search, if it's on, and those you add), the city in a weather lookup (Open-Meteo, if the weather tool is on), and the downloads of model files (Hugging Face) and the runtime (jsDelivr). The browser's built-in model is downloaded by the browser itself.

## Models

| Model                     | Notes                                                                                                                                                                                                                                                                             |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| LFM3 1.7B                 | The `onnx-community` ONNX export of LFM3.                                                                                                                                                                                                                                         |
| LFM3-VL 2B                | LFM3 with a vision encoder, in onnx-community's ONNX export: reads images. Thinking on or off.                                                                                                                                                                                    |
| LFM2.5-VL 3B              | Liquid AI's ONNX build of its 3B vision model (4 GB): reads images.                                                                                                                                                                                                               |
| LFM2.5-VL 450M            | Liquid AI's ONNX build of its smallest vision model (0.8 GB): reads images.                                                                                                                                                                                                       |
| LFM2.5 1.2B               | Liquid AI's ONNX build of LFM2.5 Instruct.                                                                                                                                                                                                                                        |
| LFM2.5 1.2B Thinking      | Liquid AI's LFM2.5 Thinking: always reasons before answering.                                                                                                                                                                                                                     |
| LFM2 1.2B Tool            | Liquid AI's LFM2 1.2B tuned for short, precise tool calls without thinking (onnx-community's build). The default where neither WebGL 2 nor WebGPU is available.                                                                                                                   |
| LFM2.5 350M               | Liquid AI's smallest LFM2.5 (about 255 MB on WebGPU, 294 MB on the CPU): the quickest, especially without WebGPU, for short answers and tool calls rather than knowledge or code.                                                                                                 |
| LFM3 1.7B GGUF            | Liquid AI's GGUF build of LFM3 (Q4_K_M, 1.10 GB), run by llama.cpp through `@tanstack-ai-browser/wllama`. Thinking on or off.                                                                                                                                                     |
| LFM3-VL 2B GGUF           | Liquid AI's GGUF build of LFM3-VL (1.10 GB, and a 203 MB vision projector), through wllama: reads images. Thinking on or off.                                                                                                                                                     |
| LFM2.5-VL 3B GGUF         | Liquid AI's GGUF build of LFM2.5-VL 3B (1.67 GB, and a 583 MB projector): reads images.                                                                                                                                                                                           |
| LFM2.5-VL 1.6B GGUF       | Liquid AI's GGUF build of LFM2.5-VL 1.6B (731 MB, and a 583 MB projector): reads images.                                                                                                                                                                                          |
| LFM2.5-VL 450M GGUF       | Liquid AI's GGUF build of LFM2.5-VL 450M (229 MB, and a 103 MB projector): reads images.                                                                                                                                                                                          |
| LFM3-Omni 2B GGUF         | Liquid AI's GGUF build of LFM3-Omni (1.10 GB, and a 507 MB projector): reads images and audio. It doesn't reason.                                                                                                                                                                 |
| LFM3-Audio 2B GGUF        | Liquid AI's GGUF build of LFM3-Audio (1.10 GB, and a 304 MB projector): reads audio, and reasons when it chooses to.                                                                                                                                                              |
| LFM2.5-Audio 1.5B GGUF    | Liquid AI's GGUF build of LFM2.5-Audio (Q4_0, 696 MB, and a 220 MB projector): reads audio, in English. It calls no tools.                                                                                                                                                        |
| LFM2.5 1.2B GGUF          | Liquid AI's GGUF build of LFM2.5 Instruct (Q4_K_M, 731 MB), run by llama.cpp through `@tanstack-ai-browser/wllama`.                                                                                                                                                               |
| LFM2.5 1.2B Thinking GGUF | LFM2.5 Thinking's GGUF build, on the CPU the same way: always reasons before answering.                                                                                                                                                                                           |
| LFM2.5 350M GGUF          | LFM2.5 350M's GGUF build (229 MB): on the CPU, the quickest of all.                                                                                                                                                                                                               |
| Apple Foundation Model    | Apple's on-device model, served on your Mac by [apfel](https://apfel.franzai.com), through `@tanstack-ai-browser/apfel`. Shown on Apple devices only; needs a Mac (see Requirements).                                                                                             |
| Gemini Nano               | The browser's built-in model, through the Prompt API and `@tanstack-ai-browser/prompt-api` (Phi-4-mini in Edge). Chrome downloads it (about 85 s) for every site. 9,216 tokens per session.                                                                                       |
| Gemini Nano (Android app) | Android's on-device model, through ML Kit's Prompt API and `@tanstack-ai-browser/mlkit`: in the Android app only, named as the device's model is (Gemini Nano 4 on a Pixel 10 Pro), with tools and thinking where it has them. Android's AICore downloads it, once for every app. |

The picker's WebGLLM section runs models on `@tanstack-ai-browser/webgllm`, built on the `webgllm` engine, on WebGPU where the browser has it and on WebGL 2 elsewhere: LFM3 (Liquid AI's GGUF and onnx-community's ONNX), Liquid's vision models LFM3-VL 2B and LFM2.5-VL 3B, 1.6B and 450M (Liquid AI's GGUF and ONNX builds, which read images), LFM2.5 (Liquid AI's ONNX and GGUF builds), Qwen3.5 2B (onnx-community's ONNX and unsloth's Q4_0 GGUF), and Raon-1 nano (KRAFTON's Q4_K_M GGUF, 2.08 GB, which webgllm loads by its repository name: it isn't in webgllm's catalog). The default is **LFM3-1.7B-GGUF** there: Liquid AI's QAD Q4_0 build (1.05 GB), which calls tools like the unquantized model. On 20 test prompts that need a tool, its first reply token is a tool call on all 20, against 16 for onnx-community's ONNX ([the bench](../../packages/webgllm/bench/README.md)).

The GGUF models are in the picker's wllama section. They run on the CPU, WebGPU or not: on half the cores (wllama's default) where the page is cross-origin isolated (see `src/start.ts`), in every browser, Safari and Firefox included, since the site's headers use `Cross-Origin-Embedder-Policy: require-corp`.

The picker's LiteRT-LM section runs models on `@tanstack-ai-browser/litert-lm`, on Google's LiteRT-LM web runtime (`@litert-lm/core`), where the browser has WebGPU: Gemma 4 E2B (2.34 GB) and E4B (3.31 GB), with the runtime's own tool calling and thinking, and KRAFTON's Raon-1 nano bundle (1.82 GB, a 4,096-token context), which neither thinks nor calls tools there. Their downloads are kept in the page's Cache Storage.

Models download their repository's latest version (main). Models whose thinking can be switched on and off (LFM3, its GGUF build included, Qwen3.5, Raon-1 nano on WebGLLM, and Gemma 4 on LiteRT-LM) get a Reasoning row at the bottom of the model picker, Off or High, High by default, as in webgllm's demo; the picker's button shows the level after the model's name while reasoning is on. A model that declared more reasoning levels would offer each of them by name.

## Features

- A new session starts with five starter prompts above the composer, at the bottom of the page as in TanStack AI's chatbot example
- Streaming replies with collapsible thinking, Markdown, math (KaTeX) and syntax-highlighted code
- Web search through Exa's MCP server, built in and on by default: works without a key at a free rate limit, or with your Exa API key. Results show as numbered source chips the reply can cite.
- Weather, built in: models can look up the current weather and 5-day forecast for a city from Open-Meteo (free, no key). The tool is [mcp-weather-free](https://github.com/microagents/mcp-weather-free)'s `get_weather_by_city`, as that MCP server defines it, answered here. Shown as a weather card. Settings turns it off. The city asked about is sent to Open-Meteo.
- Location, built in: models can ask for your current location (the browser asks you first), to about a kilometer, for questions about where you are, such as the weather where you are (the location, then the weather for its city). The place is named offline, from GeoNames' list of cities over 15,000 people that ships with the app: naming it sends nothing anywhere. Settings turns it off.
- Calculator, built in: models can work out a sum exactly instead of from memory (small models often get a product like 17 × 23 wrong, or reach for another tool). The tool is [mcp-server-calculator](https://pypi.org/project/mcp-server-calculator/)'s `calculate`, as that MCP server defines it, answered here: arithmetic as Python writes it (`//`, `%`, `**`, `round`), the usual functions (`sqrt`, `log`, `sin`), and a sum as people write one (`17x23`, `2^10`), with whole numbers exact. A result too large to work out quickly (past about 4,900 digits) is an error the model reads, not a wait. Works offline. Settings turns it off.
- MCP servers: add any Streamable HTTP server by URL, with optional HTTP headers for its key (for example `Authorization: Bearer …` or `x-api-key`). The browser connects directly, so the server must allow this site (CORS).
- Tool approval: every MCP tool asks before it runs, except the built-in server's read-only ones (Exa's search). The call's own card is the question, with its arguments and Reject and Approve, as in HeroUI Pro's chat. A session left waiting for an answer still asks after a reload.
- Download confirmation: a message to a model that isn't on the device asks before it downloads, with Download, Cancel, and up to three models already on the device to answer with instead (the one picked becomes the picked model). It is a TanStack AI generic interrupt: middleware pauses the run before the first model call, since no tool could ask before the model is loaded. A session left waiting still asks after a reload.
- Sessions, settings and MCP servers saved in IndexedDB as TanStack DB collections, kept in step across open tabs. Each session has its own URL, `/sessions/<id>`.
- Sidebar with search, pinned sessions and date groups; rename, pin, archive and delete sessions. A session's title shimmers while it writes a reply.
- Send another message while the model replies and it waits in a queue
- Edit a sent message and resend it, even while the model is still replying
- Per reply: copy, regenerate, read aloud, export as Markdown, delete
- Copy a whole session as plain text, including thinking, tool calls and their results
- A model downloads when the first message is sent to it, once you confirm, and the reply shows its progress: "Downloading LFM3-1.7B-GGUF… 412 MB of 1.05 GB"
- A stats line under the composer for the latest reply: tokens in, cached, out and total, prompt reading and generation speed, and time to first token
- Attachments, for models that read them: images, and audio for the browser's built-in model and the wllama audio models (LFM3-Omni, LFM3-Audio and LFM2.5-Audio), which transcribe a recording or answer questions about it. Each shows as a chip that opens the image, or a player for audio. Audio that llama.cpp can't decode (what phones and browsers record) is decoded in the page first.
- Voice input through the browser's speech recognition, where available
- The browser's built-in model (the Prompt API section: Gemini Nano in Chrome, Phi-4-mini in Edge), through the Prompt API, where the browser has it and the device can run it. The browser downloads it once for every site, with its progress shown in the reply; follow-ups and tool steps reuse its session, and web search works through guided generation
- Settings: a system prompt sent with every session (none by default), the time, location, weather and calculator tools on or off, and deleting every session
- Light, dark and system themes
- Add to Home Screen: installs as an app with its own icon, and keeps the downloaded model more reliably than a Safari tab
- GGUF models (the wllama section) run with llama.cpp's WebAssembly build: download once to the Origin Private File System, reuse what they've read across follow-ups and tool calls, and need no WebGPU
- Without WebGPU (Firefox on Android, for one), the WebGLLM models still run on the GPU, on WebGL 2, the default among them. The Transformers.js models run on the CPU through WebAssembly, on their CPU (`q4`) weights, with nothing to set. Where WebGL 2 isn't available either, the picker starts on LFM2 1.2B Tool. Much slower than the GPU, especially while generating.
- Pages render on the server (the home page is prerendered), with skeletons for what comes from IndexedDB until it opens
- TanStack Devtools in development, with the AI and Router panels (no button: open them with Ctrl + ~)

## Requirements

- A browser with WebGL 2 or WebGPU for GPU speed: the WebGLLM models (the default among them) need WebGL 2 and run on WebGPU where there's one, the Transformers.js models need WebGPU. Where the browser has JavaScript Promise Integration (Safari 27 and recent Chrome), a smaller, faster ONNX Runtime build is used. Without WebGPU, the CPU models above still run, slowly.
- Around 1 GB of free storage per model.
- For the built-in model: desktop Chrome or Edge with the Prompt API, on a device that can run it (Chrome asks for 22 GB free, and a GPU with more than 4 GB or 16 GB of RAM). Other browsers, Chromium for Testing included, don't show it.
- WebGPU needs a secure context: `localhost` during development, HTTPS otherwise.
- For the Apple Foundation Model: a Mac with Apple silicon on macOS 26 or later, with Apple Intelligence turned on, and apfel running:

  ```sh
  brew install apfel
  apfel --serve --cors
  ```

  On a site other than `localhost`, add `--allowed-origins <site origin>`. The app shows these steps when it can't reach the model. It isn't available on iPhone or iPad.

## Getting started

You need Node.js and pnpm (the repo pins `pnpm@12.30.1` in `packageManager`).

```sh
pnpm install
pnpm nx dev lofi-agent
```

The app runs at http://localhost:3000. The dev server also listens on your local network and accepts ngrok tunnel hosts, which give it the HTTPS that WebGPU needs when you open it on a phone.

Other tasks:

```sh
pnpm nx build lofi-agent       # production build, pages prerendered
pnpm nx preview lofi-agent     # serve the build
pnpm nx typecheck lofi-agent
pnpm nx lint lofi-agent
pnpm nx deploy lofi-agent      # build, then cf deploy to Cloudflare Workers
```

Deploying needs a Cloudflare account (`pnpm --dir apps/lofi-agent exec cf auth login`). No environment variables or API keys are required.

### Desktop (Electron), iOS and Android (Capacitor)

The apps wrap the prerendered site that `cf build` writes to `.cloudflare/output/v1/workers/default/assets`.

```sh
pnpm nx electron:dev lofi-agent      # an Electron window on the dev server (pnpm nx dev lofi-agent), with hot reload
pnpm nx electron:package lofi-agent  # unsigned macOS app in dist/electron-app/mac-arm64
pnpm nx ios:sync lofi-agent          # build the site, copy it into the Xcode project
pnpm nx ios:dev lofi-agent           # sync, then build and run on a simulator you pick
pnpm nx ios:open lofi-agent          # open ios/App in Xcode
pnpm nx android:sync lofi-agent      # build the site, copy it into the Android project
pnpm nx android:dev lofi-agent       # sync, then build and run on a device you pick
pnpm nx android:open lofi-agent      # open android/ in Android Studio
```

**Dev builds with hot reload.** `electron:dev` opens the window on the dev server at `http://localhost:3000` (`LOFI_DEV_SERVER`) instead of the built site; Apple's model and the location tool work there as in the packaged app. On an iPhone or iPad, the app loads the dev server through an HTTPS tunnel: start one with `cloudflared tunnel --url http://localhost:3000`, sync with its address, then build and install once from Xcode (or `xcodebuild` and `devicectl`). Edits then show up on the device without reinstalling. A new tunnel address needs a new sync and install; a plain `ios:sync` goes back to the bundled site.

```sh
CAP_SERVER_URL=https://<tunnel>.trycloudflare.com pnpm exec cap sync ios
```

The Electron window loads the site from `app://lofi-agent/`, a scheme the main process (`electron/main.ts`) serves from the same folder with the cross-origin isolation headers, so it has WebGPU, OPFS and SharedArrayBuffer as on the web. The iOS app needs Xcode; its web view loads the site from `capacitor://localhost`, which isn't cross-origin isolated, so models on the CPU run on one thread there.

The Android app needs the Android SDK and a JDK 21 (Android Studio's, say: `JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"`); its web view loads the site from `https://localhost`. The app needs Android 14 or later: the site's build and styles target Chromium 111 and later, and Android 14 is the first whose built-in web view is that new (113; Android 13's is 101), so the Play Store offers the app only where it runs. It adds Gemini Nano through ML Kit to the picker, on a phone whose AICore has the model (not an emulator). For the location tool it asks for the approximate location only, once. Without Android Studio, build and install it from `android/`:

```sh
pnpm nx android:sync lofi-agent
cd apps/lofi-agent/android && ./gradlew assembleDebug
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

## Project structure

```
apps/lofi-agent/           the app (Nx project "lofi-agent")
  src/routes/              pages: the chat layout (_chat.tsx) around
                           / and /sessions/$sessionId
  src/chat/                TanStack AI setup: chat options, the connection
                           running chat() in the page, models, the download
                           confirmation, persistence, reply stats
  src/components/ai/       HeroUI building blocks: conversation, messages,
                           prompt input, model picker, tools, sources
  src/components/chat/     the chat kit's widgets (layout, message, input,
                           parts, tools, approvals, the download
                           confirmation), thread, sidebar,
                           Apple setup
  src/components/mcp/      MCP servers dialog
  src/components/settings/ settings dialog
  src/lib/                 TanStack DB collections, settings, sessions, MCP
                           (with the built-in Exa server), sources,
                           dictation, Markdown helpers
  electron/main.ts         Electron main process: a window serving the built site
  electron-builder.yml     macOS app packaging
  capacitor.config.ts      Capacitor config (iOS and Android)
  ios/                     the Xcode project Capacitor generated
  android/                 the Android project Capacitor generated
  cloudflare.config.ts     Cloudflare Worker config
```

## Tech stack

- [TanStack Start](https://tanstack.com/start) and TanStack Router with React 19, on Vite
- [TanStack AI](https://tanstack.com/ai): `chat()` in the browser with the adapters from this repo, the headless chat kit (`@tanstack/ai-react/ui`) with `useChat`, the MCP client, and a generic interrupt (its schemas are Zod's)
- [TanStack DB](https://tanstack.com/db): IndexedDB collections for everything the app saves, chat persistence included
- [`@tanstack-ai-browser/transformers-js`](../../packages/transformers-js): Transformers.js 4.3.2 and onnxruntime-web on WebGPU, loaded from jsDelivr at runtime
- [`@tanstack-ai-browser/wllama`](../../packages/wllama): the official wllama 4.1.0 (llama.cpp in WebAssembly), for the GGUF models, on WebGPU or the CPU
- [`@tanstack-ai-browser/litert-lm`](../../packages/litert-lm): Gemma 4 on Google's LiteRT-LM web runtime (`@litert-lm/core` 0.21.0), on WebGPU
- [`@tanstack-ai-browser/apfel`](../../packages/apfel): Apple's on-device model through apfel
- [`@tanstack-ai-browser/prompt-api`](../../packages/prompt-api): the browser's built-in model through the Prompt API
- [`@tanstack-ai-browser/mlkit`](../../packages/mlkit): Gemini Nano in the Android app, through ML Kit's Prompt API
- [HeroUI](https://heroui.com) v3, Tailwind CSS v4 and Gravity UI icons
- TanStack Markdown, tanstack-markdown-math (KaTeX) and TanStack Highlight
- use-stick-to-bottom for following the reply, and TanStack Devtools in development
- Cloudflare Workers for hosting
- Nx and pnpm workspace

## Credits

- The chat follows TanStack AI's [ts-react-ui-chatbot example](https://github.com/TanStack/ai/tree/main/examples/ts-react-ui-chatbot), styled after HeroUI Pro's chat with HeroUI's open-source components.
- Provider icons are from [LobeHub Icons](https://github.com/lobehub/lobe-icons) (MIT).
- City names are from [GeoNames](https://www.geonames.org) (CC BY 4.0): `public/data/cities.json`, built by `scripts/build-cities.mjs` (`pnpm --filter @tanstack-ai-browser/lofi-agent build-cities`).
- LFM3 and LFM2.5 are models by [Liquid AI](https://huggingface.co/LiquidAI).
- Apple's model is reached through [apfel](https://apfel.franzai.com).
