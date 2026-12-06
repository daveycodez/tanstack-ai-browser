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
 *   The thread's session holds the conversation before the message.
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

const MESSAGE_INSTRUCTION =
  "Write notes for yourself, not to the user, before replying to the user's message below: what they're asking, naming from the conversation anything it refers to without naming, what your instructions say to do about it, and what you will do: does that take a tool or just a reply? Don't call tools or write the reply yet."
const AFTER_TOOL_INSTRUCTION =
  "Now write notes for yourself, not to the user, before replying to the user's latest message: what the tool results above tell you, and whether the message asks for anything not yet done. Don't call tools or write the reply yet."

/**
 * The draft's prompt at a user message: the message itself, with the
 * instruction above it under "Instructions:" and the message under
 * "Message:", in one user message (the afm adapter's `draftPrompt`). A
 * message with images or audio keeps them, after the labels.
 */
export function draftPrompt(
  message: LanguageModelMessage
): LanguageModelMessage {
  const above = `Instructions:\n${MESSAGE_INSTRUCTION}\n\nMessage:\n`
  return {
    role: "user",
    content:
      typeof message.content === "string"
        ? above + message.content
        : [{ type: "text", value: above }, ...message.content]
  }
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
 * by prompt (the adapter's `chatStream`).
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
