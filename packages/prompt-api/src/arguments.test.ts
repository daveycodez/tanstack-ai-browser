import assert from "node:assert/strict"
import { test } from "node:test"
import type { ModelMessage } from "@tanstack/ai"
import { argumentEvidence } from "./arguments.js"

test("results of one tool called twice in a message are told apart by their call's arguments", () => {
  const history = (paris: string, rome: string): Array<ModelMessage> => [
    { role: "user", content: "Look up Paris and Rome." },
    {
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: "p",
          type: "function",
          function: { name: "lookup", arguments: '{"city":"Paris"}' }
        },
        {
          id: "r",
          type: "function",
          function: { name: "lookup", arguments: '{"city":"Rome"}' }
        }
      ]
    },
    { role: "tool", toolCallId: "p", content: paris },
    { role: "tool", toolCallId: "r", content: rome },
    { role: "user", content: "Use the token for Paris." }
  ]
  const one = argumentEvidence(history("A31", "B72"))
  const swapped = argumentEvidence(history("B72", "A31"))
  assert.notEqual(one, swapped)
  assert.match(one, /lookup \{"city":"Paris"\} returned: A31/)
})
