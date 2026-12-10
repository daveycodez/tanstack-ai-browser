/**
 * Thinking for Apple's model, which has no reasoning of its own: with
 * `chat({ reasoning: "high" })`, a step first drafts working notes and then
 * replies with them in hand: the adapter's doing, not reasoning of the
 * model's. A turn thinks at the user's message, and again at each tool's
 * results:
 *
 * - At the message, the thread's own session drafts them: from iOS/macOS 27
 *   as an answer to `thinkingSchema`, prompted with the message as it is;
 *   before, asked in `draftPrompt`'s prompt.
 * - At a tool's results, a session of their own drafts them: one made for
 *   them, holding the conversation so far. They're then handed to the response
 *   that waits for the results, after the last one (`afterResults`). It goes
 *   on from the results and the notes as it would from the results alone: it
 *   answers, or calls a tool again.
 * - Once the turn's reply is done, all its notes come out: the session's
 *   conversation then holds the message as the user sent it, the tool calls
 *   and their results as the tools gave them, and the reply, as a chat history
 *   without reasoning does, and a later turn doesn't read earlier notes.
 *
 * The notes about a tool's results were asked for in the thread's own session
 * before: the response was ended at its calls, and the notes were a turn of
 * their own. The prompt that came after them was then taken as the user's
 * word. With "Notes:" and the notes as that prompt, AFM 3 Core (an iPhone on
 * iOS 27) acted on its notes again: it added and removed cards until it ran out
 * of rounds. With `REPLY_PROMPT`, AFM 2 Core (an iPad on iOS 26) answered
 * without the second call a request needed. In a deck builder, asked what a
 * card does and then to add one, the iPhone passed 8 of 10, 7 of 8 and 4 of 7
 * turns that way, and 10, 10 and 10 of 10 with the handover; the iPad 9 of 10,
 * 8 of 9 and 3 of 8, and 9 of 10, 9 of 9 and 9 of 9. Handed back into the
 * waiting response, the ask for notes was answered instead (a Mac's model
 * wrote its answer as the notes 12 times in 12). Handed back from a session
 * of their own, the notes aren't an ask. The cost is that session: it reads
 * the conversation from the start each time.
 *
 * The notes' prompts have one format on every OS, and on every OS the notes
 * at a message stay where the model wrote them, as its own turn, and the
 * user's message prompts the reply again (`keptReply`). Taken back out on iOS
 * and macOS 27 and handed to the reply under the message (`thoughtsPrompt`),
 * the notes were trusted as they were: AFM 3 Core Advanced (a Mac) passed on
 * facts its notes made up from memory, and AFM 3 Core (an iPhone) called a
 * tool to "thanks, that's all for now" in 5 of 10, to 0 of 10 with the notes
 * left in. Before 27 a session's transcript can't be changed, and the
 * framework can't be told not to call tools, so the notes' response can come
 * back as a tool call, which is then the step's.
 *
 * Their wording depends on whether a session's own transcript can be changed,
 * which says which OS, and so which models, run (`draftInstruction`).
 *
 * The two ways were tried the other way round on an iPad (AFM 2 Core, 42 cases
 * with tools): handed its notes back in a prompt, in a new session each time,
 * it passed 6, with four or more tool calls in 31; left with them as its own
 * turn, 25 and 26, and 27 without notes at all.
 *
 * A native side that can't put a tool's output back (`rewriteTurn` without
 * `outputs`) ends the session after a turn whose notes went in with a result:
 * the next turn's session reads the conversation as chat() has it. One
 * without `rewriteTurn` leaves the notes at a message in its conversation.
 */
import type { ModelMessage } from "@tanstack/ai"
import type { NativeGenerationSchema } from "./native.js"

/**
 * What asks for the notes in a prompt (`draftPrompt` puts it there): after a
 * tool's results, about the results above it (asked about the message again,
 * the model plans the call it has just made), and before iOS/macOS 27 at a
 * message too, about the message below it. From 27 the notes at a message are
 * an answer to `thinkingSchema` instead.
 *
 * After a tool's results there are two wordings, by what the OS runs: from
 * iOS/macOS 27 (`edits`: the session's transcript can be changed) the models
 * are AFM 3's, and before it AFM 2 Core's. AFM 3's ask is what the results
 * say, and whether to answer now or call another tool.
 *
 * AFM 2 Core's ask is for a sentence or two of thinking: what the user wants
 * and what answering it would take, and after a tool's
 * results what they tell it and whether it will answer now. Asked to "write
 * notes for yourself, not to the user", it wrote about the asking: about 3 of
 * every 10 notes (25 of 95, 33 of 111 and 31 of 108, over three runs of its 42
 * cases with tools) opened with the prompt's own labels ("Instructions: -
 * Write notes for yourself…") or said it would write notes ("I need to write
 * notes for myself, then…"). Asked this way none of 113 did, and it passed 31
 * of the 42 cases, to 25, 26 and 29. Asked to "say what the user's message
 * asks for" without the thinking, it passed 15.
 */
