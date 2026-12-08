import assert from "node:assert/strict"
import { test } from "node:test"

import type { JSONSchema } from "@tanstack/ai"

import {
  callDecision,
  DECIDES,
  filledArguments,
  parseToolCall,
  pinnedTool,
  soundArguments,
  toolCallFence,
  toolCallReader,
  toolResultFence,
  toolResultLine,
  toolSystemPrompt
} from "./tools.js"

const weather = {
  name: "get_weather",
  description: "Weather for a city",
  inputSchema: {
    type: "object",
    properties: { city: { type: "string" } },
    required: ["city"]
  }
}

test("a call its schema refuses keeps the properties the check finds nothing wrong with; one the schema passes is undefined", () => {
  const lookup = {
    inputSchema: {
      type: "object",
      properties: { card_names: { type: "array", items: { type: "string" } } },
      required: ["card_names"],
      additionalProperties: false
    }
  }
  assert.deepEqual(soundArguments(lookup, {}), {})
  // A key no other tool declares is unexplained (misspelled, say): the call stays as written, for chat() to refuse.
  assert.equal(soundArguments(lookup, { names: ["Thoughtseize"] }), undefined)
  const named = {
    inputSchema: { type: "object", properties: { names: { type: "array" } } }
  }
  assert.deepEqual(
    soundArguments(lookup, { names: ["Thoughtseize"] }, [named]),
    {}
  )
  // Arguments that aren't an object keep nothing to pin: as written.
  for (const args of ["Thoughtseize", null, ["Thoughtseize"]])
    assert.equal(soundArguments(lookup, args), undefined, JSON.stringify(args))
  assert.equal(
    soundArguments(lookup, { card_names: ["Thoughtseize"] }),
    undefined
  )
  assert.equal(soundArguments(lookup, { card_names: [] }), undefined)
  // An issue inside a property, or a value of the wrong type: the call stays as written, for chat() to repair or refuse.
  assert.equal(soundArguments(lookup, { card_names: [3] }), undefined)
  const count = {
    inputSchema: {
      type: "object",
      properties: { deck: { type: "string" }, count: { type: "integer" } },
      required: ["deck", "count"]
    }
  }
  // chat()'s own repair makes "1" the integer 1; asked again, the model wrote 4.
  assert.equal(soundArguments(count, { deck: "Draft", count: "1" }), undefined)
  assert.equal(soundArguments(count, { deck: "Draft", count: null }), undefined)
  assert.equal(
    soundArguments(count, { deck: "Draft", count: "1", extra: true }),
    undefined
  )
  assert.deepEqual(soundArguments(count, { deck: "Draft" }), { deck: "Draft" })
  // Nothing required: {} passes.
  assert.equal(
    soundArguments({ inputSchema: { type: "object", properties: {} } }, {}),
    undefined
  )

  // Gemini Nano's call to add_cards_to_deck, with move_cards_to_board's from and to: the cards stay.
  const add = {
    inputSchema: {
      type: "object",
      properties: {
        cards: {
          type: "array",
          items: {
            type: "object",
            properties: {
              card_name: { type: "string" },
              quantity: { type: "integer" },
              board: {
                type: "string",
                enum: ["mainboard", "sideboard", "maybeboard"]
              }
            },
            required: ["card_name", "quantity", "board"],
            additionalProperties: false
          }
        }
      },
      required: ["cards"],
      additionalProperties: false
    }
  }
  const cards = ["Duress", "Inquisition of Kozilek", "Divest"].map(
    (card_name) => ({ card_name, quantity: 1, board: "mainboard" })
  )
  const move = {
    inputSchema: {
      type: "object",
      properties: {
        card_names: { type: "array" },
        from: { type: "string" },
        to: { type: "string" }
      }
    }
  }
  assert.deepEqual(
    soundArguments(add, { cards, from: "deck", to: "mainboard" }, [move]),
    { cards }
  )
  assert.equal(
    soundArguments(add, { cards, from: "deck", to: "mainboard" }),
    undefined
  )
  assert.equal(soundArguments(add, { cards }), undefined)
  // A wrong value inside a property: the call stays as written. Asked again with the property left to it, the
  // model replaced both of "Add Thoughtseize and Opt"'s cards, where only Thoughtseize's quantity was wrong.
  assert.equal(
    soundArguments(add, {
      cards: [{ card_name: "Duress", quantity: 1, board: "deck" }],
      to: "mainboard"
    }),
    undefined
  )
  assert.equal(
    soundArguments(add, {
      cards: [
        { card_name: "Thoughtseize", quantity: "one", board: "mainboard" },
        { card_name: "Opt", quantity: 1, board: "mainboard" }
      ]
    }),
    undefined
  )
  // Too few cards: the call stays as written. Asked again with cards left to it, the model's call ran with
  // Lightning Bolt and Shock in place of the Thoughtseize it named.
  const pair = {
    inputSchema: {
      ...add.inputSchema,
      properties: {
        cards: { ...add.inputSchema.properties.cards, minItems: 2 }
      }
    }
  }
  assert.equal(soundArguments(pair, { cards: cards.slice(0, 1) }), undefined)
  // A null for an optional property, which chat()'s repair takes out: asked again, the model wrote an action.
  const act = {
    inputSchema: {
      type: "object",
      properties: {
        deck: { type: "string" },
        action: { type: "string", enum: ["add", "remove"] },
        mode: { enum: ["add", "remove"] }
      },
      required: ["deck"],
      additionalProperties: false
    }
  }
  assert.equal(soundArguments(act, { deck: "Draft", action: null }), undefined)
  assert.equal(soundArguments(act, { deck: "Draft", mode: null }), undefined)
  assert.equal(
    soundArguments(act, { deck: "Draft", mode: null, from: "deck" }, [move]),
    undefined
  )
  // Keys with characters a pointer escapes or a URI encodes are found by their issue's location.
  const odd = {
    inputSchema: {
      type: "object",
      properties: { e: { type: "integer" } },
      additionalProperties: false
    }
  }
  const declares = {
    inputSchema: {
      type: "object",
      properties: { "a/b": {}, "c~d": {}, "e f": {} }
    }
  }
  assert.deepEqual(
    soundArguments(odd, { "a/b": 2, "c~d": 2, "e f": 2, e: 1 }, [declares]),
    { e: 1 }
  )
})

