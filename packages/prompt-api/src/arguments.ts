/**
 * A call's arguments, written again apart from the conversation (tools by
 * prompt). The model picks the tool in its reply (after its notes, with
 * thinking); a fresh session, with no system prompt, no persona and no notes,
 * then writes the call's arguments from the evidence alone: the conversation's
 * words and tool results, the latest request, and the tool's schema, which
 * holds the answer (`responseConstraint`).
 *
 * Why: Gemini Nano (Chrome 158) chose the right tool but wrote the wrong
 * arguments for a follow-up such as "can you add one?" after a card was asked
 * about. With thinking, its notes read "one" as "any card"; without, it wrote a
 * card of its own. Rewritten apart, the arguments followed the card the
 * conversation was about: of 36 such calls without thinking, 21 right became
 * 29, and none of the right ones broke. The evidence holds the replies as well
 * as the results: a card answered from memory, with no lookup, is only there.
 *
 * Not the caller's system prompt: with a deck builder's (a cheerful persona
 * who helps build a deck) in its ask, the pass named another card in 7 of 24
 * adds, against none without it. An argument only the system prompt settles
 * is then the model's as it wrote it, or one the pass writes without it.
 */
import type { ModelMessage, Tool } from "@tanstack/ai"
import { contentText } from "./messages.js"

/**
 * The evidence for a call's arguments: the conversation's words (the user's messages, the assistant's replies) and its
 * tool results, in order, then the latest request. Any tool, any result. Not
 * the tool calls themselves, except to tell apart the results of one tool
 * called more than once in a message: each is named with its call's arguments
 * (and, where those are the same too, its place in the message), as the
 * conversation shows them to the model (`toolResultLine`).
 */
export function argumentEvidence(messages: ReadonlyArray<ModelMessage>) {
  // Each call's result, named: the tool, and its arguments where the message calls that tool more than once.
  const names = new Map<string, string>()
  let latest = ""
  const lines: Array<string> = []
  for (const m of messages) {
    if (m.role === "user") {
      latest = contentText(m.content)
      lines.push(`User: ${JSON.stringify(latest)}`)
    } else if (m.role === "assistant") {
      const calls = m.toolCalls ?? []
      const count = (
        key: (c: (typeof calls)[number]) => string,
        c: (typeof calls)[number]
      ) => calls.filter((other) => key(other) === key(c)).length
      for (const [index, call] of calls.entries()) {
        const { name, arguments: args } = call.function
        const place = calls
          .slice(0, index + 1)
          .filter(
            (c) => c.function.name === name && c.function.arguments === args
          ).length
        names.set(
          call.id,
          count((c) => c.function.name, call) === 1
            ? name
            : `${name} ${compact(args)}${count((c) => c.function.name + c.function.arguments, call) > 1 ? ` (call ${place})` : ""}`
        )
      }
      const text = contentText(m.content).trim()
      if (text) lines.push(`Assistant: ${JSON.stringify(text)}`)
    } else if (m.role === "tool") {
      const name = names.get(m.toolCallId ?? "") ?? "The tool"
      lines.push(
        m.error !== undefined
          ? `${name} failed: ${m.error}`
          : `${name} returned: ${contentText(m.content)}`
      )
    }
  }
  return `The conversation so far:\n\n${lines.join("\n")}\n\nLatest request: ${JSON.stringify(latest)}`
}

/** A call's arguments as compact JSON, or as written where they aren't JSON. */
function compact(args: string) {
  try {
    return JSON.stringify(JSON.parse(args))
  } catch {
    return args
  }
}

/** The ask for a call's arguments: the evidence, the tool and its schema. */
export function argumentsPrompt(
  messages: ReadonlyArray<ModelMessage>,
  tool: Tool,
  schema: object
) {
  return `${argumentEvidence(messages)}\n\nThe latest request calls the tool ${tool.name}${tool.description ? ` (${tool.description})` : ""}, whose arguments follow this schema:\n${JSON.stringify(schema)}\n\nWrite the arguments for that call, for the latest request.`
}