export function draftInstruction(
  messages: ReadonlyArray<ModelMessage>,
  edits: boolean
): string {
  if (messages.at(-1)?.role !== "tool") return KEPT_MESSAGE_INSTRUCTION
  return edits ? AFTER_TOOL_INSTRUCTION : KEPT_AFTER_TOOL_INSTRUCTION
}

/**
 * From iOS/macOS 27, the notes at a message are generated to a schema: the
 * prompt is the user's message as it is, in its place in the conversation,
 * and the notes are the one field of the answer, whose name asks for them
 * (`thinkingIn` reads them out of it).
 *
 * Asked in a prompt, above the message under "Message:", AFM 3 Core (an
 * iPhone 16 Pro Max on iOS 27) wrote its notes in the voice of the app's
 * replies, and lost what the message meant in the conversation: after asking
 * what a card does, "can you add one?" got notes about "a new enchantment",
 * and it added another card in 3 of 10 and 2 of 8 turns where, with thinking
 * off, it added the card 20 times in 20. Asked through the field, its notes
 * said what the user wanted ("The player wants to add one copy of
 * Thoughtseize. This requires searching for the card and then adding it to
 * the mainboard."), and it added the card 10 times in 10. With the message
 * first and the ask under it in the prompt, it took the ask for the user's
 * request: to "Hi" it searched for cards and added them. Asked "what will you
 * do about it" through the field, it found work to do for a greeting; asked
 * also to go "by the conversation so far", it read the schema as the user
 * asking for JSON.
 *
 * AFM 3 Core Advanced (a Mac on macOS 27) read notes that named the next step
 * ("I'll add the card to the mainboard") as done, and the reply said so
 * without the call: told the notes are a plan, it added a card it was asked
 * to add 10 times in 10, and 4 in 10 without, run by run in turn.
 *
 * The schema is kept out of the prompt (`includeSchemaInPrompt: false`), and
 * the ask is the field's name, which the model writes itself as the start of
 * its answer. Shown in the prompt, with the ask as the field's description,
 * AFM 3 Core (the iPhone) read the schema as the user asking for JSON: to
 * DeckGen's "Hi" its notes said so in 45 of 81 ("The player is asking me to
 * respond using a specific JSON format"), and four of its five tool calls to
 * "Hi" followed such notes. Out of the prompt with the field named just
 * `thinking`, nothing asked for a plan: AFM 3 Core Advanced wrote the lookup
 * out as its notes, or the card's text from memory, and made no call in 4 of
 * 8. With the ask as the name, neither happened in 5 chats on each (the notes
 * to "Hi": "Greeting acknowledged! No tool needed").
 *
 * Earlier, with the schema in the prompt: told in the schema's own
 * description that the app asks for it ("…The user didn't ask for it."),
 * AFM 3 Core Advanced left a card it was asked to add unadded in 11 of 18;
 * with that sentence taken out, in 3 of 10; with no description, in 2 of 21.
 * Asked in the field "what did they say" rather than "what are they asking
 * for", in 3 of 10.
 */
export const thinkingSchema: NativeGenerationSchema = {
  root: {
    kind: "object",
    name: "Thinking",
    properties: [
      {
        name: "private_thinking_what_the_user_is_asking_for_and_whether_it_takes_a_tool_or_just_a_reply",
        optional: false,
        schema: { kind: "string" }
      }
    ]
  },
  definitions: []
}