test("a refused call is filled under its whole schema, its sound values pinned; the result passes the schema or is nothing", () => {
  const edit = {
    name: "edit_deck",
    inputSchema: {
      type: "object",
      properties: {
        deck: { type: "string" },
        source: { type: "string", enum: ["main", "side"] },
        // A missing property's schema is a supplied one's.
        target: { $ref: "#/properties/source" }
      },
      // count's rule comes from patternProperties alone.
      patternProperties: { "^count$": { type: "integer" } },
      required: ["deck", "source", "target", "count"],
      additionalProperties: false,
      // A condition on a supplied value.
      if: { properties: { deck: { const: "Draft" } } },
      then: { properties: { count: { maximum: 4 } } },
      else: { properties: { count: { maximum: 100 } } }
    }
  }
  const given = { deck: "Draft", source: "main" }
  assert.deepEqual(soundArguments(edit, given), given)
  // A value the condition refuses: the call stays as written, for chat() to refuse.
  assert.equal(
    soundArguments(edit, { ...given, target: "side", count: 50 }),
    undefined
  )

  // The schema whole, with an entry holding the supplied values to themselves.
  assert.deepEqual(pinnedTool(edit, given), {
    name: "edit_deck",
    inputSchema: {
      ...edit.inputSchema,
      allOf: [
        {
          properties: { deck: { const: "Draft" }, source: { const: "main" } },
          required: ["deck", "source"]
        }
      ]
    }
  })
  // A tool's own allOf stays, the pins after it; nothing supplied, nothing pinned.
  const withAllOf = {
    inputSchema: { type: "object", allOf: [{ required: ["a"] }] }
  }
  assert.deepEqual(
    pinnedTool(withAllOf, { a: [1, { b: 2 }] }).inputSchema.allOf,
    [
      { required: ["a"] },
      { properties: { a: { const: [1, { b: 2 }] } }, required: ["a"] }
    ]
  )
  assert.equal(pinnedTool(edit, {}), edit)
  assert.equal(pinnedTool(edit, "Draft"), edit)

  // The kept values stay, whatever the answer says; the rest is the answer's.
  assert.deepEqual(
    filledArguments(edit, given, {
      deck: "Published",
      source: "side",
      target: "side",
      count: 3
    }),
    { deck: "Draft", source: "main", target: "side", count: 3 }
  )
  // The whole result is checked: the $ref, the condition's branch for "Draft", patternProperties.
  for (const asked of [
    { target: "elsewhere", count: 3 },
    { target: "side", count: 50 },
    { target: "side", count: "five" },
    { target: "side" },
    "3"
  ])
    assert.equal(
      filledArguments(edit, given, asked),
      undefined,
      JSON.stringify(asked)
    )
  // Under "Published", the other branch: 50 passes.
  assert.deepEqual(
    filledArguments(
      edit,
      { deck: "Published", source: "main" },
      { target: "side", count: 50 }
    ),
    { deck: "Published", source: "main", target: "side", count: 50 }
  )
})

/** What a reader shows for these pieces, and the call it read. */
function read(pieces: Array<string>) {
  const reader = toolCallReader()
  let shown = ""
  for (const piece of pieces) {
    shown += reader.push(piece)
    if (reader.call) break
  }
  shown += reader.end()
  return { shown, call: reader.call }
}

test("a tool_code call is read too: print(), keyword and positional arguments", () => {
  const calculate = {
    name: "calculate",
    inputSchema: {
      type: "object",
      properties: { expression: { type: "string" } },
      required: ["expression"]
    }
  }
  const time = {
    name: "get_current_time",
    inputSchema: {
      type: "object",
      properties: { timezone: { type: "string" } }
    }
  }
  const readWith = (pieces: Array<string>) => {
    const reader = toolCallReader([calculate, time])
    let shown = ""
    for (const piece of pieces) shown += reader.push(piece)
    return { shown: shown + reader.end(), call: reader.call }
  }
  assert.deepEqual(
    readWith([
      "```tool_code\nprint(get_current_time(timezone='Asia/Tokyo'))\n```"
    ]).call,
    {
      name: "get_current_time",
      arguments: { timezone: "Asia/Tokyo" }
    }
  )
  assert.deepEqual(
    readWith(["```tool_", 'code\nprint(calculate("17 * 23"))\n``', "`"]),
    {
      shown: "",
      call: { name: "calculate", arguments: { expression: "17 * 23" } }
    }
  )
  assert.deepEqual(
    readWith(['```tool_code\ncalculate(expression="1 == 1")\n```']).call
      ?.arguments,
    { expression: "1 == 1" }
  )
  // Code that calls no tool is text.
  assert.deepEqual(readWith(["391. ```tool_code\nprint(17 * 23)\n```"]), {
    shown: "391. ```tool_code\nprint(17 * 23)\n```",
    call: undefined
  })
  // Without the tools, positional arguments have no names.
  assert.deepEqual(parseToolCall('calculate("17 * 23")'), {
    name: "calculate",
    arguments: {}
  })
})

test("a call's JSON: arguments or parameters, a JSON-string argument, an array or lines; nothing else", () => {
  assert.deepEqual(parseToolCall('{"name":"a","arguments":{"x":1}}'), {
    name: "a",
    arguments: { x: 1 }
  })
  assert.deepEqual(parseToolCall('{"name":"a","parameters":{"x":1}}'), {
    name: "a",
    arguments: { x: 1 }
  })
  assert.deepEqual(parseToolCall('{"name":"a","arguments":"{\\"x\\":1}"}'), {
    name: "a",
    arguments: { x: 1 }
  })
  assert.deepEqual(parseToolCall('[{"name":"a"},{"name":"b"}]'), {
    name: "a",
    arguments: {}
  })
  assert.deepEqual(parseToolCall('{"name":"a"}\n{"name":"b"}'), {
    name: "a",
    arguments: {}
  })
  assert.equal(parseToolCall("not json"), undefined)
  assert.equal(parseToolCall('{"arguments":{}}'), undefined)
  assert.equal(parseToolCall('{"tool":"a","arguments":{}}'), undefined)
})

