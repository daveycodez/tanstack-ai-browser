import assert from "node:assert/strict"
import { test } from "node:test"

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

const tools = new Set(["removeCardsByDescription", "addCards", "get_weather"])
const SEEN =
  '<ctrl42>call:removeCardsByDescription{description: "*",board:<ctrl46>deck<ctrl46>}<ctrl43>'

test("a call written as text, its strings quoted or between tokens, is read as the call", () => {
  assert.deepEqual(writtenCalls(SEEN, tools), {
    text: "",
    calls: [
      {
        name: "removeCardsByDescription",
        arguments: { description: "*", board: "deck" }
      }
    ]
  })
})

test("nested objects and arrays, numbers, booleans and null are read", () => {
  const text =
    '<ctrl42>call:addCards{cards:[{name:<ctrl46>Force of Will<ctrl46>,quantity:1},{"name":"Brainstorm","quantity":-2.5e1}],sideboard:false,note:null,tags:[]}<ctrl43>'
  assert.deepEqual(writtenCalls(text, tools).calls, [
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

test("calls in a row are read in the order written, and the text around them stays", () => {
  const text = `${SEEN}\n<ctrl42>call:get_weather{city:<ctrl46>Paris<ctrl46>}<ctrl43>\nDone.`
  assert.deepEqual(writtenCalls(text, tools), {
    text: "Done.",
    calls: [
      {
        name: "removeCardsByDescription",
        arguments: { description: "*", board: "deck" }
      },
      { name: "get_weather", arguments: { city: "Paris" } }
    ]
  })
})

test("a block naming a tool not passed, or one that doesn't read whole, stays as it was", () => {
  for (const text of [
    "<ctrl42>call:deleteDeck{id:<ctrl46>1<ctrl46>}<ctrl43>",
    "<ctrl42>call:get_weather{city:Paris}<ctrl43>",
    "<ctrl42>call:get_weather{city:<ctrl46>Paris<ctrl46>}",
    "<ctrl42>call:get_weather{city:<ctrl46>Paris<ctrl46>} and more<ctrl43>",
    "<ctrl42>call:get_weather[<ctrl46>Paris<ctrl46>]<ctrl43>",
    "The token <ctrl42>, as text"
  ])
    assert.deepEqual(writtenCalls(text, tools), { text, calls: [] })
  // On a line before a call that is read, it stays in the text.
  const unknown = "<ctrl42>call:deleteDeck{}<ctrl43>"
  assert.deepEqual(writtenCalls(`${unknown}\n${SEEN}`, tools), {
    text: unknown,
    calls: [
      {
        name: "removeCardsByDescription",
        arguments: { description: "*", board: "deck" }
      }
    ]
  })
})

test("a key named __proto__ is the call's own key", () => {
  const [call] = writtenCalls(
    "<ctrl42>call:get_weather{__proto__:<ctrl46>x<ctrl46>}<ctrl43>",
    tools
  ).calls
  assert.deepEqual(Object.keys(call?.arguments ?? {}), ["__proto__"])
  assert.equal(Object.getPrototypeOf(call?.arguments), Object.prototype)
})

test("the filter's held text gives its calls, and what's left of it is the reply's", () => {
  const filter = callTextFilter()
  assert.equal(filter.push("On it.\n<ctr"), "On it.\n")
  assert.equal(filter.push("l42>call:removeCardsBy"), "")
  assert.equal(filter.push(SEEN.slice(26)), "")
  assert.equal(filter.push("\nDone."), "")
  assert.equal(filter.readCalls(tools).length, 1)
  assert.equal(filter.end(false), "Done.")
})

test("held text with no call it can read is given back whole", () => {
  const filter = callTextFilter()
  filter.push("<ctrl42>call:deleteDeck{}<ctrl43>")
  assert.deepEqual(filter.readCalls(tools), [])
  assert.equal(filter.end(false), "<ctrl42>call:deleteDeck{}<ctrl43>")
})
