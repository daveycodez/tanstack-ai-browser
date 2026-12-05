/**
 * The conversation as the Prompt API reads it: user messages with their
 * images and audio (loaded as Blobs), the model's messages with their tool
 * calls, and tool results as user messages. With the browser's own tool use,
 * calls are `tool-call` content and results `tool-response` content; else
 * they're JSON lines in a ```tool_call fence and a
 * ```tool_result fence.
 */
import type { ContentPart, ModelMessage } from "@tanstack/ai"

import type { MediaInput } from "./model.js"
import { toolCallFence, toolResultFence, toolResultLine } from "./tools.js"
import type {
  LanguageModelContent,
  LanguageModelMessage,
  LanguageModelToolClasses,
  LanguageModelToolResultContent
} from "./types.js"

/** The text of a message's content, without its images or audio. */
export function contentText(content: ModelMessage["content"]) {
  if (typeof content === "string") return content
  return (content ?? [])
    .map((part) => (part.type === "text" ? part.content : ""))
    .join("")
}

/** The kinds of media in a conversation, which its session must expect. */
export function mediaIn(
  messages: ReadonlyArray<ModelMessage>
): Array<MediaInput> {
  const kinds = new Set<MediaInput>()
  for (const m of messages) {
    if (m.role !== "user" || typeof m.content === "string") continue
    for (const part of m.content ?? []) {
      if (part.type === "image" || part.type === "audio") kinds.add(part.type)
    }
  }
  return [...kinds].sort()
}

function base64Blob(value: string, mimeType: string | undefined) {
  const data = value.startsWith("data:")
    ? value.slice(value.indexOf(",") + 1)
    : value
  const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
  return new Blob([bytes], { type: mimeType ?? "" })
}

async function loadMedia(
  type: MediaInput,
  source: { type: string; value: string; mimeType?: string }
) {
  if (source.type === "data") return base64Blob(source.value, source.mimeType)
  if (source.type !== "url") {
    throw new Error(
      `The Prompt API takes ${type} as data or a URL, not a ${source.type} source.`
    )
  }
  const response = await fetch(source.value)
  if (!response.ok)
    throw new Error(`${source.value.slice(0, 120)}: HTTP ${response.status}`)
  return response.blob()
}

async function userContent(
  content: ModelMessage["content"]
): Promise<LanguageModelMessage["content"]> {
  if (typeof content === "string" || !content) return content ?? ""
  if (content.every((part) => part.type === "text")) return contentText(content)
  return Promise.all(
    content.map(async (part: ContentPart): Promise<LanguageModelContent> => {
      if (part.type === "text") return { type: "text", value: part.content }
      if (part.type === "image" || part.type === "audio") {
        return {
          type: part.type,
          value: await loadMedia(part.type, part.source)
        }
      }
      throw new Error(
        `The Prompt API takes text, images and audio, not ${part.type}.`
      )
    })
  )
}

/** Whether a value holds a null anywhere, which a `tool-response`'s `object` can't. */
function holdsNull(value: unknown): boolean {
  if (value === null) return true
  if (value && typeof value === "object")
    return Object.values(value).some(holdsNull)
  return false
}

/**
 * A tool's output as a `tool-response` result: its JSON object (or array)
 * as an object, else its text. JSON with a null in it goes as its text, as
 * written: dropping the nulls would shift arrays and lose null against absent.
 */
function toolResult(content: string): Array<LanguageModelToolResultContent> {
  try {
    const value = JSON.parse(content) as unknown
    if (value && typeof value === "object" && !holdsNull(value))
      return [{ type: "object", value }]
  } catch {
    // Text.
  }
  return [{ type: "text", value: content }]
}

/** Earlier calls' arguments, as an object (the Prompt API's `LanguageModelToolCall` takes one). */
/** JSON text for a value with every object's keys sorted: equal values, equal text. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(
      ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)
    )
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`
  }
  return JSON.stringify(value) ?? "null"
}

function argumentsOf(json: string): Record<string, unknown> {
  try {
    const value = JSON.parse(json || "{}") as unknown
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

/**
 * The conversation as Prompt API messages, from `start` on (a kept session
 * holds the rest); a step's tool results share one message. `tools` are the
 * browser's tool-use classes, for its own tool use; without them, calls and
 * results are text in fences (tools.ts). Tool names come from the whole conversation.
 */
