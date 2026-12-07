import assert from "node:assert/strict"
import { test } from "node:test"

import type { Tool } from "@tanstack/ai"

import {
  withoutWrittenCalls,
  WrittenCallStream,
  writtenCalls
} from "./written-calls.js"

const card = (board: Array<string>) => ({
  type: "object",
  properties: {
    card_name: { type: "string" },
    quantity: { type: "integer" },
    board: { type: "string", enum: board }
  },
  required: ["card_name", "quantity", "board"],
  additionalProperties: false
})
const tools = [
  {
    name: "lookup_similar_cards",
    description: "",
    inputSchema: {
      type: "object",
      properties: { card_name: { type: "string" } },
      required: ["card_name"],
      additionalProperties: false
    }
  },
  {
    name: "lookup_mtg_cards_by_name",
    description: "",
    inputSchema: {
      type: "object",
      properties: { card_names: { type: "array", items: { type: "string" } } },
      required: ["card_names"],
      additionalProperties: false
    }
  },
  {
    name: "lookup_deck_cards_by_name",
    description: "",
    inputSchema: {
      type: "object",
      properties: { card_names: { type: "array", items: { type: "string" } } },
      required: ["card_names"],
      additionalProperties: false
    }
  },
  {
    name: "remove_cards_from_deck_by_name",
    description: "",
    inputSchema: {
      type: "object",
      properties: {
        cards: {
          type: "array",
          items: card(["deck", "mainboard", "sideboard"])
        }
      },
      required: ["cards"],
      additionalProperties: false
    }
  },
  {
    name: "update_deck_settings",
    description: "",
    inputSchema: {
      type: "object",
      properties: {
        deck_name: { type: "string" },
        format: { type: "string", enum: ["pauper", "modern"] },
        deck_description: { type: "string" }
      },
      additionalProperties: false
    }
  }
] as unknown as Array<Tool>

// AFM 3 Core's replies on an iPhone, DeckGen's thread suite r2055t, as written.
test("a call in the model's own format, <ctrl46> strings and all, is read back", () => {
  const reply =
    "Oh, a fiery whisper of change! I’ll whisk away that searing blood!\n\nCall remove_cards_from_deck_by_name{cards:[{board:<ctrl46>deck<ctrl46>,card_name:<ctrl46>Searing Blood<ctrl46>,quantity:1}]}"
  assert.deepEqual(writtenCalls(reply, tools), [
    {
      name: "remove_cards_from_deck_by_name",
      arguments: {
        cards: [{ board: "deck", card_name: "Searing Blood", quantity: 1 }]
      }
    }
  ])
  assert.equal(
    withoutWrittenCalls(reply, new Set(["remove_cards_from_deck_by_name"])),
    "Oh, a fiery whisper of change! I’ll whisk away that searing blood!"
  )
})

test("the same format in a fence, without Call, is read back, and what follows it is left out of the session's text", () => {
  const reply =
    'Splendid! I’ll call it "Azorius Pauper"!\n\n```bash\nupdate_deck_settings{deck_description:<ctrl46>Azorius Pauper<ctrl46>,deck_name:<ctrl46>Azorius Pauper<ctrl46>,format:<ctrl46>pauper<ctrl46>}\n```\n\nThe deck now sparkles as "Azorius Pauper"! ✨'
  assert.deepEqual(writtenCalls(reply, tools), [
    {
      name: "update_deck_settings",
      arguments: {
        deck_description: "Azorius Pauper",
        deck_name: "Azorius Pauper",
        format: "pauper"
      }
    }
  ])
  assert.equal(
    withoutWrittenCalls(reply, new Set(["update_deck_settings"])),
    'Splendid! I’ll call it "Azorius Pauper"!'
  )
})

test('a JSON fence holding {"tool_calls": [...]} is read back', () => {
  const reply =
    'I\'ll see what cards dance like thoughtseize!\n\n```json\n{\n  "tool_calls": [\n    {\n      "name": "lookup_similar_cards",\n      "arguments": {\n        "card_name": "thoughtseize"\n      }\n    }\n  ]\n}\n```\n\nA-choo! Here are the cards:'
  assert.deepEqual(writtenCalls(reply, tools), [
    { name: "lookup_similar_cards", arguments: { card_name: "thoughtseize" } }
  ])
})

test("arguments as a JSON string, and a call under function, are read back", () => {
  assert.deepEqual(
    writtenCalls(
      '{"function": {"name": "lookup_similar_cards", "arguments": "{\\"card_name\\": \\"Opt\\"}"}}',
      tools
    ),
    [{ name: "lookup_similar_cards", arguments: { card_name: "Opt" } }]
  )
})

