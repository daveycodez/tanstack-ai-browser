import type { Tool } from "@tanstack/ai"

import { declaredArguments } from "./arguments.js"

/** The fields of the tool-call events this reads; any other chunk passes through. */
type Chunk = {
  type: string
  toolCallId?: string
  toolCallName?: string
  toolName?: string
  delta?: string
  args?: unknown
  input?: unknown
}

/**
 * An adapter's stream with each tool call's arguments as `declaredArguments`
 * leaves them for the tool's input schema. The call is repaired where it ends
 * (`TOOL_CALL_END`): its `input`, and its `args` text written again from it,
 * which `chat()` runs the tool with. Its streamed `TOOL_CALL_ARGS` pieces are
 * as the model wrote them. A call to a tool not in `tools`, or whose arguments
 * aren't JSON, goes on as it is, for `chat()` to report.
 */
export async function* withDeclaredArguments<T extends { type: string }>(
  stream: AsyncIterable<T>,
  tools: ReadonlyArray<Pick<Tool, "name" | "inputSchema">> | undefined
): AsyncIterable<T> {
  if (!tools?.length) return yield* stream
  const names = new Map<string, string>()
  const written = new Map<string, string>()
  for await (const chunk of stream) {
    const event = chunk as T & Chunk
    const id = event.toolCallId ?? ""
    if (event.type === "TOOL_CALL_START") {
      const name = event.toolCallName ?? event.toolName
      if (name) names.set(id, name)
      written.set(id, "")
    } else if (event.type === "TOOL_CALL_ARGS") {
      written.set(
        id,
        typeof event.args === "string"
          ? event.args
          : (written.get(id) ?? "") + (event.delta ?? "")
      )
    } else if (event.type === "TOOL_CALL_END") {
      yield repairedEnd(event, id)
      continue
    }
    yield chunk
  }

  function repairedEnd(end: T & Chunk, id: string): T {
    const tool = tools?.find(
      (t) => t.name === (end.toolCallName ?? end.toolName ?? names.get(id))
    )
    if (!tool) return end
    let input = end.input
    if (input === undefined) {
      const text = typeof end.args === "string" ? end.args : written.get(id)
      try {
        input = JSON.parse(text?.trim() || "{}")
      } catch {
        return end
      }
    }
    const { args, repaired } = declaredArguments(tool.inputSchema, input)
    return repaired ? { ...end, input: args, args: JSON.stringify(args) } : end
  }
}
