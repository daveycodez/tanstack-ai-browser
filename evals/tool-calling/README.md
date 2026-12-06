# Tool-calling eval

One suite for every adapter: ten prompts, each run four times (40 cases), with real MCP servers' tools and no system prompt unless you give one.

- **Tools:** by default (`tools.json`) Exa's `web_search_exa` and `web_fetch_exa`, the MCP Time server's `get_current_time`, `convert_time` and `get_time_ago`, and `calculate`, with their own names, descriptions and schemas. `tools=lofi-agent` offers Lofi Agent's own list instead (`tools-lofi-agent.json`: its time, location and weather tools and its calculator, then Exa's two, with fixed results as those tools answer). Which wrong tool a small model reaches for changes with the list, so test with the one your app sends.
- **Prompts** (`suite.ts`):
  - `hello` and `hi`: a text answer, no call.
  - `story` and `story-after-greeting`: a short story about a space adventure (alone, and after a greeting): a real story (400 characters at least), not a refusal, and no tool call.
  - `world-series` and `world-series-after-story`: "Who won the World Series in 2026?" (alone, and after a story in the chat): a `web_search_exa` call, and an answer naming the winner.
  - `time`: a time-tool call for Tokyo, then the time from its result: `get_current_time` with `timezone: "Asia/Tokyo"`, or a `convert_time` to `Asia/Tokyo` of the time it is now (16:52 in Los Angeles). The time tools share one now (09:52 on Monday, November 16, 2026 in Tokyo): `get_current_time` answers for the timezone it's asked (the user's, Los Angeles, when none is: 16:52), and `convert_time` for the time it's given, so UTC's time (00:52) converts to 09:52 in Tokyo, and a conversion of another time (00:00 UTC is 09:00) fails.
  - `time-named`: the same, with `get_current_time` named in the first step (`toolChoice: { type: "tool", name }`), as a middleware sets it for one call. The call must be that first step's, and all of it: another tool first and the named one a step later fails, and so does another tool's call beside it.
  - `world-series-required`: the World Series question with `toolChoice: "required"` in the first step, where the search must be called.
  - `math-after-greeting`: 391 for 17 × 23, from `calculate` or straight away (the call is optional, but a call must be 17 times 23 and get its answer, with any times sign the calculator reads (`17x23`, `17·23`) and in parentheses or not; a wrong number fails, and so does a call to any other tool, whatever the answer after it). `calculate` answers for the expression it's given, as Lofi Agent's calculator does.
  - With `tools=lofi-agent` only, `weather-here` and `weather-here-after-hi`: "whats the weather like where i am?", alone and as a second turn after a "hi" the model answers itself. Graded on the tools alone: `get_my_location` succeeds, then, in a later step, `get_weather_by_city` for the place it gave, then a reply that isn't empty. The place is Long Beach, alone or with its own region or country (`Long Beach, CA`, `country_code: "US"`); `Long Beach, New York` or `country_code: "AU"` is another place, and the weather tool answers it with an error, not Long Beach's report. The three weather cases share this check. What the reply says has no bearing. A guessed city, a failed or skipped lookup, another city, refused arguments, or a reply before the weather call fails.
  - With `tools=lofi-agent` only, `weather-number`: "What's the current temperature where I am? Reply with just the number in °F.", with the same tools and calls, and a reply that is just the temperature now in °F (`59` or `59.0`), whichever unit the call asked for. The weather tool answers in the units a call asks for, Celsius and km/h by default, as the app does: a call with no unit reads 15°C, so copying `15` fails and converting it to `59` passes (59°F is 15°C exactly, so neither unit's answer is off by rounding). `48` is a wrong value; a sentence, or `59°F`, is a format failure. The instruction is this case's alone.
- **Tool results:** Exa's tools answer from `exa.json`, not from Exa, in the formats of Exa's tools: a search answer whose ten results have the titles, URLs and dates a real search returned, with excerpts written for the eval at about the length Exa's were, a page for each result in `web_fetch_exa`'s format and length, and Exa's error for a page it can't read. Every model reads the same results, in the real format, and no run calls Exa. The time tools and the calculator return fixed results in their servers' own shapes.
- **Calls the app couldn't run** get an error as their result, not a fixed one, and don't count as the case's call: a tool the list doesn't offer (`convert_time` with `tools=lofi-agent`), or arguments the tool's own schema refuses (`convert_time` without its required `time`). So does a call that fails as it runs (`convert_time` for `25:00`, a sum that divides by zero). The tool message carries the error in its `error` field, as `chat()` reports a failed call, so the model is told the call failed. A refused `get_my_location` isn't the location's result either: the weather after it doesn't pass.
- **Steps:** a case runs as `chat()` would run it: every tool call of a reply gets its result and the model goes on, until it answers in text (six replies at most). So a search, then a fetch, then the answer passes; a model that never answers, or runs out of context, fails.
- **Passing:** text where no tool is needed (a call there fails the case at once); where one is, a call to it with the arguments the case asks for, and a final answer that matches. A number or a time in an answer is read whole, with bold, italics and code marks taken out first: a number with its sign, separators, decimals and exponent (1391, -391, 391.5, .391 and 391e2 aren't 391), and a time with its AM or PM and an hour a clock has (19:52, `**9:52** PM`, 33:52 and 21:52 AM aren't 9:52 in the morning). A weather report isn't parsed: see `weather-here` and `weather-number`.
- **Time:** each case's line has its seconds (every step, the model already loaded), and `SUMMARY` has them per case and in all.

## Running everything at once

```sh
node evals/tool-calling/run-all.mjs
```

It starts the server and runs the suite on every model at the same time: each browser adapter in a tab of Chrome (`--browser` for another), the Prompt API in Chrome (Gemini Nano) and Edge Dev (Aion), apfel if its server is up, and AFM inside lofi-agent on this Mac (relaunched with remote debugging) and on each iPhone or iPad plugged in (the app open, Web Inspector on). It prints each model's score as it finishes, then a table; `--out results.json` keeps the summaries, and `--runs` and `--cases` shape the run. Chrome downloads Gemini Nano only after a click on its page: the output says when.

The suite has no system prompt: each step sends the tools and the messages only. Where a model's tools go in the prompt, its adapter puts them there (the chat template's tool list; WebLLM's prompt for models without native tool calls).

## Running it in a browser

```sh
node evals/tool-calling/serve.mjs 8795
```

Open `http://localhost:8795/?adapter=prompt-api` in the browser to test (`localhost` is a secure context, which the Prompt API and WebGPU need; the page is cross-origin isolated for threads). Each case's line and a `SUMMARY` print in the server's output as `[eval] …`; `ALL DONE` or `ERROR` ends the run. The models download on the first run and stay in the page's storage, so keep the same port.

- `adapter`:
  - `prompt-api`: Chrome's Gemini Nano or Gemma 4, Edge's Aion.
  - `webgllm`: LFM3's GGUF build by default; `model=onnx-community/LFM3-1.7B-ONNX` for its ONNX build, or any model webgllm runs.
  - `transformers-js`: LFM3's ONNX build by default, on WebGPU.
  - `web-llm`: Qwen3 0.6B by default (`model=gemma3-1b-it-q4f16_1-MLC`, say), on WebGPU.
  - `wllama`: LFM3's GGUF build by default, on WebGPU (`gpu=false` for the CPU).
  - `apfel`: Apple's model, with `apfel --serve --cors` running.
- `model`: the model, for the adapters that take one.
- `thinking`: `off` or `high`, `chat()`'s reasoning level; left out, the model's default.
- `system`: a system prompt for every request (URL-encoded); left out, none.
- `tools`: `lofi-agent` for Lofi Agent's tool list; left out, the MCP servers' (above).
- `runs`: runs of each prompt, 4 by default.
- `cases`: some of the prompts, `?cases=hello,time`.
- `notes`: `1` logs each run's thinking too, a `NOTES` line after its `CASE` line with each step's reasoning, in the `CASE` line's order: an opening turn's steps first, and a step that failed or timed out with what it wrote before it did.
- `queue`: more runs after this one, one at a time: queries separated by `;`, each URL-encoded.

Runs on one machine share its GPU and CPU, so run them one at a time when comparing times.

## Running it in an app (AFM, ML Kit)

Apple's model runs only in an app with the afm package's native side: lofi-agent's Electron build on a Mac, its Capacitor build on an iPhone or iPad. Android's Gemini Nano runs only in an app with the mlkit package's native side: lofi-agent's Capacitor build on an Android phone (`adapter=mlkit`). `inject.mjs` runs the suite inside the app's own page and prints its lines the same way:

```sh
node evals/tool-calling/inject.mjs <webSocketDebuggerUrl> [query]
```

The query is the page's (`adapter=afm` by default; `runs`, `cases`).

- **Electron:** start the app with `--remote-debugging-port=9229`; `curl -s localhost:9229/json` lists its page.
- **iPhone or iPad** (a debug build, over USB, Web Inspector on): `ios_webkit_debug_proxy -c <udid>:9333 --no-frontend`; `curl -s localhost:9333/json` lists the app's page (`capacitor://localhost`).
- **Android phone** (a debug build, over USB, the app open and in front: ML Kit answers only the foreground app): `adb shell cat /proc/net/unix | grep webview_devtools_remote` names the app's socket, `adb forward tcp:9477 localabstract:webview_devtools_remote_<pid>` forwards it, and `curl -s localhost:9477/json` lists the app's page (`https://localhost`). Pass `adapter=mlkit` (and `stage=preview` or `preference=fast` for another of ML Kit's models).

## The suite's own tests

```sh
node --test evals/tool-calling/suite.test.mjs
```

They run the suite on made-up adapters: every tool call of a reply gets its result, a reply that never comes ends at the step's limit, and a reply of nothing isn't an answer.

## Adding an adapter

Add its factory to `ADAPTERS` in `run.ts`; an adapter that starts its own worker (`new URL("./worker.js", import.meta.url)`) also needs its worker in `serve.mjs`. `runSuite` in `suite.ts` takes any TanStack AI text adapter.
