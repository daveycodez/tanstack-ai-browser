import assert from "node:assert/strict"
import { test } from "node:test"

import type { Tool } from "@tanstack/ai"

import {
  distinctCalls,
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
})

test("the same format in a fence, without Call, is read back", () => {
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
      '{"tool_calls": [{"name": "update_deck_settings", "arguments": {"format": "legacy"}}]}',
      tools
    ),
    []
  )
  // No tools at all.
  assert.deepEqual(
    writtenCalls(
      '{"tool_calls": [{"name": "lookup_similar_cards", "arguments": {"card_name": "Opt"}}]}',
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
  const call = "lookup_similar_cards{card_name:<ctrl46>Opt<ctrl46>}"
  assert.equal(writtenCalls(`${call}\n\n${call}`, tools).length, 1)
})

const labels = [
  {
    name: "add_label",
    description: "",
    inputSchema: {
      type: "object",
      properties: { label: { type: "string" } },
      required: ["label"],
      additionalProperties: false
    }
  },
  {
    name: "refresh",
    description: "",
    inputSchema: {
      type: "object",
      properties: { enabled: { type: "boolean" } },
      additionalProperties: false
    }
  },
  {
    name: "create_note",
    description: "",
    inputSchema: {
      type: "object",
      properties: { body: { type: "string" } },
      required: ["body"],
      additionalProperties: false
    }
  },
  {
    name: "delete_all",
    description: "",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }
  }
] as unknown as Array<Tool>

test("a call shown as an example stays text: JSON of any shape, quoted arguments, a call with no strings, a negated call", () => {
  for (const reply of [
    'Here is an example:\n\n```json\n{"tool_calls": [{"name": "add_label", "arguments": {"label": "Draft"}}]}\n```',
    "Do not call refresh{} until the review is approved.",
    "Call delete_all{}",
    "Run delete_all{} to clear it.",
    'To refresh, the app sends:\n\n```json\n{"name": "refresh", "enabled": false}\n```',
    'For example: {"name": "add_label", "arguments": {"label": "Draft"}}',
    'You\'d write add_label{label:"Draft"} to label it.',
    'Like this: Call add_label{label:"Draft"}',
    '```json\n{"name": "refresh"}\n```'
  ])
    for (const size of [1, 4, 1000]) {
      const { shown, calls } = streamed(reply, size, labels)
      assert.deepEqual(calls, [], reply)
      assert.equal(shown, reply, `${size}: ${reply}`)
    }
})

test("a call written inside another call's string is that string, not a call", () => {
  const reply =
    "Call create_note{body:<ctrl46>Remember: Call delete_all{}<ctrl46>}"
  assert.deepEqual(writtenCalls(reply, labels), [
    {
      name: "create_note",
      arguments: { body: "Remember: Call delete_all{}" }
    }
  ])
  // And where the outer call doesn't fit, the inner one still isn't made.
  assert.deepEqual(
    writtenCalls(
      "Call create_note{text:<ctrl46>Call delete_all{}<ctrl46>}",
      labels
    ),
    []
  )
  assert.deepEqual(
    writtenCalls(
      '{"note": "Call delete_all{} now", "tool": [{"tool_calls": []}]}',
      labels
    ),
    []
  )
  // An outer call the reply leaves unfinished is text to its end: nothing inside it is read.
  for (const reply of [
    "Call create_note{body:<ctrl46>Remember: create_note{body:<ctrl46>x<ctrl46>} and more",
    "Saving: {note: create_note{body:<ctrl46>x<ctrl46>} and more"
  ])
    for (const size of [1, 5, 1000]) {
      const { shown, calls } = streamed(reply, size, labels)
      assert.deepEqual(calls, [], `${size}: ${reply}`)
      assert.equal(shown, reply, `${size}: ${reply}`)
    }
})

