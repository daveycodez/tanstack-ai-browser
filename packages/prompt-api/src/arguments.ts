/**
 * A call's arguments, written again apart from the conversation (tools by
 * prompt). The model picks the tool in its reply, after its notes; a fresh
 * session, with no system prompt, no persona and no notes, then writes the
 * call's arguments from the evidence alone: each earlier tool result with
 * the user's request it answered, the latest request, and the tool's schema,
 * which holds the answer (`responseConstraint`).
 *
 * Why: Gemini Nano (Chrome 158) with thinking on chose the right tool but
 * wrote the wrong arguments for a follow-up such as "can you add one?" after
 * a card was looked up. Its notes read "one" as "any card", and the call
 * followed the notes. Rewritten apart, the arguments followed the results
 * the request referred to: of ten such calls, the five with the wrong
 * arguments were all put right, and the three right ones stayed right.
 */
import type { ModelMessage, Tool } from "@tanstack/ai"
import { contentText } from "./messages.js"

/**
 * The evidence for a call's arguments: each earlier tool result after the
 * user request it answered, then the latest request. Any tool, any result.
 */
export function argumentEvidence(messages: ReadonlyArray<ModelMessage>) {
  const names = new Map<string, string>()
  let asked = ""
  let latest = ""
  const pairs: Array<string> = []
  for (const m of messages) {
    if (m.role === "user") {
      asked = contentText(m.content)
      latest = asked
    } else if (m.role === "assistant") {
      for (const call of m.toolCalls ?? [])
        names.set(call.id, call.function.name)
    } else if (m.role === "tool") {
      const name = names.get(m.toolCallId ?? "") ?? "The tool"
      const value =
        m.error !== undefined
          ? `failed: ${m.error}`
          : `returned: ${contentText(m.content)}`
      pairs.push(`Request: ${JSON.stringify(asked)}\n${name} ${value}`)
    }
  }
  return `${pairs.length ? `Earlier tool results, each after the request it answered:\n\n${pairs.join("\n\n")}\n\n` : ""}Latest request: ${JSON.stringify(latest)}`
}

/** The ask for a call's arguments: the evidence, the tool and its schema. */
export function argumentsPrompt(
  messages: ReadonlyArray<ModelMessage>,
  tool: Tool,
  schema: object
) {
  return `${argumentEvidence(messages)}\n\nThe latest request calls the tool ${tool.name}${tool.description ? ` (${tool.description})` : ""}, whose arguments follow this schema:\n${JSON.stringify(schema)}\n\nWrite the arguments for that call, for the latest request.`
}