export async function toLanguageModelMessages(
  messages: ReadonlyArray<ModelMessage>,
  start = 0,
  tools?: LanguageModelToolClasses
): Promise<Array<LanguageModelMessage>> {
  const out: Array<LanguageModelMessage> = []
  const toolNames = new Map<string, string>()
  // Where a tool is called more than once in a message, its result lines link back to their calls without ids:
  // by the call's arguments, and by its place in the message (1 for the first call) where another call to the
  // tool has the same arguments.
  const repeated = new Map<string, { args: unknown; position?: number }>()
  for (const m of messages) {
    const calls = m.toolCalls ?? []
    for (const call of calls) toolNames.set(call.id, call.function.name)
    if (calls.length < 2) continue
    // Each call's name and arguments counted once: how many calls share the name, and the name and arguments.
    const named = new Map<string, number>()
    for (const call of calls)
      named.set(call.function.name, (named.get(call.function.name) ?? 0) + 1)
    const parsed = calls.map((call) =>
      (named.get(call.function.name) ?? 0) > 1
        ? argumentsOf(call.function.arguments)
        : undefined
    )
    const keys = calls.map((call, index) =>
      parsed[index] === undefined
        ? undefined
        : `${call.function.name}\u0000${canonical(parsed[index])}`
    )
    const same = new Map<string, number>()
    for (const key of keys)
      if (key !== undefined) same.set(key, (same.get(key) ?? 0) + 1)
    for (const [index, call] of calls.entries()) {
      const key = keys[index]
      if (key === undefined) continue
      repeated.set(call.id, {
        args: parsed[index],
        ...((same.get(key) ?? 0) > 1 && { position: index + 1 })
      })
    }
  }
  let results: Array<string> | Array<LanguageModelContent> | undefined
  for (const m of messages.slice(start)) {
    if (m.role === "tool") {
      const callId = m.toolCallId ?? ""
      if (tools) {
        const name = toolNames.get(callId) ?? "tool"
        const value =
          m.error !== undefined
            ? new tools.LanguageModelToolError({
                callId,
                callID: callId,
                name,
                errorMessage: m.error
              })
            : new tools.LanguageModelToolSuccess({
                callId,
                callID: callId,
                name,
                result: toolResult(contentText(m.content))
              })
        const part: LanguageModelContent = { type: "tool-response", value }
        if (results) {
          ;(results as Array<LanguageModelContent>).push(part)
        } else {
          results = [part]
          out.push({ role: "user", content: results })
        }
        continue
      }
      const link = repeated.get(callId)
      const line = toolResultLine(
        toolNames.get(callId) ?? "tool",
        contentText(m.content),
        m.error,
        link?.args,
        link?.position
      )
      if (results) {
        ;(results as Array<string>).push(line)
        out[out.length - 1] = {
          role: "user",
          content: toolResultFence(results as Array<string>)
        }
      } else {
        results = [line]
        out.push({ role: "user", content: toolResultFence(results) })
      }
      continue
    }
    results = undefined
    if (m.role === "assistant") {
      const text = contentText(m.content)
      if (tools && m.toolCalls?.length) {
        out.push({
          role: "assistant",
          content: [
            ...(text ? [{ type: "text" as const, value: text }] : []),
            ...m.toolCalls.map((call) => ({
              type: "tool-call" as const,
              value: new tools.LanguageModelToolCall({
                callId: call.id,
                callID: call.id,
                name: call.function.name,
                arguments: argumentsOf(call.function.arguments)
              })
            }))
          ]
        })
        continue
      }
      // Text written before a call is a message of its own, and the call another. Joined in one message,
      // even "Certainly!" before the call cost the next request its call: Gemini Nano (Chrome 158), asked
      // "can you add one?" after a card's lookup, added that card in 0 or 1 of 10 runs with the text joined,
      // in 9 or 10 of 10 with it apart (and 9 of 10 with no text). Call first, then the text: 16 of 20.
      // Through the adapter, after a lookup with text before it, 4 of 7 chats added the card, against 0 of 6.
      if (text) out.push({ role: "assistant", content: text })
      if (m.toolCalls?.length)
        out.push({ role: "assistant", content: toolCallFence(m.toolCalls) })
    } else {
      const content = await userContent(m.content)
      if (content.length > 0) out.push({ role: "user", content })
    }
  }
  return out
}