test("a call that only lacks closing brackets gets them: nothing else is added", () => {
  const editDeck = {
    name: "edit_deck",
    arguments: { add: [{ name: "Mountain", copies: 3 }] }
  }
  // Gemini Nano's call, one `}` short.
  assert.deepEqual(
    parseToolCall(
      '{"name": "edit_deck", "arguments": {"add": [{"name": "Mountain", "copies": 3}]}'
    ),
    editDeck
  )
  // Two short.
  assert.deepEqual(
    parseToolCall(
      '{"name": "edit_deck", "arguments": {"add": [{"name": "Mountain", "copies": 3}]'
    ),
    editDeck
  )
  // Over several lines, closed as a whole.
  assert.deepEqual(
    parseToolCall(
      '{"name": "edit_deck",\n"arguments": {"add": [{"name": "Mountain", "copies": 3}]}'
    ),
    editDeck
  )
  // A trailing comma: more was coming, so it isn't a call, nor is a line of it closed on its own.
  assert.equal(
    parseToolCall(
      '{"name": "edit_deck", "arguments": {"add": [{"name": "Mountain", "copies": 3},'
    ),
    undefined
  )
  assert.equal(parseToolCall('{"name": "edit_deck",'), undefined)
  assert.equal(
    parseToolCall('{"name": "edit_deck",\n"arguments": {"add": "Moun'),
    undefined
  )
  // Without repair (a reply the adapter cut off), it's read as written.
  assert.equal(
    parseToolCall(
      '{"name": "edit_deck", "arguments": {"add": [{"name": "Mountain", "copies": 3}]}',
      undefined,
      false
    ),
    undefined
  )
  // Brackets in strings are text, escaped quotes included.
  assert.deepEqual(
    parseToolCall('{"name": "search", "arguments": {"query": "a \\"[{\\" b"'),
    { name: "search", arguments: { query: 'a "[{" b' } }
  )
  // A valid call is read as it was.
  assert.deepEqual(
    parseToolCall(
      '{"name": "edit_deck", "arguments": {"add": [{"name": "Mountain", "copies": 3}]}}'
    ),
    editDeck
  )
  // Nothing is guessed: cut off in a string, after a key, a wrong closer, garbage, or a call with no name.
  assert.equal(
    parseToolCall('{"name": "edit_deck", "arguments": {"add": "Moun'),
    undefined
  )
  assert.equal(
    parseToolCall('{"name": "edit_deck", "arguments": {"add":'),
    undefined
  )
  assert.equal(
    parseToolCall('{"name": "edit_deck", "arguments": {"add": [1}}'),
    undefined
  )
  assert.equal(parseToolCall("{{[[ not json"), undefined)
  assert.equal(parseToolCall('{"arguments": {"add": []}'), undefined)
})

test("a Python-style or call:name{} body is that call, never a JSON line inside it; left open, it's text", () => {
  const tools = [
    {
      name: "batch",
      inputSchema: {
        type: "object",
        properties: { step: { type: "object" } },
        required: ["step"]
      }
    },
    { name: "lookup" }
  ]
  const readWith = (body: string) => {
    const reader = toolCallReader(tools)
    let shown = reader.push("```tool_code\n" + body)
    if (!reader.call) shown += reader.push("\n```")
    return { shown: shown + reader.end(), call: reader.call }
  }
  const step = { name: "lookup", arguments: { q: "x" } }
  const body = 'batch(\n  {"name":"lookup","arguments":{"q":"x"}}\n)'
  assert.deepEqual(
    readWith(body).call,
    { name: "batch", arguments: { step } },
    "over several lines, as on one"
  )
  assert.deepEqual(
    readWith('batch({"name":"lookup","arguments":{"q":"x"}})').call,
    { name: "batch", arguments: { step } }
  )
  // Stopped before its `)`: no call, and not the JSON inside it.
  const open = 'batch(\n  {"name":"lookup","arguments":{"q":"x"}}'
  assert.equal(parseToolCall(open), undefined)
  for (const cut of [false, true]) {
    const reader = toolCallReader(tools)
    const shown = reader.push("```tool_code\n" + open) + reader.end(cut)
    assert.deepEqual(
      { shown, call: reader.call },
      { shown: "```tool_code\n" + open, call: undefined },
      cut ? "cut off" : "ended"
    )
  }
  // print(), brackets and call:name{} bodies too.
  assert.equal(
    parseToolCall('print(batch(\n{"name":"lookup","arguments":{}}'),
    undefined
  )
  assert.equal(
    parseToolCall('[batch(\n{"name":"lookup","arguments":{}}'),
    undefined
  )
  assert.equal(
    parseToolCall('call:batch{step:\n{"name":"lookup","arguments":{}}'),
    undefined
  )
  // Any other wrapping, a space before `(` or a comment above the call, is
  // text: a body is read a line at a time only when every line is a record.
  const inner = '\n  {"name":"lookup","arguments":{"q":"x"}}\n'
  for (const wrapped of [
    "batch (" + inner + ")",
    "batch (" + inner,
    "# look it up\nbatch(" + inner + ")",
    "# look it up\nbatch(" + inner
  ]) {
    assert.equal(parseToolCall(wrapped), undefined, wrapped)
    for (const [ending, cut] of [
      ["\n```", false],
      ["", false],
      ["", true]
    ] as const) {
      const reader = toolCallReader(tools)
      const shown =
        reader.push("```tool_code\n" + wrapped + ending) + reader.end(cut)
      assert.deepEqual(
        { shown, call: reader.call },
        { shown: "```tool_code\n" + wrapped + ending, call: undefined },
        JSON.stringify([wrapped, ending, cut])
      )
    }
  }
  // JSON lines with blank lines between them are still read.
  assert.deepEqual(
    parseToolCall('{"name":"lookup","arguments":{}}\n\n{"name":"batch"}'),
    { name: "lookup", arguments: {} }
  )
})

test("a call nested in another's arguments is never the call: a body is read a line at a time only when every line is JSON", () => {
  const tools = [{ name: "batch" }, { name: "lookup" }]
  const batch = {
    name: "batch",
    arguments: { steps: [{ name: "lookup", arguments: { q: "x" } }] }
  }
  // One `}` short, over several lines.
  const body =
    '{"name":"batch","arguments":{"steps":[\n{"name":"lookup","arguments":{"q":"x"}}\n]}'
  const readWith = (pieces: Array<string>, cut = false) => {
    const reader = toolCallReader(tools)
    let shown = ""
    for (const piece of pieces) {
      shown += reader.push(piece)
      if (reader.call) break
    }
    return { shown: shown + reader.end(cut), call: reader.call }
  }
  assert.deepEqual(parseToolCall(body), batch)
  assert.equal(
    parseToolCall(body, undefined, false),
    undefined,
    "without repair: no call, not the nested one"
  )
  assert.deepEqual(
    readWith(["```tool_call\n" + body + "\n```"]).call,
    batch,
    "fence closed"
  )
  assert.deepEqual(
    readWith(["```tool_call\n" + body]).call,
    batch,
    "fence left open"
  )
  assert.deepEqual(
    readWith(["```tool_call\n" + body], true),
    { shown: "```tool_call\n" + body, call: undefined },
    "cut off: text"
  )
  // JSON lines, each a record of its own, are still read: the first is the call.
  assert.deepEqual(
    parseToolCall('{"name":"lookup","arguments":{"q":"x"}}\n{"name":"batch"}'),
    { name: "lookup", arguments: { q: "x" } }
  )
  // Nor where a string spans lines.
  assert.equal(
    parseToolCall(
      '{"name":"batch","arguments":{"note":"a\n{\\"name\\":\\"lookup\\"}\n"'
    ),
    undefined
  )
})

