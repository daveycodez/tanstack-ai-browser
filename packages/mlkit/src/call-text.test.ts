import assert from "node:assert/strict"
import { test } from "node:test"

import type { Tool } from "@tanstack/ai"

import { callTextFilter, writtenCalls } from "./call-text.js"

const CALL = "<ctrl42>call:get_weather{city:<ctrl46>Paris<ctrl46>}<ctrl43>"

test("text without a call passes as it comes", () => {
  const filter = callTextFilter()
  assert.equal(filter.push("Hello "), "Hello ")
  assert.equal(filter.push("there"), "there")
  assert.equal(filter.end(false), "")
})

test("a call's text is held back, and dropped when the response made the call", () => {
  const filter = callTextFilter()
  assert.equal(filter.push("Let me check. "), "Let me check. ")
  assert.equal(filter.push(CALL.slice(0, 20)), "")
  assert.equal(filter.push(CALL.slice(20)), "")
  assert.equal(filter.end(true), "")
})

test("the opening token split between chunks is still found", () => {
  const filter = callTextFilter()
  assert.equal(filter.push("Checking <ct"), "Checking ")
  assert.equal(filter.push("rl42>call:get_weather{}<ctrl43>"), "")
  assert.equal(filter.end(true), "")
})

test("text that only looked like the token's start goes out with the next chunk", () => {
  const filter = callTextFilter()
  assert.equal(filter.push("a <"), "a ")
  assert.equal(filter.push("b> tag"), "<b> tag")
  assert.equal(filter.push("ends with <c"), "ends with ")
  assert.equal(filter.end(false), "<c")
})

test("held text goes out at the end when the response made no call", () => {
  const filter = callTextFilter()
  assert.equal(filter.push("The token is <ctrl42>, as text"), "The token is ")
  assert.equal(filter.end(false), "<ctrl42>, as text")
})

const open = { type: "object", properties: {} }
const tools: Array<Tool> = [
  {
    name: "removeCardsByDescription",
    description: "",
    inputSchema: {
      type: "object",
      properties: {
        description: { type: "string" },
        board: { type: "string" }
      },
      required: ["description", "board"]
    }
  },
  { name: "addCards", description: "", inputSchema: open },
  {
    name: "get_weather",
    description: "",
    inputSchema: {
      type: "object",
      properties: { city: { type: "string" } },
      required: ["city"]
    }
  },
  { name: "undo", description: "" }
]
const SEEN =
  '<ctrl42>call:removeCardsByDescription{description: "*",board:<ctrl46>deck<ctrl46>}<ctrl43>'
const PARIS = "<ctrl42>call:get_weather{city:<ctrl46>Paris<ctrl46>}<ctrl43>"
const removeAll = {
  name: "removeCardsByDescription",
  arguments: { description: "*", board: "deck" }
}

test("a call written as text, its strings quoted or between tokens, is read as the call", () => {
  assert.deepEqual(writtenCalls(SEEN, tools), [removeAll])
})

test("nested objects and arrays, numbers, booleans and null are read", () => {
  const text =
    '<ctrl42>call:addCards{cards:[{name:<ctrl46>Force of Will<ctrl46>,quantity:1},{"name":"Brainstorm","quantity":-2.5e1}],sideboard:false,note:null,tags:[]}<ctrl43>'
  assert.deepEqual(writtenCalls(text, tools), [
    {
      name: "addCards",
      arguments: {
        cards: [
          { name: "Force of Will", quantity: 1 },
          { name: "Brainstorm", quantity: -25 }
        ],
        sideboard: false,
        note: null,
        tags: []
      }
    }
  ])
})

test("a reply of nothing but calls and whitespace makes them all, in the order written", () => {
  for (const text of [
    `${SEEN}\n${PARIS}`,
    `\n   ${SEEN}${PARIS}\n`,
    `${SEEN} \t ${PARIS}`,
    `${SEEN}\r\n\r\n${PARIS}\r\n`
  ])
    assert.deepEqual(writtenCalls(text, tools), [
      removeAll,
      { name: "get_weather", arguments: { city: "Paris" } }
    ])
})

test("any other text in the reply, or indented code, and it makes no call", () => {
  for (const text of [
    `On it.\n${SEEN}`,
    `${SEEN}\nDone.`,
    `${SEEN}\n"\n${PARIS}\n"`,
    `Do not execute the following example:\n${SEEN}`,
    `\`\`\`\n${SEEN}\n\`\`\``,
    `    ${SEEN}`,
    `\t${SEEN}`,
    `${SEEN}\n    ${PARIS}`
  ])
    assert.deepEqual(writtenCalls(text, tools), [])
})

