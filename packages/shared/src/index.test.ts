import assert from "node:assert/strict"
import { test } from "node:test"

import type { StreamChunk } from "@tanstack/ai"

import { declaredArguments, withDeclaredArguments } from "./index.js"

const none = { type: "object", properties: {}, additionalProperties: false }
const add = {
  type: "object",
  properties: {
    cardName: { type: "string" },
    board: { type: "string" },
    quantity: { type: "integer" }
  },
  required: ["cardName"],
  additionalProperties: false
}

test("a near-miss key becomes the property it clearly means: a typo, or another case or separator", () => {
  assert.deepEqual(
    declaredArguments(add, { cardName: "Opt", baord: "sideboard" }),
    { args: { cardName: "Opt", board: "sideboard" }, repaired: true }
  )
  for (const key of ["card_name", "CardName", "card-name", "cardname"])
    assert.deepEqual(
      declaredArguments(add, { [key]: "Opt" }).args,
      { cardName: "Opt" },
      key
    )
  assert.deepEqual(
    declaredArguments(add, { cardName: "Opt", quantitiy: 2 }).args,
    { cardName: "Opt", quantity: 2 }
  )
})

test("an invented key goes, and so does a copy of the schema's own keyword", () => {
  assert.deepEqual(
    declaredArguments(add, { cardName: "Opt", color: "blue" }).args,
    { cardName: "Opt" }
  )
  assert.deepEqual(
    declaredArguments(add, { cardName: "Opt", required: ["cardName"] }).args,
    { cardName: "Opt" }
  )
  assert.deepEqual(
    declaredArguments(none, { cardName: "Brainstorm", cardQuantity: 1 }),
    { args: {}, repaired: true }
  )
})

test("a near-miss to two properties goes, and so does one whose property the call already sets", () => {
  const two = {
    type: "object",
    properties: { deckId: { type: "string" }, deckIds: { type: "array" } },
    additionalProperties: false
  }
  // One edit from each.
  assert.deepEqual(declaredArguments(two, { deck_idz: "d1" }).args, {})
  assert.deepEqual(
    declaredArguments(add, { cardName: "Opt", card_name: "Duress" }).args,
    { cardName: "Opt" }
  )
  // An earlier rename sets it too.
  assert.deepEqual(
    declaredArguments(add, { card_name: "Opt", cardname: "Duress" }).args,
    { cardName: "Opt" }
  )
})

test("only a property name of 4 or more letters takes a typo; another case or separator works for any", () => {
  const short = {
    type: "object",
    properties: { to: { type: "string" }, id: { type: "string" } },
    additionalProperties: false
  }
  assert.deepEqual(declaredArguments(short, { too: "x", ID: "1" }).args, {
    id: "1"
  })
})

test("a schema that doesn't close keeps every key; a call that needs nothing is the value given", () => {
  const made = { cardName: "Brainstorm", cardQuantity: 1 }
  for (const open of [{ type: "object", properties: {} }, undefined])
    assert.deepEqual(declaredArguments(open, made), {
      args: made,
      repaired: false
    })
  const fine = { cardName: "Opt", board: "sideboard" }
  assert.equal(declaredArguments(add, fine).args, fine)
  assert.equal(declaredArguments(add, fine).repaired, false)
})

test("nested levels: items, prefixItems, a tuple's additionalItems, additionalProperties schemas, patternProperties and allOf; not anyOf", () => {
  const card = {
    type: "object",
    properties: { name: { type: "string" } },
    additionalProperties: false
  }
  const schema = {
    type: "object",
    properties: {
      cards: { type: "array", items: card },
      pair: { type: "array", prefixItems: [none] },
      tuple: {
        type: "array",
        items: [{ type: "string" }],
        additionalItems: card
      },
      boards: { type: "object", additionalProperties: none },
      meta: { allOf: [none] },
      either: { anyOf: [none] }
    },
    patternProperties: { "^tag_": none },
    additionalProperties: false
  }
  const { args } = declaredArguments(schema, {
    cards: [{ nmae: "Opt", count: 4 }],
    pair: [{ b: 1 }],
    tuple: ["x", { Name: "Duress", c: 1 }],
    boards: { side: { d: 1 } },
    meta: { e: 1 },
    either: { f: 1 },
    tag_main: { g: 1 },
    // Near cards, which the call already sets: it goes.
    crads: []
  })
  assert.deepEqual(args, {
    cards: [{ name: "Opt" }],
    pair: [{}],
    tuple: ["x", { name: "Duress" }],
    boards: { side: {} },
    meta: {},
    either: { f: 1 },
    tag_main: {}
  })
})

