# @tanstack-ai-browser/prompt-api

A [TanStack AI](https://tanstack.com/ai) adapter for the browser's built-in language model, through the [Prompt API](https://developer.chrome.com/docs/ai/prompt-api) (`LanguageModel`): Gemini Nano in Chrome, Aion-1.1-Instruct in Edge. The browser downloads the model once for every site and runs it on the device; the page downloads nothing and nothing leaves the device.

```sh
npm install @tanstack-ai-browser/prompt-api @tanstack/ai
```

```ts
import { chat } from "@tanstack/ai"
import { promptApiText } from "@tanstack-ai-browser/prompt-api"

const adapter = promptApiText()
if ((await adapter.availability()) !== "unavailable") {
  const stream = chat({ adapter, messages, threadId, tools })
}
```

The root has `promptApiText(config?)` (or `promptApiText("text", config?)`: the model is whichever the browser has, so naming it is optional), `PromptApiTextAdapter` and the types `PromptApiConfig`, `PromptApiTextModelOptions`, `Availability` and `DownloadProgressCallback`. It also has the catalog: `PROMPT_API_CHAT_MODELS` (one model, `"text"`: whichever the browser provides), `PROMPT_API_MODEL_META` and `PROMPT_API_MODEL_REASONING` (the model's reasoning levels, for `supportedReasoningLevels()`), with the types `PromptApiChatModel`, `PromptApiModelMeta` and `PromptApiModelReasoningByName`.

The Prompt API is in desktop Chrome and Edge (tested in Chrome 156, where web pages have it without flags), on devices with enough memory, GPU and disk (Chrome asks for 22 GB free and either a GPU with more than 4 GB or 16 GB of RAM). It isn't in Web Workers, and a cross-origin iframe needs `allow="language-model"`.

## The model

- `adapter.availability()` is the browser's own `LanguageModel.availability()` for the adapter's `languages` and `inputs`: `"available"`, `"downloadable"`, `"downloading"` or `"unavailable"` (no Prompt API, or the device can't run it). Give the adapter `inputs: ["image"]` or `["audio"]` if users send them (audio needs a GPU).
- `adapter.availableInputModalities()` resolves to the kinds of input the browser's model takes here (`"text"`, `"image"`, `"audio"`): each kind `LanguageModel.availability()` doesn't call `"unavailable"` for the adapter's `languages`, asked one kind at a time. `inputModalities` lists what the Prompt API can take; this says what this device can, so offer attachments by it. Empty where there's no model.
- `adapter.create({ onDownloadProgress?, signal? }?)` downloads the model if it isn't on the device and starts it, with the download's progress, 0 to 1, then 1 once it's ready (the config's `onDownloadProgress` hears it too). Chrome wants a click on the page before it downloads, so call it from the click that turns the model on. `chat()` doesn't need it: its first session does the same. Aborting `signal` aborts the browser's `create()`.
- `onContextOverflow` in the config is called when a thread's session, or a clone the adapter prompts in its place, overflows its context window (the session's `contextoverflow` event); Chrome then drops the oldest messages after the system prompt.
- `adapter.contextUsage(threadId?)` and `adapter.contextWindow(threadId?)` resolve to the tokens a thread's session holds (the system prompt, the tools and the conversation so far) and the tokens it can hold: the session's own `contextUsage` and `contextWindow`. The thread is `chat()`'s `threadId` (or its `promptCache.key`); left out, the thread used last. `undefined` where the thread keeps no session (see Sessions).
- Whitespace at the end of a reply or its notes isn't streamed: each piece's trailing whitespace is held back until more text follows, so the blank lines Gemini Nano ends most of what it writes with (`\n\n\n\n`) never reach the app. Whitespace between words streams as written, with the word after it. The reply reads the notes as the model wrote them.
- Token usage: the Prompt API reports none, so the adapter derives it from the session's own counts and sends it with a reply's end (`RUN_FINISHED`, and a structured answer's `usage`). The prompt's tokens are what the session held before the prompt plus the new messages as the session measures them (`measureContextUsage`); what a thread's kept session held is reported as cached, since it doesn't read it again. The reply's are its text measured the same way, less an empty message's count (the turn markers a session counts around any message), so a step that stops at a tool call is counted too. In Chrome 157 that count equals the number of pieces the reply streams in. Where the browser can't measure, no usage is sent.
- `adapter.destroyThread(threadId)` closes one thread's session (its `threadId`, or its `promptCache.key`): for an app whose adapter outlives a chat, when the chat is deleted. A step under way in it goes on, and its session closes when the step ends.
- `adapter.destroy()` closes every thread's session (see Sessions); the browser keeps the model.

`languages` (`["en"]` by default) tells the model which languages to expect in and out; Chrome's model takes `en`, `es`, `ja`, `de` and `fr`. `modelOptions` takes what a session takes, with Chrome's names: `samplingMode` (`"most-predictable"` to `"most-creative"`; on web pages only in Chrome's Sampling Parameters origin trial), and `temperature` and `topK` (extensions only). The Prompt API has no output cap, nucleus sampling, penalties or stop sequences, so `modelOptions` has none. The model doesn't reason on its own; `chat({ reasoning: "high" })` has it draft working notes first (see Thinking).

## Sessions

Each thread (`chat()`'s `threadId`) keeps a session, created with the system prompt (and the tools, see below) as its initial prompt. A step sends it only the messages it doesn't hold yet: the user's next message, or a tool's result. If the conversation doesn't go on from what the session holds (an edited or regenerated message, a new system prompt or tool list, other sampling settings), the session is closed and a new one reads the whole conversation. The reply is asked of a clone of the thread's session, never of the session itself: Chrome keeps the prompt of a turn that's stopped (at a tool call, at the output cap, by an abort), though `contextUsage` doesn't count it, so a stopped turn would leave the question in the session and the next step would send it again. A reply that finishes goes on as the thread's session, and the one it was cloned from is closed; a stopped reply's clone is closed, and the next step sends that turn with the tool's result. Structured output is asked the same way.

A session holds its conversation in the model's memory, about 100 MB for 6,000 tokens in Chrome 156, and only `destroy()` frees it (a session that's just dropped keeps it for a while). Every thread keeps its session, as many as there are threads: Chrome sets no limit of its own (in Chrome 158 on a Mac, 30 sessions of 4,300 tokens each were open at once, each still holding its conversation, about 84 MB apiece). `destroyThread(threadId)` closes one, and `destroy()` closes them all.

## Tool calls

Pass tools to `chat({ tools })` as with any adapter; `chat()` runs them.

Where the browser has the Prompt API's own tool use (its `LanguageModelToolCall`, `LanguageModelToolSuccess` and `LanguageModelToolError` classes: Chrome with `chrome://flags/#prompt-api-tool-use`, which also switches Chrome to Gemma 4), the adapter uses it: the session declares the tools (`name`, `description` and `inputSchema`, as given), the system prompt is the caller's alone, and the model's calls come back as `tool-call` content. The turn runs to its end, so the session holds the calls; a turn can make several, each a tool call with the browser's `callId` (or the adapter's, where the browser gives none). Earlier calls go back as `tool-call` content and results as `tool-response` content: a `LanguageModelToolSuccess` with the tool's JSON output as an `object` (nulls left out, which Chrome refuses) or its text, or a `LanguageModelToolError` with the error.

Elsewhere (Chrome's default Gemini Nano, Edge's Aion-1.1-Instruct), the Prompt API has no tool use, so tools go by prompt. Before the caller's system prompt, the adapter puts the tools (compact JSON, a tool a line, without `description` where it's empty, nor a schema's `additionalProperties: false`, which the adapter enforces from the tool's own schema; a literal value in `const`, `enum`, `default` or `examples` is shown as it is) and their format, and nothing else:

````
# Tools
{"name":"get_weather","description":"Weather for a city","parameters":{ …the tool's input schema… }}

When a reply calls a tool, its very first characters are the `tool_call` fence: nothing comes before the call, and the reply to the user comes only after the tool’s result. Use the tool’s name and supply the arguments its schema requires. For a tool with no parameters, use an empty object:

```tool_call
{"name": "tool_name", "arguments": {}}
```

Call one tool at a time, in a ```tool_call fence that starts the reply: each tool’s result comes back in the next message.

…your system prompt…
````

It has no persona and no guidance on when to call a tool or how to answer: that's your system prompt's to say, as with a model whose chat template lists its tools. The example call names no parameters: shown `{"param1": "value1"}`, Gemini Nano copied it into calls to tools that have no such parameter. Results get a sentence and no example: shown a sample ` ```tool_result ` fence, Gemini Nano wrote that fence itself, with a result it made up, in place of the call. The sentence says a result comes back, a call at a time (told nothing of results, Gemini Nano stopped chaining one call after another's result), and spells the fence as the example opens (with the fence only named, Aion wrote its calls in a ` ```json ` fence). The call starts its reply, its very first characters the fence: told only to write it in a fence, Gemini Nano often wrote a sentence or its whole answer from memory before the call, and with that text in the conversation ahead of the tool's result it read later messages worse, and its text named and described things no tool had given it. Told only that the reply "starts with the call", it still wrote words before 24 of 25 calls (Chrome 158, thinking off, a system prompt asking for warm short replies, five opening requests); told its very first characters are the fence and the reply to the user comes after the result, before 6 of 28, all at "i need a good grixis commander?" (20 of 20 calls at the other four had nothing before them). It still wrote text first now and then, so whether a reply calls a tool is asked before it starts (below). Your system prompt comes last, the nearest to the conversation: after it, Gemini Nano read a follow-up that leaves its subject to the conversation ("can you add one?", after looking a card up) on its own and asked which one, against a system prompt telling it not to ask. The WebLLM adapter writes the same call format, and its prompt still ends with an example of a result.

Before each reply, a clone of the step's session that reads what the reply would is asked whether it calls a tool: its answer is held with `responseConstraint` to `{"reply_or_call_a_tool": "reply" | "call a tool"}`, and the schema is shown to the model, its key the question. The answer stands. "call a tool": the reply is a call to any of the tools, held to their schemas as `toolChoice: "required"` holds it, so no words come before it. "reply": the reply is text, streamed as written with no constraint, and no call in it is ever run. The call formats the tools block teaches (` ```tool_call `, ` ```tool_code `, `<tool_call>` and the like) end it, whatever they hold, and are never shown: told "reply" after a tool's result, Nano sometimes wrote another call all the same while its notes said nothing was left to do, and run, those calls did harm (an empty lookup, an undo of the card just added, a tool that doesn't exist). A reply that opens with one is asked again, of a clone that never read it, its first character held off a backtick or `<` (a pattern `responseConstraint`; asked without it where the browser refuses one). Other fences, ` ```json ` too, `[name(…)]` and all other Markdown are text. Without the question, Gemini Nano (Chrome 158, thinking off) wrote words before 2 of 35 calls in a deck builder's chats ("Hi", "what does thoughtseize do?", "can you add one?") and 7 of 35 in another run, whatever the tools block said. One was a made-up description of Dualcaster Mage, written before it looked the card up; 6 of 20 replays of that conversation repeated the made-up claims after the real result. With it, none of 86 calls had words before them, "Hi" got text in 21 of 21 chats with thinking off, and the tool-calling eval's lofi-agent suite passed 46 of 52 with thinking off (40 without) and 45 with thinking high (47 without). Asked for a tool's name or "none", Nano named a tool for "Hi"; asked yes or no, it called a tool for "Hi" too; held to a call or text from the first word with no question, it started with words it meant to follow with a call, couldn't, and the call was lost (30 of 52). The question adds about half a second before the first text (Mac, Chrome 158: "Hi" 0.94 s against 0.51 s; a reply after a tool's result 0.72 s against 0.17 s). Where the ask fails, the reply is as it would be without it, read for calls as below. Where the browser takes the question's schema but refuses the tools' (`NotSupportedError`, before any output), the call is asked for again without it and read out of the text; a call the step must make (`toolChoice`) isn't, and no other failure is asked again. In 74 chats of the deck builder (Mac, Chrome 158; thinking off and high, and the card question alone), no call format was shown and no words came before a call, against 6 shown in 42 chats before; 11 replies opened with a call format and were asked again, and 10 of those were the answer. The one that wasn't: told "reply" to "what does opt do?", it wrote "Let me look that up for you!" and nothing more. The lofi-agent suite passed 46 of 52 with thinking off and 49 with thinking high.

The reply streams as text until a ` ```tool_call ` fence starts (` ```tool-call `, ` ```tool_code `, `<tool_call>…</tool_call>`, `<|tool_call>…<tool_call|>`, `<|tool_call_start|>…<|tool_call_end|>` and a Python-style `[name(key="value")]` work too); the fence is held back, and the first one that closes with a call in it ends the reply: the generation stops (text after the fence, in the piece that closed it, is shown after the call), and the step ends with `TOOL_CALL_START`, `TOOL_CALL_ARGS`, `TOOL_CALL_END` and `RUN_FINISHED` `finishReason: "tool_calls"`. One call per step. A call reads `name` and `arguments` (or `parameters`), as an object or a JSON string; Python-style calls (maybe in `print(…)`, positional arguments taking the parameters in the schema's order, the required ones first) and `call:name{key:value}` are read too. A JSON call short of closing brackets gets them added, and nothing else: Gemini Nano leaves off a nested call's last `}`. A body is read a line at a time only when every line that isn't blank is JSON on its own, so the JSON on one line of anything else (a call nested in another's arguments, or a Python-style call's argument) is never the call; a body that is neither is a Python-style or `call:name{` call, or text. Only a whole body is repaired, never one of its lines on its own, and not one that ends in a comma, a key or a string, which was going on. Nor is a fence the adapter cut off at `maxOutputTokens` or a thinking budget, where `"days": 10` could have stopped at `"days": 1`. A closing delimiter inside a JSON string doesn't close the fence (a call's argument can hold `</tool_call>` or three backticks), nor does a `)]` inside a quoted argument close a Python-style call. A call reads the same however the stream is cut into pieces: a lone `[` is held back until it's clear whether a Python-style call starts. A fence without a call to one of the tools is shown as text and the reply goes on. A fence still open when the reply ends is the call if it holds a whole one (Edge's Aion ends its reply without closing the fence), else text; other code fences are text.

A reply without working notes that writes a call is the model's as written. Three calls get their arguments asked for again, of the step's own session (a clone of it): the one that read the system prompt, the tools and the conversation, prompted as a step without notes is, its reply held with `responseConstraint` to a call to that tool (as a named `toolChoice` holds it, below). The tool stays the one the model chose, and no other session, without the system prompt, ever writes an argument.

- A call written after working notes (Thinking, below). Gemini Nano (Chrome 158), in a deck builder's three-turn chat ("Hi", "what does thoughtseize do?", "can you add one?"), chose the right tool for the follow-up but its notes read "one" as "any card", and the call followed them.
- A ` ```tool_call ` fence whose JSON can't be read but opens with the name of one of the step's tools (`{"name": "add_cards", …`), and that is all the reply writes (it's held back until the reply ends, so a malformed example in an explanation stays text however the stream is cut). Gemini Nano wrote the right card for "can you add one?", then keys from another tool and a stray `]`, and the call was lost as text. Where the ask fails, the fence is the reply's text, as any fence without a call is. A session no thread keeps (`promptCache` retention `"none"`, or a second step on a busy thread) was asked itself and holds its reply, so a new session, made as it was with the system prompt and the tools, reads the whole step for the ask: the same call is recovered whatever the retention.
- A call whose arguments its tool's schema refuses (`validateJsonSchema`, the check `chat()` makes) only because a property the schema requires is missing, or a key it doesn't allow is there that another of the step's tools declares, at the arguments' top level. `chat()` can't repair such a call, only refuse it. Gemini Nano, its thinking off, wrote `lookup_mtg_cards_by_name` with `{}` for "what does thoughtseize do?" though the schema required `card_names`, and wrote `add_cards_to_deck` with the right `cards` and another tool's `from` and `to`, which its schema (`additionalProperties: false`) doesn't allow. Without notes, the ask is held to the tool's whole schema with each property the check found nothing wrong with pinned to its value (`const`, in an `allOf` beside the schema's own), so references, conditions and `patternProperties` keep their meaning, and the model can't write over a supplied `deck` while filling a missing `count`. The rest comes from the answer: under `additionalProperties: false` it can't hold `from` or `to`, so that call comes back with its `cards` alone. The call keeps its sound properties, and changes only where the result passes the tool's schema. Any other issue leaves the call as written, for `chat()`'s own input repair, which is deterministic, and its check, which sends the model what it can't repair. Asked again, the model wrote 4 for a count `chat()` makes 1 from `"1"`, wrote an `action` where `chat()` takes out a `null` for an optional one, and replaced the cards a call named where one card's `quantity` was wrong, where there were too few cards, or where the arguments were the array of cards alone, not an object. Under a schema closed with `additionalProperties: false`, a misspelled key was renamed and any other undeclared key went before this (below). After notes, the whole call is asked for, as above.

What the ask writes is the step's: it stays within what `maxOutputTokens` leaves after the notes and the reply (an ask the cap stops changes nothing), and it counts in the step's completion tokens, as far as it got where it fails. What the ask reads counts in the prompt tokens: its prompt, and the system prompt again where a new session was made for it.

An earlier version wrote every call's arguments again in a session of its own, with no system prompt: that put right more of the wrong cards, but wrote over arguments only the system prompt settles ("the sideboard", 12 times of 12). Given the system prompt, in its ask or as its own, that session named another card in 7 of 24 adds, against none without it.

Every call read from the text has its arguments as its tool's schema allows them (`declaredArguments`, from `@tanstack-ai-browser/shared`, which every adapter in this repo applies the same way). At every level the schema closes with `additionalProperties: false` (its `properties`, `patternProperties`, an `additionalProperties` schema, `items`, `prefixItems`, a tuple's `additionalItems` and `allOf`; not `anyOf`, `oneOf` or `$ref`, where which branch a value takes isn't known):

1. A declared key (in `properties`, or matching a `patternProperties` pattern) stays.
2. An undeclared key that clearly means exactly one declared property becomes that property, where the call doesn't set it already: the same without case, `_` or `-` (`card_name` becomes `cardName`), or a small typo, within an edit distance of 2 of a property name of 4 or more letters (`baord` becomes `board`). A key near two properties is not renamed.
3. Every other undeclared key goes: Gemini Nano made up `{"cardName": "Brainstorm", "cardQuantity": 1}` for a tool that takes no arguments, and, kept, the card went back in its history; it also copied the schema's `"required": ["edits"]` into a call beside the right `edits`, which the schema's check refused whole.

So under a closed schema, another tool's key (the `from` and `to` above) goes before the check, and only a missing property is asked again. Otherwise, where the ask fails, the call is emitted as written. A schema that doesn't close keeps every key. `chat()` checks the tool's name and arguments, and reports a bad call back to the model as the tool's result. The reply stopped at the call was a clone's, so the thread's session holds nothing of the step, and the next step sends the call along with its result. So does a call read at the reply's end (in a fence the reply left open, which needed its closing brackets, or one that lost keys its schema rules out): its clone holds it as the model wrote it, not as read and without the call's id, so the clone is closed and the next step sends the call as read.

In later steps the model sees its earlier calls as JSON lines in a ` ```tool_call ` fence (`{"name", "arguments"}`), and the results as a user message with a ` ```tool_result ` fence, one line per result: `{"name", "result", "error"}`, where `result` is the tool's JSON output (or its text, or the error message) and `error` is a boolean. Neither shows a call's id: shown ids, Gemini Nano wrote an `"id"` into a call's arguments, which a schema without other keys refuses. Where one tool is called more than once in a message (a history from another model), each of its result lines also has the call's `arguments`, which tell the results apart, and where two of those calls have the same arguments, `call`: the call's place in the message (1 for the first). A step that brings results then asks for the reply with `Now reply.`, the ask of a step with thinking (below): without it, Gemini Nano read the results as the user speaking and called one tool after another. The ask goes to a clone of the thread's session, which reads the step's messages (`append()`) and holds no ask; where the browser has no `append()`, the clone reads them itself. A session no thread keeps (`promptCache` retention `"none"`, or a second step on a busy thread) is asked itself, with no clone. `toolChoice: "none"` leaves the tools out.

`toolChoice: "required"` or a named tool makes the step's reply the call itself. A named tool that isn't one of the step's `tools` (a middleware changed them, say) fails the step with an error before anything is asked: there is no tool to hold the reply to. The reply is held, with the Prompt API's `responseConstraint`, to a call's JSON (`{"name", "arguments"}`) whose arguments follow the tool's own schema, its local references (`"$ref": "#/$defs/…"`) pointing where the schema now sits (not inside a schema with its own `$id`, nor in `const`, `enum`, `default` or `examples` data). A reference to a named anchor (`"$ref": "#Label"`, for `"$anchor": "Label"`) becomes a pointer to the schema that tool gave the name (its keys escaped as a pointer's, then as a URI fragment's), and the anchors are left out, so two tools can each name a `Label`. With `"required"` it can be a call to any of the tools, and with a named tool only that one, which is also the only tool the system prompt shows. The JSON isn't streamed as text: the step ends with the call, as one in a fence does, and the next step sends it. With thinking, the notes come first, and the call is the reply to them: a call the notes write themselves, which nothing held to a schema, isn't the step's (the notes end before it, as they do before any call they write). A call that `maxOutputTokens` stops is no call (`finishReason: "length"`). With the browser's own tool use (above), the browser decides, and no call is forced.

## Thinking

The browser's model doesn't reason on its own. With `chat({ reasoning: "high" })` the adapter has it think first: each step drafts working notes, streamed as reasoning (the `REASONING_*` events), then replies with the notes in hand. It's off unless asked for. The levels are `"off"` and `"high"`, and any other level of thinking is taken as `"high"`.

```ts
chat({ adapter, threadId, messages, tools, reasoning: "high" })
chat({
  adapter,
  threadId,
  messages,
  tools,
  reasoning: { level: "high", budgetTokens: 200 }
})
```

A step with thinking is two prompts, each to a clone of the thread's session, laid out as the afm adapter's are, with its labels:

1. The draft. At the user's message, one user message holds the instruction and, under it, the message:

   ```
   Instructions:
   Write notes for yourself, not to the user, before replying to the user's message below: what they're asking, naming from the conversation anything it refers to without naming, what your instructions say to do about it, and what you will do: does that take a tool or just a reply? Don't call tools or write the reply yet.

   Message:
   <the user's message>
   ```

   After a tool's result the instruction comes after the results, alone: "Now write notes for yourself, not to the user, before replying to the user's latest message: what the tool results above tell you, and whether the message asks for anything not yet done. Don't call tools or write the reply yet."

   The notes name what the message leaves to the conversation, and what your instructions say about it: asked only what the user is asking, Gemini Nano noted a follow-up ("can you add one?") on its own and planned to ask what was meant, against a system prompt that said not to. After a result, asked "what to do next", it went on to more calls after a result that had answered the question.

   A message that follows a conversation is first asked what it refers to there, on its own: a clone prompted with the message as it is, its answer held with `responseConstraint` to `{"what_in_the_conversation_the_message_refers_to": "…"}` (the schema kept out of the prompt). Where the conversation before the message holds the answer as a whole mention (in its messages, its calls' arguments or its tools' results, whatever the case, but not inside another word: "Opt" isn't in "a good option"), it goes under the message in the draft's prompt, and so in the reply's, spelled as the conversation spells it (as answered, where the conversation has that spelling; else its one other spelling; where it has two, "config.json" and "CONFIG.json", nothing goes):

   ```
   Message:
   can you add one?

   It refers to:
   Thoughtseize
   ```

   The notes' own ask wasn't enough: at "can you add one?" after a card's lookup, Gemini Nano's notes said to ask which card, while asked alone it named the card (15 times in 16). An answer the conversation doesn't hold is dropped: where the message refers to nothing earlier, the model fills the field with a tool's name or the message's topic (`get_my_location`, after "hi", for the weather where the user is), and under "It refers to:" that once became a call of the wrong tool. The ask is one more short prompt at each such message (1.4 s at the median in Chrome 158 on a Mac), what it writes counts in the step's completion tokens and toward `maxOutputTokens`, and an ask a runaway of whitespace stops hands nothing on. Each piece the ask writes counts toward `maxOutputTokens` as it arrives, however the ask ends (answered, stopped by a runaway, failed): the notes and the reply get only what's left, and an ask whose pieces reach the cap ends the step there, with finish reason `length`. No notes, reply or call follow, and the step's prompt tokens count no draft. The ask is optional: where it fails (a browser without `responseConstraint`), the step goes on without a reference; the caller's abort and `destroy()` still end it.

2. The reply. At the user's message, the draft's prompt, the notes as the model's own turn, and the user's message again, as a step without notes is prompted. After a tool's result, a user message hands the notes back and asks for it:

   ```
   Notes:
   <the notes>
   Now reply.
   ```

Gemini Nano (Chrome 158), in a deck builder's three-turn chat ("Hi", "what does thoughtseize do?", "can you add one?") with thinking on, went right all through in 8 of 20 chats laid out this way, against 3 of 20 with the message its own turn, the instruction after it and the notes handed back. Its "Hi" called no tool in 20 of 20. With thinking off it went right in 12 of 20, so for that chat thinking still costs. With the ask of what a message refers to, in 30 chats each run side by side, it made the one right add at "can you add one?" in 21, against 13 without; right all through, 19 against 10.

The thread's session reads the step's messages once (`append()`), up to the user's message, which goes in the two prompts. It holds neither the instruction nor the notes: what it has read stays cached from turn to turn, and a later turn doesn't read earlier notes. Where the browser has no `append()`, each clone reads the step's messages itself.

A turn's notes stay for the turn. A step that brings a tool's results reads the notes of the turn's earlier steps, as the model's own turn after its own messages, before the draft's instruction (as a user message labelled `Notes:`, Gemini Nano once took them for the user's latest message). Its reply reads only the notes that draft wrote: given the earlier plans too ("I need the weather tool"), Gemini Nano called the tool again after its latest notes said the answer was in hand. No step reads an earlier step's instruction, which only ever went to a clone.

- A tool call the model writes in its draft is the step's call: the notes end before it, and no reply is asked for. The step after the tool's result drafts again, about the result.
- `budgetTokens` stops the notes after that many streamed pieces (a token each in Chrome 157), and the reply follows. A budget of 0 is no thinking. `maxOutputTokens` covers the notes and the reply together.
- A call written after the notes gets its arguments asked for again without them (Tool calls, above).
- The notes' tokens are in the step's usage, as `completionTokensDetails.reasoningTokens`.

A structured answer (`chat({ outputSchema, reasoning: "high" })`) thinks first too: a clone drafts the notes, streamed as reasoning, and another answers under the schema with the notes in hand, asked for as a reply is. Its instruction, after the step's messages, asks for the reasoning itself and says nothing of tools: "The message above is from the user. Before replying to it, reason through the answer itself, step by step, in a few sentences, and end with the answer you'll give and why. Write only that. Don't write the reply yet." On eight questions with one right answer each, five times each, Gemini Nano answered 34 of 40 right this way, against 27 asked how it would work the answer out and 25 without thinking. `maxOutputTokens` covers the notes and the answer together, and notes that reach it fail with the code `length`.

## Structured output

`chat({ outputSchema })` prompts the thread's session once under the Prompt API's `responseConstraint`, with the schema as given, which Chrome holds the reply to; the result is parsed as JSON. A schema Chrome can't enforce fails with Chrome's error. With `reasoning: "high"`, working notes are drafted first and the answer is two prompts (see Thinking).

### Runaway whitespace

JSON allows any whitespace between its tokens. So when the schema forbids what the model wants to write next (closing an array before its `minItems`, say), Gemini Nano can write spaces and newlines until Chrome stops it: one call took 171 s. The adapter reads the answer as it streams, and stops it once it writes more than 64 characters of whitespace outside a string, which no answer needs. It asks again once, of a new clone of the thread's session, then fails with the code `runaway`.

### An output cap

The Prompt API has no cap on a reply's length. `maxOutputTokens` (the adapter's, for every call, or a call's `modelOptions`) stops a reply once it has streamed that many pieces: a token each in Chrome 157, and never less than one, so a reply never stops before the cap. (The session's own count can't be used mid-reply: Chrome runs one model call at a time, so a count waits for the reply to end.) A reply stopped there finishes with `finishReason: "length"`; a structured answer, whose JSON is then cut short, fails with the code `length`.

```ts
const adapter = promptApiText({ maxOutputTokens: 512 }) // every call
chat({ adapter, threadId, messages, modelOptions: { maxOutputTokens: 64 } }) // this call
```

### Leaving the schema out of the input

By default Chrome also writes a description of the schema into the model's input, on every call. `omitResponseConstraintInput: true` leaves it out: Chrome still holds the reply to the schema, but the model doesn't read it. It's off by default.

```ts
const adapter = promptApiText({ omitResponseConstraintInput: true }) // every call
chat({
  adapter,
  threadId,
  messages,
  outputSchema,
  modelOptions: { omitResponseConstraintInput: false }
}) // this call: back on
```

Use it for large schemas, or ones made per message (an enum of the user's own words, say), when the prompt already describes the JSON it wants: it saves those tokens on every call. The tradeoff: the model doesn't see the schema's field names or allowed values unless the prompt states them. The option is sent only with a schema, and a Chrome that doesn't know it ignores it. Usage counts what the model reads, so `promptTokens` shows the difference.

## Images and audio

User messages can carry images and audio (TanStack AI's `image` and `audio` parts, as base64 data or a URL); they're loaded into Blobs, and the session is created expecting them. A URL from another site needs CORS. The model can't write images or audio, and it can't read video or documents.

## Errors and aborts

A failure ends the stream with `RUN_ERROR` carrying the error's own message (the Prompt API's `DOMException`s: `NotAllowedError` when Chrome wants a click before the download, `QuotaExceededError` for a conversation too long for the model…). Aborting the request (`abortController` or `request.signal`) stops the generation and ends the stream with `RUN_ERROR` (`code: "aborted"`); the thread keeps its session. No token usage is reported.

**Status:** early (0.0.x); the API may change, and so does the Prompt API. See the [repository README](https://github.com/daveycodez/tanstack-ai-browser#readme).
