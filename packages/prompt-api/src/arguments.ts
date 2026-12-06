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
 */
import type { ModelMessage, Tool } from "@tanstack/ai"
import { contentText } from "./messages.js"

/**
 * The evidence for a call's arguments: the conversation's words (the user's
 * messages, the assistant's replies) and its tool results, in order, then the
 * latest request. Any tool, any result. Not the tool calls themselves: their
 * arguments are what's being written.
 */
export function argumentEvidence(messages: ReadonlyArray<ModelMessage>) {
  const names = new Map<string, string>()
  let latest = ""
  const lines: Array<string> = []
  for (const m of messages) {
    if (m.role === "user") {
      latest = contentText(m.content)
      lines.push(`User: ${JSON.stringify(latest)}`)
    } else if (m.role === "assistant") {
      for (const call of m.toolCalls ?? [])
        names.set(call.id, call.function.name)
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

/** The ask for a call's arguments: the evidence, the tool and its schema. */
export function argumentsPrompt(
  messages: ReadonlyArray<ModelMessage>,
  tool: Tool,
  schema: object
) {
  return `${argumentEvidence(messages)}\n\nThe latest request calls the tool ${tool.name}${tool.description ? ` (${tool.description})` : ""}, whose arguments follow this schema:\n${JSON.stringify(schema)}\n\nWrite the arguments for that call, for the latest request.`
}
