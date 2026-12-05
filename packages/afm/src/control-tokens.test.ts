import assert from "node:assert/strict"
import { test } from "node:test"

import {
  argumentsWithoutControlTokens,
  callsWithoutControlTokens,
  controlTokenFilter,
  withoutControlTokens
} from "./control-tokens.js"

test("control tokens come out of text, wherever they are", () => {
  assert.equal(
    withoutControlTokens(
      "add_to_cart{items:[{name:<ctrl46>apple<ctrl46>,quantity:2}]}"
    ),
    "add_to_cart{items:[{name:apple,quantity:2}]}"
  )
  assert.equal(withoutControlTokens("No tokens <here>."), "No tokens <here>.")
})

test("a stream's pieces lose their control tokens, a token split between pieces too", () => {
  const filter = controlTokenFilter()
  const pieces = ["name:<ct", "rl46>apple<", "ctrl46>, 2 <c", "at>"]
  const out =
    pieces.map((piece) => filter.push(piece)).join("") + filter.flush()
  assert.equal(out, "name:apple, 2 <cat>")
  const ending = controlTokenFilter()
  assert.equal(ending.push("less than <ctr"), "less than ")
  assert.equal(ending.flush(), "<ctr", "an unfinished start at the end is text")
})

test("a call's string values lose control tokens copied into them; other arguments stay as the model wrote them", () => {
  assert.equal(
    argumentsWithoutControlTokens(
      '{"items":[{"quantity":2,"name":"ctrl46applectrl46"},{"quantity":3,"name":"ctrl46bananactrl46"}]}'
    ),
    '{"items":[{"quantity":2,"name":"apple"},{"quantity":3,"name":"banana"}]}'
  )
  assert.equal(
    argumentsWithoutControlTokens('{"folder":"ctrl46notesctrl46"}'),
    '{"folder":"notes"}'
  )
  assert.equal(
    argumentsWithoutControlTokens(
      '{"changes":[{"card":{"name":"<ctrl46>Thoughtseize<ctrl46>"}}]}'
    ),
    '{"changes":[{"card":{"name":"Thoughtseize"}}]}'
  )
  const untouched = '{ "city": "Paris", "keys": "ctrl46 then ctrl47" }'
  assert.equal(
    argumentsWithoutControlTokens(untouched),
    untouched,
    "no token: as written, spaces and all"
  )
  assert.equal(
    argumentsWithoutControlTokens('{"key":"ctrl46"}'),
    '{"key":"ctrl46"}',
    "not wrapped: a value of its own"
  )
  assert.equal(
    argumentsWithoutControlTokens("{not json ctrl46"),
    "{not json ctrl46"
  )
})

test("values `kept` keeps stay as written; the others lose their tokens", () => {
  const json =
    '{"a":"<ctrl46>","b":"ctrl46reportctrl46","c":"ctrl46applectrl46"}'
  const said = "Copy <ctrl46>, save as ctrl46reportctrl46"
  assert.equal(
    argumentsWithoutControlTokens(json, (value) => said.includes(value)),
    '{"a":"<ctrl46>","b":"ctrl46reportctrl46","c":"apple"}'
  )
})

test("tokens in `kept` stay in text and in a stream; the others come out", () => {
  const kept = new Set(["<ctrl17>"])
  assert.equal(
    withoutControlTokens("a <ctrl17> b <ctrl46>c<ctrl46>", kept),
    "a <ctrl17> b c"
  )
  const filter = controlTokenFilter(kept)
  assert.equal(
    filter.push("x <ctrl1") +
      filter.push("7> <ctr") +
      filter.push("l46>y") +
      filter.flush(),
    "x <ctrl17> y"
  )
})

test("arguments nested deeper than the call stack come through as written", () => {
  const deep =
    '{"a":' + "[".repeat(20000) + '"ctrl46xctrl46"' + "]".repeat(20000) + "}"
  assert.equal(argumentsWithoutControlTokens(deep), deep)
})

test("with notes, a wrapper comes off only where they draft it as a call's delimiters: on one side or both, as the iPhone copied it", () => {
  const notes =
    "send_email{to:<ctrl46>alice@example.com<ctrl46>,subject:<ctrl46>Meeting moved<ctrl46>}"
  assert.equal(
    argumentsWithoutControlTokens(
      '{"to":"ctrl46alice@example.com","subject":"ctrl46Meeting moved ctrl46"}',
      () => false,
      { notes }
    ),
    '{"to":"alice@example.com","subject":"Meeting moved"}'
  )
  // The same value, not drafted as a delimited string: as written.
  assert.equal(
    argumentsWithoutControlTokens(
      '{"to":"ctrl46alice@example.com"}',
      () => false,
      {
        notes: "Email <ctrl46>alice@example.com<ctrl46>."
      }
    ),
    '{"to":"ctrl46alice@example.com"}'
  )
  // A token the conversation supplied isn't a leak: a wrapper of it comes off only around a value kept.
  assert.equal(
    argumentsWithoutControlTokens(
      '{"to":"ctrl46alice@example.com"}',
      () => false,
      {
        notes,
        tokens: new Set(["<ctrl46>"])
      }
    ),
    '{"to":"ctrl46alice@example.com"}'
  )
})

