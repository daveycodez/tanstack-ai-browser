import assert from "node:assert/strict"
import { test } from "node:test"

import type { ModelMessage } from "@tanstack/ai"

import { withToolsAsText } from "./messages.js"

const call = (id: string, name: string) => ({
  id,
  type: "function" as const,
  function: { name, arguments: "{}" }
})

test("tool calls and results as text: results are the user's text, joined to the user's message; a call's own text stays", () => {
  const messages: Array<ModelMessage> = [
    { role: "user", content: "Hi" },
    { role: "assistant", content: "Hello!" },
    { role: "user", content: "Weather in Paris and Rome?" },
    {
      role: "assistant",
      content: "Checking.",
      toolCalls: [call("a", "get_weather"), call("b", "get_weather")]
    },
    { role: "tool", toolCallId: "a", content: '{"city":"Paris","c":21}' },
    { role: "tool", toolCallId: "b", content: '{"city":"Rome","c":25}' },
    { role: "assistant", content: null, toolCalls: [call("c", "get_time")] },
    { role: "tool", toolCallId: "c", content: "10:00" }
  ]
  assert.deepEqual(withToolsAsText(messages), [
    { role: "user", content: "Hi" },
    { role: "assistant", content: "Hello!" },
    { role: "user", content: "Weather in Paris and Rome?" },
    { role: "assistant", content: "Checking." },
    {
      role: "user",
      content: '{"city":"Paris","c":21}\n\n{"city":"Rome","c":25}\n\n10:00'
    }
  ])
})

test("a conversation with no tool calls is the same", () => {
  const messages: Array<ModelMessage> = [
    { role: "user", content: "Hi" },
    { role: "assistant", content: "Hello!" },
    { role: "user", content: "Bye" }
  ]
  assert.deepEqual(withToolsAsText(messages), messages)
})
