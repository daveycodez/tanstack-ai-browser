import assert from "node:assert/strict"
import { test } from "node:test"

import { readCall, streamedCall } from "./streamed-call.js"

const names = new Set(["smallTalk", "lookup"])

/** Everything `streamedCall` gives for `json` fed `size` characters at a time. */
function fed(json: string, size: number) {
  const call = streamedCall(names)
  const starts: Array<string> = []
  let args = ""
  for (let to = size; to < json.length + size; to += size) {
    const { start, delta } = call.push(json.slice(0, to))
    if (start !== undefined) starts.push(start)
    args += delta
  }
  return { starts, args }
}

test("a call's arguments stream as written, from the opening brace to the closing one, however the call arrives", () => {
  const json =
    '{"name": "smallTalk", "arguments": {"reply": "Hi! A \\"quoted\\" {brace} and \\\\ slash", "mood": [1, {"x": true}]}}'
  for (const size of [1, 2, 3, 7, 1000]) {
    const { starts, args } = fed(json, size)
    assert.deepEqual(starts, ["smallTalk"], `${size}`)
    assert.equal(
      args,
      '{"reply": "Hi! A \\"quoted\\" {brace} and \\\\ slash", "mood": [1, {"x": true}]}',
      `${size}`
    )
  }
})

test("nothing streams for a tool that isn't offered, arguments before the name, or arguments written as a string", () => {
  for (const json of [
    '{"name": "other", "arguments": {"a": 1}}',
    '{"arguments": {"reply": "Hi"}, "name": "smallTalk"}',
    '{"name": "smallTalk", "arguments": "{\\"reply\\": \\"Hi\\"}"}'
  ])
    for (const size of [1, 1000])
      assert.deepEqual(fed(json, size), { starts: [], args: "" }, json)
})

test("the name counts only once its string is whole", () => {
  const call = streamedCall(names)
  assert.deepEqual(call.push('{"name": "small'), { delta: "" })
  assert.deepEqual(call.push('{"name": "smallTalk", "arguments": '), {
    delta: ""
  })
  assert.deepEqual(call.push('{"name": "smallTalk", "arguments": {"re'), {
    start: "smallTalk",
    delta: '{"re'
  })
  assert.deepEqual(readCall('{"name": "smallTa').name, undefined)
})