test("a block naming a tool not passed, one that doesn't read whole, or one its schema turns away, makes no call", () => {
  for (const text of [
    "<ctrl42>call:deleteDeck{id:<ctrl46>1<ctrl46>}<ctrl43>",
    "<ctrl42>call:get_weather{city:Paris}<ctrl43>",
    "<ctrl42>call:get_weather{city:<ctrl46>Paris<ctrl46>}",
    "<ctrl42>call:get_weather{city:<ctrl46>Paris<ctrl46>} and more<ctrl43>",
    "<ctrl42>call:get_weather[<ctrl46>Paris<ctrl46>]<ctrl43>",
    "<ctrl42>call:get_weather{}<ctrl43>",
    "<ctrl42>call:get_weather{city:3}<ctrl43>",
    "The token <ctrl42>, as text"
  ])
    assert.deepEqual(writtenCalls(text, tools), [])
  // Beside calls that would be read, it leaves none.
  for (const bad of [
    "<ctrl42>call:deleteDeck{}<ctrl43>",
    "<ctrl42>call:get_weather{}<ctrl43>"
  ])
    for (const text of [`${bad}\n${SEEN}`, `${SEEN}\n${bad}`])
      assert.deepEqual(writtenCalls(text, tools), [])
})

test("a tool with no schema takes any object", () => {
  assert.deepEqual(writtenCalls("<ctrl42>call:undo{}<ctrl43>", tools), [
    { name: "undo", arguments: {} }
  ])
})

test("a key named __proto__ is the call's own key", () => {
  const [call] = writtenCalls(
    "<ctrl42>call:addCards{__proto__:<ctrl46>x<ctrl46>}<ctrl43>",
    tools
  )
  assert.deepEqual(Object.keys(call?.arguments ?? {}), ["__proto__"])
  assert.equal(Object.getPrototypeOf(call?.arguments), Object.prototype)
})

test("the filter's held text gives its calls, and leaves nothing to show", () => {
  const filter = callTextFilter()
  assert.equal(filter.push("\n<ctr"), "\n")
  assert.equal(filter.push("l42>call:removeCardsBy"), "")
  assert.equal(filter.push(`${SEEN.slice(26)}\n`), "")
  assert.deepEqual(filter.readCalls(tools), [removeAll])
  assert.equal(filter.end(false), "")
})

test("held text with no call it can make is given back whole", () => {
  const filter = callTextFilter()
  assert.equal(filter.push(`On it.\n${SEEN}`), "On it.\n")
  assert.deepEqual(filter.readCalls(tools), [])
  assert.equal(filter.end(false), SEEN)
})

test("a call ML Kit's conversation can't hold (a null in a list) makes no call, nor do the others", () => {
  for (const text of [
    "<ctrl42>call:addCards{cards:[<ctrl46>Opt<ctrl46>,null]}<ctrl43>",
    `${SEEN}\n<ctrl42>call:addCards{cards:[[null]]}<ctrl43>`
  ])
    assert.deepEqual(writtenCalls(text, tools), [])
  // A null property is left out when it's sent back, so it can be held.
  assert.equal(
    writtenCalls("<ctrl42>call:addCards{note:null}<ctrl43>", tools).length,
    1
  )
})

test("with holdLeadingSpace, leading whitespace waits for other text or the end", () => {
  const filter = callTextFilter({ holdLeadingSpace: true })
  assert.equal(filter.push(" \n"), "")
  assert.equal(filter.push(" "), "")
  assert.equal(filter.push("Hi <c"), " \n Hi ")
  assert.equal(filter.push("x> there "), "<cx> there ")
  assert.equal(filter.end(false), "")
  assert.equal(filter.push("  "), "")
  assert.equal(filter.end(false), "  ")
  filter.push(`  ${SEEN}`)
  assert.deepEqual(filter.readCalls(tools), [removeAll])
  assert.equal(filter.end(false), "")
  filter.push(`  ${SEEN}`)
  assert.equal(filter.end(true), "")
})

