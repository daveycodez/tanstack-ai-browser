/**
 * TanStack AI's messages as a native session's conversation (`NativeMessage`):
 * text, the assistant's tool calls, and the tools' results. The framework
 * reads text only here, so other parts are left out.
 */
import type { ModelMessage } from "@tanstack/ai"

import type { NativeMessage } from "./native.js"

/** A message's text: its string, or its text parts joined. */
export function contentText(content: ModelMessage["content"]): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content
    .map((part) => (part.type === "text" ? part.content : ""))
    .filter(Boolean)
    .join("\n")
}

/** The messages as a session's conversation, each tool result named by its call's tool. */
export function toNativeMessages(
  messages: ReadonlyArray<ModelMessage>
): Array<NativeMessage> {
  const toolNames = new Map<string, string>()
  return messages.map((m): NativeMessage => {
    if (m.role === "tool") {
      const id = m.toolCallId ?? ""
      return {
        role: "tool",
        toolCallId: id,
        name: m.name ?? toolNames.get(id) ?? "",
        text: contentText(m.content)
      }
    }
    if (m.role === "assistant") {
      const toolCalls = (m.toolCalls ?? []).map((call) => {
        toolNames.set(call.id, call.function.name)
        return {
          id: call.id,
          name: call.function.name,
          arguments: call.function.arguments || "{}"
        }
      })
      return {
        role: "assistant",
        text: contentText(m.content),
        ...(toolCalls.length > 0 && { toolCalls })
      }
    }
    return { role: "user", text: contentText(m.content) }
  })
}

/**
 * The messages with their tool calls and results as text, for a session that
 * offers no tools where the framework can't keep the model from calling one
 * (before iOS/macOS 27): each result is the user's text, written with the call
 * it answers (matched by `toolCallId`) as `name(arguments): result`, so results
 * of the same tool stay told apart by their arguments. A call with no text of
 * its own goes, and user texts that meet are one message. A tool call in a
 * session with no tools to call is one AFM 2 Core continues with a call of its
 * own: it answers "null" (iPad, 17 of 18 runs; the same content as text, 6 of 6
 * answers), or the framework fails to decode the call. Of the ways to write a
 * result tried there, `name arguments` on a line above it had AFM 2 Core write
 * calls out as its reply (3 of 8); `name(arguments): result` answered 16 of 16,
 * and told two cities' temperatures apart 12 of 12 with the calls swapped.
 */
export function withToolsAsText(
  messages: ReadonlyArray<ModelMessage>
): Array<ModelMessage> {
  // The calls made so far: a result answers the latest call with its id before it (ids can be used again in a later turn).
  const calls = new Map<string, { name: string; arguments: string }>()
  const out: Array<ModelMessage> = []
  for (const m of messages) {
    if (m.role === "assistant")
      for (const call of m.toolCalls ?? [])
        calls.set(call.id, {
          name: call.function.name,
          arguments: call.function.arguments || "{}"
        })
    let text = contentText(m.content)
    if (m.role === "tool") {
      const call = m.toolCallId ? calls.get(m.toolCallId) : undefined
      const name = call?.name ?? m.name
      if (name) text = `${name}(${call?.arguments ?? "{}"}): ${text}`
    }
    if (m.role === "tool" || m.role === "user") {
      const prev = out.at(-1)
      if (prev?.role === "user") {
        out[out.length - 1] = {
          role: "user",
          content: [contentText(prev.content), text]
            .filter(Boolean)
            .join("\n\n")
        }
      } else out.push({ role: "user", content: text })
      continue
    }
    if (text) out.push({ role: "assistant", content: text })
  }
  return out
}