test("a renamed key's value is repaired under its property's schema", () => {
  const schema = {
    type: "object",
    properties: { cards: { type: "array", items: none } },
    additionalProperties: false
  }
  assert.deepEqual(declaredArguments(schema, { crads: [{ x: 1 }] }).args, {
    cards: [{}]
  })
})

test("a repair keeps every other key as an own property, __proto__ included", () => {
  const schema = {
    type: "object",
    properties: {
      labels: { type: "object", additionalProperties: { type: "string" } },
      options: none
    },
    additionalProperties: false
  }
  const { args } = declaredArguments(
    schema,
    JSON.parse('{"labels": {"__proto__": "docs"}, "options": {"fast": true}}')
  )
  assert.equal(
    JSON.stringify(args),
    '{"labels":{"__proto__":"docs"},"options":{}}'
  )
})

const collect = async (stream: AsyncIterable<StreamChunk>) => {
  const chunks: Array<StreamChunk> = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

async function* events(
  name: string,
  args: string,
  end: Record<string, unknown> = {}
): AsyncIterable<StreamChunk> {
  const base = { model: "m", timestamp: 0 }
  yield {
    type: "TOOL_CALL_START",
    toolCallId: "c1",
    toolCallName: name,
    ...base
  } as StreamChunk
  yield {
    type: "TOOL_CALL_ARGS",
    toolCallId: "c1",
    delta: args.slice(0, 5),
    ...base
  } as StreamChunk
  yield {
    type: "TOOL_CALL_ARGS",
    toolCallId: "c1",
    delta: args.slice(5),
    ...base
  } as StreamChunk
  yield {
    type: "TOOL_CALL_END",
    toolCallId: "c1",
    ...base,
    ...end
  } as StreamChunk
  yield {
    type: "RUN_FINISHED",
    runId: "r",
    finishReason: "tool_calls",
    ...base
  } as StreamChunk
}

const tools = [
  { name: "undo", inputSchema: none },
  { name: "add", inputSchema: add }
] as never

test("a stream's call ends with its input and args repaired, from the streamed text or the end's own input; the pieces stay as written", async () => {
  const written = '{"cardName":"Opt","baord":"sideboard","color":"blue"}'
  for (const end of [{}, { input: JSON.parse(written) }, { args: written }]) {
    const chunks = await collect(
      withDeclaredArguments(events("add", written, end), tools)
    )
    const last = chunks.find(
      (c) => c.type === "TOOL_CALL_END"
    ) as unknown as Record<string, unknown>
    assert.deepEqual(
      last.input,
      { cardName: "Opt", board: "sideboard" },
      JSON.stringify(end)
    )
    assert.equal(last.args, '{"cardName":"Opt","board":"sideboard"}')
    assert.equal(
      chunks
        .filter((c) => c.type === "TOOL_CALL_ARGS")
        .map((c) => (c as { delta: string }).delta)
        .join(""),
      written
    )
    assert.equal(chunks.length, 5)
  }
})

test("a call that needs nothing, to an unknown tool, or that isn't JSON goes on as it is", async () => {
  for (const [name, args] of [
    ["add", '{"cardName":"Opt","board":"sideboard"}'],
    ["other", '{"x":1}'],
    ["undo", '{"x":']
  ]) {
    const end = {
      type: "TOOL_CALL_END",
      toolCallId: "c1",
      model: "m",
      timestamp: 0
    }
    const chunks = await collect(
      withDeclaredArguments(events(name, args), tools)
    )
    assert.deepEqual(
      chunks.find((c) => c.type === "TOOL_CALL_END"),
      end,
      name
    )
  }
  const plain = await collect(
    withDeclaredArguments(events("undo", '{"a":1}'), undefined)
  )
  assert.equal((plain[3] as { input?: unknown }).input, undefined)
})