const editCards: Tool = {
  name: "editCards",
  description: "",
  inputSchema: {
    type: "object",
    properties: {
      removeCardsByName: {
        type: "object",
        properties: {
          cards: {
            type: "array",
            items: {
              type: "object",
              properties: {
                quantity: { type: "number" },
                name: { type: "string" },
                board: { type: "string" }
              },
              required: ["quantity", "name", "board"]
            }
          }
        },
        required: ["cards"]
      }
    }
  }
}
/**
 * Seen on a Pixel (Gemini Nano 4, DeckGen), as written: the last string opens with a token and closes with
 * a quote, and the call's own brace is never closed.
 */
const MISMATCHED =
  '<ctrl42>call:editCards{removeCardsByName:{cards:[{quantity:1,name:<ctrl46>Force of Will<ctrl46>,board:<ctrl46>deck"}]}<ctrl43>'
const removeForce = {
  name: "editCards",
  arguments: {
    removeCardsByName: {
      cards: [{ quantity: 1, name: "Force of Will", board: "deck" }]
    }
  }
}

test('a string whose delimiters don\'t match (<ctrl46>…" or "…<ctrl46>) is read', () => {
  assert.deepEqual(writtenCalls(MISMATCHED, [editCards]), [removeForce])
  // With its brace closed.
  assert.deepEqual(
    writtenCalls(MISMATCHED.replace("]}<ctrl43>", "]}}<ctrl43>"), [editCards]),
    [removeForce]
  )
  assert.deepEqual(
    writtenCalls(
      '<ctrl42>call:editCards{removeCardsByName:{cards:[{quantity:1,name:"Force of Will<ctrl46>,board:"deck"}]}}<ctrl43>',
      [editCards]
    ),
    [removeForce]
  )
  // Beside a call whose delimiters match, in order.
  assert.deepEqual(
    writtenCalls(`${SEEN}\n${MISMATCHED}`, [...tools, editCards]),
    [removeAll, removeForce]
  )
})

test("a reply mismatched delimiters could read two ways makes no call", () => {
  const open: Tool = { name: "note", description: "" }
  // a:"x", b:"y" — or a holding all of x",b:"y.
  assert.deepEqual(
    writtenCalls('<ctrl42>call:note{a:<ctrl46>x",b:"y"}<ctrl43>', [open]),
    []
  )
  // One reading: made.
  assert.deepEqual(
    writtenCalls('<ctrl42>call:note{a:<ctrl46>x"}<ctrl43>', [open]),
    [{ name: "note", arguments: { a: "x" } }]
  )
})

test("a reply 0.3.32 read is read the same way, matching delimiters first", () => {
  const open: Tool = { name: "note", description: "" }
  assert.deepEqual(
    writtenCalls('<ctrl42>call:note{a:<ctrl46>x",b:"y<ctrl46>}<ctrl43>', [
      open
    ]),
    [{ name: "note", arguments: { a: 'x",b:"y' } }]
  )
})

test("a string the reply never closes, with either delimiter, makes no call", () => {
  for (const text of [
    "<ctrl42>call:editCards{removeCardsByName:{cards:[{quantity:1,name:<ctrl46>Force of Will<ctrl43>",
    "<ctrl42>call:editCards{removeCardsByName:{cards:[{quantity:1,name:<ctrl46>Force of Will}]}}<ctrl43>",
    "<ctrl42>call:editCards{removeCardsByName:{cards:[{quantity:1,name:<ctrl46>Force of Will<ctrl43>"
  ])
    assert.deepEqual(writtenCalls(text, [editCards]), [])
})

test("only the call's own brace, left open after a whole value, closes at its closing token", () => {
  const open: Tool = { name: "note", description: "" }
  assert.deepEqual(
    writtenCalls("<ctrl42>call:note{a:[1,{b:<ctrl46>x<ctrl46>}]<ctrl43>", [
      open
    ]),
    [{ name: "note", arguments: { a: [1, { b: "x" }] } }]
  )
  for (const text of [
    // An unfinished call: nothing in it, an object or a list just opened, a value cut off.
    "<ctrl42>call:note{<ctrl43>",
    "<ctrl42>call:note{cards:[<ctrl43>",
    "<ctrl42>call:note{cards:{<ctrl43>",
    "<ctrl42>call:note{a:1,<ctrl43>",
    "<ctrl42>call:note{a:<ctrl43>",
    // Brackets inside it left open: only the call's own closes.
    "<ctrl42>call:note{a:[1,{b:<ctrl46>x<ctrl46><ctrl43>",
    "<ctrl42>call:note{a:[1,2<ctrl43>",
    "<ctrl42>call:note{a:{b:1<ctrl43>",
    // A bracket closed that wasn't open.
    "<ctrl42>call:note{a:1}}<ctrl43>"
  ])
    assert.deepEqual(writtenCalls(text, [open]), [], text)
})

