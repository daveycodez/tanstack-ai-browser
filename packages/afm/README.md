# @tanstack-ai-browser/afm

A [TanStack AI](https://tanstack.com/ai) adapter for Apple's on-device Foundation Model (AFM), the model behind Apple Intelligence, through Apple's Foundation Models framework itself. It ships as a Capacitor plugin for iOS and as `serveAfm()` for Electron on macOS; any other host (Tauri, say) can stand in.

Tool calling is the framework's own. The model's arguments always fit each tool's schema, and it can call several tools at once. The instructions are your system prompts as given: the adapter adds nothing on when to call tools, so say that in your system prompt. Without any word on it, Apple's smaller models call tools for greetings and stories too. `toolChoice: "required"` (or a named tool) makes the model call one: from iOS/macOS 27 the framework holds it to a call, and before 27, which has no tool-calling mode, the step's answer is the call itself, held to the offered tools' schemas. When it calls a tool, the native response waits; `chat()` runs the tool (approvals included) and the adapter hands the result back to the same response, without the model reading the conversation again. The response goes on in the tool choice of the step that hands the results back: required for the step that made the calls, then auto, it can answer. Before iOS/macOS 27, a tool that takes no arguments (an input schema with no properties, or none) is given one optional string property, `name`: AFM 2 Core (an iPad on iOS 26) writes a call to a tool with no properties as an object it can't close, and the framework failed to decode it in 13 runs of 13. It writes a key all the same. With a prompt that says to call a tool "with its name", a `""` key failed 6 times in 6 (it wrote the name with no key), while `name` and `input` each decoded 6 of 6 and a greeting called no tool. Asked to undo, `name` picked the undo tool 4 times in 5, and `input` 2. The call reaches `chat()` with `{}`. From iOS/macOS 27 such a tool is sent as it is.

## Requirements

- iOS 26 or later on a device with Apple Intelligence (iPhone 15 Pro and later), with Apple Intelligence turned on. The iOS Simulator uses the Mac's model.
- Capacitor 9 with Swift Package Manager.

## Install

```sh
npm install @tanstack-ai-browser/afm @tanstack/ai @capacitor/core
npx cap sync ios
```

## Use

```ts
import { chat } from "@tanstack/ai"
import { afmText } from "@tanstack-ai-browser/afm"

const adapter = afmText()
if ((await adapter.availability()) === "available") {
  // One threadId per conversation: its follow-ups reuse the same native session.
  const stream = chat({ adapter, threadId, messages, tools })
}
```

`availability()` is `"available"`, `"downloading"` while Apple Intelligence gets its model, or `"unavailable"` (an older OS, an ineligible device, or Apple Intelligence turned off). `contextSize()` is the tokens a session holds (iOS/macOS 26.0 and later).

`variant()` says which Apple model runs, checked natively as Apple's guide [Detecting available Apple Foundation Models](https://developer.apple.com/documentation/foundationmodels/detecting-available-apple-foundation-models) does: AFM 3 Core or AFM 3 Core Advanced on 27 (depending on the device), AFM 2.1 Core on 26.4 and later, AFM 2 Core before. It resolves to one of `SystemLanguageModel.Variant`'s constants, so it compares like Swift's `==`, or to `undefined` where the model can't run:

```ts
import { afmText, SystemLanguageModel } from "@tanstack-ai-browser/afm"

const variant = await afmText().variant()
variant === SystemLanguageModel.Variant.coreAdvanced3 // true on an M3 Ultra Mac on macOS 27
variant?.displayName // "AFM 3 Core Advanced", for showing the name
```

The constants are Apple's `core3` and `coreAdvanced3`, and `core2_1` and `core2` from the guide's table, which Swift has no constants for. A variant newer than these comes with its own `displayName`, the same object each time.

A step's tool calls reach `chat()` in the order the model wrote them, whether it made them natively (the framework runs a batch's tools at once, so their order is taken from its transcript) or wrote them out as text. `chat()` runs one step's calls in parallel by default: calls that depend on each other ("add a card, then remove it") need `toolExecution: "sequential"`, or the second can finish first.