test("a call written with control tokens the conversation holds is an echo, and stays text", () => {
  const reply = "Here it is, as text: add_label{label:<ctrl47>Draft<ctrl47>}"
  const supplied = new Set(["<ctrl47>"])
  assert.deepEqual(writtenCalls(reply, labels, supplied), [])
  const stream = new WrittenCallStream(labels, supplied)
  assert.deepEqual(stream.end(reply), { text: reply, calls: [] })
  // The model's own token, which the conversation doesn't hold, is still its call.
  assert.deepEqual(
    writtenCalls("add_label{label:<ctrl46>Draft<ctrl46>}", labels, supplied),
    [{ name: "add_label", arguments: { label: "Draft" } }]
  )
})

test("backticks inside a fenced call's string don't close the fence, nor make what follows them a call", () => {
  const reply =
    "Saving it!\n\n```\nCall create_note{body:<ctrl46>How to label:\n```\nadd_label{label:<ctrl47>Draft<ctrl47>}\n```\n<ctrl46>}\n```"
  for (const size of [1, 3, 1000]) {
    const { shown, calls } = streamed(reply, size, labels)
    assert.deepEqual(
      calls,
      [
        {
          name: "create_note",
          arguments: {
            body: "How to label:\n```\nadd_label{label:<ctrl47>Draft<ctrl47>}\n```\n"
          }
        }
      ],
      `${size}`
    )
    assert.equal(shown, "Saving it!", `${size}`)
  }
})

test("backticks inside a fenced JSON string don't close the fence: nothing in it runs, and the reply shows byte for byte", () => {
  const example =
    '{"doc": "Write it like this:\n```\nadd_label{label:<ctrl46>Draft<ctrl46>}\n```\n"}'
  for (const reply of [
    `Here is the documented example:\n\n\`\`\`json\n${example}\n\`\`\`\n\nThat is all.`,
    `Unfenced, the same: ${example}`,
    // Code whose brace never closes leaves its fence open: at the end it's all text.
    "```js\nif (ready) {\n```\nThen add_label{label:<ctrl46>Draft<ctrl46>} later."
  ])
    for (const size of [1, 2, 7, 1000]) {
      const { shown, calls } = streamed(reply, size, labels)
      assert.deepEqual(calls, [], `${size}: ${reply}`)
      assert.equal(shown, reply, `${size}: ${reply}`)
    }
})

test("a fence is a call only where its whole body is one: a JSON string, or prose, that mentions a call is display-only", () => {
  for (const reply of [
    'Documentation:\n\n```json\n"Example: add_label{label:<ctrl46>Draft<ctrl46>}"\n```',
    'Documentation:\n\n```json\n"Example:\n```\nadd_label{label:<ctrl46>Draft<ctrl46>}\n```\n"\n```\n\nThat\'s all.',
    "```\nRun this: add_label{label:<ctrl46>Draft<ctrl46>}\n```",
    "```\nadd_label{label:<ctrl46>Draft<ctrl46>} then more\n```"
  ]) {
    assert.deepEqual(writtenCalls(reply, labels), [], reply)
    for (const size of [1, 2, 7, reply.length]) {
      const { shown, calls } = streamed(reply, size, labels)
      assert.deepEqual(calls, [], `${size}: ${reply}`)
      assert.equal(shown, reply, `${size}: ${reply}`)
    }
  }
  // A fence that is one call, after "call:" too, is still the call.
  assert.deepEqual(
    writtenCalls(
      "```json\ncall: add_label{label:<ctrl46>Draft<ctrl46>}\n```",
      labels
    ),
    [{ name: "add_label", arguments: { label: "Draft" } }]
  )
})