test("drafted arrays match by position", () => {
  assert.equal(
    argumentsWithoutControlTokens(
      '{"items":["ctrl46actrl46","ctrl46bctrl46"]}',
      () => false,
      {
        notes: "add{items:[<ctrl46>a<ctrl46>, <ctrl46>b<ctrl46>]}",
        tool: "add"
      }
    ),
    '{"items":["a","b"]}'
  )
  assert.equal(
    argumentsWithoutControlTokens(
      '{"items":["x","ctrl46actrl46"]}',
      () => false,
      {
        notes: "add{items:[<ctrl46>a<ctrl46>]}",
        tool: "add"
      }
    ),
    '{"items":["x","ctrl46actrl46"]}',
    "drafted first, written second: not the same place"
  )
})

test("each drafted call repairs at most one call of a batch", () => {
  const save = (name: string) => ({
    name: "save",
    arguments: JSON.stringify({ name })
  })
  const once = ["save{name:<ctrl46>report<ctrl46>}"]
  const twice = [
    "save{name:<ctrl46>report<ctrl46>} save{name:<ctrl46>report<ctrl46>}"
  ]
  const none = () => false
  assert.deepEqual(
    callsWithoutControlTokens([save("ctrl46reportctrl46")], none, {
      notes: once
    }),
    ['{"name":"report"}'],
    "one draft, one call: repaired"
  )
  assert.deepEqual(
    callsWithoutControlTokens(
      [save("report"), save("ctrl46reportctrl46")],
      none,
      { notes: once }
    ),
    ['{"name":"report"}', '{"name":"ctrl46reportctrl46"}'],
    "the call written as drafted takes the draft"
  )
  assert.deepEqual(
    callsWithoutControlTokens(
      [save("ctrl46reportctrl46"), save("ctrl46report")],
      none,
      { notes: once }
    ),
    ['{"name":"ctrl46reportctrl46"}', '{"name":"ctrl46report"}'],
    "one draft, two calls it could repair: ambiguous, both as written"
  )
  assert.deepEqual(
    callsWithoutControlTokens(
      [save("ctrl46reportctrl46"), save("ctrl46reportctrl46")],
      none,
      { notes: twice }
    ),
    ['{"name":"report"}', '{"name":"report"}'],
    "drafted twice, two calls: both repaired"
  )
  assert.deepEqual(
    callsWithoutControlTokens(
      [save("ctrl46reportctrl46"), save("ctrl46reportctrl46")],
      none,
      {
        notes: [
          "save{name:<ctrl46>report<ctrl46>} save{name:<ctrl46>reportctrl46<ctrl46>}"
        ]
      }
    ),
    ['{"name":"ctrl46reportctrl46"}', '{"name":"ctrl46reportctrl46"}'],
    "two different drafts each call could follow: as written"
  )
})

test("a draft repairs a call of a batch only where its other strings agree, and drafts are the same in any key order", () => {
  const email = (to: string, subject: string) => ({
    name: "send_email",
    arguments: JSON.stringify({ to, subject })
  })
  const none = () => false
  const wrapped = "ctrl46alice@example.comctrl46"
  assert.deepEqual(
    callsWithoutControlTokens(
      [email(wrapped, "Monday"), email(wrapped, "Tuesday")],
      none,
      {
        notes: [
          "send_email{to:<ctrl46>alice@example.com<ctrl46>,subject:<ctrl46>Monday<ctrl46>}",
          "send_email{to:<ctrl46>alice@example.com<ctrl46>,subject:<ctrl46>Tuesday<ctrl46>}"
        ]
      }
    ),
    [
      '{"to":"alice@example.com","subject":"Monday"}',
      '{"to":"alice@example.com","subject":"Tuesday"}'
    ],
    "each subject picks its draft"
  )
  assert.deepEqual(
    callsWithoutControlTokens([email(wrapped, "Friday")], none, {
      notes: [
        "send_email{to:<ctrl46>alice@example.com<ctrl46>,subject:<ctrl46>Monday<ctrl46>}"
      ]
    }),
    [JSON.stringify({ to: wrapped, subject: "Friday" })],
    "a draft whose subject is another isn't this call's"
  )
  assert.deepEqual(
    callsWithoutControlTokens(
      [email(wrapped, "Monday"), email(wrapped, "Monday")],
      none,
      {
        notes: [
          "send_email{to:<ctrl46>alice@example.com<ctrl46>,subject:<ctrl46>Monday<ctrl46>}",
          "send_email{subject:<ctrl46>Monday<ctrl46>,to:<ctrl46>alice@example.com<ctrl46>}"
        ]
      }
    ),
    [
      '{"to":"alice@example.com","subject":"Monday"}',
      '{"to":"alice@example.com","subject":"Monday"}'
    ],
    "the same draft with its keys in another order: drafted twice"
  )
})

