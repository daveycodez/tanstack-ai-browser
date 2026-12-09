/**
 * Thinking for the browser's model, which has no reasoning of its own: with
 * `chat({ reasoning: "high" })`, each step first drafts working notes and then
 * replies with them in hand. Two passes of the adapter's, not reasoning of the
 * model's, each on a clone of the thread's session, which holds neither and
 * stays the thread's from turn to turn:
 *
 * - At the user's message, the draft's prompt is the message with the
 *   instruction above it (`draftPrompt`), and the reply's is that prompt, the
 *   notes as the model's own turn, and the message again (`keptNotesReply`).
 *   The thread's session holds the conversation before the message. A
 *   message that follows a conversation is asked first, on its own, what it
 *   refers to there (`REFERENCE_CONSTRAINT`), and the answer goes under the
 *   message in the draft's prompt.
 * - After a tool's results, the draft is asked for after them
 *   (`draftInstruction`), and the reply's prompt ends with the notes
 *   (`withWorkingNotes`).
 *
 * The first is the afm adapter's layout (packages/afm, its reasoning.ts).
 * Gemini Nano (Chrome 158) in a deck builder's three-turn chat ("Hi", "what
 * does thoughtseize do?", "can you add one?"), 20 chats each, thinking on:
 * right all through in 8, against 3 with the message its own turn, the
 * instruction after it, and the notes handed back as "Notes: … Now reply.".
 * Each change alone did less: the notes kept as the model's turn, 4; the
 * notes' ask below (`MESSAGE_INSTRUCTION`), 1; both, 5; the instruction above
 * the message with the notes handed back, 0 (at "can you add one?" it mostly
 * replied in words).
 *
 * A turn's notes stay for the turn: a step that brings a tool's results reads
 * the notes of the turn's earlier steps (`earlierNotes`) in its draft, and its
 * reply reads that draft's notes alone. Handed the earlier steps' notes too,
 * plans like "I need the weather tool", Gemini Nano (Chrome) called the tool
 * again and again after its latest notes said the answer was in hand. The next
 * turn reads none of them, and no step reads an earlier step's instruction.
 *
 * A structured answer (`chat({ outputSchema })`) thinks first too: its notes
 * are asked for by `answerInstruction`, and the answer, held to the schema, is
 * asked for with them in hand as a reply is.
 *
 * The labels ("Instructions:", "Message:", "Notes:") are the afm and apfel
 * adapters'. Edge's Aion, not yet public, wasn't run with this layout: with
 * the message only inside the notes' prompt and the reply's, Aion (Edge 159)
 * once answered "Hi" with "Could you please ask your question".
 */
import type { ModelMessage } from "@tanstack/ai"

import type { LanguageModelMessage } from "./types.js"

/**
 * The draft's instruction after a tool's results, a user message under
 * "Instructions:" after them; at a user message, `draftPrompt` puts the
 * instruction above the message instead (this is its instruction alone, for a
 * step without a message to put under it). After a tool's result, the notes
 * are about it: asked about the message again, Gemini Nano planned the search
 * it had just run.
 *
 * At a message the instruction asks what the user is asking, not for an
 * inventory, and what the model will do about it: does that take a tool or
 * just a reply? (The afm adapter's ask, from AFM 3 Core: asked "will you
 * answer directly or call a tool?", it took "can you add one?" for a question
 * to answer.) Gemini Nano, asked "whether you can answer directly or need a
 * tool" in that chat, called a tool for "Hi" in 4 of 20 chats; asked this, in
 * 1 of 40 (alone, and with the notes kept as its turn).
 *
 * The notes also name what the message leaves to the conversation, and what
 * the caller's instructions say to do about it. Asked only what the user is
 * asking, Gemini Nano (Chrome 158) noted a follow-up on its own: "can you
 * add one?", after it had looked a card up, became "add a card; I need to ask
 * which", against a system prompt that said never to ask and that a card the
 * message doesn't name is the one just discussed. Of the reply after such
 * notes, 3 of 50 added that card; with both asks, 18 of 50, and through the
 * adapter 10 of 30 three-turn chats went right all through, against 2 of 20.
 *
 * "Don't call tools" stays, though the model calls in its notes anyway where
 * a tool is needed, and those calls are mostly right (the adapter takes them:
 * its `draft`). Without the ban, or told to end the notes with the call,
 * Gemini Nano (Chrome 158) called a tool for "Hi" in 7 of 12 chats each, against
 * 7 of 81 with it (every one of those a call the notes wrote).
 *
 * After a tool's result it asks whether the message wants anything not yet
 * done, not what to do next: asked that, Gemini Nano went on to more calls
 * after a lookup that had answered the question (4 of 20, two of them adding
 * the card unasked); asked this, it answered in words (20 of 20).
 */