test("through a reply, a whole call beside an unfinished one makes neither", () => {
  const open: Tool = { name: "note", description: "" }
  assert.deepEqual(
    writtenCalls(
      '<ctrl42>call:note{a:"x"}<ctrl43>\n<ctrl42>call:note{cards:[<ctrl43>',
      [open]
    ),
    []
  )
})

test("a value JSON can't decode is no call, never one dropped or kept as written", () => {
  const open: Tool = { name: "note", description: "" }
  for (const text of [
    // Lenient readings (a quote closing a marked string elsewhere, or the brace left open).
    '<ctrl42>call:note{quantity:01,board:<ctrl46>deck"}<ctrl43>',
    '<ctrl42>call:note{name:"Opt\\q",board:<ctrl46>deck"}<ctrl43>',
    '<ctrl42>call:note{name:"Opt\\q<ctrl46>}<ctrl43>',
    "<ctrl42>call:note{quantity:01<ctrl43>",
    "<ctrl42>call:note{quantity:1.<ctrl43>",
    // Strict ones.
    "<ctrl42>call:note{quantity:01}<ctrl43>",
    '<ctrl42>call:note{name:"Opt\\q"}<ctrl43>'
  ])
    assert.deepEqual(writtenCalls(text, [open]), [], text)
  // Escapes JSON reads are read.
  assert.deepEqual(
    writtenCalls('<ctrl42>call:note{name:"Opt\\n\\u0041<ctrl46>}<ctrl43>', [
      open
    ]),
    [{ name: "note", arguments: { name: "Opt\nA" } }]
  )
})

test("a quote that could end a string before arguments that don't read is no call, never the string's text", () => {
  const open: Tool = { name: "note", description: "" }
  for (const text of [
    // Read as arguments, a key written twice.
    '<ctrl42>call:note{name:<ctrl46>Opt",board:"sideboard",board:<ctrl46>mainboard"}<ctrl43>',
    // Read as arguments, a value JSON can't read.
    '<ctrl42>call:note{name:<ctrl46>Opt",quantity:01,board:"sideboard"}<ctrl43>',
    '<ctrl42>call:note{name:<ctrl46>Opt",quantity:1.,board:"sideboard"}<ctrl43>',
    '<ctrl42>call:note{name:<ctrl46>Opt",board:sideboard,size:"x"}<ctrl43>',
    '<ctrl42>call:note{name:<ctrl46>Opt",note:"a\\q",board:"x"}<ctrl43>',
    // In a list.
    '<ctrl42>call:note{cards:[<ctrl46>Opt",01,"x"]}<ctrl43>',
    // After a whole call.
    `<ctrl42>call:note{a:1}<ctrl43>\n<ctrl42>call:note{name:<ctrl46>Opt",board:"sideboard",board:<ctrl46>mainboard"}<ctrl43>`,
    // Read as arguments, separators missing or doubled.
    '<ctrl42>call:note{name:<ctrl46>Opt",quantity:1 board:"sideboard"}<ctrl43>',
    '<ctrl42>call:note{name:<ctrl46>Opt",,quantity:1,board:"sideboard"}<ctrl43>',
    '<ctrl42>call:note{name:<ctrl46>Opt",quantity:1,,board:"sideboard"}<ctrl43>',
    `<ctrl42>call:note{a:1}<ctrl43>\n<ctrl42>call:note{name:<ctrl46>Opt",quantity:1 board:"sideboard"}<ctrl43>`,
    // Read as arguments, a bracket closed early.
    '<ctrl42>call:note{name:<ctrl46>Opt"},board:"sideboard"}<ctrl43>',
    // A quote that could end it with no separator after it, or prose that reads like one.
    '<ctrl42>call:note{name:<ctrl46>Opt" quantity:1,board:"sideboard"}<ctrl43>',
    '<ctrl42>call:note{name:<ctrl46>He said "no", then left",board:<ctrl46>x<ctrl46>}<ctrl43>',
    // In a list, the comma between two strings missing.
    '<ctrl42>call:note{cards:[<ctrl46>Opt" "Lightning Bolt"]}<ctrl43>',
    '<ctrl42>call:note{cards:[<ctrl46>Opt""Lightning Bolt"]}<ctrl43>',
    '<ctrl42>call:note{cards:[<ctrl46>Opt" <ctrl46>Lightning Bolt"]}<ctrl43>',
    '<ctrl42>call:note{cards:[<ctrl46>Opt",,"Lightning Bolt"]}<ctrl43>'
  ])
    assert.deepEqual(writtenCalls(text, [open]), [], text)
  // A quote just before its string's own closing mark is the string's, in a reply read leniently.
  assert.deepEqual(
    writtenCalls(
      '<ctrl42>call:note{a:<ctrl46>Say "hi"<ctrl46>,b:<ctrl46>y"}<ctrl43>',
      [open]
    ),
    [{ name: "note", arguments: { a: 'Say "hi"', b: "y" } }]
  )
  // A quote that ends a string where that's the one reading: the Pixel's kind of mismatch.
  assert.deepEqual(
    writtenCalls(
      '<ctrl42>call:note{a:<ctrl46>x",b:<ctrl46>y<ctrl46>,c:<ctrl46>z"}<ctrl43>',
      [open]
    ),
    [{ name: "note", arguments: { a: "x", b: "y", c: "z" } }]
  )
  // A quote in a marked string that isn't before arguments is the string's own.
  assert.deepEqual(
    writtenCalls(
      '<ctrl42>call:note{name:<ctrl46>Say "hi" twice<ctrl46>,board:"x"}<ctrl43>',
      [open]
    ),
    [{ name: "note", arguments: { name: 'Say "hi" twice', board: "x" } }]
  )
})