test("a fenced call short of a closing bracket is the call, closed or left open; to an unknown tool it's text", () => {
  const body =
    '{"name": "edit_deck", "arguments": {"add": [{"name": "Mountain", "copies": 3}]}'
  const editDeck = {
    name: "edit_deck",
    arguments: { add: [{ name: "Mountain", copies: 3 }] }
  }
  const readWith = (pieces: Array<string>, tools = [{ name: "edit_deck" }]) => {
    const reader = toolCallReader(tools)
    let shown = ""
    for (const piece of pieces) {
      shown += reader.push(piece)
      if (reader.call) break
    }
    return { shown: shown + reader.end(), call: reader.call }
  }
  assert.deepEqual(readWith(["Adding.\n```tool_call\n", body, "\n```"]), {
    shown: "Adding.\n",
    call: editDeck
  })
  assert.deepEqual(readWith(["```tool_call\n" + body]), {
    shown: "",
    call: editDeck
  })
  // `repaired` says the open fence's call needed brackets; a whole one didn't.
  const open = toolCallReader([{ name: "edit_deck" }])
  open.push("```tool_call\n" + body)
  open.end()
  assert.equal(open.repaired, true)
  const whole = toolCallReader([{ name: "edit_deck" }])
  whole.push("```tool_call\n" + body + "}")
  whole.end()
  assert.deepEqual([whole.call, whole.repaired], [editDeck, false])
  // Cut off by the adapter (`end(true)`), an open fence's brackets aren't added.
  const cut = toolCallReader([{ name: "edit_deck" }])
  assert.equal(cut.push("```tool_call\n" + body), "")
  assert.equal(cut.end(true), "```tool_call\n" + body)
  assert.equal(cut.call, undefined)
  const fence = "```tool_call\n" + body + "\n```"
  assert.deepEqual(readWith([fence], [{ name: "other" }]), {
    shown: fence,
    call: undefined
  })
})

test("with named, a fence that names one of the tools but can't be read is a call to it, its arguments still to write", () => {
  // Gemini Nano (Chrome 158): the right card, then keys from another tool and a stray `]`.
  const fence =
    '```tool_call\n{"name": "add_cards", "arguments": { "cards": [{"name": "Thoughtseize", "quantity": 1, "board": "mainboard"}], "from": "deck", "to": "mainboard"}]}\n```'
  const tools = [{ name: "add_cards" }, { name: "move_cards" }]
  const named = toolCallReader(tools, { named: true })
  // Held back until the reply ends: only then is it known to be all the reply wrote.
  assert.equal(named.push(fence), "")
  assert.equal(named.push("\n"), "")
  assert.equal(named.call, undefined)
  assert.equal(named.end(), "")
  assert.deepEqual(named.call, { name: "add_cards", arguments: {} })
  assert.equal(named.unread, fence)
  // Only a fence that is all the reply has written: with text before it, or after it in the piece that closed it, it's text.
  for (const pieces of [
    ["Like this:\n", fence],
    [fence + " That's an example."],
    [fence, "\nThat's only an example."]
  ]) {
    const reader = toolCallReader(tools, { named: true })
    const shown =
      pieces.map((piece) => reader.push(piece)).join("") + reader.end()
    assert.equal(shown, pieces.join(""))
    assert.equal(reader.call, undefined)
  }
  // Cut by the adapter, the reply didn't end there: text.
  const stopped = toolCallReader(tools, { named: true })
  assert.equal(stopped.push(fence) + stopped.end(true), fence)
  assert.equal(stopped.call, undefined)
  // Without named, as before: text.
  const plain = toolCallReader(tools)
  assert.equal(plain.push(fence) + plain.end(), fence)
  assert.equal(plain.call, undefined)
  // Left open at the reply's end, the same; not where the reply was cut.
  const open = toolCallReader(tools, { named: true })
  open.push(fence.slice(0, -4))
  assert.equal(open.end(), "")
  assert.equal(open.unread, fence.slice(0, -4))
  const cut = toolCallReader(tools, { named: true })
  cut.push(fence.slice(0, -4))
  assert.equal(cut.end(true), fence.slice(0, -4))
  assert.equal(cut.call, undefined)
  // A name the step doesn't offer, a name not at the head of the body, or a body that reads as a call (to another tool): text.
  for (const body of [
    '{"name": "create_deck", "arguments": {]}',
    '{"arguments": {]}, "name": "add_cards"}',
    '{"name": "other", "arguments": {}}'
  ]) {
    const reader = toolCallReader(tools, { named: true })
    const text = "```tool_call\n" + body + "\n```"
    assert.equal(reader.push(text) + reader.end(), text, body)
    assert.equal(reader.call, undefined)
    assert.equal(reader.unread, undefined)
  }
  // A body that reads is the call as written, nothing unread.
  const read = toolCallReader(tools, { named: true })
  read.push(
    '```tool_call\n{"name": "add_cards", "arguments": {"cards": []}}\n```'
  )
  assert.deepEqual(
    [read.call, read.unread],
    [{ name: "add_cards", arguments: { cards: [] } }, undefined]
  )
})

test("no call: all the text is shown", () => {
  assert.deepEqual(read(["It's ", "sunny ", "today."]), {
    shown: "It's sunny today.",
    call: undefined
  })
})

test("a call split across pieces is held back and read; text before it is shown", () => {
  const { shown, call } = read([
    "Let me check. `",
    "``tool",
    '_call\n{"name": "get_',
    'weather", "arguments": {"city": ',
    '"Paris"}}\n`',
    "``",
    "Ignored after the call."
  ])
  assert.equal(shown, "Let me check. ")
  assert.deepEqual(call, { name: "get_weather", arguments: { city: "Paris" } })
})

test("the tool-call spelling is read too", () => {
  assert.deepEqual(
    read(['```tool-call\n{"name":"a","arguments":{}}\n```']).call,
    { name: "a", arguments: {} }
  )
})

test("text after a closed fence, in the piece that closed it, is kept as trailing", () => {
  const reader = toolCallReader()
  assert.equal(
    reader.push(
      'Checking.\n```tool_call\n{"name":"a","arguments":{}}\n``` Back soon.'
    ),
    "Checking.\n"
  )
  assert.deepEqual(reader.call, { name: "a", arguments: {} })
  assert.equal(reader.trailing, " Back soon.")
})