export function draftInstruction(
  messages: ReadonlyArray<ModelMessage>
): LanguageModelMessage {
  return {
    role: "user",
    content: `Instructions:\n${messages.at(-1)?.role === "tool" ? AFTER_TOOL_INSTRUCTION : MESSAGE_INSTRUCTION}`
  }
}

const REFERS_TO = "what_in_the_conversation_the_message_refers_to"
const MESSAGE_INSTRUCTION =
  "Write notes for yourself, not to the user, before replying to the user's message below: what they're asking, naming from the conversation anything it refers to without naming, what your instructions say to do about it, and what you will do: does that take a tool or just a reply? Don't call tools or write the reply yet."
const AFTER_TOOL_INSTRUCTION =
  "Now write notes for yourself, not to the user, before replying to the user's latest message: what the tool results above tell you, and whether the message asks for anything not yet done. Don't call tools or write the reply yet."

/**
 * The draft's prompt at a user message: the message itself, with the
 * instruction above it under "Instructions:" and the message under
 * "Message:", in one user message (the afm adapter's `draftPrompt`). A
 * message with images or audio keeps them, after the labels.
 *
 * `reference`, where the message follows a conversation, is what the model
 * said the message refers to in it (`REFERENCE_CONSTRAINT`), under "It refers
 * to:" after the message. The notes' own ask to name it isn't enough: after
 * Gemini Nano (Chrome 158) had looked a card up, its notes on "can you add
 * one?" said to ask which card, and the reply added that card in 2 of 5
 * replays; handed "Thoughtseize" here, in 5 of 5. (Handed it as a turn of
 * the model's own before this prompt, in 1 of 5.)
 */
export function draftPrompt(
  message: LanguageModelMessage,
  reference = ""
): LanguageModelMessage {
  const above = `Instructions:\n${MESSAGE_INSTRUCTION}\n\nMessage:\n`
  const below = reference ? `\n\nIt refers to:\n${reference}` : ""
  return {
    role: "user",
    content:
      typeof message.content === "string"
        ? above + message.content + below
        : [
            { type: "text", value: above },
            ...message.content,
            ...(below ? [{ type: "text" as const, value: below }] : [])
          ]
  }
}

/**
 * What a message that follows a conversation refers to in it: asked of the
 * model before the notes, of a clone of the thread's session prompted with
 * the message as it is, its answer held to this schema (the Prompt API's
 * `responseConstraint`, kept out of the prompt). The field's name is the ask,
 * as the afm adapter's notes' schema has it.
 *
 * Asked alone, the question gets the answer the notes don't reach: Gemini
 * Nano (Chrome 158), at "can you add one?" after it had looked Thoughtseize
 * up, answered "Thoughtseize" in 15 of 16, where its notes, asked to name
 * "from the conversation anything it refers to", said the user hadn't named
 * a card. Through the adapter, in that three-turn chat ("Hi", "what does
 * thoughtseize do?", "can you add one?"), 30 chats each run side by side:
 * the one right add in 21 with the ask, against 13 without. Notes held to a schema themselves did worse than these: with the
 * tool to call as a field (one of the tools' names, or "just a reply"), they
 * named a tool for "Hi" in 11 of 30, and with a yes/no field before it, the
 * wrong first tool for the weather where the user is in 5 of 15.
 */
export const REFERENCE_CONSTRAINT = {
  type: "object",
  properties: { [REFERS_TO]: { type: "string" } },
  required: [REFERS_TO],
  additionalProperties: false
}