test("a draft's other values must hold too, and a clean call takes only the draft that writes the most of it", () => {
  const none = () => false
  const update = (id: number, title: string) => ({
    name: "update",
    arguments: JSON.stringify({ id, title })
  })
  const notes = ["update{id:1,title:<ctrl46>report<ctrl46>}"]
  assert.deepEqual(
    callsWithoutControlTokens([update(2, "ctrl46reportctrl46")], none, {
      notes
    }),
    ['{"id":2,"title":"ctrl46reportctrl46"}'],
    "another record's draft"
  )
  assert.deepEqual(
    callsWithoutControlTokens([update(1, "ctrl46reportctrl46")], none, {
      notes
    }),
    ['{"id":1,"title":"report"}'],
    "the same record's"
  )
  assert.deepEqual(
    callsWithoutControlTokens(
      [
        {
          name: "add",
          arguments: '{"who":"Smith, Alice","done":true,"tag":"ctrl46xctrl46"}'
        }
      ],
      none,
      { notes: ['add{who:"Smith, Alice",done:true,tag:<ctrl46>x<ctrl46>}'] }
    ),
    ['{"who":"Smith, Alice","done":true,"tag":"x"}'],
    "quoted values and booleans that hold"
  )
  const email = (to: string, subject: string) => ({
    name: "send_email",
    arguments: JSON.stringify({ to, subject })
  })
  assert.deepEqual(
    callsWithoutControlTokens(
      [
        email("alice@example.com", "Monday"),
        email("ctrl46alice@example.comctrl46", "Tuesday")
      ],
      none,
      {
        notes: [
          "send_email{to:<ctrl46>alice@example.com<ctrl46>} send_email{to:<ctrl46>alice@example.com<ctrl46>,subject:<ctrl46>Monday<ctrl46>}"
        ]
      }
    ),
    [
      '{"to":"alice@example.com","subject":"Monday"}',
      '{"to":"alice@example.com","subject":"Tuesday"}'
    ],
    "Monday takes its own draft, leaving the recipient-only one for Tuesday"
  )
})

test("drafted values keep their types, and drafts are given out across the whole batch", () => {
  const none = () => false
  assert.deepEqual(
    callsWithoutControlTokens(
      [{ name: "update", arguments: '{"id":1,"title":"ctrl46reportctrl46"}' }],
      none,
      { notes: ['update{id:"001",title:<ctrl46>report<ctrl46>}'] }
    ),
    ['{"id":1,"title":"ctrl46reportctrl46"}'],
    'record "001" isn\'t record 1'
  )
  assert.deepEqual(
    callsWithoutControlTokens(
      [
        {
          name: "update",
          arguments: '{"id":"001","title":"ctrl46reportctrl46"}'
        }
      ],
      none,
      { notes: ['update{id:"001",title:<ctrl46>report<ctrl46>}'] }
    ),
    ['{"id":"001","title":"report"}'],
    'record "001" is'
  )
  const email = (to: string, subject: string) => ({
    name: "send_email",
    arguments: JSON.stringify({ to, subject, priority: "normal" })
  })
  const notes = [
    "send_email{to:<ctrl46>alice@example.com<ctrl46>,subject:<ctrl46>Monday<ctrl46>} send_email{to:<ctrl46>alice@example.com<ctrl46>,priority:normal}"
  ]
  const monday = email("alice@example.com", "Monday")
  const tuesday = email("ctrl46alice@example.comctrl46", "Tuesday")
  const fixed = email("alice@example.com", "Tuesday").arguments
  assert.deepEqual(
    callsWithoutControlTokens([monday, tuesday], none, { notes }),
    [monday.arguments, fixed],
    "Monday could take either draft; Tuesday only the priority one"
  )
  assert.deepEqual(
    callsWithoutControlTokens([tuesday, monday], none, { notes }),
    [fixed, monday.arguments],
    "in either order"
  )
})

test("with notes, a call no draft supports stays as written, and a large group of other calls doesn't stop a repair", () => {
  const none = () => false
  assert.deepEqual(
    callsWithoutControlTokens(
      [{ name: "save", arguments: '{"name":"<ctrl46>report<ctrl46>"}' }],
      none,
      { notes: ["lookup{name:<ctrl46>status<ctrl46>}"] }
    ),
    ['{"name":"<ctrl46>report<ctrl46>"}'],
    "another tool's draft"
  )
  const fields = Array.from({ length: 8 }, (_, i) => `f${i}`)
  const email = {
    name: "send_email",
    arguments: JSON.stringify(
      Object.fromEntries(fields.map((field) => [field, "x"]))
    )
  }
  const notes = [
    "save{name:<ctrl46>report<ctrl46>} " +
      fields.map((field) => `send_email{${field}:<ctrl46>x<ctrl46>}`).join(" ")
  ]
  assert.deepEqual(
    callsWithoutControlTokens(
      [
        ...fields.map(() => email),
        { name: "save", arguments: '{"name":"ctrl46reportctrl46"}' }
      ],
      none,
      { notes }
    ),
    [...fields.map(() => email.arguments), '{"name":"report"}']
  )
})