test("other ways small models write a call are read too: tags, delimiters, Python style and call:name{}", () => {
  const weather = { name: "get_weather", arguments: { city: "Oslo" } }
  assert.deepEqual(
    read([
      '<tool_call>{"name": "get_weather", "arguments": {"city": "Oslo"}}</tool_call>'
    ]).call,
    weather
  )
  assert.deepEqual(
    read(["<|tool_call>call:get_weather{city:Oslo}<tool_call|>"]).call,
    weather
  )
  assert.deepEqual(
    read(['<|tool_call_start|>[get_weather(city="Oslo")]<|tool_call_end|>'])
      .call,
    weather
  )
  assert.deepEqual(read(["Sure. [get_weather(city=", '"Oslo")] ok']), {
    shown: "Sure. ",
    call: weather
  })
  assert.deepEqual(
    read([
      "[search(query='rain, today', limit=3, exact=True, tags=['a', 'b'], extra=None)]"
    ]).call?.arguments,
    {
      query: "rain, today",
      limit: 3,
      exact: true,
      tags: ["a", "b"],
      extra: null
    }
  )
  assert.deepEqual(
    read(["<|tool_call>call:get_weather{days:3,metric:true}<tool_call|>"]).call
      ?.arguments,
    { days: 3, metric: true }
  )
})

test("a fence still open when the reply ends is the call if it holds a whole one (Edge's Aion leaves it open)", () => {
  assert.deepEqual(
    read([
      'Sure.\n```tool_call\n{"name": "get_weather", "arguments": {"city": "Paris"}}'
    ]),
    {
      shown: "Sure.\n",
      call: { name: "get_weather", arguments: { city: "Paris" } }
    }
  )
  assert.deepEqual(
    read(['```tool_code\nprint(get_weather(city="Oslo"))\n']).call,
    { name: "get_weather", arguments: { city: "Oslo" } }
  )
})

test("a fence without a call, an unclosed fence, bare JSON and other code fences are text", () => {
  const reader = toolCallReader()
  assert.equal(
    reader.push("Hm. ```tool_call\nnope\n``` then "),
    "Hm. ```tool_call\nnope\n``` then "
  )
  assert.equal(reader.push('```tool_call\n{"name":"a"}\n```'), "")
  assert.deepEqual(reader.call, { name: "a", arguments: {} })
  assert.deepEqual(read(["```tool_call\n{broken"]), {
    shown: "```tool_call\n{broken",
    call: undefined
  })
  assert.deepEqual(read(['{"name":"a","arguments":{}}']), {
    shown: '{"name":"a","arguments":{}}',
    call: undefined
  })
  assert.deepEqual(read(["```js\nx()\n```"]), {
    shown: "```js\nx()\n```",
    call: undefined
  })
  assert.deepEqual(read(["a ``", "`"]), { shown: "a ```", call: undefined })
})

test("a JSON call is read as JSON: call syntax in its string arguments is just text", () => {
  for (const query of ["call:bogus{arg:value}", "[bogus(x=1)]", "bogus(x=1)"]) {
    const body = JSON.stringify({ name: "search", arguments: { query } })
    assert.deepEqual(parseToolCall(body), {
      name: "search",
      arguments: { query }
    })
    assert.deepEqual(read(["```tool_call\n" + body + "\n```"]).call, {
      name: "search",
      arguments: { query }
    })
  }
  assert.equal(
    parseToolCall("see call:bogus{arg:value} here"),
    undefined,
    "the fallback syntax is the whole body"
  )
})

test("the system prompt is the tools and their format, then the caller's, with no guidance on when to call; calls and results are JSON fences", () => {
  assert.equal(toolSystemPrompt("Be brief.", []), "Be brief.")
  const withCaller = toolSystemPrompt("Be brief.", [weather])
  assert.ok(withCaller.startsWith("# Tools\n{"))
  assert.ok(
    withCaller.endsWith("comes back in the next message.\n\nBe brief."),
    "the caller's prompt is read last"
  )
  const prompt = toolSystemPrompt("", [
    weather,
    { ...weather, name: "get_tide" }
  ])
  // A tool a line, as compact JSON.
  const [heading, first, second, blank] = prompt.split("\n")
  assert.equal(heading, "# Tools")
  assert.deepEqual(JSON.parse(first!), {
    name: "get_weather",
    description: "Weather for a city",
    parameters: weather.inputSchema
  })
  assert.equal(JSON.parse(second!).name, "get_tide")
  assert.equal(first, JSON.stringify(JSON.parse(first!)), "no indentation")
  // additionalProperties: false isn't shown, at any depth; a schema for extra keys is.
  const strict = {
    ...weather,
    inputSchema: {
      type: "object",
      properties: {
        city: { type: "string" },
        days: {
          type: "array",
          items: {
            type: "object",
            properties: { n: { type: "integer" } },
            additionalProperties: false
          }
        },
        tags: { type: "object", additionalProperties: { type: "string" } }
      },
      additionalProperties: false
    }
  }
  const [, shown] = toolSystemPrompt("", [strict]).split("\n")
  assert.doesNotMatch(shown!, /"additionalProperties":false/)
  assert.deepEqual(JSON.parse(shown!).parameters.properties.tags, {
    type: "object",
    additionalProperties: { type: "string" }
  })
  // Only schemas are shortened: a literal value (`const`, `enum`, `default`, `examples`) is shown as it is, or the
  // prompt would show an argument the schema rejects. A property named like one of those is a schema.
  const closed = { type: "object", additionalProperties: false }
  const literal = {
    ...weather,
    inputSchema: {
      type: "object",
      properties: {
        shape: { const: closed },
        kinds: { enum: [closed], default: closed, examples: [closed] },
        const: closed
      }
    }
  }
  const [, literals] = toolSystemPrompt("", [literal]).split("\n")
  assert.deepEqual(JSON.parse(literals!).parameters.properties, {
    shape: { const: closed },
    kinds: { enum: [closed], default: closed, examples: [closed] },
    const: { type: "object" }
  })
  assert.deepEqual(JSON.parse(shown!).parameters.properties.days.items, {
    type: "object",
    properties: { n: { type: "integer" } }
  })
  // A tool without a description has no description key.
  const [, bare] = toolSystemPrompt("", [
    { ...weather, description: "" }
  ]).split("\n")
  assert.deepEqual(JSON.parse(bare!), {
    name: "get_weather",
    parameters: weather.inputSchema
  })
  assert.equal(blank, "")
  assert.match(
    prompt,
    /When a reply calls a tool, its very first characters are the `tool_call` fence: nothing comes before the call, and the reply to the user comes only after the tool’s result\. Use the tool’s name and supply the arguments its schema requires\. For a tool with no parameters, use an empty object:\n\n```tool_call\n\{"name": "tool_name", "arguments": \{\}\}\n```/
  )
  // The example is a call as the reader reads it: copied, it runs.
  const example = /```tool_call\n(.*)\n```/.exec(prompt)?.[1] ?? ""
  assert.deepEqual(parseToolCall(example), { name: "tool_name", arguments: {} })
  // No parameter names to copy: the tools' own are the only ones in the prompt.
  assert.doesNotMatch(prompt, /param1|value1/)
  assert.doesNotMatch(prompt, /"id"/, "no ids to copy")
  // Results get a sentence, the block's last words, and no example: shown a sample fence, Gemini Nano wrote one itself in place of the call.
  assert.ok(
    prompt.endsWith(
      '{"name": "tool_name", "arguments": {}}\n```\n\nCall one tool at a time, in a ```tool_call fence that starts the reply: each tool’s result comes back in the next message.'
    )
  )
  assert.doesNotMatch(prompt, /tool_result/, "no result fence to copy")
  assert.equal(
    prompt.match(/^```/gm)?.length,
    2,
    "the call's example is the only fence"
  )
  // The format only: no persona, and nothing on when to call a tool or how to answer.
  assert.doesNotMatch(prompt, /You are|helpful|If no tool|reasoning|Important/i)
  assert.equal(
    toolCallFence([
      {
        id: "c1",
        type: "function",
        function: { name: "get_weather", arguments: '{"city":"Paris"}' }
      }
    ]),
    '```tool_call\n{"name":"get_weather","arguments":{"city":"Paris"}}\n```'
  )
  assert.equal(
    toolResultLine("get_weather", '{"temp":12}'),
    '{"name":"get_weather","result":{"temp":12},"error":false}'
  )
  assert.equal(
    toolResultLine("get_weather", "", "no such city"),
    '{"name":"get_weather","result":"no such city","error":true}'
  )
  assert.equal(toolResultFence(["a", "b"]), "```tool_result\na\nb\n```")
})

const editCards = {
  name: "edit_cards",
  description: "",
  inputSchema: {
    type: "object",
    properties: {
      edits: {
        type: "array",
        items: {
          type: "object",
          properties: { action: { type: "string" }, card: { type: "string" } }
        }
      }
    },
    required: ["edits"],
    additionalProperties: false
  }
}

/** The call a reader for `tools` reads from these pieces, and whether it says the call isn't the model's text. */
function readWith(
  tools: Parameters<typeof toolCallReader>[0],
  pieces: Array<string>
) {
  const reader = toolCallReader(tools)
  for (const piece of pieces) {
    reader.push(piece)
    if (reader.call) break
  }
  reader.end()
  return { call: reader.call, repaired: reader.repaired }
}

const edits = [
  { action: "add", card: "Thoughtseize", count: 1, board: "mainboard" }
]

test("a copy of the schema's own \"required\" is dropped where it allows no other keys: Gemini Nano's", () => {
  const { call, repaired } = readWith(
    [editCards],
    [
      `\`\`\`tool_call\n${JSON.stringify({ name: "edit_cards", arguments: { edits, required: ["edits"] } })}\n\`\`\``
    ]
  )
  assert.deepEqual(call, { name: "edit_cards", arguments: { edits } })
  assert.equal(repaired, true)
})

