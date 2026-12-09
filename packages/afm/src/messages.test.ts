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
      content:
        'get_weather({}): {"city":"Paris","c":21}\n\nget_weather({}): {"city":"Rome","c":25}\n\nget_time({}): 10:00'
    }
  ])
})

test("a result is written with the call it answers, matched by toolCallId; one with no call found keeps its own name, or stays as it is", () => {
  const messages: Array<ModelMessage> = [
    { role: "user", content: "Paris or Rome?" },
    {
      role: "assistant",
      content: null,
      toolCalls: [
        {
          id: "r",
          type: "function",
          function: { name: "get_weather", arguments: '{"city":"Rome"}' }
        },
        {
          id: "p",
          type: "function",
          function: { name: "get_weather", arguments: '{"city":"Paris"}' }
        }
      ]
    },
    { role: "tool", toolCallId: "p", content: "21" },
    { role: "tool", toolCallId: "r", content: "25" },
    {
      role: "tool",
      toolCallId: "x",
      name: "get_time",
      content: "10:00"
    } as ModelMessage,
    { role: "tool", toolCallId: "y", content: "?" }
  ]
  assert.deepEqual(withToolsAsText(messages), [
    {
      role: "user",
      content:
        'Paris or Rome?\n\nget_weather({"city":"Paris"}): 21\n\nget_weather({"city":"Rome"}): 25\n\nget_time({}): 10:00\n\n?'
    }
  ])
})

test("a call id used again in a later turn: each result answers the call with that id before it", () => {
  const weather = (city: string): ModelMessage => ({
    role: "assistant",
    content: null,
    toolCalls: [
      {
        id: "c0",
        type: "function",
        function: { name: "get_weather", arguments: `{"city":"${city}"}` }
      }
    ]
  })
  const messages: Array<ModelMessage> = [
    { role: "user", content: "Paris?" },
    weather("Paris"),
    { role: "tool", toolCallId: "c0", content: "21" },
    { role: "assistant", content: "21 degrees." },
    { role: "user", content: "Rome?" },
    weather("Rome"),
    { role: "tool", toolCallId: "c0", content: "25" }
  ]
  assert.deepEqual(withToolsAsText(messages), [
    { role: "user", content: 'Paris?\n\nget_weather({"city":"Paris"}): 21' },
    { role: "assistant", content: "21 degrees." },
    { role: "user", content: 'Rome?\n\nget_weather({"city":"Rome"}): 25' }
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