Each thread (`threadId`) keeps a native session, so a follow-up message only sends that message. Every thread keeps its own, however many: on a Mac (macOS 27.2) and an iPhone 16 Pro Max (AFM 3 Core), 64 threads at once, each waiting on its own tool call, each went on in its own session and recalled its own code word; an iPad (AFM 2 Core) kept its 64 sessions too. `adapter.destroyThread(threadId)` ends one thread's session, for an app whose adapter outlives a chat, when the chat is deleted (a step under way in it goes on, from its first moment to its last, and its session ends when the step does). `destroy()` ends them all. A conversation no session holds (a new adapter, or results for only some of a step's calls) gets a new session made from its messages, prompted with the last one. One that ends in a tool's results, with no message to prompt it with, is prompted by what its step may do. Without working notes, a step that may reply is asked for its reply with `(the tool's results are above)` from iOS/macOS 27, and with nothing before; a step that must call a tool (`toolChoice: "required"` or a named tool) is prompted with nothing from iOS/macOS 27, and before holds the calls and results as text (below), prompted with the user's message and the calls and results after it. Asked for a reply, AFM 3 Core's agents in an app (an iPhone 16 Pro Max) acted on the last result over the request: after a read of a deck's name, a card agent set the deck's new name as its commander 5 times in 6. With working notes (see Thinking), the step drafts its notes first and is then asked `Now reply.`, whatever its tool choice. Before iOS/macOS 27, which has no tool-calling mode, a session that offers no tools (none given, `toolChoice: "none"`, or a structured answer) holds the conversation's tool calls and results as text: each result is the user's text, joined to the user's message before it, and a call with no text of its own is left out. Held as calls, with no tool to call, AFM 2 Core (an iPad on iOS 26) answered "null" after a lookup's result 17 times in 18, or the framework failed to decode the call it began; with the same content as text it answered 6 times in 6, and 28 in 28 through the adapter. A step that must call a tool (`toolChoice: "required"` or a named tool) holds them as text too, its tools still offered. Held as calls, after a call to a tool named `mutateDeckCards`, AFM 2 Core picked the offered `mutateCommander` over `removeCards` for "add a Force of Will then remove it", made the call natively instead of answering the call's schema, and the framework failed with GenerationError -1 (GenerativeError 6010000) 5 times in 15; as text, it called `removeCards` 15 times in 15, with no error. From iOS/macOS 27 they stay calls. Across six cases (weather, cart, email, reminder, event, a lookup to chain), 3 runs each with an app's system prompt and without, the reply prompt (as `(The tool's results are above.)`) got 23 good replies of 36 on an iPhone 16 Pro Max and 33 on a Mac, against 13 and 29 with nothing; on an iPad (AFM 2 Core, iOS 26), nothing got 30 and the words 19. `(Now reply.)` sent an email again 6 times in 6 on the Mac, and `(Reply to the user.)` sent emails no one asked for 13 times. Structured output (`chat({ outputSchema })`) is held to the schema by the framework, and comes back as the framework wrote it.

Apple's model doesn't write an object's properties in the order the schema declares them: it picks a different order on each call, for schemas made at run time and for `@Generable` types alike, and it may leave some out. When a value depends on order or on another value (a tag for each word of a sentence, in sentence order), an array in your schema works better, since its items are written one after another: on a six-word tagging test, an object keyed by word got 5 of 18 tags right, and an array of `{ word, tag }` items 16 of 18. DeckGen's card search, written that way, went from 23–25 of 41 searches right to 35 of 40.

Apple writes a structured answer's schema into the model's prompt, after the instructions: about as many tokens as the schema is long, on every call. `includeSchemaInPrompt: false` (the adapter's, or a request's `modelOptions`) leaves it out. The framework still holds the answer to the schema, but the model doesn't read its field names, allowed values or value descriptions, so the prompt should name them, as prompts for models that never see a schema do anyway. On a small schema, the prompt went from 238 tokens to 86.

Each structured answer runs in a session of its own, so Apple reads the instructions each time. What Apple has read is kept per session and, it seems, only for the session used last. A session reused for the next call would carry the previous call's messages into it, and one prewarmed ahead of the call (`prewarm(promptPrefix:)`) saves time only when there's idle time to prewarm in: with a 2,400-token system prompt, 2.8 s became 1.1–2.0 s after a second of idle time, 2.4 s back to back, and alternating two system prompts back to back, prewarmed sessions were never reused and every call got slower. So the adapter keeps no spare sessions.

An enum written as a `oneOf` of constants is the framework's enum of those values. Apple's framework has no description for each value, so a value's `description` doesn't reach the model: say what the values mean in the property's own description or the prompt.

The framework holds the model to what its schema can express, but it has let answers through with required properties missing and fewer items than `minItems`, and the adapter returns the answer as the framework wrote it: check it with a Standard Schema validator (`chat()` does, for one) where it matters. A structured answer cut off by `maximumResponseTokens` fails with the code `length` ("The answer passed maximumResponseTokens (N) before it was complete"), as the Prompt API adapter's capped answer does. iOS/macOS 26 throws a decoding failure there, and 27 closes the cut-off JSON and returns it, which the adapter spots by its output reaching the cap. A required property that may be null is optional to the framework, so the model may leave it out. A tuple (`prefixItems`) is asked for as items of any of its positions' schemas, as many as `minItems` and `maxItems` (or `items: false`) allow: the framework has no positions.

### Sampling

`sampling` sets how responses pick their tokens: `"greedy"` (always the likeliest, so the same prompt gives the same answer), `{ topK, seed? }` or `{ topP, seed? }`. Left out, Apple's default applies.

```ts
const adapter = afmText({ sampling: "greedy" }) // every response
chat({ adapter, threadId, messages, modelOptions: { sampling: { topK: 40 } } }) // this one
```

Greedy steadies short answers such as structured output's small enums (on the same tagging test, the array form went from 16 to 18 of 18), but it can't make up for a schema whose order is wrong.

### Guardrails

Apple's default guardrails can block ordinary text that sounds unsafe out of context, such as a card game's card names ("add 2 Searing Blood", "swap the Shocks for Play with Fire"), with a `guardrailViolation` error. `guardrails: "permissiveContentTransformations"` relaxes them:

```ts
const adapter = afmText({ guardrails: "permissiveContentTransformations" })
```

A request's `modelOptions.guardrails` overrides the adapter's, and in Electron `serveAfm({ guardrails })` sets them for every page that names none. `"default"` is the default.

Apple's permissive guardrails cover text responses only: anything else, such as structured output (`chat({ outputSchema })`) and tool calls' arguments, gets the default guardrails. So with the permissive guardrails, a structured answer they refuse is asked for once more as text: the same prompt, then "Reply with JSON only, and nothing else, in this shape:" with the answer's outline (`{"move": "…"}`), and "It must fit this JSON Schema:" with the schema, in a session of its own. (Given the schema alone, AFM 2 Core wrote the schema back as its answer.) The answer is read out of the text and checked against the schema, and one that doesn't fit isn't returned: the refusal stands, as it does where the text is refused too. (AFM 2 Core on iOS 26, asked for a chess move as one of the legal ones, was refused 32 of 52 times on turns it had been refused before; asked for the same move as text, none of 51.) It doesn't help where the prompt itself is refused: that fails as text too.

At times the model makes the same tool calls over and over in one response: AFM 3 Core on an iPhone made 695, all but the first to `undo`, until the context was full 153 seconds later, with nothing sent, since a batch of calls comes once it's whole. While a batch is being written, 24 calls in a row that repeat earlier ones of it (name and arguments) end the response, and the step makes each different call once, in the order the model first made them. That's for one call, or several to tools without parameters. `chat()` runs the rest of a batch when it turns one call away, so several calls with arguments among them aren't made: one could be turned away by a rule the adapter can't see (zod's `refine`). Nor is a call that doesn't fit its tool's JSON Schema. A tool without parameters can have such a rule too (a `refine` on an empty object); its calls are then made as they would be in a batch the model wrote itself, the rest running if one is turned away. Then a step with no text sent is asked for once more, and one with text, or that does it again, fails with the code `repeatedCalls`. Large tool inputs, calls with inputs of their own, and a batch that ends by itself are made as they are. (On iOS/macOS 27; not checked on 26.) A reply that fills the context with no text and no call sent in its step is asked for once more, in a new session holding the same conversation, and fails with the framework's code if it does it again. Structured output isn't asked again for this.

A response that sends nothing for a minute is stopped: an agent step of an app on an iPhone (AFM 3 Core) that had to call its one tool at times sent nothing at all, no call and no error, for over five minutes. One call whose arguments run on is as silent as a batch that does (guided generation doesn't bound an integer's digits: on a Mac, the model wrote a 51-digit quantity as `1e+50`), and a full context takes minutes to end it. A step with no text sent is then asked for once more, in a new session holding the same conversation, and one with text, or that sends nothing again, fails with the code `stalled`. Its message says what the response was doing when it was stopped (on iOS/macOS 27): how many tokens it had written, and the call it was writing, with how many characters of arguments it had written. What the arguments say isn't in the message or the warning: it goes only to the logger's `provider` category, which is off unless turned on. Notes that stop coming leave the step to reply without them, and structured output fails with `stalled`. A stopped response stops writing at once, and the model is free for the next request. A native side that doesn't answer at all, when a response is started, a tool's result is sent or the model's availability is asked, is given the same time, and a request stopped by its caller stops at once. `stallTimeout` (an adapter option, in milliseconds; 60,000 by default, 0 for none) sets how long that is: tool calls and structured answers come once they're whole, so it should be longer than the model takes to write the longest one.

At times the system's model service fails a response for no reason the framework names: Apple's generic "LanguageModelError error -1", over the service's own error (ModelManagerServices' ModelManagerError 1041, on an iPhone, for a reply whose test then passed 8 times in 8). Such an error, one that is none of the framework's own cases, has the code `systemError`, with its `domain`, `errorCode` and the errors under it (`underlying`) in the native side's event. A step with no text sent is asked for once more, in a new session holding the same conversation, while the model still says it's available, and fails with that error if it happens again; notes that fail this way leave the step to reply without them, and a structured answer is asked for once more too. A structured answer whose notes fail this way is asked for without them, once, in a new session. Errors the framework names (a guardrail, the context, the language, a rate limit, a timeout, missing assets) aren't asked again for this.

Before iOS/macOS 27 the framework can also take a prompt for an unsupported language (`unsupportedLanguageOrLocale`) from the way it opens: a chess position that began "BOARD NOW:" and then its piece lists failed every time on AFM 2 Core, and was answered with a line of English ahead of it. A structured answer whose prompt fails that way is asked once more with "Message:" on a line ahead of the prompt, in a session of its own; a prompt that is in an unsupported language fails as it did. A guardrail violation that still happens has the code `guardrailViolation`: on the error `chat()` throws, and on a stream's `RUN_ERROR`. Apple words it "May contain unsafe content" or "Response may contain sensitive or unsafe content"; it's one check either way. Structured output (`chat({ outputSchema })`) has it too: the adapter emits its own structured-output events, since `chat()`'s wrapper around `structuredOutput()` keeps only parse failures' codes.

### Thinking

Apple's model doesn't reason on its own. With `chat({ reasoning: "high" })` the adapter has it think first: a step drafts working notes, streamed as reasoning (the `REASONING_*` events), then replies with them in hand. It's off unless asked for. The levels are `"off"` and `"high"`, and any other level of thinking is taken as `"high"`.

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

A turn thinks at the user's message, and again at each tool's results. The notes and the reply are responses of the thread's own session (a session made for the notes would read the whole conversation again).

From iOS/macOS 27 the notes at a message are an answer to a schema: the prompt is the user's message as it is, in its place in the conversation, and the notes are the answer's one field. The schema is kept out of the prompt (`includeSchemaInPrompt: false`) and the field has no description: its name is the ask, `private_thinking_what_the_user_is_asking_for_and_whether_it_takes_a_tool_or_just_a_reply`. Shown in the prompt, with the ask as the field's description, AFM 3 Core (an iPhone 16 Pro Max) read the schema as the user's request: to a "Hi" its notes said "The player is asking me to respond using a specific JSON format" in 45 of 81, and four of its five tool calls to "Hi" followed such notes. Out of the prompt with the field named just `thinking`, nothing asked for a plan, and AFM 3 Core Advanced (a Mac) answered "what does thoughtseize do?" without the lookup in 4 of 8. They come as one piece, not streamed (a schema's answer isn't). Asked instead in a prompt, with the instruction above the message, AFM 3 Core (an iPhone 16 Pro Max) wrote its notes in the voice of the app's replies and lost what the message meant in the conversation: after asking what a card does, "can you add one?" got notes about "a new enchantment", and it added some other card in 3 of 10 and 2 of 8 turns, where with thinking off it added the card 20 times in 20. Asked through the field, its notes said what the user wanted ("The player wants to add one copy of Thoughtseize. This requires searching for the card and then adding it to the mainboard.") and it added the card 10 times in 10. Notes the guardrails refuse (on the iPhone, at times, for "thanks, that's all for now"), or that a budget cuts off, leave the step to reply without them, as one without thinking, from a new session that holds the conversation: asked in the session the notes failed in, the reply to a cut-off schema's answer wrote the schema out as its text (a Mac, 5 times in 5).

Before 27, on AFM 2 Core, the notes' prompt is one user message, the instruction above the message it asks about (the same format as the Prompt API and apfel adapters'):