test("schema keywords copied into the arguments go too", () => {
  const { type, properties, additionalProperties } = editCards.inputSchema
  const args = { type, properties, edits, additionalProperties }
  const { call } = readWith(
    [editCards],
    [
      `\`\`\`tool_call\n${JSON.stringify({ name: "edit_cards", arguments: args })}\n\`\`\``
    ]
  )
  assert.deepEqual(call?.arguments, { edits })
})

const fence = (name: string, args: unknown) =>
  `\`\`\`tool_call\n${JSON.stringify({ name, arguments: args })}\n\`\`\``

test("a key named like a schema keyword but not a copy of the schema's goes too: the schema doesn't declare it", () => {
  const { call, repaired } = readWith(
    [editCards],
    [fence("edit_cards", { edits, required: ["cards"] })]
  )
  assert.deepEqual(call?.arguments, { edits })
  assert.equal(repaired, true)
})

test("a misspelled optional argument becomes the property it clearly means", () => {
  const listEvents = {
    name: "list_events",
    description: "",
    inputSchema: {
      type: "object",
      properties: { calendarId: { type: "string" } },
      additionalProperties: false
    }
  }
  for (const pieces of [
    [fence("list_events", { calendar_id: "work" })],
    [fence("list_events", { calendar_id: "work" }).slice(0, -4)]
  ]) {
    const { call, repaired } = readWith([listEvents], pieces)
    assert.deepEqual(call?.arguments, { calendarId: "work" })
    assert.equal(repaired, true)
  }
})

test("keys a patternProperties pattern allows stay, and copies of the schema still go", () => {
  const label = {
    name: "label",
    description: "",
    inputSchema: {
      type: "object",
      patternProperties: { "^label_": { type: "string" } },
      required: ["label_city"],
      additionalProperties: false
    }
  }
  for (const pieces of [
    [fence("label", { label_city: "Paris" })],
    [fence("label", { label_city: "Paris" }).slice(0, -4)]
  ]) {
    assert.deepEqual(readWith([label], pieces).call?.arguments, {
      label_city: "Paris"
    })
  }
  assert.deepEqual(
    readWith(
      [label],
      [fence("label", { label_city: "Paris", required: ["label_city"] })]
    ).call?.arguments,
    { label_city: "Paris" }
  )
})

test("a call left in an open fence has its undeclared keys dropped too", () => {
  const { call, repaired } = readWith(
    [editCards],
    [
      `\`\`\`tool_call\n${JSON.stringify({ name: "edit_cards", arguments: { edits, required: ["edits"] } })}`
    ]
  )
  assert.deepEqual(call?.arguments, { edits })
  assert.equal(repaired, true)
})

test("a schema that allows other keys keeps them, and the call is the model's text", () => {
  const { call, repaired } = readWith(
    [weather],
    [
      `\`\`\`tool_call\n${JSON.stringify({ name: "get_weather", arguments: { city: "Paris", unit: "celsius" } })}\n\`\`\``
    ]
  )
  assert.deepEqual(call?.arguments, { city: "Paris", unit: "celsius" })
  assert.equal(repaired, false)
})

test("a tool that declares no arguments and closes its schema gets {}; an open one keeps what the call wrote", () => {
  const made = { cardName: "Brainstorm", cardQuantity: 1 }
  const mutate = (inputSchema: JSONSchema) => ({
    name: "mutateDeckCards",
    description: "",
    inputSchema
  })
  const closed = mutate({
    type: "object",
    properties: {},
    additionalProperties: false
  })
  for (const pieces of [
    [fence("mutateDeckCards", made)],
    [fence("mutateDeckCards", made).slice(0, -4)]
  ]) {
    assert.deepEqual(readWith([closed], pieces), {
      call: { name: "mutateDeckCards", arguments: {} },
      repaired: true
    })
  }
  assert.equal(
    readWith([closed], [fence("mutateDeckCards", {})]).repaired,
    false
  )
  for (const open of [
    mutate({ type: "object", properties: {} }),
    { name: "mutateDeckCards", description: "" }
  ]) {
    assert.deepEqual(readWith([open], [fence("mutateDeckCards", made)]), {
      call: { name: "mutateDeckCards", arguments: made },
      repaired: false
    })
  }
})