/**
 * The answer to `REFERENCE_CONSTRAINT` in its JSON, where it's text the
 * conversation before the message holds (`said`: its messages' text, its
 * calls' arguments and its tools' results), whatever its case: nothing
 * otherwise. The field must be filled, and where the message refers to
 * nothing earlier Gemini Nano (Chrome 158) fills it with something else: a
 * tool's name, the message's topic. After "hi", asked about "whats the
 * weather like where i am?", it answered `get_my_location` in 3 of 3 chats,
 * and under "It refers to:" that answer once became a call of
 * `get_current_time` with "get_my_location" for its timezone. Field names
 * that allow nothing did no better: "…_or_nothing" got `get_my_location` in
 * 8 of 8, and "what earlier in the conversation… or nothing" answered
 * "nothing" there once in 8 and, at "can you add one?", named the card in 5
 * of 8, against 8 of 8 with this one.
 *
 * Only a whole mention counts, not one inside another word ("Opt" in "a good
 * option" would hand the notes a card nobody named), and it's handed on as
 * the conversation spells it: as answered where the conversation spells it
 * that way, else the one spelling the conversation has. Where it has two or
 * more ("config.json" and "CONFIG.json"), none is handed on: the case may be
 * what tells them apart.
 */
export function referenceOf(json: string, said: string): string {
  let answer: unknown
  try {
    answer = (JSON.parse(json) as Record<string, unknown>)[REFERS_TO]
  } catch {
    return ""
  }
  if (typeof answer !== "string") return ""
  const reference = answer.trim()
  if (!reference) return ""
  const escaped = reference.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const spellings = new Set(
    Array.from(
      said.matchAll(
        new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, "giu")
      ),
      (mention) => mention[0]
    )
  )
  if (spellings.has(reference)) return reference
  return spellings.size === 1 ? [...spellings][0] : ""
}

/**
 * The reply's prompt after notes at a user message: the notes' prompt, the
 * notes as the model's own turn, and the message again, as a step without
 * notes is prompted (the afm adapter's `keptReply`). With the notes handed
 * back instead under "Notes:" and "Now reply.", Gemini Nano (Chrome 158),
 * replayed at "can you add one?" after a card's lookup, added the card in 6 of
 * 20 replies, and in 18 of 20 without notes.
 */
export function keptNotesReply(
  prompt: LanguageModelMessage,
  notes: string,
  message: LanguageModelMessage
): Array<LanguageModelMessage> {
  return [prompt, { role: "assistant", content: notes }, message]
}

/**
 * The draft's instruction before a structured answer (`chat({ outputSchema })`),
 * after the step's messages as `draftInstruction`'s is. A structured answer
 * has no tools, so it says nothing of tools, and asks for the reasoning
 * itself, ending with the answer: the afm adapter's ask for AFM 2 Core, opened
 * as this adapter's instruction after a message is. Gemini Nano (Chrome 158),
 * eight questions with one right answer each (arithmetic, ordering, dates,
 * counting letters), five times each: 34 of 40 right, against 27 asked "what
 * they're asking, and how you'll work out the answer" (its notes said how to
 * work an answer out, and didn't) and 25 without thinking.
 */
export function answerInstruction(): LanguageModelMessage {
  return { role: "user", content: `Instructions:\n${ANSWER_INSTRUCTION}` }
}

const ANSWER_INSTRUCTION =
  "The message above is from the user. Before replying to it, reason through the answer itself, step by step, in a few sentences, and end with the answer you'll give and why. Write only that. Don't write the reply yet."

/**
 * A turn's earlier notes, for a later step of it (one that brings a tool's
 * results): a message of their own after the step's messages, as the model's
 * own turn, each step's notes after a blank line. As a user message under
 * "Notes:", Gemini Nano (Chrome 158) once took them for the user speaking: its
 * notes after a calculator's result read "The user's latest message is simply
 * 'Notes:'", and its reply waited for a question instead of giving the answer.
 * A turn's notes are read by its later steps' drafts and by no later turn; the
 * instructions that asked for them are read by nothing after the draft they
 * asked for.
 */