```
Instructions:
Before replying to the user's message below, think it through in a sentence or two: what are they saying or asking, without adding anything they didn't say, and what would answering it take? Write only that. Don't call tools or write the reply yet.

Message:
<the user's message>
```

Asked to "write notes for yourself, not to the user", AFM 2 Core wrote about the asking in about 3 of every 10 notes: "Instructions: - Write notes for yourself…", "I need to write notes for myself, then…".

After a tool's results the instruction is "Before replying, think it through in a sentence or two: what do the tool results above tell you, and will you answer now or call another tool? Write only that. Don't call tools or write the reply yet." Before 27 it asks instead "…and is anything the user asked for still not done?": asked about the next call, AFM 2 Core found one to make, and asked what a card does, looked it up and then added it, or others, in 5 of 10, to 1 of 10 asked this way.

A structured answer (`chat({ outputSchema, reasoning: "high" })`) thinks first too: the notes come as reasoning events, then the answer held to the schema, with the notes in hand as a reply has them. Its session has no tools, so the instruction asks about the answer alone: "Write notes for yourself, not to the user, before replying to the user's message below: what they're asking, and how you'll work out the answer. Don't write the reply yet." Before iOS/macOS 27 it is "Before replying to the user's message below, reason through the answer itself, step by step, in a few sentences, and end with the answer you'll give and why. Write only that. Don't write the reply yet."

