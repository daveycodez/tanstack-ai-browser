import assert from "node:assert/strict"
import { test } from "node:test"

import { calculate, calculatorTool } from "./calculator-server.ts"

test("calculate: arithmetic as Python writes it, the value as text", () => {
  assert.equal(calculate("17 * 23"), "391")
  assert.equal(calculate("2 + 3 * 4"), "14")
  assert.equal(calculate("(2 + 3) * 4"), "20")
  assert.equal(calculate("10 / 4"), "2.5")
  assert.equal(calculate("10 / 2"), "5")
  assert.equal(calculate("7 // 2"), "3")
  assert.equal(calculate("-7 // 2"), "-4", "floored, as Python's")
  assert.equal(calculate("-7 % 3"), "2", "the divisor's sign, as Python's")
  assert.equal(calculate("2 ** 10"), "1024")
  assert.equal(calculate("2 ** 3 ** 2"), "512", "right to left")
  assert.equal(calculate("-2 ** 2"), "-4", "the power before the sign")
  assert.equal(calculate("2 ** -1"), "0.5")
  assert.equal(calculate("0.1 + 0.2"), "0.30000000000000004")
  assert.equal(calculate("1.5e3 + .5"), "1500.5")
})

test("calculate: whole numbers stay exact past what a double holds", () => {
  assert.equal(calculate("123456789 * 987654321"), "121932631112635269")
  assert.equal(calculate("2 ** 100"), "1267650600228229401496703205376")
  assert.equal(calculate("factorial(25)"), "15511210043330985984000000")
  assert.equal(calculate("10 ** 30 / 10 ** 10"), "100000000000000000000")
})

test("calculate: the math module's functions and constants, and the builtins a sum uses", () => {
  assert.equal(calculate("sqrt(144)"), "12")
  assert.equal(calculate("round(pi, 2)"), "3.14")
  assert.equal(calculate("log(8, 2)"), "3")
  assert.equal(calculate("log10(1000)"), "3")
  assert.equal(calculate("gcd(12, 18)"), "6")
  assert.equal(calculate("max(3, 7.5, 2)"), "7.5")
  assert.equal(calculate("abs(-4) + floor(2.7) + ceil(2.1)"), "9")
  assert.equal(calculate("hypot(3, 4)"), "5")
})

test("calculate: a sum as people write one", () => {
  assert.equal(calculate("17 × 23"), "391")
  assert.equal(calculate("17 x 23"), "391")
  assert.equal(calculate("17·23"), "391")
  assert.equal(calculate("84 ÷ 4"), "21")
  assert.equal(calculate("10 − 3"), "7")
  assert.equal(calculate("2^10"), "1024")
})

test("calculate: what's wrong with an expression is an error the model reads, and nothing runs as code", () => {
  assert.throws(() => calculate("1 / 0"), { message: "division by zero" })
  assert.throws(() => calculate("5 % 0"), { message: "division by zero" })
  assert.throws(() => calculate(""), {
    message: "Invalid expression: it is empty"
  })
  assert.throws(() => calculate("2 +"), {
    message: "Invalid expression: it ends too soon"
  })
  assert.throws(() => calculate("(2 + 3"), {
    message: 'Invalid expression: a ")" is missing'
  })
  assert.throws(() => calculate("2 3"), {
    message: 'Invalid expression: unexpected "3"'
  })
  assert.throws(() => calculate("17 times 23"), {
    message: 'Invalid expression: unexpected "times"'
  })
  assert.throws(() => calculate("seventeen * 23"), {
    message: "Unknown name: seventeen"
  })
  assert.throws(() => calculate("constructor(1)"), {
    message: "Unknown function: constructor"
  })
  assert.throws(() => calculate("toString"), {
    message: "Unknown name: toString"
  })
  assert.throws(() => calculate("alert(1)"), {
    message: "Unknown function: alert"
  })
  assert.throws(() => calculate("alert(1); 2"), {
    message: 'Invalid expression: unexpected ";"'
  })
  assert.throws(() => calculate("[1, 2]"), {
    message: 'Invalid expression: unexpected "["'
  })
  assert.throws(() => calculate("9 ** 99999"), {
    message: "The result is too large"
  })
  assert.throws(() => calculate("sqrt(-1)"), {
    message: "The result is not a number"
  })
  assert.throws(() => calculate("factorial(2.5)"), {
    message: "factorial needs whole numbers"
  })
})

test("the calculator is mcp-server-calculator's calculate as that server publishes it", async () => {
  assert.equal(calculatorTool.name, "calculate")
  assert.equal(
    calculatorTool.description,
    "Calculates/evaluates the given expression."
  )
  assert.deepEqual(calculatorTool.inputSchema, {
    properties: { expression: { title: "Expression", type: "string" } },
    required: ["expression"],
    title: "calculateArguments",
    type: "object"
  })
  const run = calculatorTool.execute as (args: unknown) => unknown
  assert.equal(await run({ expression: "17 * 23" }), "391")
  await assert.rejects(async () => run({}), {
    message: "Missing required argument: expression"
  })
})