test("a bare string in double quotes, and a fence inside a longer fence, show what they quote: nothing runs, the reply byte for byte", () => {
  for (const reply of [
    '"Example: add_label{label:<ctrl46>Draft<ctrl46>}"',
    'Write it as "add_label{label:<ctrl46>Draft<ctrl46>}" in the docs.',
    // A quote that never closes: nothing after it is a call.
    'It is 5" long. add_label{label:<ctrl46>Draft<ctrl46>}',
    "````markdown\nHow to label:\n```bash\nadd_label{label:<ctrl46>Draft<ctrl46>}\n```\n````\n\nDone.",
    "````\n```\n````"
  ]) {
    assert.deepEqual(writtenCalls(reply, labels), [], reply)
    for (const size of [1, 2, 7, reply.length]) {
      const { shown, calls } = streamed(reply, size, labels)
      assert.deepEqual(calls, [], `${size}: ${reply}`)
      assert.equal(shown, reply, `${size}: ${reply}`)
    }
  }
  // Text in quotes before a call isn't held back, and the call after them is still made.
  const reply =
    'I named it "Draft"!\n\nCall add_label{label:<ctrl46>Draft<ctrl46>}'
  for (const size of [1, 3, reply.length]) {
    const { shown, calls } = streamed(reply, size, labels)
    assert.deepEqual(calls, [
      { name: "add_label", arguments: { label: "Draft" } }
    ])
    assert.equal(shown, 'I named it "Draft"!', `${size}`)
  }
  const stream = new WrittenCallStream(labels)
  assert.equal(stream.push('Say "add_label{lab').text, 'Say "add_label{lab')
})

test("escaped quotes, tilde fences, a fence with backticks mid-sentence and a code span with prose run nothing, split at any point", () => {
  for (const reply of [
    '"The example is \\"add_label{label:<ctrl46>Draft<ctrl46>}\\" in the manual."',
    "~~~text\nUse add_label{label:<ctrl46>Draft<ctrl46>} to label it.\n~~~",
    "```text\nWrite ``` then add_label{label:<ctrl46>Draft<ctrl46>} after it.\n```",
    "Use `add_label{label:<ctrl46>Draft<ctrl46>} now` here."
  ]) {
    assert.deepEqual(writtenCalls(reply, labels), [], reply)
    // Every split into two pieces.
    for (let at = 1; at < reply.length; at++) {
      const stream = new WrittenCallStream(labels)
      const first = stream.push(reply.slice(0, at))
      const rest = stream.end(reply)
      assert.deepEqual([...first.calls, ...rest.calls], [], `${at}: ${reply}`)
      assert.equal(first.text + rest.text, reply, `${at}: ${reply}`)
    }
    for (const size of [1, 2, 7]) {
      const { shown, calls } = streamed(reply, size, labels)
      assert.deepEqual(calls, [], `${size}: ${reply}`)
      assert.equal(shown, reply, `${size}: ${reply}`)
    }
  }
  // An escaped backslash before the closing quote ends the string: a call after it is still made.
  assert.deepEqual(
    writtenCalls(
      'Saved "C:\\\\"\n\nCall add_label{label:<ctrl46>Draft<ctrl46>}',
      labels
    ),
    [{ name: "add_label", arguments: { label: "Draft" } }]
  )
  // A tilde fence that is one call is the call.
  assert.deepEqual(
    writtenCalls("~~~\nadd_label{label:<ctrl46>Draft<ctrl46>}\n~~~", labels),
    [{ name: "add_label", arguments: { label: "Draft" } }]
  )
})

test("a quoted value that doesn't decode is no call, and the reply streams whole", () => {
  for (const reply of [
    'Call add_label{label:"bad \\q escape"}',
    'Call add_label{"la\\xbel":<ctrl46>Draft<ctrl46>}'
  ]) {
    assert.doesNotThrow(() => writtenCalls(reply, labels))
    assert.deepEqual(writtenCalls(reply, labels), [], reply)
    for (const size of [1, 1000])
      assert.equal(streamed(reply, size, labels).shown, reply)
  }
})