**At the message**

The notes stay where the model wrote them, as its own turn. From iOS/macOS 27 the prompt they answered is then taken out (`rewriteResponse`) and the user's message, sent once, comes after them and asks for the reply: the conversation reads notes, message, reply. Before 27 the message stays above the notes and is sent again to ask for the reply. A turn that began with a tool's results asks with `Now reply.`

With the message sent again on 27, the reply took it for the user repeating themselves and wrote notes again as its text ("The player waved again", "The user repeats the request—I'll add Thoughtseize to the mainboard with a quantity of 1." and no call): to a "Hi", AFM 3 Core Advanced (a Mac) in 9 of 28 and AFM 3 Core (an iPhone) in 20 of 86, and the Mac to "can you add one?" in 3 of 27. With thinking off none did. Asked for with `Now reply.`, the Mac said a card was added without the call; asked with an empty prompt, it answered "The user just said ''" and the iPhone called tools to "Hi". With the message once after the notes, a three-turn chat (a greeting, a card looked up, the card added) passed 29 of 30 turns on the Mac and 30 of 30 on the iPhone, and no reply in them or in 20 more "Hi" on the Mac was written like notes; the Mac's one miss was a deck search to "Hi" (1 of 35, to 0 of 18 before).

Taken out on iOS/macOS 27 and handed to the reply under the message, the notes were trusted as they were: AFM 3 Core Advanced (a Mac) passed on facts its notes made up from memory, and AFM 3 Core (an iPhone) called a tool to "thanks, that's all for now" in 5 of 10, to 0 of 10 with the notes left in.