test("a key written twice in an object is no call, at any depth", () => {
  const open: Tool = { name: "note", description: "" }
  for (const text of [
    '<ctrl42>call:note{board:"sideboard",board:<ctrl46>mainboard"}<ctrl43>',
    '<ctrl42>call:note{board:"sideboard",board:"mainboard"}<ctrl43>',
    "<ctrl42>call:note{board:<ctrl46>a<ctrl46>,board:<ctrl46>a<ctrl46>}<ctrl43>",
    '<ctrl42>call:note{cards:[{name:"x",name:<ctrl46>y"}]}<ctrl43>',
    '<ctrl42>call:note{a:1,"a":2}<ctrl43>'
  ])
    assert.deepEqual(writtenCalls(text, [open]), [], text)
})

// Every mix of the call's marks (<ctrl42>, <ctrl43>, a string's <ctrl46>) with plain quotes, one kind each.
const FORCE = { quantity: 1, name: "Force of Will", board: "deck" }
const force = (item: string) =>
  `{removeCardsByName:{cards:[{quantity:1,name:${item},board:<ctrl46>deck<ctrl46>}]}}`
const removeForceCall = {
  name: "editCards",
  arguments: { removeCardsByName: { cards: [FORCE] } }
}

test("mix: a string opened with <ctrl46> and closed with a quote", () => {
  assert.deepEqual(
    writtenCalls(
      `<ctrl42>call:editCards${force('<ctrl46>Force of Will"')}<ctrl43>`,
      [editCards]
    ),
    [removeForceCall]
  )
})

test("mix: a string opened with a quote and closed with <ctrl46>", () => {
  assert.deepEqual(
    writtenCalls(
      `<ctrl42>call:editCards${force('"Force of Will<ctrl46>')}<ctrl43>`,
      [editCards]
    ),
    [removeForceCall]
  )
})

test("mix: a string opened with one string mark and closed with another", () => {
  assert.deepEqual(
    writtenCalls(
      `<ctrl42>call:editCards${force("<ctrl46>Force of Will<ctrl47>")}<ctrl43>`,
      [editCards]
    ),
    [removeForceCall]
  )
})

test("mix: a call closed with a quote in place of <ctrl43>", () => {
  assert.deepEqual(
    writtenCalls(
      `<ctrl42>call:editCards${force("<ctrl46>Force of Will<ctrl46>")}"`,
      [editCards]
    ),
    [removeForceCall]
  )
  // Beside a call closed as it should be, in order.
  assert.deepEqual(
    writtenCalls(
      `<ctrl42>call:editCards${force("<ctrl46>Force of Will<ctrl46>")}"\n<ctrl42>call:editCards${force('"Force of Will"')}<ctrl43>`,
      [editCards]
    ),
    [removeForceCall, removeForceCall]
  )
})

test("mix: a call opened with a quote in place of <ctrl42>", () => {
  assert.deepEqual(
    writtenCalls(
      `"call:editCards${force("<ctrl46>Force of Will<ctrl46>")}<ctrl43>`,
      [editCards]
    ),
    [removeForceCall]
  )
})