test("arguments TanStack AI's validator turns away aren't made: a pattern beside $ref, uniqueItems, multipleOf", () => {
  const checked = [
    {
      name: "set_code",
      description: "",
      inputSchema: {
        type: "object",
        properties: {
          code: { $ref: "#/$defs/code", pattern: "^[A-Z]" }
        },
        required: ["code"],
        additionalProperties: false,
        $defs: { code: { type: "string" } }
      }
    },
    {
      name: "set_pairs",
      description: "",
      inputSchema: {
        type: "object",
        properties: {
          pairs: { type: "array", uniqueItems: true },
          step: { type: "number", multipleOf: 1 }
        },
        additionalProperties: false
      }
    }
  ] as unknown as Array<Tool>
  for (const reply of [
    "Call set_code{code:<ctrl46>lower<ctrl46>}",
    "Call set_pairs{pairs:[{a:<ctrl46>x<ctrl46>,b:1},{b:1,a:<ctrl46>x<ctrl46>}]}",
    "Call set_pairs{pairs:[<ctrl46>x<ctrl46>],step:1.5}"
  ])
    assert.deepEqual(writtenCalls(reply, checked), [], reply)
  assert.deepEqual(
    writtenCalls("Call set_code{code:<ctrl46>Upper<ctrl46>}", checked),
    [{ name: "set_code", arguments: { code: "Upper" } }]
  )
  assert.deepEqual(
    writtenCalls(
      "Call set_pairs{pairs:[<ctrl46>x<ctrl46>,<ctrl46>y<ctrl46>],step:2}",
      checked
    ),
    [{ name: "set_pairs", arguments: { pairs: ["x", "y"], step: 2 } }]
  )
})

