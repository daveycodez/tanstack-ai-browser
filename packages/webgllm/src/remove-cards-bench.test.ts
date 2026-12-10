/**
 * The removeCards bench's scoring (bench/remove-cards-score.ts): a run is
 * OK only for a call the tool choice allows whose arguments, as the model
 * wrote them, fit its tool's schema.
 */
import assert from "node:assert/strict"
import { beforeEach, test } from "node:test"
import { chat } from "@tanstack/ai"
import { WebGLLM, WebGLLMError } from "webgllm"

import {
  readRun,
  tools,
  wrong,
  type ToolChoice
} from "../bench/remove-cards-score.js"
import { webgllmText } from "./adapter.js"
import { chunk, fake, MODEL, usageChunk } from "./fake-webgllm.test.js"

;(WebGLLM as unknown as { isSupported: () => boolean }).isSupported = () => true
beforeEach(() => fake.reset())

/** The bench's score for a reply whose call has these raw arguments (or a text reply, or an error). */
async function score(
  reply: { name: string; args: string } | { text: string } | Error,
  toolChoice: ToolChoice = "required"
) {
  fake.script = () =>
    reply instanceof Error
      ? [chunk({ role: "assistant", content: "" }), reply]
      : "text" in reply
        ? [
            chunk({ role: "assistant", content: reply.text }),
            chunk({}, "stop"),
            usageChunk()
          ]
        : [
            chunk({
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: "call_1",
                  type: "function",
                  function: { name: reply.name, arguments: reply.args }
                }
              ]
            }),
            chunk({}, "tool_calls"),
            usageChunk()
          ]
  const stream = chat({
    adapter: webgllmText(MODEL),
    threadId: "score",
    messages: [{ role: "user", content: "remove all the cards from my deck" }],
    tools,
    toolChoice,
    agentLoopStrategy: () => false
  } as never) as AsyncIterable<Record<string, any>>
  try {
    const { calls } = await readRun(stream)
    return wrong(calls, toolChoice) ?? "OK"
  } catch (error) {
    return `ERROR: ${(error as Error).message}`
  }
}

const valid = JSON.stringify({
  cards: [{ cardName: "Lightning Bolt", quantity: 4, board: "mainboard" }]
})
const byName = { type: "tool", name: "removeCardsByName" } as const

test("arguments that aren't a JSON object fail, though TOOL_CALL_END's input is {}; a genuine {} passes", async () => {
  assert.match(
    await score({ name: "removeCardsByDescription", args: "42" }),
    /Expected "object"/
  )
  assert.match(
    await score({ name: "removeCardsByDescription", args: '"remove all"' }),
    /Expected "object"/
  )
  assert.match(
    await score({ name: "removeCardsByDescription", args: "{" }),
    /aren't JSON/
  )
  assert.equal(
    await score({ name: "removeCardsByDescription", args: "{}" }),
    "OK"
  )
})

test("a property the schema doesn't declare fails, toString and constructor too", async () => {
  const extra = (key: string) =>
    JSON.stringify({ ...JSON.parse(valid), [key]: "some text" })
  assert.match(
    await score({ name: "removeCardsByName", args: extra("toString") }),
    /toString/
  )
  const card = JSON.stringify({
    cards: [{ cardName: "x", quantity: 1, board: "deck", constructor: 1 }]
  })
  assert.match(
    await score({ name: "removeCardsByName", args: card }),
    /constructor/
  )
})

test("no call, a tool the choice doesn't allow, and quantity 0 fail; an engine error is an error; a valid call passes", async () => {
  assert.equal(await score({ text: "Which cards?" }, byName), "no tool call")
  assert.match(
    await score({ name: "removeCardsByDescription", args: "{}" }, byName),
    /only removeCardsByName/
  )
  const zero = JSON.stringify({
    cards: [{ cardName: "all", quantity: 0, board: "deck" }]
  })
  assert.match(
    await score({ name: "removeCardsByName", args: zero }, byName),
    /less than 1/
  )
  assert.match(
    await score(new WebGLLMError("invalid-output", "schema-mismatch"), byName),
    /^ERROR: schema-mismatch/
  )
  assert.equal(
    await score({ name: "removeCardsByName", args: valid }, byName),
    "OK"
  )
})