export function earlierNotes(
  notes: ReadonlyArray<string>
): Array<LanguageModelMessage> {
  return notes.length > 0
    ? [{ role: "assistant", content: notes.join("\n\n") }]
    : []
}

/**
 * The reply's prompt after a tool's results, and a structured answer's: `input`
 * with the notes after it under "Notes:", and then the ask for the reply;
 * without notes, just the ask. The ask is this
 * adapter's own (Apple's model replies to its notes without one, and a little
 * worse with it):
 *
 * - Without it, Aion (Edge 159) answered "Hi" with "Please go ahead and ask
 *   your question" and a weather question with the tool's result as it came,
 *   3 times in 3 each; with it, it greeted and gave the weather.
 * - As short as held up on Gemini Nano (Chrome 157), of 20 replies each from
 *   the same notes: with "Now reply." 18 were right, with "Reply." 16, and
 *   with no ask at all the model searched again after a tool's result.
 *
 * The ask doesn't mention tools: ending "or required tool call", Apple's small
 * model called one to answer "Hello" (the afm adapter's reasoning.ts).
 *
 * A step without thinking asks the same, without notes, after a tool's results
 * by prompt (the adapter's `chatStream`); its ask whether to call reads
 * `decisionAfterResults` instead.
 */
export function withWorkingNotes(
  input: Array<LanguageModelMessage>,
  notes: string
): Array<LanguageModelMessage> {
  const ask = "Now reply."
  return [
    ...input,
    { role: "user", content: notes ? `Notes:\n${notes}\n${ask}` : ask }
  ]
}

/**
 * What the ask whether to call (`decide`) reads after a tool's results by
 * prompt, in a step without thinking (the adapter's `chatStream`): `input` and
 * then this ask. The reply, or the call, reads the notes' ask
 * (`withWorkingNotes`, "Now reply.") as before. Gemini Nano (Chrome 158), in
 * DeckGen with no thinking:
 *
 * - The ask whether to call asked "Now reply." stopped before a call the
 *   request still needed: "add a force of will then remove it" added the card
 *   and replied, never removing it, in 3 of 6.
 * - With an ask for a call read by the reply as well, the reply lost the
 *   user's own format: in the tool-calling eval (evals/tool-calling,
 *   `tools=lofi-agent`), asked for just the temperature's number, 0 of 12
 *   replies were, against 12 of 12 asked "Now reply.". Read by the ask
 *   whether to call alone, 12 of 12 were.
 * - "Now reply, or call a tool for any part of the request not done yet."
 *   removed the card in 6 of 6, but after "can you add one?" added the card,
 *   the ask chose a call in 2 of 12 and undid it (12 of 12 kept it asked
 *   "Now reply."). "If any part of the request isn't done yet, call a tool
 *   for it. Otherwise, reply." called an undo, after the add or after a
 *   lookup, in 9 of 12. "Now reply. If the user asked for more than one
 *   thing, call a tool for the next one not done yet." looked the card up
 *   again after removing it in 3 of 6, and once never removed it.
 * - Pointed at the user's last message, as below: the card added and
 *   removed, nothing else, in 6 of 6; Thoughtseize looked up once and added
 *   once, nothing else, in 12 of 12; "what does thoughtseize do?" looked up
 *   once and answered in 6 of 6. The eval scored 47 of 52 (46 asked "Now
 *   reply."), and its location-then-weather cases 24 of 24 more.
 *
 * It points at what isn't done yet, not at what's needed: with "Now reply, or
 * call a tool for what the request still needs." read by the reply too, Nano
 * looked a card up again after its lookup's result in 2 of 3, one reply saying
 * "It looks like I already looked up Thoughtseize!".
 */
export function decisionAfterResults(
  input: Array<LanguageModelMessage>
): Array<LanguageModelMessage> {
  return [...input, { role: "user", content: DECISION_AFTER_RESULTS }]
}

const DECISION_AFTER_RESULTS =
  "Now reply, or call a tool for any part of the user's last message not done yet."