test("mix: a call with a quote for both of its marks is quoted text, no call", () => {
  // Nothing in it is the model's own mark: it reads as a call quoted in prose.
  assert.deepEqual(
    writtenCalls(`"call:editCards${force("<ctrl46>Force of Will<ctrl46>")}"`, [
      editCards
    ]),
    []
  )
})

test("mix: a string closed by the call's own <ctrl43> or <ctrl42> is no call", () => {
  // The value may be cut short ("Force" of "Force of Will"): running it would act on a guess.
  for (const text of [
    '<ctrl42>call:editCards{removeCardsByName:{cards:[{quantity:1,board:<ctrl46>deck<ctrl46>,name:"Force of Will<ctrl43>',
    "<ctrl42>call:editCards{removeCardsByName:{cards:[{quantity:1,board:<ctrl46>deck<ctrl46>,name:<ctrl46>Force of Will<ctrl43>",
    '<ctrl42>call:editCards{removeCardsByName:{cards:[{quantity:1,board:<ctrl46>deck<ctrl46>,name:"Force of Will<ctrl42>}]}}<ctrl43>'
  ])
    assert.deepEqual(writtenCalls(text, [editCards]), [])
})

// A tool that takes no parameters, as DeckGen's editCards does.
const bare: Tool = {
  name: "editCards",
  description: "",
  inputSchema: { type: "object", properties: {}, additionalProperties: false, $comment: "A note." }
}
const editCall = { name: "editCards", arguments: {} }

test("a call to a tool with no parameters runs by its name alone, whatever is written after it", () => {
  // Seen on a Pixel (Gemini Nano 4, DeckGen): the card's brace closes before board, inside the list.
  const pixel =
    "<ctrl42>call:editCards{removeCardsByName:{cards:[{quantity:1,name:<ctrl46>Llanowar Elves<ctrl46>},board:<ctrl46>deck<ctrl46>]}}<ctrl43>"
  assert.deepEqual(writtenCalls(pixel, [bare]), [editCall])
  for (const text of [
    // Arguments that read, but the schema turns away.
    '<ctrl42>call:editCards{board:"deck"}<ctrl43>',
    // Arguments that don't read, or none at all.
    "<ctrl42>call:editCards{cards:[<ctrl43>",
    "<ctrl42>call:editCards{<ctrl43>",
    "<ctrl42>call:editCards<ctrl43>",
    "<ctrl42>call:editCards{01, }]}<ctrl43>"
  ])
    assert.deepEqual(writtenCalls(text, [bare]), [editCall], text)
  // A tool with no schema, or one that leaves other properties open, takes any object: its input is read.
  for (const tool of [
    { name: "refresh", description: "" },
    {
      name: "refresh",
      description: "",
      inputSchema: { type: "object", properties: {} }
    }
  ]) {
    assert.deepEqual(
      writtenCalls("<ctrl42>call:refresh{x:[}<ctrl43>", [tool]),
      []
    )
    assert.deepEqual(
      writtenCalls('<ctrl42>call:refresh{x:"y"}<ctrl43>', [tool]),
      [{ name: "refresh", arguments: { x: "y" } }]
    )
  }
  // In order, beside other calls.
  assert.deepEqual(
    writtenCalls(`${SEEN}\n${pixel}\n${SEEN}`, [...tools, bare]),
    [removeAll, editCall, removeAll]
  )
})

test("a call to a tool with no parameters never takes in a call written after it", () => {
  const clearDeck: Tool = { ...bare, name: "clearDeck" }
  const addCard: Tool = {
    name: "addCard",
    description: "",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string" } },
      required: ["name"]
    }
  }
  // Closed with a quote, and the next call opened with one: both calls, read as written, in order.
  assert.deepEqual(
    writtenCalls(
      '<ctrl42>call:clearDeck{}"\n"call:addCard{name:"Opt"}<ctrl43>',
      [clearDeck, addCard]
    ),
    [
      { name: "clearDeck", arguments: {} },
      { name: "addCard", arguments: { name: "Opt" } }
    ]
  )
  for (const text of [
    // The next call fails: neither is made.
    '<ctrl42>call:clearDeck{}"\n"call:addCard{name:01}<ctrl43>',
    '<ctrl42>call:clearDeck{}"\n"call:addCard{}<ctrl43>',
    '<ctrl42>call:clearDeck{}"\n"call:addCard{name:<ctrl43>',
    // The next call's list is missing a comma between two strings: neither is made, the deck not cleared.
    '<ctrl42>call:clearDeck{}<ctrl43>\n<ctrl42>call:addCard{name:<ctrl46>Opt" "Lightning Bolt"}<ctrl43>',
    // Its own arguments don't read: they aren't skipped to reach the next call.
    '<ctrl42>call:clearDeck{x:[}"\n"call:addCard{name:"Opt"}<ctrl43>',
    '<ctrl42>call:clearDeck{x:[} "call:addCard{name:"Opt"}<ctrl43>'
  ])
    assert.deepEqual(writtenCalls(text, [clearDeck, addCard]), [], text)
})