/** A reply fed to the stream in pieces of `size` characters: what was shown, and the calls. */
function streamed(reply: string, size: number, offered: Array<Tool> = tools) {
  const stream = new WrittenCallStream(offered)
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
    'Splendid! I’ll call it "Azorius Pauper"!\n\n```bash\nupdate_deck_settings{deck_description:<ctrl46>Azorius Pauper<ctrl46>,deck_name:<ctrl46>Azorius Pauper<ctrl46>,format:<ctrl46>pauper<ctrl46>}\n```\n\nThe deck now sparkles as "Azorius Pauper"! ✨'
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

test("CRLF line endings read as line feeds do: a call alone on its line or a fence's whole body is made, one in an example fence or a sentence isn't", () => {
  const crlf = (text: string) => text.replaceAll("\n", "\r\n")
  const made = [
    "Removing it!\n\nCall remove_cards_from_deck_by_name{cards:[{board:<ctrl46>deck<ctrl46>,card_name:<ctrl46>Searing Blood<ctrl46>,quantity:1}]}\n\nDone!",
    "Renaming!\n\n```bash\nupdate_deck_settings{deck_name:<ctrl46>Azorius Pauper<ctrl46>}\n```\n\nDone!"
  ]
  for (const reply of made.map(crlf))
    for (const size of [1, 2, 5, 1000]) {
      const { shown, calls } = streamed(reply, size)
      assert.equal(calls.length, 1, `${size}: ${JSON.stringify(reply)}`)
      assert.equal(shown, reply.slice(0, reply.indexOf("\r\n\r\n")))
    }
  const examples = [
    "Like this:\n\n```\nCall lookup_similar_cards{card_name:<ctrl46>Thoughtseize<ctrl46>}\nThen it answers.\n```\n\nThat's the format.",
    "You'd write lookup_similar_cards{card_name:<ctrl46>Thoughtseize<ctrl46>} for that.\nOk?"
  ]
  for (const reply of examples.map(crlf))
    for (const size of [1, 2, 5, 1000]) {
      const { shown, calls } = streamed(reply, size)
      assert.deepEqual(calls, [], `${size}: ${JSON.stringify(reply)}`)
      assert.equal(shown, reply)
    }
})

test("streamed in any pieces, a reply with no written call shows whole", () => {
  for (const reply of [
    "Hello! I can call lookup_similar_cards or add cards for you. ✨",
    "Use {T}: add {R}. A list [1, 2] too.",
    "```js\nconst deck = { cards: [] }\n```\nThat's code.",
    'A made-up card: ```json\n{"card_name": "Thoughtseize", "oracle_text": "…"}\n```',
    "An open brace { that never closes",
    'I\'ll see what cards dance like thoughtseize!\n\n```json\n{\n  "tool_calls": [\n    {\n      "name": "lookup_similar_cards",\n      "arguments": {\n        "card_name": "thoughtseize"\n      }\n    }\n  ]\n}\n```\n\nA-choo! Here are the cards:',
    "Ends on a tool's start: remove_cards"
  ])
    for (const size of [1, 3, 1000]) {
      const { shown, calls } = streamed(reply, size)
      assert.deepEqual(calls, [], reply)
      assert.equal(shown, reply, `${size}: ${reply}`)
    }
})

test("only a call that stands alone is made: one in a sentence, in inline code, or in indented code is an example", () => {
  for (const reply of [
    "For example, you could use `add_label{label:<ctrl46>Draft<ctrl46>}` to add a label,",
    "Calling the tidy spell: `add_label{label:<ctrl46>Draft<ctrl46>}`",
    "Then add_label{label:<ctrl46>Draft<ctrl46>} labels it.",
    "add_label{label:<ctrl46>Draft<ctrl46>} labels it.",
    "An example:\n\n    add_label{label:<ctrl46>Draft<ctrl46>}\n\nThat's all."
  ]) {
    assert.deepEqual(writtenCalls(reply, labels), [], reply)
    for (let at = 1; at < reply.length; at++) {
      const stream = new WrittenCallStream(labels)
      const first = stream.push(reply.slice(0, at))
      const rest = stream.end(reply)
      assert.deepEqual([...first.calls, ...rest.calls], [], `${at}: ${reply}`)
      assert.equal(first.text + rest.text, reply, `${at}: ${reply}`)
    }
  }
})

test("a call after inline code is made however the reply is split", () => {
  const reply =
    "Setting `Draft`\n\nCall add_label{label:<ctrl46>Draft<ctrl46>}\n\nDone!"
  const call = [{ name: "add_label", arguments: { label: "Draft" } }]
  assert.deepEqual(writtenCalls(reply, labels), call)
  for (let at = 1; at < reply.length; at++) {
    const stream = new WrittenCallStream(labels)
    const first = stream.push(reply.slice(0, at))
    const rest = first.calls.length > 0 ? first : stream.end(reply)
    const shown = first.calls.length > 0 ? first.text : first.text + rest.text
    assert.deepEqual(rest.calls, call, `${at}`)
    assert.equal(shown, "Setting `Draft`", `${at}`)
  }
  for (const size of [1, 2, 5]) {
    const { shown, calls } = streamed(reply, size, labels)
    assert.deepEqual(calls, call, `${size}`)
    assert.equal(shown, "Setting `Draft`", `${size}`)
  }
})

test("a call at the very start of the text stands alone", () => {
  const reply = "Call add_label{label:<ctrl46>Urgent<ctrl46>}"
  for (const size of [1, reply.length]) {
    const { shown, calls } = streamed(reply, size, labels)
    assert.deepEqual(
      calls,
      [{ name: "add_label", arguments: { label: "Urgent" } }],
      `${size}`
    )
    assert.equal(shown, "", `${size}`)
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

// Gen Lite's router on an iPhone (AFM 3 Core, iOS 27): its agents take no inputs, and anything sent goes through.
const agents: Array<Tool> = [
  {
    name: "lookupCards",
    description: "",
    inputSchema: { type: "object", properties: {} }
  },
  {
    name: "undoLastChange",
    description: "",
    inputSchema: { type: "object", properties: {} }
  }
]
const wrapped =
  "Greetings, dear seeker of magic! I flutter to assist — let me uncover what this card does for you.\n\n<ctrl46>lookupCards{name:<ctrl46>Thoughtseize<ctrl46>}<ctrl46>"

test("a call written between one more pair of control tokens, as an iPhone wrote one, is read back", () => {
  assert.deepEqual(writtenCalls(wrapped, agents), [
    { name: "lookupCards", arguments: { name: "Thoughtseize" } }
  ])
  // With no strings, the tokens around it are the signal.
  assert.deepEqual(
    writtenCalls("On it!\n<ctrl46>undoLastChange{}<ctrl46>", agents),
    [{ name: "undoLastChange", arguments: {} }]
  )
  // In a fence whose whole body it is.
  assert.deepEqual(
    writtenCalls(
      "On it!\n\n```\n<ctrl46>lookupCards{name:<ctrl46>Opt<ctrl46>}<ctrl46>\n```",
      agents
    ),
    [{ name: "lookupCards", arguments: { name: "Opt" } }]
  )
})

test("streamed in any pieces, a call between control tokens never shows: only the sentence before it", () => {
  for (const size of [1, 2, 3, 5, 8, 17, 1000]) {
    const { shown, calls } = streamed(wrapped, size, agents)
    assert.deepEqual(
      calls,
      [{ name: "lookupCards", arguments: { name: "Thoughtseize" } }],
      `${size}`
    )
    assert.equal(shown, wrapped.slice(0, wrapped.indexOf("\n\n")), `${size}`)
  }
})

test("a call between control tokens stays text where it isn't one: tokens that differ, an echo, in a sentence, unclosed", () => {
  const texts = [
    // The closing token isn't the one it opened with, or is missing.
    "Hi!\n<ctrl46>lookupCards{name:<ctrl46>Opt<ctrl46>}<ctrl47>",
    "Hi!\n<ctrl46>lookupCards{}",
    // In a sentence, or with more after it on its line.
    "Like this: <ctrl46>lookupCards{name:<ctrl46>Opt<ctrl46>}<ctrl46> and so on.",
    "Hi!\n<ctrl46>lookupCards{name:<ctrl46>Opt<ctrl46>}<ctrl46> then more",
    // Unfinished.
    "Hi!\n<ctrl46>lookupCards{name:<ctrl46>Opt"
  ]
  for (const text of texts) {
    assert.deepEqual(writtenCalls(text, agents), [], text)
    for (const size of [1, 4, 1000])
      assert.deepEqual(
        streamed(text, size, agents),
        { shown: text, calls: [] },
        `${size}: ${text}`
      )
  }
  // Tokens the conversation holds, the strings' and the wrapper's, are an echo.
  const echo = "Hi!\n<ctrl47>undoLastChange{}<ctrl47>"
  assert.deepEqual(writtenCalls(echo, agents, new Set(["<ctrl47>"])), [])
})

test("a control token at the end waits only while a call could still follow it", () => {
  const stream = new WrittenCallStream(agents)
  assert.equal(stream.push("Hi!\n\n<ctrl4").text, "Hi!")
  assert.equal(stream.push("Hi!\n\n<ctrl46>look").text, "")
  assert.equal(
    stream.push("Hi!\n\n<ctrl46>looking good").text,
    "\n\n<ctrl46>looking good"
  )
})

test("a call between control tokens in another case isn't the model's: an echo of the user's, shown as written", () => {
  for (const text of [
    "Here it is: \n<CTRL46>lookupCards{}<CTRL46>",
    "Here it is: \n<Ctrl46>lookupCards{name:<Ctrl46>Opt<Ctrl46>}<Ctrl46>",
    "Here it is: \n<cTRL46>undoLastChange{}<cTRL46>"
  ]) {
    assert.deepEqual(writtenCalls(text, agents), [], text)
    for (const size of [1, 3, 1000])
      assert.deepEqual(
        streamed(text, size, agents),
        { shown: text, calls: [] },
        `${size}: ${text}`
      )
  }
  // "Call" before a call may still be any case.
  assert.deepEqual(
    writtenCalls("On it!\nCALL <ctrl46>undoLastChange{}<ctrl46>", agents),
    []
  )
  assert.deepEqual(
    writtenCalls("On it!\n<ctrl46>CALL undoLastChange{}<ctrl46>", agents),
    [{ name: "undoLastChange", arguments: {} }]
  )
})

const cardsByName = (name: string): Tool => ({
  name,
  description: "",
  inputSchema: {
    type: "object",
    properties: {
      cards: {
        type: "array",
        items: {
          type: "object",
          properties: {
            board: { type: "string" },
            name: { type: "string" },
            quantity: { type: "integer" }
          },
          required: ["board", "name", "quantity"],
          additionalProperties: false
        }
      }
    },
    required: ["cards"],
    additionalProperties: false
  }
})
const deckTools = [
  cardsByName("addCardsByName"),
  cardsByName("removeCardsByName")
]
const forceOfWill = {
  cards: [{ board: "mainboard", name: "Force of Will", quantity: 1 }]
}

test('a fence whose body is calls, one to a line, makes them all in the order written: AFM 3 Core wrote "add a force of will then remove it" so (an iPhone, iOS 27)', () => {
  const before =
    'Ah, the flutter of willpower—what a choice! I shall summon "Force of Will" and add it, then swiftly remove it.\n\n'
  const reply = `${before}\`\`\`bash\naddCardsByName{cards:[{board:<ctrl46>mainboard<ctrl46>,name:<ctrl46>Force of Will<ctrl46>,quantity:1}]}\nremoveCardsByName{cards:[{board:<ctrl46>mainboard<ctrl46>,name:<ctrl46>Force of Will<ctrl46>,quantity:1}]}\n\`\`\``
  const expected = [
    { name: "addCardsByName", arguments: forceOfWill },
    { name: "removeCardsByName", arguments: forceOfWill }
  ]
  assert.deepEqual(writtenCalls(reply, deckTools), expected)
  for (const size of [1, 2, 7, 40, reply.length]) {
    const { shown, calls } = streamed(reply, size, deckTools)
    assert.deepEqual(calls, expected, `${size}`)
    // The text before the fence shows; the calls and their control tokens don't.
    assert.equal(shown.trimEnd(), before.trimEnd(), `${size}`)
    assert.ok(!shown.includes("<ctrl"), `${size}`)
  }
})

test("a fence of calls with anything else in it, or a call to a tool not offered, makes none: the reply shows byte for byte", () => {
  const add =
    "addCardsByName{cards:[{board:<ctrl46>mainboard<ctrl46>,name:<ctrl46>Force of Will<ctrl46>,quantity:1}]}"
  const remove = add.replace("addCardsByName", "removeCardsByName")
  for (const [reply, offered] of [
    // A line of prose between the calls: an example.
    [`\`\`\`bash\n${add}\nthen\n${remove}\n\`\`\``, deckTools],
    // Two calls on one line.
    [`\`\`\`bash\n${add} ${remove}\n\`\`\``, deckTools],
    // The second names a tool the step doesn't offer.
    [`\`\`\`bash\n${add}\n${remove}\n\`\`\``, [deckTools[0] as Tool]]
  ] as const) {
    assert.deepEqual(writtenCalls(reply, [...offered]), [], reply)
    for (const size of [1, 7, reply.length]) {
      const { shown, calls } = streamed(reply, size, [...offered])
      assert.deepEqual(calls, [], `${size}: ${reply}`)
      assert.equal(shown, reply, `${size}: ${reply}`)
    }
  }
})

test("a reply with no calls in it shows byte for byte, and makes none", () => {
  const reply =
    "Ah, the flutter of willpower—what a choice! Force of Will is a classic.\n\n```\nForce of Will {3}{U}{U}\n```\n\nWant me to add one?"
  assert.deepEqual(writtenCalls(reply, deckTools), [])
  for (const size of [1, 2, 7, reply.length]) {
    const { shown, calls } = streamed(reply, size, deckTools)
    assert.deepEqual(calls, [])
    assert.equal(shown, reply)
  }
})

test("distinctCalls compares arguments whatever their keys' order, a list by its order, and gives none when one doesn't fit", () => {
  const add: Tool = {
    name: "add",
    description: "",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", minLength: 1 },
        boards: { type: "array", items: { type: "string" } }
      },
      required: ["name"]
    }
  }
  const of = (...calls: Array<string>) =>
    distinctCalls(
      calls.map((args) => ({ name: "add", arguments: args })),
      [add]
    )?.map((call) => call.arguments)
  assert.deepEqual(
    of(
      '{"name":"Opt","boards":["main","side"]}',
      '{"boards":["main","side"],"name":"Opt"}',
      '{"boards":["side","main"],"name":"Opt"}'
    ),
    [
      { name: "Opt", boards: ["main", "side"] },
      { name: "Opt", boards: ["side", "main"] }
    ]
  )
  assert.equal(of('{"name":"Opt"}', '{"name":""}'), undefined)
})