test("nothing is read back that names no tool offered, doesn't fit its schema, or names no tool at all", () => {
  // A made-up card, and bare arguments two tools would take.
  assert.deepEqual(
    writtenCalls(
      '```json\n{"card_name": "Thoughtseize", "oracle_text": "Target player..."}\n```',
      tools
    ),
    []
  )
  assert.deepEqual(
    writtenCalls('```json\n{"card_names": ["Thoughtseize"]}\n```', tools),
    []
  )
  // A tool the step doesn't offer.
  assert.deepEqual(writtenCalls("Call add_cards{cards:[]}", tools), [])
  // Arguments the schema turns away: no board, a format it doesn't allow.
  assert.deepEqual(
    writtenCalls(
      "remove_cards_from_deck_by_name{cards:[{card_name:<ctrl46>Opt<ctrl46>,quantity:1}]}",
      tools
    ),
    []
  )
  assert.deepEqual(
    writtenCalls(
      '{"name": "update_deck_settings", "arguments": {"format": "legacy"}}',
      tools
    ),
    []
  )
  // No tools at all.
  assert.deepEqual(
    writtenCalls(
      '{"name": "lookup_similar_cards", "arguments": {"card_name": "Opt"}}',
      []
    ),
    []
  )
})

test("ordinary replies are text: braces, code and a tool's name in a sentence", () => {
  for (const reply of [
    "Hello! What shall we build today? ✨",
    "Use {T}: add {R} to tap it for mana.",
    "I can call lookup_similar_cards for you if you like!",
    "```js\nconst deck = { cards: [] }\n```"
  ])
    assert.deepEqual(writtenCalls(reply, tools), [], reply)
})

test("the same call written twice is one call", () => {
  const call =
    '{"name": "lookup_similar_cards", "arguments": {"card_name": "Opt"}}'
  assert.equal(
    writtenCalls(
      `${call}\n\nlookup_similar_cards{card_name:<ctrl46>Opt<ctrl46>}`,
      tools
    ).length,
    1
  )
})

test("a message's text is untouched where it wrote no call", () => {
  assert.equal(
    withoutWrittenCalls(
      "Added it! {T} taps it.",
      new Set(["lookup_similar_cards"])
    ),
    "Added it! {T} taps it."
  )
})

/** A reply fed to the stream in pieces of `size` characters: what was shown, and the calls. */
function streamed(reply: string, size: number) {
  const stream = new WrittenCallStream(tools)
  let shown = ""
  for (let to = size; to < reply.length + size; to += size) {
    const { text, calls } = stream.push(reply.slice(0, to))
    shown += text
    if (calls.length > 0) return { shown, calls }
  }
  const { text, calls } = stream.end(reply)
  return { shown: shown + text, calls }
}

test("streamed in any pieces, a written call never shows, nor what follows it", () => {
  const replies = [
    "Oh, a fiery whisper of change! I’ll whisk away that searing blood!\n\nCall remove_cards_from_deck_by_name{cards:[{board:<ctrl46>deck<ctrl46>,card_name:<ctrl46>Searing Blood<ctrl46>,quantity:1}]}",
    'Splendid! I’ll call it "Azorius Pauper"!\n\n```bash\nupdate_deck_settings{deck_description:<ctrl46>Azorius Pauper<ctrl46>,deck_name:<ctrl46>Azorius Pauper<ctrl46>,format:<ctrl46>pauper<ctrl46>}\n```\n\nThe deck now sparkles as "Azorius Pauper"! ✨',
    'I\'ll see what cards dance like thoughtseize!\n\n```json\n{\n  "tool_calls": [\n    {\n      "name": "lookup_similar_cards",\n      "arguments": {\n        "card_name": "thoughtseize"\n      }\n    }\n  ]\n}\n```\n\nA-choo! Here are the cards:'
  ]
  for (const reply of replies)
    for (const size of [1, 2, 5, 17, 1000]) {
      const { shown, calls } = streamed(reply, size)
      assert.equal(calls.length, 1, `${size}: ${reply}`)
      assert.equal(
        shown,
        reply.slice(0, reply.search(/\n\n(?:Call|```)/)),
        `${size}: ${reply}`
      )
    }
})

test("streamed in any pieces, a reply with no written call shows whole", () => {
  for (const reply of [
    "Hello! I can call lookup_similar_cards or add cards for you. ✨",
    "Use {T}: add {R}. A list [1, 2] too.",
    "```js\nconst deck = { cards: [] }\n```\nThat's code.",
    'A made-up card: ```json\n{"card_name": "Thoughtseize", "oracle_text": "…"}\n```',
    "An open brace { that never closes",
    "Ends on a tool's start: remove_cards"
  ])
    for (const size of [1, 3, 1000]) {
      const { shown, calls } = streamed(reply, size)
      assert.deepEqual(calls, [], reply)
      assert.equal(shown, reply, `${size}: ${reply}`)
    }
})

test("ordinary words stream at once; only a word that could still become a tool's name or Call waits", () => {
  const stream = new WrittenCallStream(tools)
  assert.equal(stream.push("Hello there ").text, "Hello there ")
  // "remov" could become remove_cards_from_deck_by_name: it waits for the next piece.
  assert.equal(stream.push("Hello there remov").text, "")
  assert.equal(
    stream.push("Hello there removing it now").text,
    "removing it now"
  )
})
