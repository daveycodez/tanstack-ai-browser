## 0.3.42 (2027-01-01)

### 🩹 Fixes

- **lofi-agent:** say a call is waiting, not stopped, while another asks for approval ([853fe375](https://github.com/daveycodez/tanstack-ai-browser/commit/853fe375))
- **lofi-agent:** turn off Approve when the approval's tool isn't available ([5abe5dfc](https://github.com/daveycodez/tanstack-ai-browser/commit/5abe5dfc))
- **lofi-agent:** reconnect an MCP server that is turned off and on again ([daa996de](https://github.com/daveycodez/tanstack-ai-browser/commit/daa996de))
- **lofi-agent:** keep MCP tools and their approvals in step with the servers ([51583d03](https://github.com/daveycodez/tanstack-ai-browser/commit/51583d03))
- **lofi-agent:** give each MCP server's tools a lasting name, and check approved calls as they run ([336f72a5](https://github.com/daveycodez/tanstack-ai-browser/commit/336f72a5))
- **lofi-agent:** keep an MCP server connected when a reply is stopped while its tools are listed ([c7f2f063](https://github.com/daveycodez/tanstack-ai-browser/commit/c7f2f063))
- **lofi-agent:** save each MCP server's tool prefix, and tie approvals to the server ([27fd2aa9](https://github.com/daveycodez/tanstack-ai-browser/commit/27fd2aa9))
- **lofi-agent:** name added MCP servers' tools so they can't share a name ([f34a236f](https://github.com/daveycodez/tanstack-ai-browser/commit/f34a236f))

### ❤️ Thank You

- daveycodez

## 0.3.41 (2026-12-28)

### 🩹 Fixes

- **lofi-agent:** leave Qwen3.5 2B ONNX out of the picker on iPhones ([64a2dccf](https://github.com/daveycodez/tanstack-ai-browser/commit/64a2dccf))
- **lofi-agent:** don't load Qwen3.5 2B on an iPhone from a saved download confirmation ([3d5b98eb](https://github.com/daveycodez/tanstack-ai-browser/commit/3d5b98eb))
- **transformers-js:** Transformers.js 4.4.0, and the faster Qwen3.5 builds ([728c76d8](https://github.com/daveycodez/tanstack-ai-browser/commit/728c76d8))
- **transformers-js:** split bare tool calls, prompts read whole again, and the older Qwen3.5 ids ([e12fa853](https://github.com/daveycodez/tanstack-ai-browser/commit/e12fa853))
- **transformers-js:** don't read a whole prompt twice when it fails ([8c041664](https://github.com/daveycodez/tanstack-ai-browser/commit/8c041664))

### ❤️ Thank You

- daveycodez

## 0.3.40 (2026-12-24)

### 🩹 Fixes

- **litert-lm:** check the backend, share loads safely and remove files stored per backend ([ffb8a4d6](https://github.com/daveycodez/tanstack-ai-browser/commit/ffb8a4d6))
- **litert-lm:** keep one caller's load options and a running download out of others' way ([ebe192cd](https://github.com/daveycodez/tanstack-ai-browser/commit/ebe192cd))
- **litert-lm:** keep a removed model's record, so no download is left without one ([a0220f76](https://github.com/daveycodez/tanstack-ai-browser/commit/a0220f76))
- **lofi-agent:** keep the header and composer in view over the iOS keyboard ([73f28f8c](https://github.com/daveycodez/tanstack-ai-browser/commit/73f28f8c))
- **lofi-agent:** fit the layout when the page resizes under the keyboard ([41d44222](https://github.com/daveycodez/tanstack-ai-browser/commit/41d44222))
- **lofi-agent:** no gap left after the keyboard on iOS 26, and buttons in view in landscape ([0c88fff3](https://github.com/daveycodez/tanstack-ai-browser/commit/0c88fff3))
- **lofi-agent:** keep the message box in view in every short layout ([33c116da](https://github.com/daveycodez/tanstack-ai-browser/commit/33c116da))
- **onnx:** Tokenizers.js 0.3.0, the text tokenizer takes less memory ([dd7558a4](https://github.com/daveycodez/tanstack-ai-browser/commit/dd7558a4))
- **webgllm:** webgllm 0.4.4, faster short prompts, tool calls and WebGPU writing, and less tokenizer memory ([3dc0d521](https://github.com/daveycodez/tanstack-ai-browser/commit/3dc0d521))

### ❤️ Thank You

- daveycodez

## 0.3.39 (2026-12-17)

### 🩹 Fixes

- **afm:** bound every native wait of a step, keep tool arguments out of stall messages, and answer without failed notes ([3a65986b](https://github.com/daveycodez/tanstack-ai-browser/commit/3a65986b))
- **afm:** bound the native side's startup answers and listener, and end a session made after its wait gave up ([fd10d378](https://github.com/daveycodez/tanstack-ai-browser/commit/fd10d378))
- **afm:** a listener registered after its wait gave up forwards nothing and is removed ([a8ce9e91](https://github.com/daveycodez/tanstack-ai-browser/commit/a8ce9e91))
- **afm:** a registration or capability answer that times out drops only itself ([41e51e2d](https://github.com/daveycodez/tanstack-ai-browser/commit/41e51e2d))
- **afm:** a listener forwards nothing once destroy() begins ([eb265cf6](https://github.com/daveycodez/tanstack-ai-browser/commit/eb265cf6))
- **mlkit:** an unfinished call followed by text that isn't arguments is no call ([b84c4f34](https://github.com/daveycodez/tanstack-ai-browser/commit/b84c4f34))
- **mlkit:** prose after a string that may end at the other kind of mark is no call ([e52ade30](https://github.com/daveycodez/tanstack-ai-browser/commit/e52ade30))
- **mlkit:** an unfinished call is made only where every reading is the start of arguments ([59cbff59](https://github.com/daveycodez/tanstack-ai-browser/commit/59cbff59))

### ❤️ Thank You

- daveycodez

## 0.3.38 (2026-12-17)

### 🩹 Fixes

- **mlkit:** a written call the response ends inside of, to a tool that takes no parameters, is made ([8ae383f7](https://github.com/daveycodez/tanstack-ai-browser/commit/8ae383f7))

### ❤️ Thank You

- daveycodez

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

- **afm:** a response that runs on with nothing to show for it is ended early, and asked again once ([4d8889c](https://github.com/daveycodez/tanstack-ai-browser/commit/4d8889c))
- **afm:** a response that makes the same tool calls over and over is ended early, and makes each different call once ([9b43bd6](https://github.com/daveycodez/tanstack-ai-browser/commit/9b43bd6))
- **afm:** repeated calls are made once whatever their keys' order, and all of them or none ([5d32473](https://github.com/daveycodez/tanstack-ai-browser/commit/5d32473))
- **afm:** several repeated calls are made only when none of them takes arguments ([2186f88](https://github.com/daveycodez/tanstack-ai-browser/commit/2186f88))

### ❤️ Thank You

- daveycodez

## 0.3.34 (2026-12-13)

### 🩹 Fixes

- **afm:** a call written on its own line to a tool that takes no arguments runs with none ([5432074](https://github.com/daveycodez/tanstack-ai-browser/commit/5432074))
- **afm:** arguments aren't dropped after any earlier call the reply wrote, however it was written ([5183f2a](https://github.com/daveycodez/tanstack-ai-browser/commit/5183f2a))
- **afm:** arguments aren't dropped after another offered tool's name in the reply ([82f45ec](https://github.com/daveycodez/tanstack-ai-browser/commit/82f45ec))
- **afm:** a name only code has counts as an earlier call, offered or not; a mana symbol after a word doesn't ([ae0fb98](https://github.com/daveycodez/tanstack-ai-browser/commit/ae0fb98))
- **afm:** a code-style word in prose isn't taken for an earlier call without arguments after it ([317a7ee](https://github.com/daveycodez/tanstack-ai-browser/commit/317a7ee))

### ❤️ Thank You

- daveycodez

## 0.3.33 (2026-12-12)

### 🩹 Fixes

- **mlkit:** a written call whose string closes with the other delimiter is made, where it reads only one way ([cdf4d3c](https://github.com/daveycodez/tanstack-ai-browser/commit/cdf4d3c))
- **mlkit:** every mix of a written call's marks with plain quotes that reads one way is repaired ([d9d5ef6](https://github.com/daveycodez/tanstack-ai-browser/commit/d9d5ef6))
- **mlkit:** a written call is never completed with empty values, dropped values or a key's second value ([6a42248](https://github.com/daveycodez/tanstack-ai-browser/commit/6a42248))
- **mlkit:** a written call to a tool that takes no parameters is made by its name alone ([1170594](https://github.com/daveycodez/tanstack-ai-browser/commit/1170594))
- **mlkit:** arguments a string could swallow, or a no-parameter call from a broken block, make no call ([f4c0b05](https://github.com/daveycodez/tanstack-ai-browser/commit/f4c0b05))
- **mlkit:** a quote that could end a string must end it, and a no-parameter call never takes in the next ([7838071](https://github.com/daveycodez/tanstack-ai-browser/commit/7838071))
- **mlkit:** a quote another string follows, its comma left out, could end a string ([c236fcf](https://github.com/daveycodez/tanstack-ai-browser/commit/c236fcf))

### ❤️ Thank You

- daveycodez

## 0.3.32 (2026-12-12)

### 🩹 Fixes

- **mlkit:** a call Gemini Nano writes as text, which ML Kit made no call of, is made ([2a8ad65](https://github.com/daveycodez/tanstack-ai-browser/commit/2a8ad65))
- **mlkit:** a written call is made only where it stands alone, read as one block, and never one the request holds ([ed37225](https://github.com/daveycodez/tanstack-ai-browser/commit/ed37225))
- **mlkit:** written calls only from a response that stopped, all its blocks calls, no code markup before them ([cc39fd3](https://github.com/daveycodez/tanstack-ai-browser/commit/cc39fd3))
- **mlkit:** written calls only from a reply that is nothing but calls, each passing its tool's schema ([4a36be3](https://github.com/daveycodez/tanstack-ai-browser/commit/4a36be3))
- **mlkit:** a written call is made only where ML Kit's conversation can hold it, and whitespace before calls isn't shown ([80aeb91](https://github.com/daveycodez/tanstack-ai-browser/commit/80aeb91))

### ❤️ Thank You

- daveycodez

## 0.3.31 (2026-12-12)

### 🩹 Fixes

- **afm:** a fence whose body is calls in the model's own format, one to a line, makes them all in the order written ([40999f1](https://github.com/daveycodez/tanstack-ai-browser/commit/40999f1))
- **afm:** a turn's tool calls are reported in the order the model wrote them ([8533897](https://github.com/daveycodez/tanstack-ai-browser/commit/8533897))
- **afm:** a written call to a tool that takes no arguments loses only its given key before it's checked ([96bfe75](https://github.com/daveycodez/tanstack-ai-browser/commit/96bfe75))
- **afm:** a written call to a tool that takes no arguments is {} or its given key with a string, or no call ([80cf6c5](https://github.com/daveycodez/tanstack-ai-browser/commit/80cf6c5))
- **afm:** a written call's keys are its own, __proto__ included ([14e2008](https://github.com/daveycodez/tanstack-ai-browser/commit/14e2008))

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

- **afm:** a step that must call a tool, after tool results, is prompted with nothing rather than asked for a reply ([ee7472e](https://github.com/daveycodez/tanstack-ai-browser/commit/ee7472e))
- **afm:** from iOS/macOS 27, a conversation that ends in tool results is asked "(the tool's results are above)" ([a8e8758](https://github.com/daveycodez/tanstack-ai-browser/commit/a8e8758))

### ❤️ Thank You

- daveycodez

## 0.3.25 (2026-12-10)

### 🩹 Fixes

- **webgllm:** the removeCards bench counts a run OK only for a valid call ([2d1527a](https://github.com/daveycodez/tanstack-ai-browser/commit/2d1527a))
- **webgllm:** webgllm 0.3.19, which holds numbers to their schema's bounds and puts the output so far in its errors ([09b8109](https://github.com/daveycodez/tanstack-ai-browser/commit/09b8109))
- **webgllm:** the removeCards bench scores a call's arguments as the model wrote them, with validateJsonSchema ([0aafd8c](https://github.com/daveycodez/tanstack-ai-browser/commit/0aafd8c))

### ❤️ Thank You

- daveycodez

## 0.3.24 (2026-12-09)

### 🩹 Fixes

- **prompt-api:** ask for a call for what isn't done yet after a tool's results ([f2bb2f0](https://github.com/daveycodez/tanstack-ai-browser/commit/f2bb2f0))
- **prompt-api:** ask for a call after a tool's results only when tools are offered ([de329b6](https://github.com/daveycodez/tanstack-ai-browser/commit/de329b6))
- **prompt-api:** give only the call decision its ask after a tool's results ([de496dd](https://github.com/daveycodez/tanstack-ai-browser/commit/de496dd))

### ❤️ Thank You

- daveycodez

## 0.3.23 (2026-12-09)

### 🩹 Fixes

- **afm:** before iOS/macOS 27, a step that must call a tool holds earlier calls and results as text ([24d0ee1](https://github.com/daveycodez/tanstack-ai-browser/commit/24d0ee1))
- **afm:** a renewed session is asked the prompt of the conversation it holds ([0fa37f1](https://github.com/daveycodez/tanstack-ai-browser/commit/0fa37f1))

### ❤️ Thank You

- daveycodez

## 0.3.22 (2026-12-09)

### 🩹 Fixes

- **afm:** a tool that takes no arguments gets an optional name key, not "" ([1251f7c](https://github.com/daveycodez/tanstack-ai-browser/commit/1251f7c))

### ❤️ Thank You

- daveycodez

## 0.3.21 (2026-12-09)

### 🩹 Fixes

- **afm:** before iOS/macOS 27, a tool that takes no arguments gets an optional "" key ([980f09c](https://github.com/daveycodez/tanstack-ai-browser/commit/980f09c))
- **afm:** the "" key only for tools that take no arguments, written calls too; no session for a request stopped meanwhile ([9afddd4](https://github.com/daveycodez/tanstack-ai-browser/commit/9afddd4))
- **afm:** a root $ref keeps its reference, its definition gets the "" key; a $ref with inputs beside it takes arguments ([4115dc6](https://github.com/daveycodez/tanstack-ai-browser/commit/4115dc6))
- **afm:** the "" key only for the known no-argument shapes; the schema test skips where the addon makes no sessions ([5cf88b7](https://github.com/daveycodez/tanstack-ai-browser/commit/5cf88b7))

### ❤️ Thank You

- daveycodez

## 0.3.20 (2026-12-09)

### 🩹 Fixes

- **afm:** before iOS/macOS 27, a session with no tools holds earlier tool calls and results as text ([d9a197b](https://github.com/daveycodez/tanstack-ai-browser/commit/d9a197b))
- **afm:** a result as text keeps the call it answers; a structured answer stopped meanwhile starts nothing ([902d17f](https://github.com/daveycodez/tanstack-ai-browser/commit/902d17f))
- **afm:** a result as text answers the call with its id before it ([b81e045](https://github.com/daveycodez/tanstack-ai-browser/commit/b81e045))

### ❤️ Thank You

- daveycodez

## 0.3.19 (2026-12-09)

### 🩹 Fixes

- **prompt-api:** close a required call Gemini Nano leaves one bracket short ([cceeaee](https://github.com/daveycodez/tanstack-ai-browser/commit/cceeaee))
- **prompt-api:** close only a required call's own last brace ([82f0ee1](https://github.com/daveycodez/tanstack-ai-browser/commit/82f0ee1))

### ❤️ Thank You

- daveycodez

## 0.3.18 (2026-12-08)

### 🩹 Fixes

- **afm:** ask a forced call again when the framework fails to decode it ([8a11a5b](https://github.com/daveycodez/tanstack-ai-browser/commit/8a11a5b))
- **afm:** start no response for a request stopped while its session opens; forced-call retries are uncapped only ([1ef867c](https://github.com/daveycodez/tanstack-ai-browser/commit/1ef867c))
- **prompt-api:** a call to a tool that declares no arguments gets {} ([324b1d1](https://github.com/daveycodez/tanstack-ai-browser/commit/324b1d1))
- **prompt-api:** drop every key a closed schema doesn't declare, at every level ([26356cd](https://github.com/daveycodez/tanstack-ai-browser/commit/26356cd))
- **prompt-api:** a tuple's additionalItems is repaired too; README states the closed-schema rule ([b88fd66](https://github.com/daveycodez/tanstack-ai-browser/commit/b88fd66))
- **prompt-api:** strip every key only where a closed object declares none ([d118a20](https://github.com/daveycodez/tanstack-ai-browser/commit/d118a20))
- **prompt-api:** a repair keeps a __proto__ key as written ([94278a2](https://github.com/daveycodez/tanstack-ai-browser/commit/94278a2))

### ❤️ Thank You

- daveycodez

## 0.3.17 (2026-12-08)

### 🩹 Fixes

- **afm:** read back a written call that stands between one more pair of control tokens ([07d632f](https://github.com/daveycodez/tanstack-ai-browser/commit/07d632f))
- **afm:** a written call's control tokens are lowercase, as the conversation's are read ([85fb1de](https://github.com/daveycodez/tanstack-ai-browser/commit/85fb1de))

### ❤️ Thank You

- daveycodez

## 0.3.16 (2026-12-08)

### 🩹 Fixes

- **afm:** hold back a response whose whole text is one of the session's tool names until it's known whether a call follows ([abc4898](https://github.com/daveycodez/tanstack-ai-browser/commit/abc4898))
- **afm:** hold a tool name that comes in parts, and keep one that is the answer after a call ([1baf169](https://github.com/daveycodez/tanstack-ai-browser/commit/1baf169))

### ❤️ Thank You

- daveycodez

## 0.3.15 (2026-12-08)

### 🩹 Fixes

- **afm:** resume a waiting response in the next step's tool-calling mode; force required calls before iOS/macOS 27 ([9243e20](https://github.com/daveycodez/tanstack-ai-browser/commit/9243e20))
- **afm:** a forced call stays forced when its response resumes; each tool's schema definitions keep their own names ([96f28d1](https://github.com/daveycodez/tanstack-ai-browser/commit/96f28d1))
- **afm:** every type in a forced call's schema gets a name of its tool's own, nested ones included ([2c75e06](https://github.com/daveycodez/tanstack-ai-browser/commit/2c75e06))

### ❤️ Thank You

- daveycodez

## 0.3.14 (2026-12-07)

This was a version bump only, there were no code changes.

## 0.3.13 (2026-12-07)

### 🩹 Fixes

- **prompt-api:** ask whether a reply calls a tool before it streams, so no words come before a call ([e454d81](https://github.com/daveycodez/tanstack-ai-browser/commit/e454d81))
- **prompt-api:** a reply that opens with a call in a fence under another label is that call ([2eb620a](https://github.com/daveycodez/tanstack-ai-browser/commit/2eb620a))
- **prompt-api:** a reply the ask chose is text, and the ask leaks nothing ([d42a8fe](https://github.com/daveycodez/tanstack-ai-browser/commit/d42a8fe))
- **prompt-api:** a reply the ask chose is final: no call format in it is shown or run ([3f33943](https://github.com/daveycodez/tanstack-ai-browser/commit/3f33943))
- **prompt-api:** a failed reply retry and a call that runs away into whitespace end the step with an error ([046c75e](https://github.com/daveycodez/tanstack-ai-browser/commit/046c75e))
- **prompt-api:** a step's RUN_ERROR carries its code on the event, so chat() keeps it ([6ef4929](https://github.com/daveycodez/tanstack-ai-browser/commit/6ef4929))

### ❤️ Thank You

- daveycodez

## 0.3.12 (2026-12-07)

### 🩹 Fixes

- **afm:** a tool call the model writes out as text is made, and never shown ([ff4291c](https://github.com/daveycodez/tanstack-ai-browser/commit/ff4291c))
- **afm:** stricter written-call reading, full schema check, and the plugin's events on the bridge queue ([6853ccf](https://github.com/daveycodez/tanstack-ai-browser/commit/6853ccf))
- **afm:** only control-token calls are made, unfinished values stay text, TanStack's validator ([4de4119](https://github.com/daveycodez/tanstack-ai-browser/commit/4de4119))
- **afm:** echoed control tokens aren't a call signal, fences close outside a call's value ([e12491f](https://github.com/daveycodez/tanstack-ai-browser/commit/e12491f))
- **afm:** any value in a fence's body is one unit, so backticks in its strings don't close it ([eac94fd](https://github.com/daveycodez/tanstack-ai-browser/commit/eac94fd))
- **afm:** a fence is a call only where its whole body is one call ([bf057c2](https://github.com/daveycodez/tanstack-ai-browser/commit/bf057c2))
- **afm:** a quoted string is one value, and a fence closes on a run at least as long ([485b32f](https://github.com/daveycodez/tanstack-ai-browser/commit/485b32f))
- **afm:** escapes kept across stream pieces, Markdown fences and code spans read as Markdown ([d3922ab](https://github.com/daveycodez/tanstack-ai-browser/commit/d3922ab))
- **afm:** only a call that stands alone is made, and the scanner never rewinds into what it read ([561bc0c](https://github.com/daveycodez/tanstack-ai-browser/commit/561bc0c))
- **afm:** the written-call scanner reads only the step's own text, so a call right after tool results stands alone ([4e99d7f](https://github.com/daveycodez/tanstack-ai-browser/commit/4e99d7f))
- **afm:** a reply ends at a turn header the model writes, before the turn it makes up after it ([5ad32d5](https://github.com/daveycodez/tanstack-ai-browser/commit/5ad32d5))
- **afm:** CRLF ends a line for turn headers, fences and written calls, as a line feed does ([f428f3f](https://github.com/daveycodez/tanstack-ai-browser/commit/f428f3f))

### ❤️ Thank You

- daveycodez

## 0.3.11 (2026-12-06)

### 🩹 Fixes

- **afm:** a new session for a conversation that ends in a tool's results is asked "(Now reply.)", not an empty prompt ([83b335f](https://github.com/daveycodez/tanstack-ai-browser/commit/83b335f))
- **afm:** a step released at RUN_STARTED doesn't take up the thread's newer session ([eb4a4a0](https://github.com/daveycodez/tanstack-ai-browser/commit/eb4a4a0))
- **prompt-api:** ask what a follow-up refers to before its notes, and hand the answer to them ([adea1de](https://github.com/daveycodez/tanstack-ai-browser/commit/adea1de))
- **prompt-api:** a reference only as a whole mention, in the conversation's spelling; an ask that fails or uses up the cap ([091219a](https://github.com/daveycodez/tanstack-ai-browser/commit/091219a))
- **prompt-api:** a call that lacks a property its schema requires has its arguments asked for again ([0f3faff](https://github.com/daveycodez/tanstack-ai-browser/commit/0f3faff))
- **prompt-api:** the reference ask's pieces count as they arrive; its own case where the conversation has it; no unsent draft in usage ([93879df](https://github.com/daveycodez/tanstack-ai-browser/commit/93879df))
- **prompt-api:** fill only a call's missing required arguments, keeping the ones it has; a failed argument ask counts in usage ([a2a5cc1](https://github.com/daveycodez/tanstack-ai-browser/commit/a2a5cc1))
- **prompt-api:** repair a call's missing arguments under its whole schema with its own values pinned, and check the result against it ([c9f9599](https://github.com/daveycodez/tanstack-ai-browser/commit/c9f9599))
- **prompt-api:** a call its schema refuses is asked again, the properties the check finds nothing wrong with pinned; keys another tool's schema has go ([d8c1061](https://github.com/daveycodez/tanstack-ai-browser/commit/d8c1061))
- **prompt-api:** a reply's first characters are its tool call's fence, the reply to the user after the result ([7380bf2](https://github.com/daveycodez/tanstack-ai-browser/commit/7380bf2))
- **prompt-api, afm:** every thread keeps its session, however many, until destroy() ([5e2f5e3](https://github.com/daveycodez/tanstack-ai-browser/commit/5e2f5e3))
- **prompt-api, afm:** leave type and nested argument issues to chat(), track the last-used thread, and add destroyThread() wired to chat deletion ([140857d](https://github.com/daveycodez/tanstack-ai-browser/commit/140857d))
- **prompt-api, afm:** ask again only for missing or disallowed top-level keys, close a released thread's adopted clone and a session made while released, and ask a rebuilt session by OS ([52d0884](https://github.com/daveycodez/tanstack-ai-browser/commit/52d0884))
- **prompt-api, afm:** leave non-object arguments and keys no other tool declares to chat(), and track AFM steps by thread from their first await ([279eb62](https://github.com/daveycodez/tanstack-ai-browser/commit/279eb62))
- **prompt-api, afm:** register each step by thread before RUN_STARTED, so a thread released there keeps no session ([4f3f8f4](https://github.com/daveycodez/tanstack-ai-browser/commit/4f3f8f4))

### ❤️ Thank You

- daveycodez

## 0.3.10 (2026-12-06)

### 🚀 Features

- **afm:** trimThinking option to leave a turn's notes in the session ([00c8eb4](https://github.com/daveycodez/tanstack-ai-browser/commit/00c8eb4))
- **evals:** notes=1 logs each run's thinking, a NOTES line after its CASE line ([a6dd548](https://github.com/daveycodez/tanstack-ai-browser/commit/a6dd548))
- **lofi-agent:** a built-in calculator tool ([9b094f7](https://github.com/daveycodez/tanstack-ai-browser/commit/9b094f7))
- **prompt-api:** enforce toolChoice required and named tools; eval checks call arguments ([27178a1](https://github.com/daveycodez/tanstack-ai-browser/commit/27178a1))
- **prompt-api:** with thinking, a call's arguments are written again apart from the notes ([be2dae1](https://github.com/daveycodez/tanstack-ai-browser/commit/be2dae1))
- **prompt-api:** the tools block leaves out empty descriptions and additionalProperties: false ([6fe0442](https://github.com/daveycodez/tanstack-ai-browser/commit/6fe0442))
- **prompt-api:** a call's arguments are written again without thinking too, from the conversation's words and tool results ([656620c](https://github.com/daveycodez/tanstack-ai-browser/commit/656620c))
- **prompt-api:** a fenced call that names one of the tools but can't be read gets its arguments written by the pass ([eed9a8f](https://github.com/daveycodez/tanstack-ai-browser/commit/eed9a8f))

### 🩹 Fixes

- **afm:** thinking no worse than without it on AFM 2 Core, AFM 3 Core and AFM 3 Core Advanced ([ef60864](https://github.com/daveycodez/tanstack-ai-browser/commit/ef60864))
- **afm:** notes at a message as a schema's answer, rewritten to text before the reply, and a notes cap ([fcaa3c1](https://github.com/daveycodez/tanstack-ai-browser/commit/fcaa3c1))
- **afm:** reply from a new session when the notes at a message fail ([3b490d9](https://github.com/daveycodez/tanstack-ai-browser/commit/3b490d9))
- **afm:** keep a tool's result when its notes fail, one token cap for notes and reply, no response after destroy() ([0d392b2](https://github.com/daveycodez/tanstack-ai-browser/commit/0d392b2))
- **afm:** the message once, after the notes; the notes' schema out of the prompt ([5523505](https://github.com/daveycodez/tanstack-ai-browser/commit/5523505))
- **afm:** destroy() after a stream's first event, cut-off notes in the usage; weather scored by model step ([648ea81](https://github.com/daveycodez/tanstack-ai-browser/commit/648ea81))
- **afm:** no retry of a structured answer after destroy(); a notes-only cutoff's tokens are reasoning ([e45f8f0](https://github.com/daveycodez/tanstack-ai-browser/commit/e45f8f0))
- **evals:** refused calls carry the error field and aren't a prerequisite's result; convert_time answers for its arguments; the validator counts characters and own argument names ([aff8b67](https://github.com/daveycodez/tanstack-ai-browser/commit/aff8b67))
- **evals:** the time tools answer from one now, and a tool that fails as it runs is marked as an error ([4c47b66](https://github.com/daveycodez/tanstack-ai-browser/commit/4c47b66))
- **evals:** an answer's number or time is matched whole; degrees and radians of a large angle stay finite ([18b14fa](https://github.com/daveycodez/tanstack-ai-browser/commit/18b14fa))
- **evals:** an answer's number, time and temperature are read whole, without their formatting ([f3372c3](https://github.com/daveycodez/tanstack-ai-browser/commit/f3372c3))
- **evals:** another measurement's number isn't the temperature; .391 and impossible hours are read as they are ([66ecb04](https://github.com/daveycodez/tanstack-ai-browser/commit/66ecb04))
- **evals:** the weather answer is scored on the temperature it gives for now ([5e1ca0d](https://github.com/daveycodez/tanstack-ai-browser/commit/5e1ca0d))
- **evals:** a heading's time covers the lines under it; the fixture's weekday and a high that isn't a temperature's are now ([cdaf1b0](https://github.com/daveycodez/tanstack-ai-browser/commit/cdaf1b0))
- **evals:** a heading for today starts a section for now, whatever comes before it ([3079c25](https://github.com/daveycodez/tanstack-ai-browser/commit/3079c25))
- **evals:** a line's own label is its time first, and a high or low is a forecast's whichever day it's for ([56dcf5e](https://github.com/daveycodez/tanstack-ai-browser/commit/56dcf5e))
- **evals:** every label on a line is read, in order ([d6c7b7b](https://github.com/daveycodez/tanstack-ai-browser/commit/d6c7b7b))
- **evals:** the weather cases are graded on their tools, and its accuracy on an exact answer ([1ba5cc0](https://github.com/daveycodez/tanstack-ai-browser/commit/1ba5cc0))
- **evals:** the weather tool answers in the units asked for, and a weather call must be for the user's place ([35cf7b7](https://github.com/daveycodez/tanstack-ai-browser/commit/35cf7b7))
- **evals:** the weather reads 59°F, which is 15°C exactly, and a call for another place gets a tool error ([713cf76](https://github.com/daveycodez/tanstack-ai-browser/commit/713cf76))
- **evals:** the weather's felt temperature is 50°F, so an answer read from it fails ([bf0aac2](https://github.com/daveycodez/tanstack-ai-browser/commit/bf0aac2))
- **evals:** notes=1 keeps a failed or timed-out step's notes and logs the opening's, in the CASE line's order ([40544f5](https://github.com/daveycodez/tanstack-ai-browser/commit/40544f5))
- **evals:** a step whose stream throws is an error step that keeps its notes and the turns before it ([541ea80](https://github.com/daveycodez/tanstack-ai-browser/commit/541ea80))
- **lofi-agent:** the calculator's work is bounded, and its answers are Python's ([1cd6436](https://github.com/daveycodez/tanstack-ai-browser/commit/1cd6436))
- **lofi-agent:** a calculator step with no finite answer fails there; floor, logs and the eval's sum check ([0ee4966](https://github.com/daveycodez/tanstack-ai-browser/commit/0ee4966))
- **prompt-api:** thinking laid out as the afm adapter's, and structured notes that reason ([bcfc744](https://github.com/daveycodez/tanstack-ai-browser/commit/bcfc744))
- **prompt-api:** a call reads the same however the stream is cut, and delimiters inside strings don't close it ([4eba283](https://github.com/daveycodez/tanstack-ai-browser/commit/4eba283))
- **prompt-api:** with thinking, a call the notes write doesn't end a step that must call ([80d5a5a](https://github.com/daveycodez/tanstack-ai-browser/commit/80d5a5a))
- **prompt-api:** review fixes for the argument pass, call recovery and forced calls ([15025ef](https://github.com/daveycodez/tanstack-ai-browser/commit/15025ef))
- **prompt-api:** second review fixes for call recovery, the argument pass and forced calls ([5295b20](https://github.com/daveycodez/tanstack-ai-browser/commit/5295b20))
- **prompt-api:** no rewriteArguments option: the argument pass needs nothing from callers ([7b4914e](https://github.com/daveycodez/tanstack-ai-browser/commit/7b4914e))
- **prompt-api:** a call's arguments come from the step's own session, never one without the system prompt ([725469d](https://github.com/daveycodez/tanstack-ai-browser/commit/725469d))
- **prompt-api:** third review fixes: recovery without a kept session, the cap and usage of the argument ask, named anchors, literal values in the tools block, an invalid forced reply's clone ([b6309f6](https://github.com/daveycodez/tanstack-ai-browser/commit/b6309f6))
- **prompt-api:** fourth review fixes: the eval's first-step and optional calls, the cap before the argument ask, its prompt tokens, anchor pointers as URI fragments ([ae7f8c3](https://github.com/daveycodez/tanstack-ai-browser/commit/ae7f8c3))
- **prompt-api:** a named tool the step doesn't offer is an error; the eval refuses calls the app couldn't run ([3996510](https://github.com/daveycodez/tanstack-ai-browser/commit/3996510))
- **prompt-api:** a reply after a tool's results reads only its step's notes, not the turn's earlier plans ([9fecd0a](https://github.com/daveycodez/tanstack-ai-browser/commit/9fecd0a))
- **prompt-api:** don't stream the whitespace a reply or its notes end with ([7654fbd](https://github.com/daveycodez/tanstack-ai-browser/commit/7654fbd))
- **prompt-api:** key the kept session by all the text streamed, so a reply ending in a code block keeps its session ([032ee53](https://github.com/daveycodez/tanstack-ai-browser/commit/032ee53))
- **prompt-api:** a turn's earlier notes go to a later step's draft as the model's own turn, not a user message ([d4c265f](https://github.com/daveycodez/tanstack-ai-browser/commit/d4c265f))

### ❤️ Thank You

- daveycodez

## 0.3.9 (2026-12-05)

### 🩹 Fixes

- **prompt-api:** the tools block shows no sample result, and says a result comes back a call at a time ([2549e0d](https://github.com/daveycodez/tanstack-ai-browser/commit/2549e0d))
- **prompt-api:** ask a clone for each reply, since Chrome keeps a stopped turn's prompt ([32f0139](https://github.com/daveycodez/tanstack-ai-browser/commit/32f0139))
- **prompt-api:** tools block before the caller's prompt, and the call starts its reply ([92f8b82](https://github.com/daveycodez/tanstack-ai-browser/commit/92f8b82))
- **prompt-api:** working notes name what a message leaves to the conversation ([5397ed3](https://github.com/daveycodez/tanstack-ai-browser/commit/5397ed3))
- **prompt-api:** text before a call is a message of its own in the conversation ([3111fe5](https://github.com/daveycodez/tanstack-ai-browser/commit/3111fe5))
- **prompt-api:** destroy() stops steps under way; an uncached structured answer needs no clone ([42dbe88](https://github.com/daveycodez/tanstack-ai-browser/commit/42dbe88))
- **prompt-api:** a reply's step is under way only after RUN_STARTED ([800edaa](https://github.com/daveycodez/tanstack-ai-browser/commit/800edaa))
- **prompt-api:** destroy() stops a stream paused at RUN_STARTED ([4424d82](https://github.com/daveycodez/tanstack-ai-browser/commit/4424d82))
- **prompt-api:** destroy() stops a structured stream at any event ([2af2c07](https://github.com/daveycodez/tanstack-ai-browser/commit/2af2c07))
- **prompt-api:** no reasoning after destroy(); structured aborts have code aborted ([78bbe50](https://github.com/daveycodez/tanstack-ai-browser/commit/78bbe50))
- **prompt-api:** a stopped reply emits nothing more, at any event ([e651c46](https://github.com/daveycodez/tanstack-ai-browser/commit/e651c46))

### ❤️ Thank You

- daveycodez

## 0.3.8 (2026-12-05)

### 🩹 Fixes

- **mlkit:** thinking ends before the answer starts ([c937b00](https://github.com/daveycodez/tanstack-ai-browser/commit/c937b00))
- **mlkit:** a label-only thought holds the answer too, and a failed response keeps its answer ([9467a32](https://github.com/daveycodez/tanstack-ai-browser/commit/9467a32))
- **mlkit:** with thinking on, the answer's first piece waits even before any thought ([da05f31](https://github.com/daveycodez/tanstack-ai-browser/commit/da05f31))
- **mlkit:** the answer waits while thinking is held back ([7c8eebe](https://github.com/daveycodez/tanstack-ai-browser/commit/7c8eebe))
- **mlkit:** a failed response keeps the thinking and answer it held back ([aaff05c](https://github.com/daveycodez/tanstack-ai-browser/commit/aaff05c))

### ❤️ Thank You

- daveycodez

## 0.3.7 (2026-12-05)

### 🩹 Fixes

- **afm:** let the notes' response call tools, so AFM 3 Core doesn't write calls with control tokens ([643937f](https://github.com/daveycodez/tanstack-ai-browser/commit/643937f))
- **afm:** take control tokens out of the notes and out of tool call arguments ([22e2391](https://github.com/daveycodez/tanstack-ai-browser/commit/22e2391))
- **afm:** repair control tokens only where the notes leaked them, in structured answers' notes too, and keep the repaired call in the session ([a5469a4](https://github.com/daveycodez/tanstack-ai-browser/commit/a5469a4))
- **afm:** keep call values the conversation holds, and rebuild the session where a repaired call can't be written after its results ([1de677b](https://github.com/daveycodez/tanstack-ai-browser/commit/1de677b))
- **afm:** keep values in a tool's JSON result, hold a waiting session while the native side is asked, and rebuild where it can't rewrite calls ([c990fa9](https://github.com/daveycodez/tanstack-ai-browser/commit/c990fa9))
- **afm:** keep paths in a tool's JSON keys, and keep only the control tokens the conversation holds ([b4c7186](https://github.com/daveycodez/tanstack-ai-browser/commit/b4c7186))
- **afm:** keep a wrapped value the conversation holds, and walk a conversation's JSON without recursion ([d6815e2](https://github.com/daveycodez/tanstack-ai-browser/commit/d6815e2))
- **afm:** take a wrapper off a value the conversation holds even with its own tokens, and keep values from the system prompt and tool schemas ([9d3a0f9](https://github.com/daveycodez/tanstack-ai-browser/commit/9d3a0f9))
- **afm:** take a wrapper off a call's value only where the notes show it, and keep values from tool descriptions ([d4c9b3f](https://github.com/daveycodez/tanstack-ai-browser/commit/d4c9b3f))
- **afm:** repair only the tokens the notes leaked, and a wrapper only where the notes draft it as a call's delimiters ([9d40ab9](https://github.com/daveycodez/tanstack-ai-browser/commit/9d40ab9))
- **afm:** match a drafted wrapper in a call to the same tool at the same whole key, and read a value's marker from the notes' tokens ([9b79371](https://github.com/daveycodez/tanstack-ai-browser/commit/9b79371))
- **afm:** read the notes' drafted calls into argument paths, and repair an empty string drafted so ([5464415](https://github.com/daveycodez/tanstack-ai-browser/commit/5464415))
- **afm:** read drafted calls only outside strings, and quoted values through their closing quote ([5881ec2](https://github.com/daveycodez/tanstack-ai-browser/commit/5881ec2))
- **afm:** a string the notes never close holds the rest of them ([f7565d3](https://github.com/daveycodez/tanstack-ai-browser/commit/f7565d3))
- **afm:** read each step's notes apart for drafted calls ([3a6fe89](https://github.com/daveycodez/tanstack-ai-browser/commit/3a6fe89))
- **afm:** check a call only against the notes of the step that made it ([9ce6bd3](https://github.com/daveycodez/tanstack-ai-browser/commit/9ce6bd3))
- **afm:** repair at most one call of a batch with each drafted call ([3eee12c](https://github.com/daveycodez/tanstack-ai-browser/commit/3eee12c))
- **afm:** take a draft for a call only where its other strings agree ([1048ad3](https://github.com/daveycodez/tanstack-ai-browser/commit/1048ad3))
- **afm:** check a draft's other values, and let a clean call take one draft ([40b3c39](https://github.com/daveycodez/tanstack-ai-browser/commit/40b3c39))
- **afm:** compare drafted values with their types, and assign drafts across the batch ([6414563](https://github.com/daveycodez/tanstack-ai-browser/commit/6414563))
- **afm:** leave values no draft supports as written, and search unrelated calls apart ([174d7f5](https://github.com/daveycodez/tanstack-ai-browser/commit/174d7f5))

### ❤️ Thank You

- daveycodez

## 0.3.6 (2026-12-04)

### 🩹 Fixes

- **prompt-api:** a JSON tool call short of its closing brackets gets them, and nothing else ([c585e22](https://github.com/daveycodez/tanstack-ai-browser/commit/c585e22))
- **prompt-api:** a step after a tool's results asks for the reply, as a thinking step does ([a46ba7c](https://github.com/daveycodez/tanstack-ai-browser/commit/a46ba7c))
- **prompt-api:** the tool-call example names no parameters for the model to copy ([d776761](https://github.com/daveycodez/tanstack-ai-browser/commit/d776761))
- **prompt-api:** a tool call is repaired only as a whole body the model ended, never a line of it or a call cut off at a limit ([737c1b7](https://github.com/daveycodez/tanstack-ai-browser/commit/737c1b7))
- **prompt-api:** the adapter's session clones report their overflow to onContextOverflow ([096024f](https://github.com/daveycodez/tanstack-ai-browser/commit/096024f))
- **prompt-api:** the tool-call example's arguments are {}, said to be for a tool with no parameters ([cbf6aba](https://github.com/daveycodez/tanstack-ai-browser/commit/cbf6aba))
- **prompt-api:** a call repaired at the reply's end closes the thread's session; a session no thread keeps replies after tool results itself ([0691fb6](https://github.com/daveycodez/tanstack-ai-browser/commit/0691fb6))
- **prompt-api:** a call nested in another's arguments is never read as the call ([0d6729c](https://github.com/daveycodez/tanstack-ai-browser/commit/0d6729c))
- **prompt-api:** a Python-style or call:name{} body is that call, never a JSON line inside it ([2ad49d6](https://github.com/daveycodez/tanstack-ai-browser/commit/2ad49d6))
- **prompt-api:** a body is read a line at a time only when every line is JSON ([f9a4083](https://github.com/daveycodez/tanstack-ai-browser/commit/f9a4083))
- **prompt-api:** a call's keys its schema doesn't declare are dropped where it allows no others ([a827cf5](https://github.com/daveycodez/tanstack-ai-browser/commit/a827cf5))
- **prompt-api:** only a copy of the schema's own keyword is dropped from a call; patternProperties keys and misspelled arguments stay ([7a100de](https://github.com/daveycodez/tanstack-ai-browser/commit/7a100de))
- **prompt-api:** a schema copy is recognised whatever order its keys are in ([41fd9c7](https://github.com/daveycodez/tanstack-ai-browser/commit/41fd9c7))
- **prompt-api:** calls and results in the conversation, and the tools block's example, show no ids ([908c747](https://github.com/daveycodez/tanstack-ai-browser/commit/908c747))
- **prompt-api:** a result of a tool called twice in a message names its call's arguments ([8cb0658](https://github.com/daveycodez/tanstack-ai-browser/commit/8cb0658))
- **prompt-api:** results of identical calls to a tool name each call's place in the message ([ce8ac9e](https://github.com/daveycodez/tanstack-ai-browser/commit/ce8ac9e))
- **web-llm:** the tool-call example names no parameters, with {} for a tool that has none ([45bcbdf](https://github.com/daveycodez/tanstack-ai-browser/commit/45bcbdf))

### 🔥 Performance

- **prompt-api:** repeated calls' arguments are parsed and compared once per message ([8b09eb4](https://github.com/daveycodez/tanstack-ai-browser/commit/8b09eb4))

### ❤️ Thank You

- daveycodez

## 0.3.5 (2026-12-04)

### 🚀 Features

- Capacitor 9 ([dc96ce0](https://github.com/daveycodez/tanstack-ai-browser/commit/dc96ce0))
- **wllama:** run on wllama 4.0.0 ([e0cec7c](https://github.com/daveycodez/tanstack-ai-browser/commit/e0cec7c))

### 🩹 Fixes

- one iOS window for Lofi Agent, adapter peer ranges, runtime versions in READMEs ([eab8bd8](https://github.com/daveycodez/tanstack-ai-browser/commit/eab8bd8))
- **games:** no Workers debugger in preview servers ([b54429a](https://github.com/daveycodez/tanstack-ai-browser/commit/b54429a))

### ❤️ Thank You

- daveycodez

## 0.3.4 (2026-11-27)

### 🩹 Fixes

- **lofi-agent:** a model shows Loading… once its download ends, not Downloading… 100% ([7a5f6a5](https://github.com/daveycodez/tanstack-ai-browser/commit/7a5f6a5))

### ❤️ Thank You

- daveycodez

## 0.3.3 (2026-11-22)

### 🚀 Features

- **lofi-agent:** a generate_image tool that draws in the chat model's place, with the image model in Settings ([bf23d87](https://github.com/daveycodez/tanstack-ai-browser/commit/bf23d87))
- **onnx:** a TanStack AI image adapter for ONNX Runtime Web, with Tessera-small pixel-art sprites ([ac285cd](https://github.com/daveycodez/tanstack-ai-browser/commit/ac285cd))
- **webgllm:** an image adapter for webgllm's Tessera-small, on webgllm 0.3.11 ([8e356e4](https://github.com/daveycodez/tanstack-ai-browser/commit/8e356e4))

### 🩹 Fixes

- **lofi-agent:** an image tool call that never got its result says the drawing didn't finish, not that it was stopped ([8f8e11b](https://github.com/daveycodez/tanstack-ai-browser/commit/8f8e11b))
- **lofi-agent:** an image call stopped while it waits never starts its swap ([2237fea](https://github.com/daveycodez/tanstack-ai-browser/commit/2237fea))
- **lofi-agent:** a turn that only drew an image ends the reply ([8644ee2](https://github.com/daveycodez/tanstack-ai-browser/commit/8644ee2))
- **lofi-agent:** the model says its piece with the image, and adds no image of its own ([5688825](https://github.com/daveycodez/tanstack-ai-browser/commit/5688825))
- **lofi-agent:** the image tool's result asks for a short sentence ([d354d6e](https://github.com/daveycodez/tanstack-ai-browser/commit/d354d6e))
- **lofi-agent:** the image tool's result asks for a sentence about the image ([318eae2](https://github.com/daveycodez/tanstack-ai-browser/commit/318eae2))
- **lofi-agent:** the model's message goes on the image tool call ([f41d062](https://github.com/daveycodez/tanstack-ai-browser/commit/f41d062))
- **lofi-agent:** a reply of only tool calls keeps its actions, Delete among them ([d00f0ab](https://github.com/daveycodez/tanstack-ai-browser/commit/d00f0ab))
- **onnx,webgllm,lofi-agent:** one image swap at a time, queued ONNX sessions, checked sampler options ([5f04e02](https://github.com/daveycodez/tanstack-ai-browser/commit/5f04e02))

### ❤️ Thank You

- daveycodez

## 0.3.2 (2026-11-20)

### 🚀 Features

- **afm:** reasoning "high" has Apple's model draft working notes before each reply, at the message and at each tool's results ([1be30e2](https://github.com/daveycodez/tanstack-ai-browser/commit/1be30e2))
- **afm:** the notes are asked for in words settled per OS: AFM 3 Core's from iOS/macOS 27, AFM 2 Core's before ([d85fcd4](https://github.com/daveycodez/tanstack-ai-browser/commit/d85fcd4))
- **afm:** a structured answer thinks first with reasoning: its notes as reasoning, then the answer held to the schema ([54569fc](https://github.com/daveycodez/tanstack-ai-browser/commit/54569fc))
- **afm:** a structured answer the guardrails refuse is asked for again as text, with the permissive guardrails ([32fd8c0](https://github.com/daveycodez/tanstack-ai-browser/commit/32fd8c0))
- **apfel:** reasoning "high" has Apple's model draft working notes before each reply, in two requests ([d0a639f](https://github.com/daveycodez/tanstack-ai-browser/commit/d0a639f))
- **apfel:** a structured answer thinks first with reasoning: a request without the schema drafts the notes, a second answers to it with them ([f141b50](https://github.com/daveycodez/tanstack-ai-browser/commit/f141b50))
- **chess:** Apple's on-device model as an opponent, in an iOS app ([b08d936](https://github.com/daveycodez/tanstack-ai-browser/commit/b08d936))
- **chess:** a failed turn shows what the opponent was sent, with a button that copies it ([0a54e48](https://github.com/daveycodez/tanstack-ai-browser/commit/0a54e48))
- **chess:** Thinking for Apple's model ([f8af1f4](https://github.com/daveycodez/tanstack-ai-browser/commit/f8af1f4))
- **litert-lm:** a TanStack AI adapter for LiteRT-LM in the browser, with its models in lofi-agent ([5d50b94](https://github.com/daveycodez/tanstack-ai-browser/commit/5d50b94))
- **lofi-agent:** Apple's models and the browser's own think before they reply, on by default; a default system prompt; Apple's permissive guardrails ([a22cd4e](https://github.com/daveycodez/tanstack-ai-browser/commit/a22cd4e))
- **lofi-agent:** a reply's text and thinking are shown a few characters every frame as they stream ([1883dec](https://github.com/daveycodez/tanstack-ai-browser/commit/1883dec))
- **lofi-agent:** today's date goes to the model with the system prompt ([f23ec43](https://github.com/daveycodez/tanstack-ai-browser/commit/f23ec43))
- **prompt-api:** reasoning "high" has the browser's model draft working notes before each reply, on clones of the thread's session ([6cef337](https://github.com/daveycodez/tanstack-ai-browser/commit/6cef337))
- **prompt-api:** a structured answer thinks first with reasoning: a clone drafts the notes, another answers under the schema with them ([e29e8dd](https://github.com/daveycodez/tanstack-ai-browser/commit/e29e8dd))

### 🩹 Fixes

- **afm:** a structured answer's prompt the framework takes for an unsupported language is asked once more under a label in English ([08c67c2](https://github.com/daveycodez/tanstack-ai-browser/commit/08c67c2))
- **afm:** before iOS 27 the thinking is asked for as a sentence or two of thinking, not as notes ([c3c0624](https://github.com/daveycodez/tanstack-ai-browser/commit/c3c0624))
- **afm:** before iOS 27 a structured answer's thinking is asked for as thinking too, not as notes ([f70aaf0](https://github.com/daveycodez/tanstack-ai-browser/commit/f70aaf0))
- **afm:** a draft that uses up the cap ends its session, the repair holds tuples closed, and before iOS 27 a structured answer's thinking reasons it through ([4fa20fa](https://github.com/daveycodez/tanstack-ai-browser/commit/4fa20fa))
- **afm:** the repair's check of a text answer counts its own properties only ([10f6108](https://github.com/daveycodez/tanstack-ai-browser/commit/10f6108))
- **apfel:** one run id across a thinking step's draft and reply, and notes that use up max_tokens leave no reply ([44722da](https://github.com/daveycodez/tanstack-ai-browser/commit/44722da))
- **chess:** the prompt says pieces, gains and losses instead of "material", which Apple's model refused a position over ([7798307](https://github.com/daveycodez/tanstack-ai-browser/commit/7798307))
- **litert-lm:** a shared load outlives one caller's stop, and a name resolves for the engine's backend with its access token ([6b00c02](https://github.com/daveycodez/tanstack-ai-browser/commit/6b00c02))
- **litert-lm:** a create already stopped starts no load ([e7cdcf7](https://github.com/daveycodez/tanstack-ai-browser/commit/e7cdcf7))
- **lofi-agent:** the weather tool's forecast comes from MET Norway when Open-Meteo's fails or takes more than three seconds ([36ba985](https://github.com/daveycodez/tanstack-ai-browser/commit/36ba985))
- **prompt-api:** a structured answer after a tool's results is recorded as in the thread's session ([cb75ae5](https://github.com/daveycodez/tanstack-ai-browser/commit/cb75ae5))
- **transformers-js, wllama, webgllm, web-llm:** a turn's thinking goes back to the model with its tool calls, for the steps that follow ([02c36c6](https://github.com/daveycodez/tanstack-ai-browser/commit/02c36c6))
- **web-llm, transformers-js:** a turn's thinking goes back as TanStack replays it, without redacted blocks ([c77bf63](https://github.com/daveycodez/tanstack-ai-browser/commit/c77bf63))

### ❤️ Thank You

- daveycodez

## 0.3.1 (2026-11-20)

### 🚀 Features

- **lofi-agent:** the Android app has the app's own icon, and starts on the page's background ([cc6c67a](https://github.com/daveycodez/tanstack-ai-browser/commit/cc6c67a))
- **lofi-agent:** the Android app says so where the web view is too old for the site ([f4b6c61](https://github.com/daveycodez/tanstack-ai-browser/commit/f4b6c61))
- **lofi-agent:** the Android app needs Android 14, the first whose built-in web view runs the site ([11e7289](https://github.com/daveycodez/tanstack-ai-browser/commit/11e7289))
- **lofi-agent:** Raon-1 nano in the WebGLLM models, on webgllm 0.3.9 ([ecf6f8f](https://github.com/daveycodez/tanstack-ai-browser/commit/ecf6f8f))
- **mlkit:** Gemini Nano on Android through ML Kit's Prompt API, as a Capacitor plugin; lofi-agent's Android app ([6c067b1](https://github.com/daveycodez/tanstack-ai-browser/commit/6c067b1))
- **mlkit:** outputSchema held by ML Kit's structured output for a schema given at run time; toolChoice required and a named tool always call ([d81f2f7](https://github.com/daveycodez/tanstack-ai-browser/commit/d81f2f7))
- **mlkit:** ML Kit's prefix caching for the tools and the system instruction, on a request with tools ([acc72ad](https://github.com/daveycodez/tanstack-ai-browser/commit/acc72ad))

### 🩹 Fixes

- **lofi-agent:** the Android app asks for the approximate location only, from Android 12 ([5cea6b7](https://github.com/daveycodez/tanstack-ai-browser/commit/5cea6b7))
- **mlkit:** review findings: stopped streams cancel their response, forced calls only for tools without parameters, allOf intersects, lists the held path can't limit fall back ([8bee059](https://github.com/daveycodez/tanstack-ai-browser/commit/8bee059))
- **mlkit:** allOf keeps what a referenced member requires, and properties named like an object's own members ([36f39cc](https://github.com/daveycodez/tanstack-ai-browser/commit/36f39cc))

### ❤️ Thank You

- daveycodez

## 0.3.0 (2026-11-19)

### 🚀 Features

- **afm:** variant(), which Apple model runs, as Apple's guide checks it; contextSize() from 26.0; lofi-agent names Apple's model by it ([2d42a9e](https://github.com/daveycodez/tanstack-ai-browser/commit/2d42a9e))
- **afm:** token counts where the framework reports none ([47c1834](https://github.com/daveycodez/tanstack-ai-browser/commit/47c1834))
- **evals:** the tool-calling suite for every adapter, timed, in a page or inside an app ([5378559](https://github.com/daveycodez/tanstack-ai-browser/commit/5378559))
- **evals:** run-all.mjs runs the suite on every model and device at once; pages tag their lines with a run id; the Prompt API waits for a click to download its model ([d9371cc](https://github.com/daveycodez/tanstack-ai-browser/commit/d9371cc))
- **evals:** system= runs the suite with a system prompt (run-all.mjs --system); the summary's label says so ([d153984](https://github.com/daveycodez/tanstack-ai-browser/commit/d153984))
- **evals:** cases run to an answer, on Exa's recorded results; Lofi Agent's tool list ([0514d53](https://github.com/daveycodez/tanstack-ai-browser/commit/0514d53))
- **evals:** Lofi Agent's weather cases, one as a real second turn; a case can check a call's input ([a8f3e09](https://github.com/daveycodez/tanstack-ai-browser/commit/a8f3e09))
- **evals:** a "Hi" case: small models call tools on it far more than on "Hello" ([75b1cb5](https://github.com/daveycodez/tanstack-ai-browser/commit/75b1cb5))
- **lofi-agent:** the official MCP Time server's tools, offline; tools in order: current time, location, weather, then MCP ([fee2df4](https://github.com/daveycodez/tanstack-ai-browser/commit/fee2df4))
- **lofi-agent:** a default system prompt, with a reset in Settings ([be8c0a6](https://github.com/daveycodez/tanstack-ai-browser/commit/be8c0a6))
- **lofi-agent:** tool results are held to 1,024 tokens ([5996553](https://github.com/daveycodez/tanstack-ai-browser/commit/5996553))
- **lofi-agent:** the weather where you are in one call: get_weather takes the city "here" ([509c0d2](https://github.com/daveycodez/tanstack-ai-browser/commit/509c0d2))
- **lofi-agent:** dev builds with hot reload in the iOS and Electron apps; no system prompt by default ([5a9063f](https://github.com/daveycodez/tanstack-ai-browser/commit/5a9063f))
- **lofi-agent:** the built-in tools are real MCP servers' definitions, word for word ([323284f](https://github.com/daveycodez/tanstack-ai-browser/commit/323284f))
- ⚠️  **prompt-api:** tools in Google's Gemma 3 tool_code format ([06263796](https://github.com/daveycodez/tanstack-ai-browser/commit/06263796))
- **prompt-api:** variant(), which model the browser runs; native tool calling where the browser has it ([f78f872](https://github.com/daveycodez/tanstack-ai-browser/commit/f78f872))
- **prompt-api:** Phi-4-mini gets browser-ai's tool format; a call in a fence the reply leaves open counts ([abf0b28](https://github.com/daveycodez/tanstack-ai-browser/commit/abf0b28))
- **transformers-js:** outputSchema, with Hugging Face's structured-output package ([2e119b3](https://github.com/daveycodez/tanstack-ai-browser/commit/2e119b3))
- **webgllm:** webgllm 0.3.7, llama.cpp parity: tool calls held to their tools, none keeps the tools, frequency_penalty, chat_template_kwargs, opt-in repair ([c521be0](https://github.com/daveycodez/tanstack-ai-browser/commit/c521be0))
- **webgllm:** a webgpu option ("auto" or false) and predictSpeed, from webgllm 0.3.8; it runs on WebGPU where the browser has it ([956f8dd](https://github.com/daveycodez/tanstack-ai-browser/commit/956f8dd))

### 🩹 Fixes

- transformers-js sends thinking off as off and reports why it stopped; prompt-api fingerprints native calls and sends null-bearing results as text ([a6b3d80](https://github.com/daveycodez/tanstack-ai-browser/commit/a6b3d80))
- weather units default as the schema says, the city fallback keeps to the country, local-weather evals need the location, runners exit 1 on ERROR ([ec874d4](https://github.com/daveycodez/tanstack-ai-browser/commit/ec874d4))
- **afm:** a structured answer cut off by maximumResponseTokens fails with code length ([34c2389](https://github.com/daveycodez/tanstack-ai-browser/commit/34c2389))
- **apfel:** tools and structured output's schema go as given, not in OpenAI's strict form ([3c1b504](https://github.com/daveycodez/tanstack-ai-browser/commit/3c1b504))
- **checkers:** the prompt-measuring bench scripts load webgllm's tokenizer from its module (webgllm has no advanced entry) ([91400cb](https://github.com/daveycodez/tanstack-ai-browser/commit/91400cb))
- **evals:** the suite we ran on the Prompt API, AFM and Transformers.js: seven prompts, the World Series for the election, a space-adventure story held to not refusing, no weather; 391 passes with or without calculate; a queue of runs ([584508f](https://github.com/daveycodez/tanstack-ai-browser/commit/584508f))
- **evals:** every tool call of a reply gets its result; a step's limit ends the wait; a reply of nothing isn't an answer ([5d23c50](https://github.com/daveycodez/tanstack-ai-browser/commit/5d23c50))
- **evals:** Lofi Agent's tools get its 1,024-token cap on each result, so a web search fits a phone's context as it does in the app ([17d4e67](https://github.com/daveycodez/tanstack-ai-browser/commit/17d4e67))
- **lofi-agent:** DST against the standard offset of every month, which catches Morocco's; the cases offsets can't tell documented ([bcafa21](https://github.com/daveycodez/tanstack-ai-browser/commit/bcafa21))
- **lofi-agent:** the time tool says it gives the date, in the user's time zone; the location result no longer sends the model to the weather tool ([cefcb0a](https://github.com/daveycodez/tanstack-ai-browser/commit/cefcb0a))
- **lofi-agent:** the tool result cap is on a result's text: images and other media are kept whole ([edbfbca](https://github.com/daveycodez/tanstack-ai-browser/commit/edbfbca))
- **lofi-agent:** a reply that pauses for the location tool keeps that step's token counts ([f464801](https://github.com/daveycodez/tanstack-ai-browser/commit/f464801))
- **lofi-agent:** the time tool's timezone defaults to the user's local timezone, in those words, not a server's ([935705a](https://github.com/daveycodez/tanstack-ai-browser/commit/935705a))
- **lofi-agent:** the picker shows WebGPU for WebGLLM models where the browser has it; READMEs say webgllm runs on WebGPU, WebGL 2 elsewhere ([5d6b613](https://github.com/daveycodez/tanstack-ai-browser/commit/5d6b613))
- **prompt-api:** the tool_code paragraph keeps Google's "The python methods described below are imported and available." ([442bc9f](https://github.com/daveycodez/tanstack-ai-browser/commit/442bc9f))
- ⚠️  **prompt-api:** Edge's model is Aion-1.1-Instruct, not Phi-4-mini ([f9b9573](https://github.com/daveycodez/tanstack-ai-browser/commit/f9b9573))
- **transformers-js:** the finish reason reads the end-of-turn ids generate() used, a request's own first ([5407bf7](https://github.com/daveycodez/tanstack-ai-browser/commit/5407bf7))
- **transformers-js:** models load on an iPhone: downloads go to OPFS, the weights read are freed when a load ends, and ONNX Runtime's JSPI build where the browser has JSPI ([1cdc2b4](https://github.com/daveycodez/tanstack-ai-browser/commit/1cdc2b4))
- **transformers-js:** prompts over 512 tokens are read into the cache 512 tokens a pass, so a long prompt fits on an iPhone ([5a0f152](https://github.com/daveycodez/tanstack-ai-browser/commit/5a0f152))
- **transformers-js:** a model whose export takes num_logits_to_keep reads a prompt in one pass; the passes' speed corrected ([5c28978](https://github.com/daveycodez/tanstack-ai-browser/commit/5c28978))
- **transformers-js:** LFM3 1.7B loads and answers on an iPhone: external weights read from OPFS on demand, prompt passes sized by time ([e8b6cdd](https://github.com/daveycodez/tanstack-ai-browser/commit/e8b6cdd))
- **transformers-js:** cache downloads honor Transformers.js's loading rules, cached weights aren't downloaded again, partial prompt caches are freed ([26a47d2](https://github.com/daveycodez/tanstack-ai-browser/commit/26a47d2))
- **transformers-js:** Qwen3.5 answers prompts over 128 tokens again; one shared on-demand read buffer, detached after the load ([413caae](https://github.com/daveycodez/tanstack-ai-browser/commit/413caae))
- **transformers-js:** the cache doesn't download where local models are allowed ([69f0e4b](https://github.com/daveycodez/tanstack-ai-browser/commit/69f0e4b))
- **transformers-js:** the worker handlers import Transformers.js when they first load a model, not with the package, so an app's server render (lofi-agent's, on Cloudflare) no longer loads its Node build and fails ([6f97d93](https://github.com/daveycodez/tanstack-ai-browser/commit/6f97d93))
- **webgllm, wllama:** tools go as given, without OpenAI's strict mode ([1aa5d7d](https://github.com/daveycodez/tanstack-ai-browser/commit/1aa5d7d))

### ⚠️  Breaking Changes

- **prompt-api:** Edge's model is Aion-1.1-Instruct, not Phi-4-mini  ([f9b9573](https://github.com/daveycodez/tanstack-ai-browser/commit/f9b9573))
- **prompt-api:** tools in Google's Gemma 3 tool_code format  ([06263796](https://github.com/daveycodez/tanstack-ai-browser/commit/06263796))

### ❤️ Thank You

- daveycodez

## 0.2.8 (2026-11-15)

### 🚀 Features

- **afm:** a oneOf of described constants is an enum whose values Apple's model reads described ([20f67e6](https://github.com/daveycodez/tanstack-ai-browser/commit/20f67e6))
- **afm:** includeSchemaInPrompt, to leave structured output's schema out of the prompt ([f4273ce](https://github.com/daveycodez/tanstack-ai-browser/commit/f4273ce))

### 🩹 Fixes

- prompt speed from every step's input tokens over its time to first token, cached or not ([1ba2352](https://github.com/daveycodez/tanstack-ai-browser/commit/1ba2352))
- **afm:** a described choice keeps its own description (in the property's, or Apple's described enum where no property holds it), and value notes name the normalized values ([3225059](https://github.com/daveycodez/tanstack-ai-browser/commit/3225059))
- **afm:** usage for each pass of the model, so a tool call's step reports its tokens and what of them was cached ([d6d83de](https://github.com/daveycodez/tanstack-ai-browser/commit/d6d83de))
- **afm:** a described choice keeps its description in an array's items; the text fallback honors includeSchemaInPrompt ([a120031](https://github.com/daveycodez/tanstack-ai-browser/commit/a120031))

### ❤️ Thank You

- daveycodez

## 0.2.7 (2026-11-15)

### 🚀 Features

- **afm:** objects of uniform properties as ordered arrays, prefixItems, and every structured answer checked against the caller's schema ([4edec8b](https://github.com/daveycodez/tanstack-ai-browser/commit/4edec8b))
- **prompt-api:** stop a structured answer that runs away in whitespace (asked again once, then code runaway), and maxOutputTokens ([db69153](https://github.com/daveycodez/tanstack-ai-browser/commit/db69153))
- **webgllm:** prefill(), to read a prompt ahead of time; cached tokens tested for structured answers ([0958585](https://github.com/daveycodez/tanstack-ai-browser/commit/0958585))

### 🩹 Fixes

- **afm:** an ordered array keeps its object's definitions (a root $ref resolves); docs for ordered arrays, checked answers and prefixItems ([451248c](https://github.com/daveycodez/tanstack-ai-browser/commit/451248c))
- **afm, prompt-api:** review fixes ([7c33182](https://github.com/daveycodez/tanstack-ai-browser/commit/7c33182))
- **prompt-api): maxOutputTokens counts streamed pieces (a token each:** Chrome runs one model call at a time, so measuring mid-reply waited for the reply to end ([7eae2b6](https://github.com/daveycodez/tanstack-ai-browser/commit/7eae2b6))
- **webgllm:** prefill with a forced tool choice sends it as auto (the same prompt), and the prefill types are exported from the root ([7d9b2d4](https://github.com/daveycodez/tanstack-ai-browser/commit/7d9b2d4))

### ❤️ Thank You

- daveycodez

## 0.2.6 (2026-11-15)

### 🚀 Features

- **afm:** a sampling option (greedy, top-k, top-p), and the README says to use arrays where order matters ([0e733f5](https://github.com/daveycodez/tanstack-ai-browser/commit/0e733f5))

### ❤️ Thank You

- daveycodez

## 0.2.5 (2026-11-15)

### 🚀 Features

- **prompt-api:** omitResponseConstraintInput, to keep structured output's schema out of the model's input ([7a2ed2c](https://github.com/daveycodez/tanstack-ai-browser/commit/7a2ed2c))

### ❤️ Thank You

- daveycodez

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