test("a call to a tool with no parameters is still no call where its block isn't whole, or the reply isn't only calls", () => {
  for (const text of [
    // No closing mark, the arguments closed, and text after them, or no arguments opened.
    "<ctrl42>call:editCards{}\nDone.",
    '<ctrl42>call:editCards{x:[]}"',
    "<ctrl42>call:editCards",
    "<ctrl42>call:editCards Removing it now.",
    // A quote for its opening mark, with arguments that don't read.
    '"call:editCards{x:[}<ctrl43>',
    // A quote for its opening mark, with arguments that read: they're its input, which it takes none of.
    '"call:editCards{board:"sideboard"}<ctrl43>',
    // Another call's opening mark before its closing one, in a string or not.
    "<ctrl42>call:editCards{<ctrl42>call:editCards{}<ctrl43>",
    '<ctrl42>call:editCards{note:"<ctrl42>call:editCards{}<ctrl43>"}<ctrl43>',
    // Its first closing mark in a string: the block ends there, and what follows is text.
    '<ctrl42>call:editCards{note:"<ctrl43>"}<ctrl43>',
    // A name that only starts as the tool's.
    "<ctrl42>call:editCardsNow{}<ctrl43>",
    // Text around it.
    `Editing.\n<ctrl42>call:editCards{x:[}<ctrl43>`,
    `<ctrl42>call:editCards{x:[}<ctrl43> done`
  ])
    assert.deepEqual(writtenCalls(text, [bare]), [], text)
})