test("at every level a schema closes, a near-miss key is renamed and any other undeclared key goes", () => {
  const empty = {
    type: "object",
    properties: {},
    additionalProperties: false
  }
  const card = {
    type: "object",
    properties: { name: { type: "string" } },
    required: ["name"],
    additionalProperties: false
  }
  const deck = {
    name: "save_deck",
    description: "",
    inputSchema: {
      type: "object",
      properties: {
        cards: { type: "array", items: card },
        pair: { type: "array", prefixItems: [empty] },
        tuple: {
          type: "array",
          items: [{ type: "string" }],
          additionalItems: empty
        },
        notes: { type: "object", properties: { text: { type: "string" } } },
        boards: { type: "object", additionalProperties: empty },
        meta: { allOf: [empty] },
        options: empty
      },
      patternProperties: { "^tag_": empty },
      additionalProperties: false
    } as JSONSchema
  }
  const args = {
    cards: [
      { name: "Opt", required: ["name"] },
      { name: "Duress", count: 2 }
    ],
    pair: [{ side: true }],
    tuple: ["main", { extra: true }],
    notes: { text: "fast", mood: "good" },
    boards: { side: { count: 2 } },
    meta: { extra: 1 },
    options: { fast: true },
    tag_main: { color: "blue" },
    baord: "sideboard"
  }
  assert.deepEqual(readWith([deck], [fence("save_deck", args)]), {
    call: {
      name: "save_deck",
      arguments: {
        // A copy of the card schema's "required" goes, and so does a card's made-up count.
        cards: [{ name: "Opt" }, { name: "Duress" }],
        pair: [{}],
        tuple: ["main", {}],
        // notes doesn't close: its keys stay.
        notes: { text: "fast", mood: "good" },
        boards: { side: {} },
        meta: {},
        options: {},
        tag_main: {}
      }
    },
    repaired: true
  })
})

test("a repair keeps every other key as written, __proto__ included", () => {
  const tool = {
    name: "tag_issue",
    description: "",
    inputSchema: {
      type: "object",
      properties: {
        labels: { type: "object", additionalProperties: { type: "string" } },
        options: { type: "object", properties: {}, additionalProperties: false }
      },
      additionalProperties: false
    } as JSONSchema
  }
  // JSON.parse, as a call is read: "__proto__" is an own key, not the prototype.
  const args = JSON.parse(
    '{"labels": {"__proto__": "documentation", "bug": "yes"}, "options": {"fast": true}}'
  ) as Record<string, unknown>
  const { call, repaired } = readWith([tool], [fence("tag_issue", args)])
  assert.equal(repaired, true)
  const labels = (call?.arguments as Record<string, unknown>).labels
  assert.deepEqual(Object.keys(labels as object), ["__proto__", "bug"])
  assert.equal(
    JSON.stringify(call?.arguments),
    '{"labels":{"__proto__":"documentation","bug":"yes"},"options":{}}'
  )
})

test("anyOf, oneOf and $ref aren't read into: which branch a value takes isn't known", () => {
  const branch = {
    type: "object",
    properties: {},
    additionalProperties: false
  }
  for (const card of [
    { anyOf: [branch] },
    { oneOf: [branch] },
    { $ref: "#/$defs/card" }
  ]) {
    const tool = {
      name: "add_card",
      description: "",
      inputSchema: {
        type: "object",
        properties: { card },
        $defs: { card: branch },
        additionalProperties: false
      } as JSONSchema
    }
    const args = { card: { name: "Opt", count: 4 } }
    assert.deepEqual(
      readWith([tool], [fence("add_card", args)]).call?.arguments,
      args,
      JSON.stringify(card)
    )
  }
})

test("a call's arguments are repaired for a closed schema: near-misses renamed, other undeclared keys gone", () => {
  const addCard = {
    name: "add_card",
    description: "",
    inputSchema: {
      type: "object",
      properties: {
        cardName: { type: "string" },
        board: { type: "string" },
        deckId: { type: "string" },
        deckIds: { type: "array", items: { type: "string" } },
        quantity: { type: "integer" }
      },
      additionalProperties: false
    } as JSONSchema
  }
  // card_name and baord are near-misses; color is made up; deck_idz is one edit from deckId and deckIds; quantitiy's
  // property is already set.
  const written = {
    card_name: "Opt",
    baord: "sideboard",
    color: "blue",
    deck_idz: "d1",
    quantity: 1,
    quantitiy: 2
  }
  assert.deepEqual(readWith([addCard], [fence("add_card", written)]), {
    call: {
      name: "add_card",
      arguments: { cardName: "Opt", board: "sideboard", quantity: 1 }
    },
    repaired: true
  })
})

test("a call with only declared keys is as written", () => {
  const { call, repaired } = readWith(
    [editCards],
    [
      `\`\`\`tool_call\n${JSON.stringify({ name: "edit_cards", arguments: { edits } })}\n\`\`\``
    ]
  )
  assert.deepEqual(call?.arguments, { edits })
  assert.equal(repaired, false)
})

test("a copy of the schema is dropped whatever order its keys are in; arrays keep their order", () => {
  const listEvents = {
    name: "list_events",
    description: "",
    inputSchema: {
      type: "object",
      properties: {
        calendarId: { type: "string" },
        limit: { type: "integer" }
      },
      required: ["calendarId", "limit"],
      additionalProperties: false
    }
  }
  const args = { calendarId: "work", limit: 5 }
  for (const properties of [
    { calendarId: { type: "string" }, limit: { type: "integer" } },
    { limit: { type: "integer" }, calendarId: { type: "string" } }
  ]) {
    for (const pieces of [
      [fence("list_events", { ...args, properties })],
      [fence("list_events", { ...args, properties }).slice(0, -4)]
    ]) {
      const { call, repaired } = readWith([listEvents], pieces)
      assert.deepEqual(call?.arguments, args)
      assert.equal(repaired, true)
    }
  }
  assert.deepEqual(
    readWith(
      [listEvents],
      [fence("list_events", { ...args, required: ["limit", "calendarId"] })]
    ).call?.arguments,
    args
  )
})

