## 0.3.42 (2027-01-01)

### 🩹 Fixes

- **lofi-agent:** save each MCP server's tool prefix, and tie approvals to the server ([27fd2aa9](https://github.com/daveycodez/tanstack-ai-browser/commit/27fd2aa9))

### ❤️ Thank You

- daveycodez

## 0.3.41 (2026-12-28)

### 🩹 Fixes

- **transformers-js:** Transformers.js 4.4.0, and the faster Qwen3.5 builds ([728c76d8](https://github.com/daveycodez/tanstack-ai-browser/commit/728c76d8))

### ❤️ Thank You

- daveycodez

## 0.3.40 (2026-12-24)

### 🩹 Fixes

- **webgllm:** webgllm 0.4.4, faster short prompts, tool calls and WebGPU writing, and less tokenizer memory ([3dc0d521](https://github.com/daveycodez/tanstack-ai-browser/commit/3dc0d521))
- **onnx:** Tokenizers.js 0.3.0, the text tokenizer takes less memory ([dd7558a4](https://github.com/daveycodez/tanstack-ai-browser/commit/dd7558a4))

### ❤️ Thank You

- daveycodez

## 0.3.39 (2026-12-17)

### 🩹 Fixes

- **mlkit:** an unfinished call is made only where every reading is the start of arguments ([59cbff59](https://github.com/daveycodez/tanstack-ai-browser/commit/59cbff59))
- **mlkit:** prose after a string that may end at the other kind of mark is no call ([e52ade30](https://github.com/daveycodez/tanstack-ai-browser/commit/e52ade30))
- **mlkit:** an unfinished call followed by text that isn't arguments is no call ([b84c4f34](https://github.com/daveycodez/tanstack-ai-browser/commit/b84c4f34))

### ❤️ Thank You

- daveycodez

## 0.3.38 (2026-12-17)

### 🩹 Fixes

- **mlkit:** a written call the response ends inside of, to a tool that takes no parameters, is made ([8ae383f7](https://github.com/daveycodez/tanstack-ai-browser/commit/8ae383f7))

### ❤️ Thank You

- daveycodez

## 0.3.37 (2026-12-17)

This was a version bump only for mlkit to align it with other projects, there were no code changes.

## 0.3.36 (2026-12-17)

This was a version bump only for mlkit to align it with other projects, there were no code changes.

## 0.3.35 (2026-12-15)

This was a version bump only for mlkit to align it with other projects, there were no code changes.

## 0.3.34 (2026-12-13)

This was a version bump only for mlkit to align it with other projects, there were no code changes.

## 0.3.33 (2026-12-12)

### 🩹 Fixes

- **mlkit:** a quote another string follows, its comma left out, could end a string ([c236fcf](https://github.com/daveycodez/tanstack-ai-browser/commit/c236fcf))
- **mlkit:** a quote that could end a string must end it, and a no-parameter call never takes in the next ([7838071](https://github.com/daveycodez/tanstack-ai-browser/commit/7838071))
- **mlkit:** arguments a string could swallow, or a no-parameter call from a broken block, make no call ([f4c0b05](https://github.com/daveycodez/tanstack-ai-browser/commit/f4c0b05))
- **mlkit:** a written call to a tool that takes no parameters is made by its name alone ([1170594](https://github.com/daveycodez/tanstack-ai-browser/commit/1170594))
- **mlkit:** a written call is never completed with empty values, dropped values or a key's second value ([6a42248](https://github.com/daveycodez/tanstack-ai-browser/commit/6a42248))
- **mlkit:** every mix of a written call's marks with plain quotes that reads one way is repaired ([d9d5ef6](https://github.com/daveycodez/tanstack-ai-browser/commit/d9d5ef6))
- **mlkit:** a written call whose string closes with the other delimiter is made, where it reads only one way ([cdf4d3c](https://github.com/daveycodez/tanstack-ai-browser/commit/cdf4d3c))

### ❤️ Thank You

- daveycodez

## 0.3.32 (2026-12-12)

### 🩹 Fixes

- **mlkit:** a written call is made only where ML Kit's conversation can hold it, and whitespace before calls isn't shown ([80aeb91](https://github.com/daveycodez/tanstack-ai-browser/commit/80aeb91))
- **mlkit:** written calls only from a reply that is nothing but calls, each passing its tool's schema ([4a36be3](https://github.com/daveycodez/tanstack-ai-browser/commit/4a36be3))
- **mlkit:** written calls only from a response that stopped, all its blocks calls, no code markup before them ([cc39fd3](https://github.com/daveycodez/tanstack-ai-browser/commit/cc39fd3))
- **mlkit:** a written call is made only where it stands alone, read as one block, and never one the request holds ([ed37225](https://github.com/daveycodez/tanstack-ai-browser/commit/ed37225))
- **mlkit:** a call Gemini Nano writes as text, which ML Kit made no call of, is made ([2a8ad65](https://github.com/daveycodez/tanstack-ai-browser/commit/2a8ad65))

### ❤️ Thank You

- daveycodez

## 0.3.31 (2026-12-12)

This was a version bump only for mlkit to align it with other projects, there were no code changes.

## 0.3.30 (2026-12-12)

### 🩹 Fixes

- **webgllm:** webgllm 0.4.3, a stray thought tag in LFM3's answer isn't shown ([d58c420](https://github.com/daveycodez/tanstack-ai-browser/commit/d58c420))

### ❤️ Thank You

- daveycodez

## 0.3.29 (2026-12-12)

### 🩹 Fixes

- **webgllm:** webgllm 0.4.2, LFM3's budget cut leaves room for a tool call ([b74690b](https://github.com/daveycodez/tanstack-ai-browser/commit/b74690b))

### ❤️ Thank You

- daveycodez

## 0.3.28 (2026-12-11)

### 🩹 Fixes

- **webgllm:** webgllm 0.4.1, with reasoning_budget_message in modelOptions ([a41d5ad](https://github.com/daveycodez/tanstack-ai-browser/commit/a41d5ad))

### ❤️ Thank You

- daveycodez

## 0.3.27 (2026-12-11)

### 🩹 Fixes

- **webgllm:** webgllm 0.4.0, a thinking budget as reasoning_budget_tokens ([797ea86](https://github.com/daveycodez/tanstack-ai-browser/commit/797ea86))

### ❤️ Thank You

- daveycodez

## 0.3.26 (2026-12-10)

This was a version bump only for mlkit to align it with other projects, there were no code changes.

## 0.3.25 (2026-12-10)

### 🩹 Fixes

- **webgllm:** webgllm 0.3.19, which holds numbers to their schema's bounds and puts the output so far in its errors ([09b8109](https://github.com/daveycodez/tanstack-ai-browser/commit/09b8109))

### ❤️ Thank You

- daveycodez

## 0.3.24 (2026-12-09)

This was a version bump only for mlkit to align it with other projects, there were no code changes.

## 0.3.23 (2026-12-09)

This was a version bump only for mlkit to align it with other projects, there were no code changes.

## 0.3.22 (2026-12-09)

This was a version bump only for mlkit to align it with other projects, there were no code changes.

## 0.3.21 (2026-12-09)

This was a version bump only for mlkit to align it with other projects, there were no code changes.

## 0.3.20 (2026-12-09)

This was a version bump only for mlkit to align it with other projects, there were no code changes.

## 0.3.19 (2026-12-09)

This was a version bump only for mlkit to align it with other projects, there were no code changes.

## 0.3.18 (2026-12-08)

This was a version bump only for mlkit to align it with other projects, there were no code changes.

## 0.3.17 (2026-12-08)

This was a version bump only for mlkit to align it with other projects, there were no code changes.

## 0.3.16 (2026-12-08)

This was a version bump only for mlkit to align it with other projects, there were no code changes.

## 0.3.15 (2026-12-08)

This was a version bump only for mlkit to align it with other projects, there were no code changes.

## 0.3.14 (2026-12-07)

This was a version bump only for mlkit to align it with other projects, there were no code changes.

## 0.3.13 (2026-12-07)

This was a version bump only for mlkit to align it with other projects, there were no code changes.

## 0.3.12 (2026-12-07)

This was a version bump only for mlkit to align it with other projects, there were no code changes.

## 0.3.11 (2026-12-06)

This was a version bump only for mlkit to align it with other projects, there were no code changes.

## 0.3.10 (2026-12-06)

### 🚀 Features

- **evals:** notes=1 logs each run's thinking, a NOTES line after its CASE line ([a6dd548](https://github.com/daveycodez/tanstack-ai-browser/commit/a6dd548))
- **lofi-agent:** a built-in calculator tool ([9b094f7](https://github.com/daveycodez/tanstack-ai-browser/commit/9b094f7))
- **prompt-api:** enforce toolChoice required and named tools; eval checks call arguments ([27178a1](https://github.com/daveycodez/tanstack-ai-browser/commit/27178a1))

### 🩹 Fixes

- **evals:** a step whose stream throws is an error step that keeps its notes and the turns before it ([541ea80](https://github.com/daveycodez/tanstack-ai-browser/commit/541ea80))
- **evals:** notes=1 keeps a failed or timed-out step's notes and logs the opening's, in the CASE line's order ([40544f5](https://github.com/daveycodez/tanstack-ai-browser/commit/40544f5))
- **evals:** the weather's felt temperature is 50°F, so an answer read from it fails ([bf0aac2](https://github.com/daveycodez/tanstack-ai-browser/commit/bf0aac2))
- **evals:** the weather reads 59°F, which is 15°C exactly, and a call for another place gets a tool error ([713cf76](https://github.com/daveycodez/tanstack-ai-browser/commit/713cf76))
- **evals:** the weather tool answers in the units asked for, and a weather call must be for the user's place ([35cf7b7](https://github.com/daveycodez/tanstack-ai-browser/commit/35cf7b7))
- **evals:** the weather cases are graded on their tools, and its accuracy on an exact answer ([1ba5cc0](https://github.com/daveycodez/tanstack-ai-browser/commit/1ba5cc0))
- **evals:** every label on a line is read, in order ([d6c7b7b](https://github.com/daveycodez/tanstack-ai-browser/commit/d6c7b7b))
- **evals:** a line's own label is its time first, and a high or low is a forecast's whichever day it's for ([56dcf5e](https://github.com/daveycodez/tanstack-ai-browser/commit/56dcf5e))
- **evals:** a heading for today starts a section for now, whatever comes before it ([3079c25](https://github.com/daveycodez/tanstack-ai-browser/commit/3079c25))
- **evals:** a heading's time covers the lines under it; the fixture's weekday and a high that isn't a temperature's are now ([cdaf1b0](https://github.com/daveycodez/tanstack-ai-browser/commit/cdaf1b0))
- **evals:** the weather answer is scored on the temperature it gives for now ([5e1ca0d](https://github.com/daveycodez/tanstack-ai-browser/commit/5e1ca0d))
- **evals:** another measurement's number isn't the temperature; .391 and impossible hours are read as they are ([66ecb04](https://github.com/daveycodez/tanstack-ai-browser/commit/66ecb04))
- **evals:** an answer's number, time and temperature are read whole, without their formatting ([f3372c3](https://github.com/daveycodez/tanstack-ai-browser/commit/f3372c3))
- **evals:** an answer's number or time is matched whole; degrees and radians of a large angle stay finite ([18b14fa](https://github.com/daveycodez/tanstack-ai-browser/commit/18b14fa))
- **lofi-agent:** a calculator step with no finite answer fails there; floor, logs and the eval's sum check ([0ee4966](https://github.com/daveycodez/tanstack-ai-browser/commit/0ee4966))
- **lofi-agent:** the calculator's work is bounded, and its answers are Python's ([1cd6436](https://github.com/daveycodez/tanstack-ai-browser/commit/1cd6436))
- **evals:** the time tools answer from one now, and a tool that fails as it runs is marked as an error ([4c47b66](https://github.com/daveycodez/tanstack-ai-browser/commit/4c47b66))
- **evals:** refused calls carry the error field and aren't a prerequisite's result; convert_time answers for its arguments; the validator counts characters and own argument names ([aff8b67](https://github.com/daveycodez/tanstack-ai-browser/commit/aff8b67))
- **prompt-api:** a named tool the step doesn't offer is an error; the eval refuses calls the app couldn't run ([3996510](https://github.com/daveycodez/tanstack-ai-browser/commit/3996510))
- **prompt-api:** fourth review fixes: the eval's first-step and optional calls, the cap before the argument ask, its prompt tokens, anchor pointers as URI fragments ([ae7f8c3](https://github.com/daveycodez/tanstack-ai-browser/commit/ae7f8c3))

### ❤️ Thank You

- daveycodez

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