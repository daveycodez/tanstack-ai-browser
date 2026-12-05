## 0.3.9 (2026-12-05)

This was a version bump only for mlkit to align it with other projects, there were no code changes.

## 0.3.8 (2026-12-05)

### 🩹 Fixes

- **mlkit:** a failed response keeps the thinking and answer it held back ([aaff05c](https://github.com/daveycodez/tanstack-ai-browser/commit/aaff05c))
- **mlkit:** the answer waits while thinking is held back ([7c8eebe](https://github.com/daveycodez/tanstack-ai-browser/commit/7c8eebe))
- **mlkit:** with thinking on, the answer's first piece waits even before any thought ([da05f31](https://github.com/daveycodez/tanstack-ai-browser/commit/da05f31))
- **mlkit:** a label-only thought holds the answer too, and a failed response keeps its answer ([9467a32](https://github.com/daveycodez/tanstack-ai-browser/commit/9467a32))
- **mlkit:** thinking ends before the answer starts ([c937b00](https://github.com/daveycodez/tanstack-ai-browser/commit/c937b00))

### ❤️ Thank You

- daveycodez

## 0.3.7 (2026-12-05)

This was a version bump only for mlkit to align it with other projects, there were no code changes.

## 0.3.6 (2026-12-04)

This was a version bump only for mlkit to align it with other projects, there were no code changes.

## 0.3.5 (2026-12-04)

### 🚀 Features

- Capacitor 9 ([dc96ce0](https://github.com/daveycodez/tanstack-ai-browser/commit/dc96ce0))
- **wllama:** run on wllama 4.0.0 ([e0cec7c](https://github.com/daveycodez/tanstack-ai-browser/commit/e0cec7c))

### ❤️ Thank You

- daveycodez

## 0.3.4 (2026-11-27)

### 🩹 Fixes

- **lofi-agent:** a model shows Loading… once its download ends, not Downloading… 100% ([7a5f6a5](https://github.com/daveycodez/tanstack-ai-browser/commit/7a5f6a5))

### ❤️ Thank You

- daveycodez

## 0.3.3 (2026-11-22)

### 🚀 Features

- **onnx:** a TanStack AI image adapter for ONNX Runtime Web, with Tessera-small pixel-art sprites ([ac285cd](https://github.com/daveycodez/tanstack-ai-browser/commit/ac285cd))

### ❤️ Thank You

- daveycodez

## 0.3.2 (2026-11-20)

### 🚀 Features

- **chess:** Apple's on-device model as an opponent, in an iOS app ([b08d936](https://github.com/daveycodez/tanstack-ai-browser/commit/b08d936))
- **litert-lm:** a TanStack AI adapter for LiteRT-LM in the browser, with its models in lofi-agent ([5d50b94](https://github.com/daveycodez/tanstack-ai-browser/commit/5d50b94))

### ❤️ Thank You

- daveycodez

## 0.3.1 (2026-11-20)

### 🚀 Features

- **lofi-agent:** Raon-1 nano in the WebGLLM models, on webgllm 0.3.9 ([ecf6f8f](https://github.com/daveycodez/tanstack-ai-browser/commit/ecf6f8f))
- **mlkit:** ML Kit's prefix caching for the tools and the system instruction, on a request with tools ([acc72ad](https://github.com/daveycodez/tanstack-ai-browser/commit/acc72ad))
- **mlkit:** outputSchema held by ML Kit's structured output for a schema given at run time; toolChoice required and a named tool always call ([d81f2f7](https://github.com/daveycodez/tanstack-ai-browser/commit/d81f2f7))
- **mlkit:** Gemini Nano on Android through ML Kit's Prompt API, as a Capacitor plugin; lofi-agent's Android app ([6c067b1](https://github.com/daveycodez/tanstack-ai-browser/commit/6c067b1))

### 🩹 Fixes

- **mlkit:** allOf keeps what a referenced member requires, and properties named like an object's own members ([36f39cc](https://github.com/daveycodez/tanstack-ai-browser/commit/36f39cc))
- **mlkit:** review findings: stopped streams cancel their response, forced calls only for tools without parameters, allOf intersects, lists the held path can't limit fall back ([8bee059](https://github.com/daveycodez/tanstack-ai-browser/commit/8bee059))

### ❤️ Thank You

- daveycodez