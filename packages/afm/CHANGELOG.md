## 0.3.42 (2027-01-01)

This was a version bump only for afm to align it with other projects, there were no code changes.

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

- **afm:** a listener forwards nothing once destroy() begins ([eb265cf6](https://github.com/daveycodez/tanstack-ai-browser/commit/eb265cf6))
- **afm:** a registration or capability answer that times out drops only itself ([41e51e2d](https://github.com/daveycodez/tanstack-ai-browser/commit/41e51e2d))
- **afm:** a listener registered after its wait gave up forwards nothing and is removed ([a8ce9e91](https://github.com/daveycodez/tanstack-ai-browser/commit/a8ce9e91))
- **afm:** bound the native side's startup answers and listener, and end a session made after its wait gave up ([fd10d378](https://github.com/daveycodez/tanstack-ai-browser/commit/fd10d378))
- **afm:** bound every native wait of a step, keep tool arguments out of stall messages, and answer without failed notes ([3a65986b](https://github.com/daveycodez/tanstack-ai-browser/commit/3a65986b))

### ❤️ Thank You

- daveycodez

## 0.3.38 (2026-12-17)

This was a version bump only for afm to align it with other projects, there were no code changes.

## 0.3.37 (2026-12-17)

### 🩹 Fixes

- **afm:** a response that fails with an error the framework doesn't name is asked once more ([ae23adb](https://github.com/daveycodez/tanstack-ai-browser/commit/ae23adb))

### ❤️ Thank You

- daveycodez

## 0.3.36 (2026-12-17)

### 🩹 Fixes

- **afm:** a response that sends nothing for a minute is stopped and asked once more ([7491fc8](https://github.com/daveycodez/tanstack-ai-browser/commit/7491fc8))

### ❤️ Thank You

- daveycodez

## 0.3.35 (2026-12-15)

### 🩹 Fixes

- **afm:** several repeated calls are made only when none of them takes arguments ([2186f88](https://github.com/daveycodez/tanstack-ai-browser/commit/2186f88))
- **afm:** repeated calls are made once whatever their keys' order, and all of them or none ([5d32473](https://github.com/daveycodez/tanstack-ai-browser/commit/5d32473))
- **afm:** a response that makes the same tool calls over and over is ended early, and makes each different call once ([9b43bd6](https://github.com/daveycodez/tanstack-ai-browser/commit/9b43bd6))
- **afm:** a response that runs on with nothing to show for it is ended early, and asked again once ([4d8889c](https://github.com/daveycodez/tanstack-ai-browser/commit/4d8889c))

### ❤️ Thank You

- daveycodez

## 0.3.34 (2026-12-13)

### 🩹 Fixes

- **afm:** a code-style word in prose isn't taken for an earlier call without arguments after it ([317a7ee](https://github.com/daveycodez/tanstack-ai-browser/commit/317a7ee))
- **afm:** a name only code has counts as an earlier call, offered or not; a mana symbol after a word doesn't ([ae0fb98](https://github.com/daveycodez/tanstack-ai-browser/commit/ae0fb98))
- **afm:** arguments aren't dropped after another offered tool's name in the reply ([82f45ec](https://github.com/daveycodez/tanstack-ai-browser/commit/82f45ec))
- **afm:** arguments aren't dropped after any earlier call the reply wrote, however it was written ([5183f2a](https://github.com/daveycodez/tanstack-ai-browser/commit/5183f2a))
- **afm:** a call written on its own line to a tool that takes no arguments runs with none ([5432074](https://github.com/daveycodez/tanstack-ai-browser/commit/5432074))

### ❤️ Thank You

- daveycodez

## 0.3.33 (2026-12-12)

This was a version bump only for afm to align it with other projects, there were no code changes.

## 0.3.32 (2026-12-12)

This was a version bump only for afm to align it with other projects, there were no code changes.

## 0.3.31 (2026-12-12)

### 🩹 Fixes

- **afm:** a written call's keys are its own, __proto__ included ([14e2008](https://github.com/daveycodez/tanstack-ai-browser/commit/14e2008))
- **afm:** a written call to a tool that takes no arguments is {} or its given key with a string, or no call ([80cf6c5](https://github.com/daveycodez/tanstack-ai-browser/commit/80cf6c5))
- **afm:** a written call to a tool that takes no arguments loses only its given key before it's checked ([96bfe75](https://github.com/daveycodez/tanstack-ai-browser/commit/96bfe75))
- **afm:** a turn's tool calls are reported in the order the model wrote them ([8533897](https://github.com/daveycodez/tanstack-ai-browser/commit/8533897))
- **afm:** a fence whose body is calls in the model's own format, one to a line, makes them all in the order written ([40999f1](https://github.com/daveycodez/tanstack-ai-browser/commit/40999f1))

### ❤️ Thank You

- daveycodez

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

### 🩹 Fixes

- **afm:** from iOS/macOS 27, a conversation that ends in tool results is asked "(the tool's results are above)" ([a8e8758](https://github.com/daveycodez/tanstack-ai-browser/commit/a8e8758))
- **afm:** a step that must call a tool, after tool results, is prompted with nothing rather than asked for a reply ([ee7472e](https://github.com/daveycodez/tanstack-ai-browser/commit/ee7472e))

### ❤️ Thank You

- daveycodez

## 0.3.25 (2026-12-10)

### 🩹 Fixes

- **webgllm:** webgllm 0.3.19, which holds numbers to their schema's bounds and puts the output so far in its errors ([09b8109](https://github.com/daveycodez/tanstack-ai-browser/commit/09b8109))

### ❤️ Thank You

- daveycodez

## 0.3.24 (2026-12-09)

This was a version bump only for afm to align it with other projects, there were no code changes.

## 0.3.23 (2026-12-09)

### 🩹 Fixes

- **afm:** a renewed session is asked the prompt of the conversation it holds ([0fa37f1](https://github.com/daveycodez/tanstack-ai-browser/commit/0fa37f1))
- **afm:** before iOS/macOS 27, a step that must call a tool holds earlier calls and results as text ([24d0ee1](https://github.com/daveycodez/tanstack-ai-browser/commit/24d0ee1))

### ❤️ Thank You

- daveycodez

## 0.3.22 (2026-12-09)

### 🩹 Fixes

- **afm:** a tool that takes no arguments gets an optional name key, not "" ([1251f7c](https://github.com/daveycodez/tanstack-ai-browser/commit/1251f7c))

### ❤️ Thank You

- daveycodez

## 0.3.21 (2026-12-09)

### 🩹 Fixes

- **afm:** the "" key only for the known no-argument shapes; the schema test skips where the addon makes no sessions ([5cf88b7](https://github.com/daveycodez/tanstack-ai-browser/commit/5cf88b7))
- **afm:** a root $ref keeps its reference, its definition gets the "" key; a $ref with inputs beside it takes arguments ([4115dc6](https://github.com/daveycodez/tanstack-ai-browser/commit/4115dc6))
- **afm:** the "" key only for tools that take no arguments, written calls too; no session for a request stopped meanwhile ([9afddd4](https://github.com/daveycodez/tanstack-ai-browser/commit/9afddd4))
- **afm:** before iOS/macOS 27, a tool that takes no arguments gets an optional "" key ([980f09c](https://github.com/daveycodez/tanstack-ai-browser/commit/980f09c))

### ❤️ Thank You

- daveycodez

## 0.3.20 (2026-12-09)

### 🩹 Fixes

- **afm:** a result as text answers the call with its id before it ([b81e045](https://github.com/daveycodez/tanstack-ai-browser/commit/b81e045))
- **afm:** a result as text keeps the call it answers; a structured answer stopped meanwhile starts nothing ([902d17f](https://github.com/daveycodez/tanstack-ai-browser/commit/902d17f))
- **afm:** before iOS/macOS 27, a session with no tools holds earlier tool calls and results as text ([d9a197b](https://github.com/daveycodez/tanstack-ai-browser/commit/d9a197b))

### ❤️ Thank You

- daveycodez

## 0.3.19 (2026-12-09)

This was a version bump only for afm to align it with other projects, there were no code changes.

## 0.3.18 (2026-12-08)

### 🩹 Fixes

- **afm:** start no response for a request stopped while its session opens; forced-call retries are uncapped only ([1ef867c](https://github.com/daveycodez/tanstack-ai-browser/commit/1ef867c))
- **afm:** ask a forced call again when the framework fails to decode it ([8a11a5b](https://github.com/daveycodez/tanstack-ai-browser/commit/8a11a5b))

### ❤️ Thank You

- daveycodez

## 0.3.17 (2026-12-08)

### 🩹 Fixes

- **afm:** a written call's control tokens are lowercase, as the conversation's are read ([85fb1de](https://github.com/daveycodez/tanstack-ai-browser/commit/85fb1de))
- **afm:** read back a written call that stands between one more pair of control tokens ([07d632f](https://github.com/daveycodez/tanstack-ai-browser/commit/07d632f))

### ❤️ Thank You

- daveycodez

## 0.3.16 (2026-12-08)

### 🩹 Fixes

- **afm:** hold a tool name that comes in parts, and keep one that is the answer after a call ([1baf169](https://github.com/daveycodez/tanstack-ai-browser/commit/1baf169))
- **afm:** hold back a response whose whole text is one of the session's tool names until it's known whether a call follows ([abc4898](https://github.com/daveycodez/tanstack-ai-browser/commit/abc4898))

### ❤️ Thank You

- daveycodez

## 0.3.15 (2026-12-08)

### 🩹 Fixes

- **afm:** every type in a forced call's schema gets a name of its tool's own, nested ones included ([2c75e06](https://github.com/daveycodez/tanstack-ai-browser/commit/2c75e06))
- **afm:** a forced call stays forced when its response resumes; each tool's schema definitions keep their own names ([96f28d1](https://github.com/daveycodez/tanstack-ai-browser/commit/96f28d1))
- **afm:** resume a waiting response in the next step's tool-calling mode; force required calls before iOS/macOS 27 ([9243e20](https://github.com/daveycodez/tanstack-ai-browser/commit/9243e20))

### ❤️ Thank You

- daveycodez

## 0.3.14 (2026-12-07)

This was a version bump only for afm to align it with other projects, there were no code changes.

## 0.3.13 (2026-12-07)

This was a version bump only for afm to align it with other projects, there were no code changes.

## 0.3.12 (2026-12-07)

### 🩹 Fixes

- **afm:** CRLF ends a line for turn headers, fences and written calls, as a line feed does ([f428f3f](https://github.com/daveycodez/tanstack-ai-browser/commit/f428f3f))
- **afm:** a reply ends at a turn header the model writes, before the turn it makes up after it ([5ad32d5](https://github.com/daveycodez/tanstack-ai-browser/commit/5ad32d5))
- **afm:** the written-call scanner reads only the step's own text, so a call right after tool results stands alone ([4e99d7f](https://github.com/daveycodez/tanstack-ai-browser/commit/4e99d7f))
- **afm:** only a call that stands alone is made, and the scanner never rewinds into what it read ([561bc0c](https://github.com/daveycodez/tanstack-ai-browser/commit/561bc0c))
- **afm:** escapes kept across stream pieces, Markdown fences and code spans read as Markdown ([d3922ab](https://github.com/daveycodez/tanstack-ai-browser/commit/d3922ab))
- **afm:** a quoted string is one value, and a fence closes on a run at least as long ([485b32f](https://github.com/daveycodez/tanstack-ai-browser/commit/485b32f))
- **afm:** a fence is a call only where its whole body is one call ([bf057c2](https://github.com/daveycodez/tanstack-ai-browser/commit/bf057c2))
- **afm:** any value in a fence's body is one unit, so backticks in its strings don't close it ([eac94fd](https://github.com/daveycodez/tanstack-ai-browser/commit/eac94fd))
- **afm:** echoed control tokens aren't a call signal, fences close outside a call's value ([e12491f](https://github.com/daveycodez/tanstack-ai-browser/commit/e12491f))
- **afm:** only control-token calls are made, unfinished values stay text, TanStack's validator ([4de4119](https://github.com/daveycodez/tanstack-ai-browser/commit/4de4119))
- **afm:** stricter written-call reading, full schema check, and the plugin's events on the bridge queue ([6853ccf](https://github.com/daveycodez/tanstack-ai-browser/commit/6853ccf))
- **afm:** a tool call the model writes out as text is made, and never shown ([ff4291c](https://github.com/daveycodez/tanstack-ai-browser/commit/ff4291c))

### ❤️ Thank You

- daveycodez

## 0.3.11 (2026-12-06)

### 🩹 Fixes

- **afm:** a step released at RUN_STARTED doesn't take up the thread's newer session ([eb4a4a0](https://github.com/daveycodez/tanstack-ai-browser/commit/eb4a4a0))
- **prompt-api, afm:** register each step by thread before RUN_STARTED, so a thread released there keeps no session ([4f3f8f4](https://github.com/daveycodez/tanstack-ai-browser/commit/4f3f8f4))
- **prompt-api, afm:** leave non-object arguments and keys no other tool declares to chat(), and track AFM steps by thread from their first await ([279eb62](https://github.com/daveycodez/tanstack-ai-browser/commit/279eb62))
- **prompt-api, afm:** ask again only for missing or disallowed top-level keys, close a released thread's adopted clone and a session made while released, and ask a rebuilt session by OS ([52d0884](https://github.com/daveycodez/tanstack-ai-browser/commit/52d0884))
- **prompt-api, afm:** leave type and nested argument issues to chat(), track the last-used thread, and add destroyThread() wired to chat deletion ([140857d](https://github.com/daveycodez/tanstack-ai-browser/commit/140857d))
- **afm:** a new session for a conversation that ends in a tool's results is asked "(Now reply.)", not an empty prompt ([83b335f](https://github.com/daveycodez/tanstack-ai-browser/commit/83b335f))
- **prompt-api, afm:** every thread keeps its session, however many, until destroy() ([5e2f5e3](https://github.com/daveycodez/tanstack-ai-browser/commit/5e2f5e3))

### ❤️ Thank You

- daveycodez

## 0.3.10 (2026-12-06)

### 🚀 Features

- **evals:** notes=1 logs each run's thinking, a NOTES line after its CASE line ([a6dd548](https://github.com/daveycodez/tanstack-ai-browser/commit/a6dd548))
- **lofi-agent:** a built-in calculator tool ([9b094f7](https://github.com/daveycodez/tanstack-ai-browser/commit/9b094f7))
- **prompt-api:** enforce toolChoice required and named tools; eval checks call arguments ([27178a1](https://github.com/daveycodez/tanstack-ai-browser/commit/27178a1))
- **afm:** trimThinking option to leave a turn's notes in the session ([00c8eb4](https://github.com/daveycodez/tanstack-ai-browser/commit/00c8eb4))

### 🩹 Fixes

- **afm:** no retry of a structured answer after destroy(); a notes-only cutoff's tokens are reasoning ([e45f8f0](https://github.com/daveycodez/tanstack-ai-browser/commit/e45f8f0))
- **afm:** destroy() after a stream's first event, cut-off notes in the usage; weather scored by model step ([648ea81](https://github.com/daveycodez/tanstack-ai-browser/commit/648ea81))
- **afm:** the message once, after the notes; the notes' schema out of the prompt ([5523505](https://github.com/daveycodez/tanstack-ai-browser/commit/5523505))
- **afm:** keep a tool's result when its notes fail, one token cap for notes and reply, no response after destroy() ([0d392b2](https://github.com/daveycodez/tanstack-ai-browser/commit/0d392b2))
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
- **afm:** reply from a new session when the notes at a message fail ([3b490d9](https://github.com/daveycodez/tanstack-ai-browser/commit/3b490d9))
- **afm:** notes at a message as a schema's answer, rewritten to text before the reply, and a notes cap ([fcaa3c1](https://github.com/daveycodez/tanstack-ai-browser/commit/fcaa3c1))
- **afm:** thinking no worse than without it on AFM 2 Core, AFM 3 Core and AFM 3 Core Advanced ([ef60864](https://github.com/daveycodez/tanstack-ai-browser/commit/ef60864))

### ❤️ Thank You

- daveycodez

## 0.3.9 (2026-12-05)

This was a version bump only for afm to align it with other projects, there were no code changes.

## 0.3.8 (2026-12-05)

This was a version bump only for afm to align it with other projects, there were no code changes.

## 0.3.7 (2026-12-05)

### 🩹 Fixes

- **afm:** leave values no draft supports as written, and search unrelated calls apart ([174d7f5](https://github.com/daveycodez/tanstack-ai-browser/commit/174d7f5))
- **afm:** compare drafted values with their types, and assign drafts across the batch ([6414563](https://github.com/daveycodez/tanstack-ai-browser/commit/6414563))
- **afm:** check a draft's other values, and let a clean call take one draft ([40b3c39](https://github.com/daveycodez/tanstack-ai-browser/commit/40b3c39))
- **afm:** take a draft for a call only where its other strings agree ([1048ad3](https://github.com/daveycodez/tanstack-ai-browser/commit/1048ad3))
- **afm:** repair at most one call of a batch with each drafted call ([3eee12c](https://github.com/daveycodez/tanstack-ai-browser/commit/3eee12c))
- **afm:** check a call only against the notes of the step that made it ([9ce6bd3](https://github.com/daveycodez/tanstack-ai-browser/commit/9ce6bd3))
- **afm:** read each step's notes apart for drafted calls ([3a6fe89](https://github.com/daveycodez/tanstack-ai-browser/commit/3a6fe89))
- **afm:** a string the notes never close holds the rest of them ([f7565d3](https://github.com/daveycodez/tanstack-ai-browser/commit/f7565d3))
- **afm:** read drafted calls only outside strings, and quoted values through their closing quote ([5881ec2](https://github.com/daveycodez/tanstack-ai-browser/commit/5881ec2))
- **afm:** read the notes' drafted calls into argument paths, and repair an empty string drafted so ([5464415](https://github.com/daveycodez/tanstack-ai-browser/commit/5464415))
- **afm:** match a drafted wrapper in a call to the same tool at the same whole key, and read a value's marker from the notes' tokens ([9b79371](https://github.com/daveycodez/tanstack-ai-browser/commit/9b79371))
- **afm:** repair only the tokens the notes leaked, and a wrapper only where the notes draft it as a call's delimiters ([9d40ab9](https://github.com/daveycodez/tanstack-ai-browser/commit/9d40ab9))
- **afm:** take a wrapper off a call's value only where the notes show it, and keep values from tool descriptions ([d4c9b3f](https://github.com/daveycodez/tanstack-ai-browser/commit/d4c9b3f))
- **afm:** take a wrapper off a value the conversation holds even with its own tokens, and keep values from the system prompt and tool schemas ([9d3a0f9](https://github.com/daveycodez/tanstack-ai-browser/commit/9d3a0f9))
- **afm:** keep a wrapped value the conversation holds, and walk a conversation's JSON without recursion ([d6815e2](https://github.com/daveycodez/tanstack-ai-browser/commit/d6815e2))
- **afm:** keep paths in a tool's JSON keys, and keep only the control tokens the conversation holds ([b4c7186](https://github.com/daveycodez/tanstack-ai-browser/commit/b4c7186))
- **afm:** keep values in a tool's JSON result, hold a waiting session while the native side is asked, and rebuild where it can't rewrite calls ([c990fa9](https://github.com/daveycodez/tanstack-ai-browser/commit/c990fa9))
- **afm:** keep call values the conversation holds, and rebuild the session where a repaired call can't be written after its results ([1de677b](https://github.com/daveycodez/tanstack-ai-browser/commit/1de677b))
- **afm:** repair control tokens only where the notes leaked them, in structured answers' notes too, and keep the repaired call in the session ([a5469a4](https://github.com/daveycodez/tanstack-ai-browser/commit/a5469a4))
- **afm:** take control tokens out of the notes and out of tool call arguments ([22e2391](https://github.com/daveycodez/tanstack-ai-browser/commit/22e2391))
- **afm:** let the notes' response call tools, so AFM 3 Core doesn't write calls with control tokens ([643937f](https://github.com/daveycodez/tanstack-ai-browser/commit/643937f))

### ❤️ Thank You

- daveycodez

## 0.3.6 (2026-12-04)

This was a version bump only for afm to align it with other projects, there were no code changes.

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

- **afm:** a structured answer the guardrails refuse is asked for again as text, with the permissive guardrails ([32fd8c0](https://github.com/daveycodez/tanstack-ai-browser/commit/32fd8c0))
- **afm:** a structured answer thinks first with reasoning: its notes as reasoning, then the answer held to the schema ([54569fc](https://github.com/daveycodez/tanstack-ai-browser/commit/54569fc))
- **chess:** Apple's on-device model as an opponent, in an iOS app ([b08d936](https://github.com/daveycodez/tanstack-ai-browser/commit/b08d936))
- **afm:** the notes are asked for in words settled per OS: AFM 3 Core's from iOS/macOS 27, AFM 2 Core's before ([d85fcd4](https://github.com/daveycodez/tanstack-ai-browser/commit/d85fcd4))
- **afm:** reasoning "high" has Apple's model draft working notes before each reply, at the message and at each tool's results ([1be30e2](https://github.com/daveycodez/tanstack-ai-browser/commit/1be30e2))
- **litert-lm:** a TanStack AI adapter for LiteRT-LM in the browser, with its models in lofi-agent ([5d50b94](https://github.com/daveycodez/tanstack-ai-browser/commit/5d50b94))

### 🩹 Fixes

- **afm:** the repair's check of a text answer counts its own properties only ([10f6108](https://github.com/daveycodez/tanstack-ai-browser/commit/10f6108))
- **afm:** a draft that uses up the cap ends its session, the repair holds tuples closed, and before iOS 27 a structured answer's thinking reasons it through ([4fa20fa](https://github.com/daveycodez/tanstack-ai-browser/commit/4fa20fa))
- **afm:** before iOS 27 a structured answer's thinking is asked for as thinking too, not as notes ([f70aaf0](https://github.com/daveycodez/tanstack-ai-browser/commit/f70aaf0))
- **afm:** before iOS 27 the thinking is asked for as a sentence or two of thinking, not as notes ([c3c0624](https://github.com/daveycodez/tanstack-ai-browser/commit/c3c0624))
- **afm:** a structured answer's prompt the framework takes for an unsupported language is asked once more under a label in English ([08c67c2](https://github.com/daveycodez/tanstack-ai-browser/commit/08c67c2))

### ❤️ Thank You

- daveycodez

## 0.3.1 (2026-11-20)

### 🚀 Features

- **lofi-agent:** Raon-1 nano in the WebGLLM models, on webgllm 0.3.9 ([ecf6f8f](https://github.com/daveycodez/tanstack-ai-browser/commit/ecf6f8f))
- **mlkit:** Gemini Nano on Android through ML Kit's Prompt API, as a Capacitor plugin; lofi-agent's Android app ([6c067b1](https://github.com/daveycodez/tanstack-ai-browser/commit/6c067b1))

### ❤️ Thank You

- daveycodez

## 0.3.0 (2026-11-19)

### 🚀 Features

- **lofi-agent:** the built-in tools are real MCP servers' definitions, word for word ([323284f](https://github.com/daveycodez/tanstack-ai-browser/commit/323284f))
- **evals:** a "Hi" case: small models call tools on it far more than on "Hello" ([75b1cb5](https://github.com/daveycodez/tanstack-ai-browser/commit/75b1cb5))
- **afm:** token counts where the framework reports none ([47c1834](https://github.com/daveycodez/tanstack-ai-browser/commit/47c1834))
- **evals:** Lofi Agent's weather cases, one as a real second turn; a case can check a call's input ([a8f3e09](https://github.com/daveycodez/tanstack-ai-browser/commit/a8f3e09))
- **evals:** cases run to an answer, on Exa's recorded results; Lofi Agent's tool list ([0514d53](https://github.com/daveycodez/tanstack-ai-browser/commit/0514d53))
- **evals:** system= runs the suite with a system prompt (run-all.mjs --system); the summary's label says so ([d153984](https://github.com/daveycodez/tanstack-ai-browser/commit/d153984))
- **evals:** run-all.mjs runs the suite on every model and device at once; pages tag their lines with a run id; the Prompt API waits for a click to download its model ([d9371cc](https://github.com/daveycodez/tanstack-ai-browser/commit/d9371cc))
- **evals:** the tool-calling suite for every adapter, timed, in a page or inside an app ([5378559](https://github.com/daveycodez/tanstack-ai-browser/commit/5378559))
- **webgllm:** webgllm 0.3.7, llama.cpp parity: tool calls held to their tools, none keeps the tools, frequency_penalty, chat_template_kwargs, opt-in repair ([c521be0](https://github.com/daveycodez/tanstack-ai-browser/commit/c521be0))
- **transformers-js:** outputSchema, with Hugging Face's structured-output package ([2e119b3](https://github.com/daveycodez/tanstack-ai-browser/commit/2e119b3))
- **afm:** variant(), which Apple model runs, as Apple's guide checks it; contextSize() from 26.0; lofi-agent names Apple's model by it ([2d42a9e](https://github.com/daveycodez/tanstack-ai-browser/commit/2d42a9e))

### 🩹 Fixes

- **lofi-agent:** the picker shows WebGPU for WebGLLM models where the browser has it; READMEs say webgllm runs on WebGPU, WebGL 2 elsewhere ([5d6b613](https://github.com/daveycodez/tanstack-ai-browser/commit/5d6b613))
- weather units default as the schema says, the city fallback keeps to the country, local-weather evals need the location, runners exit 1 on ERROR ([ec874d4](https://github.com/daveycodez/tanstack-ai-browser/commit/ec874d4))
- **lofi-agent:** the time tool's timezone defaults to the user's local timezone, in those words, not a server's ([935705a](https://github.com/daveycodez/tanstack-ai-browser/commit/935705a))
- **evals:** Lofi Agent's tools get its 1,024-token cap on each result, so a web search fits a phone's context as it does in the app ([17d4e67](https://github.com/daveycodez/tanstack-ai-browser/commit/17d4e67))
- **evals:** every tool call of a reply gets its result; a step's limit ends the wait; a reply of nothing isn't an answer ([5d23c50](https://github.com/daveycodez/tanstack-ai-browser/commit/5d23c50))
- **lofi-agent:** the time tool says it gives the date, in the user's time zone; the location result no longer sends the model to the weather tool ([cefcb0a](https://github.com/daveycodez/tanstack-ai-browser/commit/cefcb0a))
- **evals:** the suite we ran on the Prompt API, AFM and Transformers.js: seven prompts, the World Series for the election, a space-adventure story held to not refusing, no weather; 391 passes with or without calculate; a queue of runs ([584508f](https://github.com/daveycodez/tanstack-ai-browser/commit/584508f))
- ⚠️  **prompt-api:** Edge's model is Aion-1.1-Instruct, not Phi-4-mini ([f9b9573](https://github.com/daveycodez/tanstack-ai-browser/commit/f9b9573))
- **afm:** a structured answer cut off by maximumResponseTokens fails with code length ([34c2389](https://github.com/daveycodez/tanstack-ai-browser/commit/34c2389))

### ⚠️  Breaking Changes

- **prompt-api:** Edge's model is Aion-1.1-Instruct, not Phi-4-mini  ([f9b9573](https://github.com/daveycodez/tanstack-ai-browser/commit/f9b9573))

### ❤️ Thank You

- daveycodez

## 0.2.8 (2026-11-15)

### 🚀 Features

- **afm:** includeSchemaInPrompt, to leave structured output's schema out of the prompt ([f4273ce](https://github.com/daveycodez/tanstack-ai-browser/commit/f4273ce))
- **afm:** a oneOf of described constants is an enum whose values Apple's model reads described ([20f67e6](https://github.com/daveycodez/tanstack-ai-browser/commit/20f67e6))

### 🩹 Fixes

- **afm:** a described choice keeps its description in an array's items; the text fallback honors includeSchemaInPrompt ([a120031](https://github.com/daveycodez/tanstack-ai-browser/commit/a120031))
- prompt speed from every step's input tokens over its time to first token, cached or not ([1ba2352](https://github.com/daveycodez/tanstack-ai-browser/commit/1ba2352))
- **afm:** usage for each pass of the model, so a tool call's step reports its tokens and what of them was cached ([d6d83de](https://github.com/daveycodez/tanstack-ai-browser/commit/d6d83de))
- **afm:** a described choice keeps its own description (in the property's, or Apple's described enum where no property holds it), and value notes name the normalized values ([3225059](https://github.com/daveycodez/tanstack-ai-browser/commit/3225059))

### ❤️ Thank You

- daveycodez

## 0.2.7 (2026-11-15)

### 🚀 Features

- **afm:** objects of uniform properties as ordered arrays, prefixItems, and every structured answer checked against the caller's schema ([4edec8b](https://github.com/daveycodez/tanstack-ai-browser/commit/4edec8b))

### 🩹 Fixes

- **afm, prompt-api:** review fixes ([7c33182](https://github.com/daveycodez/tanstack-ai-browser/commit/7c33182))
- **afm:** an ordered array keeps its object's definitions (a root $ref resolves); docs for ordered arrays, checked answers and prefixItems ([451248c](https://github.com/daveycodez/tanstack-ai-browser/commit/451248c))

### ❤️ Thank You

- daveycodez

## 0.2.6 (2026-11-15)

### 🚀 Features

- **afm:** a sampling option (greedy, top-k, top-p), and the README says to use arrays where order matters ([0e733f5](https://github.com/daveycodez/tanstack-ai-browser/commit/0e733f5))

### ❤️ Thank You

- daveycodez

## 0.2.5 (2026-11-15)

This was a version bump only for afm to align it with other projects, there were no code changes.

## 0.2.4 (2026-11-14)

### 🩹 Fixes

- **afm:** structured output keeps its error's code through chat() ([861a08c](https://github.com/daveycodez/tanstack-ai-browser/commit/861a08c))

### ❤️ Thank You

- daveycodez

## 0.2.3 (2026-11-14)

### 🩹 Fixes

- **afm:** a run's error keeps its code on the error chat() throws ([a18b03b](https://github.com/daveycodez/tanstack-ai-browser/commit/a18b03b))

### ❤️ Thank You

- daveycodez

## 0.2.2 (2026-11-14)

### 🚀 Features

- **afm:** a guardrails option, so ordinary text like Magic card names isn't blocked, and guardrail violations report their code again ([e5bb6e8](https://github.com/daveycodez/tanstack-ai-browser/commit/e5bb6e8))

### 🩹 Fixes

- **afm:** guardrails set and inherited start separate sessions, and a blocked answer written as text is parsed whole and checked against the schema ([62090cb](https://github.com/daveycodez/tanstack-ai-browser/commit/62090cb))

### ❤️ Thank You

- daveycodez

## 0.2.1 (2026-11-14)

### 🚀 Features

- **afm-electron, afm, lofi-agent:** Electron gets Apple's on-device model from its own package: serveAfm() in the main process, exposeAfm() in the preload ([ed1f414](https://github.com/daveycodez/tanstack-ai-browser/commit/ed1f414))
- **afm, lofi-agent:** Apple's on-device model in the Mac app, through a Node-API addon in Electron's main process ([278c172](https://github.com/daveycodez/tanstack-ai-browser/commit/278c172))
- **afm, lofi-agent:** a TanStack AI adapter for Apple's on-device model through its own framework, with native tool calling, in the iOS app ([ca127fd](https://github.com/daveycodez/tanstack-ai-browser/commit/ca127fd))

### 🩹 Fixes

- **afm, lofi-agent:** destroy() ends every session, enums hold to their exact members, tool choice and cancellation carry over ([9bbc214](https://github.com/daveycodez/tanstack-ai-browser/commit/9bbc214))
- **afm, lofi-agent:** Apple's model calls tools only when a request needs one, and weather lookups time out on iPhones ([5576fff](https://github.com/daveycodez/tanstack-ai-browser/commit/5576fff))
- **afm, lofi-agent:** each frame's sessions are its own, sessions and paused responses are freed, and enums and edited tool calls carry over ([852873c](https://github.com/daveycodez/tanstack-ai-browser/commit/852873c))
- **lofi-agent, adapters:** cached prompt tokens as each engine really reuses them, and prompt speed only where they're known ([b4be8a5](https://github.com/daveycodez/tanstack-ai-browser/commit/b4be8a5))

### ❤️ Thank You

- daveycodez