test("a reply that ends inside a call to a tool with no parameters makes it, by its name alone", () => {
  const lookupCards: Tool = { ...bare, name: "lookupCards" }
  const lookup = { name: "lookupCards", arguments: {} }
  // Seen on a Pixel (Gemini Nano 4, DeckGen, December 16, 2026): one `}` and the closing mark never came.
  const pixel =
    '<ctrl42>call:lookupCards{lookupCardsByName:{names:[<ctrl46>Thoughtseize<ctrl46>"]}'
  assert.deepEqual(writtenCalls(pixel, [lookupCards]), [lookup])
  for (const text of [
    // Inside a string, a list or the arguments' own brace, or just after it, where <ctrl43> would be.
    "<ctrl42>call:lookupCards{names:[<ctrl46>Thought",
    '<ctrl42>call:lookupCards{names:["Thought',
    "<ctrl42>call:lookupCards{names:[",
    "<ctrl42>call:lookupCards{",
    "<ctrl42>call:lookupCards{}",
    "<ctrl42>call:lookupCards {}\n  ",
    // A string whose marks may end it two ways, the reply ending inside the arguments by both.
    '<ctrl42>call:lookupCards{note:<ctrl46>Say hi<ctrl46>,b:"x',
    // Keys and literal values, one still being written.
    "<ctrl42>call:lookupCards{n:1,ok:true,x:null,y:-2.5e3}",
    "<ctrl42>call:lookupCards{n:1,ok:tr",
    "<ctrl42>call:lookupCards{names"
  ])
    assert.deepEqual(writtenCalls(text, [lookupCards]), [lookup], text)
  // The last block, after whole ones, in order.
  assert.deepEqual(writtenCalls(`${SEEN}\n${pixel}`, [...tools, lookupCards]), [
    removeAll,
    lookup
  ])
  for (const text of [
    // Its arguments close before text, by either way of ending a string: that text may be the reply's own.
    `${pixel}}\nThoughtseize makes each opponent discard.`,
    '<ctrl42>call:lookupCards{names:[<ctrl46>Thoughtseize"]}\nThoughtseize makes each opponent discard.',
    // Another call, opened with its mark or a quote, inside it.
    `<ctrl42>call:lookupCards{${SEEN}`,
    '<ctrl42>call:lookupCards{note:"call:lookupCards{',
    // Opened with a quote, or after text.
    '"call:lookupCards{names:[',
    `Looking it up.\n${pixel}`,
    // Before a whole block: it's no block of its own.
    `${pixel}\n${SEEN}`,
    // Text no arguments are: the reply's own, after a block it opened and never wrote.
    "<ctrl42>call:lookupCards{\nI won't clear your deck without confirmation.",
    "<ctrl42>call:lookupCards{names:[Thoughtseize Duress",
    "<ctrl42>call:lookupCards{names:[<ctrl46>Thoughtseize<ctrl46>] and more",
    "<ctrl42>call:lookupCards{n:1 2",
    "<ctrl42>call:lookupCards{n:yes,",
    `${SEEN}\n<ctrl42>call:lookupCards{\nI won't do that.`,
    // A string that may end at the other kind of mark, prose after it: either way round, in a list, after a call.
    "<ctrl42>call:lookupCards{board:<ctrl46>sideboard\"\nI won't clear your deck without confirmation.",
    "<ctrl42>call:lookupCards{board:\"sideboard<ctrl46>\nI won't clear your deck without confirmation.",
    "<ctrl42>call:lookupCards{names:[<ctrl46>Opt\" I won't do that.",
    `${SEEN}\n<ctrl42>call:lookupCards{board:<ctrl46>sideboard"\nI won't do that.`,
    // Short, or in a language without spaces between words: no arguments are written so either.
    "<ctrl42>call:lookupCards{\nNo.",
    '<ctrl42>call:lookupCards{board:<ctrl46>sideboard"\nCancelled.',
    '<ctrl42>call:lookupCards{board:<ctrl46>sideboard"\n確認なしには削除できません。',
    "<ctrl42>call:lookupCards{\n確認なしには削除できません。",
    "<ctrl42>call:lookupCards{n:1}.",
    // Read with a string ending at the other kind of mark, text outside it: it may be the reply's own.
    '<ctrl42>call:lookupCards{note:<ctrl46>Say "hi"<ctrl46>',
    // Brackets that don't match.
    '<ctrl42>call:lookupCards{x:[}"'
  ])
    assert.deepEqual(writtenCalls(text, [...tools, lookupCards]), [], text)
  // A tool that takes parameters: what it would run with is cut off.
  const withNames: Tool = {
    name: "lookupCards",
    description: "",
    inputSchema: {
      type: "object",
      properties: { names: { type: "array", items: { type: "string" } } }
    }
  }
  for (const text of [pixel, "<ctrl42>call:lookupCards{}"])
    assert.deepEqual(writtenCalls(text, [withNames]), [], text)
})

test("a reply that ends inside a call to a tool with no parameters shows none of it, streamed or not", () => {
  const lookupCards: Tool = { ...bare, name: "lookupCards" }
  const pixel =
    '<ctrl42>call:lookupCards{lookupCardsByName:{names:[<ctrl46>Thoughtseize<ctrl46>"]}'
  for (const size of [1, 7, pixel.length]) {
    const filter = callTextFilter({ holdLeadingSpace: true })
    let shown = ""
    for (let i = 0; i < pixel.length; i += size)
      shown += filter.push(pixel.slice(i, i + size))
    assert.equal(shown, "")
    assert.deepEqual(filter.readCalls([lookupCards]), [
      { name: "lookupCards", arguments: {} }
    ])
    assert.equal(filter.end(false), "")
  }
  // A tool that takes parameters: no call, and the reply is shown as written.
  const filter = callTextFilter({ holdLeadingSpace: true })
  assert.equal(filter.push(pixel), "")
  assert.deepEqual(
    filter.readCalls([
      {
        ...lookupCards,
        inputSchema: { type: "object", properties: { names: {} } }
      }
    ]),
    []
  )
  assert.equal(filter.end(false), pixel)
})

test("a tool that declares a parameter, even an optional one, isn't run by its name alone", () => {
  const optional: Tool = {
    name: "editCards",
    description: "",
    inputSchema: { type: "object", properties: { board: { type: "string" } } }
  }
  for (const text of [
    "<ctrl42>call:editCards{cards:[<ctrl43>",
    "<ctrl42>call:editCards{removeCardsByName:{cards:[{quantity:1,name:<ctrl46>Llanowar Elves<ctrl46>},board:<ctrl46>deck<ctrl46>]}}<ctrl43>"
  ])
    assert.deepEqual(writtenCalls(text, [optional]), [], text)
  assert.deepEqual(
    writtenCalls("<ctrl42>call:editCards{}<ctrl43>", [optional]),
    [editCall]
  )
})