- **iOS/macOS 27**: the notes' prompt is answered with tool calling disallowed.
- **Before 27** the framework can't be told not to call tools, so the notes' response can come back as a tool call, which is then the step's call.

AFM 3 Core at times writes the call it means to make out in its notes, as text in its own call format, with the control tokens that delimit its strings (`add_to_cart{items:[{name:<ctrl46>apple<ctrl46>,…`), and the real call after copied them into its arguments ("ctrl46applectrl46"). The tokens come out of the notes before they're shown or handed back, a structured answer's notes included; tokens the conversation holds itself (a user asking about the text `<ctrl46>`) stay. In a step with notes, a call's string value loses tokens only where that step's notes draft the same value with them as a call's delimiters, in a call to the same tool at the same place in its arguments (`add_to_cart{items:[{name:<ctrl46>apple<ctrl46>}]}`: the first item's name), and only tokens the notes leaked, the ones the conversation doesn't hold. Each drafted call is the evidence for at most one call of the batch, and a draft's other values (a record's `id:1`) must hold in the call too. A value no draft supports stays as the model wrote it. A value the conversation holds as it is stays: text in the system prompt or a tool's description or schema, a name the user typed, a tool's result passed on, a key or value in a tool's JSON result. A turn without notes passes its calls on as the model wrote them. The waiting response holds the call as the model wrote it, so the step with a repaired call's results doesn't resume it: a new session holds the conversation as `chat()` has it, with the call as the tool got it.

**At a tool's results**

The notes are drafted in a session of their own: a new one holding the conversation so far, asked with the instruction alone and tool calling disallowed, and ended once the notes are done. They are then handed to the response that waits for the results, after the last result's output. That response goes on from the results and the notes as it would from the results alone: it answers, or calls a tool again. On iOS/macOS 27 the notes are labeled as a plan (`Your notes (a plan: nothing in them is done until a tool call does it):`): under a bare `Notes:`, AFM 3 Core Advanced (a Mac) read notes that said what to do next ("I'll add it to the mainboard") as done, and said so without the call. Before 27 they come under `Notes:`: with the plan label AFM 2 Core (an iPad on iOS 26) went on calling tools, about four calls where one was needed.

Before, the response was ended at its calls and the thread's own session was asked for the notes. What came after the notes was then taken as the user's word: AFM 3 Core (an iPhone on iOS 27) acted on its notes again, adding and removing items until it ran out of rounds, and AFM 2 Core (an iPad on iOS 26) answered without the second call a request needed. Handing the instruction itself back into the waiting response doesn't work either: the model answers it, and writes its answer as the notes. The notes' own session costs a reading of the conversation each time.

Notes about the results that the guardrails refuse, or that are cut off, are left out: the waiting response gets the results as the tools gave them and replies under its own guardrails, so a tool that ran doesn't lose its result to the notes. With `maximumResponseTokens` set, a step that sends results writes no notes: the waiting response keeps the cap it started with, which can't be changed once it waits, and the notes would be written on top of it.

**When the turn's reply is done**

The notes stay in the session while the turn goes on, so its later steps read them. Once the reply is done, all of the turn's thinking comes out: the transcript holds the message as the user sent it, the tool calls and their results as the tools gave them, and the reply, so a later turn doesn't read earlier notes.

- **iOS/macOS 27**: the session's transcript is set. That costs the cache of the turn the notes were in; what came before that turn stays cached. On a Mac, in a 4-turn chat with no tools and no system prompt, the next turn's first pass found 66 of 339, 232 of 457 and 350 of 553 prompt tokens cached. With the notes left in it found 270 of 398, 490 of 614 and 676 of 803, and in a new session every turn, none. A whole turn took about 4 seconds each way: at that size the difference doesn't show in time.
- **Before 27**: a new session takes the old one's place and is prewarmed. After a second and a half it answers as fast as the old one (an iPad on iOS 26, a 2,700-token conversation: 0.76 s to the first token); a message sent sooner waits for the rest of the reading (2.2 s if sent at once).

`trimThinking: false` (an adapter option; true by default) leaves the notes in: a later turn reads earlier turns' notes, and the turn before it stays cached too.

`budgetTokens` caps the notes, 2,048 tokens when it's left out, and a budget of 0 is no thinking. Notes that reach the cap are dropped, and the step replies without them: at times a schema's answer stopped growing partway through while the model went on using tokens until the context was full (a Mac, about 3 runs in 100 of Lofi Agent's weather chat); the cap ends that in about 38 seconds. `maximumResponseTokens` covers the notes and the reply together: the reply gets what the notes left, cut-off notes count as their whole cap, and notes that used it all end the step as cut off (`finishReason: "length"`). The notes' tokens are in the step's usage, as `completionTokensDetails.reasoningTokens`; cut-off notes' too, as their cap, with the usage marked an estimate (the framework gives no count for a response it cut off).

Another host's `AfmNative` does this with three calls, each optional: `trimTranscript({ sessionId, entries })` takes a structured answer's notes out before the answer (where `availability()` says `editsTranscript`: the session's own transcript is changed, which is also how the adapter tells iOS/macOS 27 from before it), and `rewriteTurn({ sessionId, prompts, prompt?, outputs?, notes? })` takes a turn's thinking out once its reply is done, `outputs` putting each result that had notes after it back as the tool gave it (where `availability()` says `rewritesToolOutputs`; `prompts` is 0 for a turn that began with a tool's results), and `notes` counting the responses just before the turn's first prompt that are its notes. `rewriteResponse({ sessionId, text })` turns the notes at a message on iOS/macOS 27, a schema's answer, into the text they hold before the reply (where `availability()` says `rewritesResponses`): left as JSON, the reply at times wrote that JSON back. It also takes out the prompt they answered, and says so with `removesAnsweredPrompts`; a side that only takes the schema off that prompt (an app not yet rebuilt with this version's native code) is asked for the reply with the message again. Without the first, a structured answer's notes stay for the answer. Without the second, a turn's notes at a message stay in the session. A turn whose results had notes after them, on a side that can't put them back, ends its session once the reply is done: the next turn's reads the conversation as `chat()` has it.

### Electron (macOS)

The page is the same as on iOS: `afmText()`. The main process runs the model, with one call before opening windows:

```ts
// electron/main.js
import { app, BrowserWindow } from "electron"
import { serveAfm } from "@tanstack-ai-browser/afm"

serveAfm()
app.whenReady().then(() => new BrowserWindow().loadFile("index.html"))
```

`serveAfm()` loads the package's Node-API addon (`electron/afm.node`, built from the same Swift as the Capacitor plugin) and adds the package's preload to the app's pages, which puts the model at `window.afm`, where `afmText()` finds it. It runs in the main process, the app's own with its window, so the framework treats it as a foreground app. It needs macOS 26 on Apple silicon; elsewhere the model reports itself unavailable.

`serveAfm({ directory, allow })`:

- `directory`: the folder with `afm.node` and `preload.cjs`, by default the package's `electron` folder, found from the app's `node_modules`. An app that leaves `node_modules` out of its package copies the two files in and passes their folder. Keep `afm.node` out of the asar archive (electron-builder unpacks `.node` files; otherwise list it in `asarUnpack`).
- `allow(url)`: which pages may use the model. By default the app's own: any page but an http(s) one on a host other than localhost.

Each frame's sessions are its own: a frame's calls reach only the sessions it created, their events go to that frame only (while `allow()` still allows its page), and they end when the frame navigates or closes.

`electron/afm.node` is committed, so the package builds and publishes without Xcode. After changing the Swift or C it's built from, rebuild it on a Mac with Xcode (`node electron/build.mjs`) and commit it with `electron/afm.node.sha256`: a test fails while the committed addon is older than its sources.

### Another host

Pass any implementation of `AfmNative` (the plugin's methods and its `event` listener) as `native`, or put it at `window.afm`.

The Swift side is in `ios/Sources`: `AfmCore` (the bridge, with no Capacitor in it) and `AfmPlugin` (the Capacitor plugin). Electron's addon is in `electron`: `AfmNode.swift` (C functions over the bridge) and `afm.c` (Node-API).