/** The notes in an answer to `thinkingSchema` (its JSON, the one field's text): the text as it is where it isn't one. */
export function thinkingIn(json: string): string {
  try {
    const value = Object.values(JSON.parse(json) as Record<string, unknown>)[0]
    return typeof value === "string" ? value : ""
  } catch {
    return json
  }
}
/**
 * What asks for the notes before a structured answer (`chat({ outputSchema })`):
 * its session has no tools, so the ask is about the answer alone. Two wordings
 * again, by what the OS runs, as `draftInstruction`'s are. Asked for "notes
 * for yourself, not to the user" before a chess move, AFM 2 Core (an iPad on
 * iOS 26) wrote the instruction back or about its notes in 4 of 32. Asked
 * "what do they want, and how will you work out the answer?", it answered
 * those two questions and weighed no move ("I would evaluate each option
 * considering immediate threats…"). Asked to reason through the answer itself
 * and end with it, it compares the moves and names one, which was the move it
 * then played 3 times in 4; asked to "weigh the options, then say which you
 * choose", it named a move and played another 3 times in 4.
 */
export const answerInstruction = (edits: boolean) =>
  edits ? ANSWER_INSTRUCTION : KEPT_ANSWER_INSTRUCTION
const ANSWER_INSTRUCTION =
  "Write notes for yourself, not to the user, before replying to the user's message below: what they're asking, and how you'll work out the answer. Don't write the reply yet."
const KEPT_ANSWER_INSTRUCTION =
  "Before replying to the user's message below, reason through the answer itself, step by step, in a few sentences, and end with the answer you'll give and why. Write only that. Don't write the reply yet."
/**
 * Before iOS/macOS 27, at a message, the ask is about the message as it is:
 * asked "what do they want", AFM 2 Core (an iPad on iOS 26) wrote what it
 * guessed they wanted, and answered that. Asked "will you answer directly or
 * call a tool?", it called tools to DeckGen's "Hi" in 5 of 36; asked "what
 * would answering it take?", 1 of 36, and it still looked up the card it was
 * asked about (thinking off: 0 of 36, run by run in turn).
 */
const KEPT_MESSAGE_INSTRUCTION =
  "Before replying to the user's message below, think it through in a sentence or two: what are they saying or asking, without adding anything they didn't say, and what would answering it take? Write only that. Don't call tools or write the reply yet."
const AFTER_TOOL_INSTRUCTION =
  "Before replying, think it through in a sentence or two: what do the tool results above tell you, and will you answer now or call another tool? Write only that. Don't call tools or write the reply yet."
/**
 * Before iOS/macOS 27, after a tool's results, the ask is about what the user
 * asked for, not the next call: asked "will you answer now or call another
 * tool?", AFM 2 Core (an iPad on iOS 26) found another call to make, and asked
 * what a card does, it looked the card up and then added it, or others, in 5
 * of 10; asked this way, 1 of 10.
 */
const KEPT_AFTER_TOOL_INSTRUCTION =
  "Before replying, think it through in a sentence or two: what do the tool results above tell you, and is anything the user asked for still not done? Write only that. Don't call tools or write the reply yet."

/**
 * The reply's prompt after the notes at a message: the user's message, as a
 * step without notes is prompted. The session holds the notes as the model's
 * own response just before it, so they aren't sent again. Asked "Now reply."
 * instead, AFM 2 Core (an iPad on iOS 26) answered from what it knew: asked
 * what a card does, it skipped the lookup in 5 of 8 turns, and in 0 of 10
 * with the message again.
 *
 * From iOS/macOS 27 the notes' own prompt (the message) is taken out first
 * (`rewriteResponse`), so the message stands once, after the notes. Left in,
 * the message stood twice and the reply took the second for the user saying
 * it again, and wrote notes again as the reply: "The player waved again",
 * "The user repeats the request—I'll add Thoughtseize to the mainboard" with
 * no call. Replies like that, to DeckGen's "Hi": AFM 3 Core Advanced 9 of 28,
 * AFM 3 Core 20 of 86; and 3 of the Mac's 27 "can you add one?". Other asks
 * for the reply did no better on 27: "Now reply." got "Thoughtseize has been
 * added" with no call, and an empty prompt got "The user just said ''" and,
 * on the iPhone, cards searched for and added to "Hi".
 *
 * `REPLY_PROMPT` where there's no message: a turn that began with a tool's
 * results, and a structured answer's.
 */
export const keptReply = (message: string | undefined) =>
  message ?? REPLY_PROMPT

/**
 * The ask for a reply without a message to repeat. It doesn't mention tools:
 * ending "or required tool call", it had AFM 3 Core (an iPhone 16 Pro Max) call
 * `get_current_time` to answer "Hello", twice in a row, after notes that said
 * no tool was needed.
 */
export const REPLY_PROMPT = "Now reply."