test("results of a tool called twice in a message name their call's arguments, so swapped results read differently; one call's result names none", async () => {
  const { toLanguageModelMessages } = await import("./messages.js")
  const calls = [
    {
      id: "p",
      type: "function" as const,
      function: { name: "get_weather", arguments: '{"city":"Paris"}' }
    },
    {
      id: "r",
      type: "function" as const,
      function: { name: "get_weather", arguments: '{"city":"Rome"}' }
    }
  ]
  const results = (paris: string, rome: string, reversed = false) => {
    const lines = [
      { role: "tool" as const, toolCallId: "p", content: paris },
      { role: "tool" as const, toolCallId: "r", content: rome }
    ]
    return toLanguageModelMessages([
      { role: "user", content: "Paris and Rome?" },
      { role: "assistant", content: "", toolCalls: calls },
      ...(reversed ? lines.reverse() : lines)
    ])
  }
  const a = await results('{"temp":12}', '{"temp":28}')
  const b = await results('{"temp":28}', '{"temp":12}')
  assert.notDeepEqual(a, b)
  const reversed = (await results('{"temp":12}', '{"temp":28}', true)).at(-1)
    ?.content as string
  assert.equal(
    reversed,
    '```tool_result\n{"name":"get_weather","arguments":{"city":"Rome"},"result":{"temp":28},"error":false}\n{"name":"get_weather","arguments":{"city":"Paris"},"result":{"temp":12},"error":false}\n```'
  )
  const single = await toLanguageModelMessages([
    { role: "user", content: "Paris?" },
    { role: "assistant", content: "", toolCalls: calls.slice(0, 1) },
    { role: "tool", toolCallId: "p", content: '{"temp":12}' }
  ])
  assert.equal(
    single.at(-1)?.content,
    '```tool_result\n{"name":"get_weather","result":{"temp":12},"error":false}\n```'
  )
})

test("results of identical calls name their call's place in the message too, whatever order they come in", async () => {
  const { toLanguageModelMessages } = await import("./messages.js")
  const calls = ["a", "b"].map((id) => ({
    id,
    type: "function" as const,
    function: { name: "roll_die", arguments: "{}" }
  }))
  const replay = (first: string, second: string, reversed = false) => {
    const lines = [
      { role: "tool" as const, toolCallId: "a", content: first },
      { role: "tool" as const, toolCallId: "b", content: second }
    ]
    return toLanguageModelMessages([
      { role: "user", content: "Roll twice." },
      { role: "assistant", content: "", toolCalls: calls },
      ...(reversed ? lines.reverse() : lines)
    ])
  }
  assert.notDeepEqual(await replay("2", "6"), await replay("6", "2"))
  assert.equal(
    (await replay("2", "6", true)).at(-1)?.content,
    '```tool_result\n{"name":"roll_die","call":2,"arguments":{},"result":6,"error":false}\n{"name":"roll_die","call":1,"arguments":{},"result":2,"error":false}\n```'
  )
  // Arguments that differ only in their keys' order are the same call too.
  const mixed = [
    {
      id: "x",
      type: "function" as const,
      function: { name: "roll_die", arguments: '{"sides":6,"label":"a"}' }
    },
    {
      id: "y",
      type: "function" as const,
      function: { name: "roll_die", arguments: '{"label":"a","sides":6}' }
    }
  ]
  const out = await toLanguageModelMessages([
    { role: "user", content: "Roll." },
    { role: "assistant", content: "", toolCalls: mixed },
    { role: "tool", toolCallId: "x", content: "1" },
    { role: "tool", toolCallId: "y", content: "3" }
  ])
  assert.match(String(out.at(-1)?.content), /"call":1,.*\n.*"call":2,/)
})

/**
 * What a reader shows, and reads, from a reply cut into `pieces`: the call and
 * the text shown before it (or all of it, with no call). Not the trailing
 * text, which is what came in the piece that closed the call.
 */
function readPieces(pieces: Array<string>, tools = [weather, lookup]) {
  const reader = toolCallReader(tools)
  let shown = ""
  for (const piece of pieces) {
    shown += reader.push(piece)
    if (reader.call) break
  }
  shown += reader.end()
  return { shown, call: reader.call }
}

const lookup = {
  name: "lookup",
  description: "Look a card up",
  inputSchema: {
    type: "object",
    properties: { query: { type: "string" } },
    required: ["query"]
  }
}

/** Every way to cut `text` in two, and the text one character at a time. */
const cuts = (text: string) => [
  ...Array.from({ length: text.length - 1 }, (_, i) => [
    text.slice(0, i + 1),
    text.slice(i + 1)
  ]),
  [...text]
]

test("a call is read the same however the reply is cut into pieces", () => {
  const replies = [
    'Let me check. [lookup(query="Opt")]',
    "[lookup(query='Opt')] after",
    'Sure!\n```tool_call\n{"name": "get_weather", "arguments": {"city": "Paris"}}\n```\nDone.',
    'Ok <tool_call>{"name": "lookup", "arguments": {"query": "Opt"}}</tool_call>',
    '<|tool_call_start|>[lookup(query="Opt")]<|tool_call_end|>',
    "See [the docs](https://example.com) and [1] too.",
    "No call here, just [brackets] and a list: [a, b]."
  ]
  for (const reply of replies) {
    const whole = readPieces([reply])
    for (const pieces of cuts(reply))
      assert.deepEqual(readPieces(pieces), whole, JSON.stringify(pieces))
  }
  assert.deepEqual(readPieces([[...replies[0]].join("")]).call, {
    name: "lookup",
    arguments: { query: "Opt" }
  })
  assert.deepEqual(
    readPieces([...replies[0]]).call,
    { name: "lookup", arguments: { query: "Opt" } },
    "a Python-style call one character at a time"
  )
  assert.equal(readPieces([...replies[0]]).shown, "Let me check. ")
})

test("a closing delimiter inside a call's quoted string doesn't close it", () => {
  const replies = [
    [
      '<tool_call>{"name": "lookup", "arguments": {"query": "a </tool_call> b"}}</tool_call>',
      "a </tool_call> b"
    ],
    [
      '```tool_call\n{"name": "lookup", "arguments": {"query": "say ``` and \\"quote\\""}}\n```',
      'say ``` and "quote"'
    ],
    ['[lookup(query="smile :)] ok")]', "smile :)] ok"],
    ["[lookup(query='it)]s')]", "it)]s"]
  ] as const
  for (const [reply, query] of replies) {
    const whole = readPieces([reply])
    assert.deepEqual(
      whole.call,
      { name: "lookup", arguments: { query } },
      reply
    )
    assert.equal(whole.shown, "")
    for (const pieces of cuts(reply))
      assert.deepEqual(readPieces(pieces), whole, JSON.stringify(pieces))
  }
})

test("callDecision: reply, or call a tool, its key the question", () => {
  assert.equal(DECIDES, "reply_or_call_a_tool")
  assert.deepEqual(callDecision, {
    type: "object",
    properties: {
      [DECIDES]: { type: "string", enum: ["reply", "call a tool"] }
    },
    required: [DECIDES],
    additionalProperties: false
  })
})