/**
 * The ask for a session made from a conversation that ends in a tool's results, where there's no message to prompt
 * it with: from iOS/macOS 27 (`edits`), as AFM 3 Core answered it; before, nothing, as AFM 2 Core answered that.
 * Six cases (weather, cart, email, reminder, event, a lookup to chain), 3 runs each, with an app's system prompt and
 * without: good replies of 36 each on AFM 3 Core (an iPhone 16 Pro Max, iOS 27), AFM 3 Core Advanced (a Mac,
 * macOS 27.2) and AFM 2 Core (an iPad, iOS 26):
 *
 * - this as "(The tool's results are above.)": 23, 33 and 19, with the email sent again once (the Mac); as it is now,
 *   lowercase without the full stop, 36 of 36 on the iPhone, as was "(The tool's results are above.)" that day, where
 *   "resume" got 12 (reminders to "resume", weather no one asked for);
 * - nothing: 13, 29 and 30 (on the Mac without a system prompt, "It seems there's no additional input provided");
 * - "(Now reply.)": 17, 29 and 27, with the email sent again 6 times in 6 on the Mac;
 * - "(Reply to the user.)": 30, 33 and 22, but it sent emails no one asked for 13 times.
 */
export const resultsReplyPrompt = (edits: boolean) =>
  edits ? "(the tool's results are above)" : ""

/**
 * A tool's output with the notes about it after it, as the waiting response
 * gets the last result of a step that thinks. From iOS/macOS 27 (`edits`) the
 * label says the notes are a plan: under a bare "Notes:", AFM 3 Core Advanced
 * (a Mac) read notes that said what to do next ("I'll add it to the
 * mainboard") as done, and said so without the call, where with the label it
 * made the call. AFM 2 Core (an iPad on iOS 26) did the opposite: with a label
 * like that it went on calling tools (3.9 and 4.6 calls a turn, and the card
 * added in 4 of 7 and 4 of 8), and under "Notes:" added it in 8 of 8 with 1.1.
 */
export const afterResults = (output: string, notes: string, edits: boolean) =>
  `${output}\n\n${edits ? "Your notes (a plan: nothing in them is done until a tool call does it):" : "Notes:"}\n${notes}`

/**
 * The notes' prompt: one user message, the instruction under "Instructions:"
 * and, after a blank line, the user's own under "Message:" (the thread's
 * session is prompted with the message, so the two are one prompt). Without a
 * message (after a tool's results, which the session holds) it's the labelled
 * instruction alone.
 *
 * The instruction is above the message it asks about. Under it, AFM 3 Core (an
 * iPhone) took the instruction for the user's own words: to "Hi" its notes
 * were "The user is asking for notes, but no specific question has been
 * provided", and the reply asked the user for their question (3 of 6 through
 * the app, with one more that called the time, the location and the weather;
 * saying whose the message is first helped, to 1 or 2 in 8). Above it, 8 in 8
 * greeted.
 *
 * It costs the reply the message's cache: the reply's prompt (`thoughtsPrompt`)
 * doesn't start as this one does, so the session reads the message again. An
 * iPhone, a 1,100-token prompt: 98 of the reply's tokens were cached, to 1,038
 * with the message first, and the reply started a tenth of a second later.
 *
 * Plain text on every OS. As one JSON object (`{"message", "instructions"}`),
 * AFM 2 Core (an iPad on iOS 26) wrote "null" as its notes 18 times in 18, and
 * AFM 3 Core (an iPhone) answered it as a request ("Got it. … Shall I
 * proceed?"), then read that back in the reply's JSON as the user's own words.
 *
 * The instruction as the session's instructions, first or added last, isn't
 * followed: AFM 3 Core Advanced wrote its answer as the notes.
 */
export const draftPrompt = (
  message: string | undefined,
  instructions: string
) =>
  [`Instructions:\n${instructions}`, message && `Message:\n${message}`]
    .filter(Boolean)
    .join("\n\n")

/**
 * The reply's prompt once the notes and their prompt are out of the session:
 * one user message again, the user's own first (it went out with the notes'
 * prompt), then the notes under "Notes:". The notes alone without a message;
 * the message as it is without notes.
 */
export const thoughtsPrompt = (
  message: string | undefined,
  thoughts: string
) =>
  thoughts
    ? [message && `Message:\n${message}`, `Notes:\n${thoughts}`]
        .filter(Boolean)
        .join("\n\n")
    : (message ?? "")
