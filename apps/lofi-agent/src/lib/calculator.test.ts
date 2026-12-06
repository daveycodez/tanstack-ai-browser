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

test("calculate: a result too large to work out quickly is refused before it's computed", () => {
  const tooLarge = { message: "The result is too large" }
  assert.throws(() => calculate("99999 ** 9999"), tooLarge)
  assert.throws(() => calculate("(2 ** 9000) * (2 ** 9000)"), tooLarge)
  assert.throws(() => calculate("2 ** 2 ** 2 ** 2 ** 2"), tooLarge)
  assert.throws(() => calculate("((7 ** 3000) ** 3) ** 3"), tooLarge)
  assert.throws(() => calculate("factorial(5000)"), tooLarge)
  assert.throws(() => calculate("1e308 * 10"), tooLarge)
  assert.throws(() => calculate("15 ** 4200"), tooLarge)
  assert.throws(() => calculate("max(sqrt(-1), 1)"), {
    message: "The result is not a number"
  })
  assert.throws(() => calculate("9".repeat(1001)), {
    message: "The expression is too long"
  })
  // Large, and still quick.
  assert.equal(calculate("2 ** 9000 * 2").length, 2710)
  assert.equal(calculate("factorial(100)").length, 158)
})

test("calculate: a times sign written against its numbers, and Python's other bases", () => {
  assert.equal(calculate("17x23"), "391")
  assert.equal(calculate("17X23"), "391")
  assert.equal(calculate("2x(3 + 4)"), "14")
  assert.equal(calculate("(2 + 3)x4"), "20")
  assert.equal(calculate("0x10"), "16")
  assert.equal(calculate("0b101 + 0o17"), "20")
  assert.throws(() => calculate("x * 2"), { message: "Unknown name: x" })
})

test("calculate: whole numbers past a decimal's range still divide", () => {
  assert.equal(calculate("(10 ** 400 + 1) / 10 ** 399"), "10")
  assert.equal(calculate("7 ** 500 / 3 ** 900"), "1.380037092341533e-7")
  assert.equal(calculate("-1 / 3"), "-0.3333333333333333")
  assert.equal(calculate("2 / 3"), "0.6666666666666666")
  assert.equal(calculate("1 / 3 ** 700"), "0")
  assert.throws(() => calculate("(10 ** 400 + 1) / 3"), {
    message: "The result is too large"
  })
})

test("calculate: round as Python rounds, halves to the even neighbour", () => {
  assert.equal(calculate("round(2.5)"), "2")
  assert.equal(calculate("round(3.5)"), "4")
  assert.equal(calculate("round(-2.5)"), "-2")
  assert.equal(calculate("round(0.5) + round(1.5)"), "2")
  assert.equal(calculate("round(125, -1)"), "120")
  assert.equal(calculate("round(135, -1)"), "140")
  assert.equal(calculate("round(7, 2)"), "7")
  assert.equal(calculate("round(1234.5678, -2)"), "1200")
  assert.equal(calculate("round(2.675, 2)"), "2.67", "2.675 is a little under")
  assert.equal(calculate("round(2.5, 0)"), "2")
  assert.equal(calculate("round(1 / 3, 4)"), "0.3333")
  assert.throws(() => calculate("round(2.4, 1.5)"), {
    message: "round needs a whole number of digits"
  })
})

test("calculate: min and max compare the numbers as given", () => {
  assert.equal(
    calculate("min(9007199254740993, 9007199254740992)"),
    "9007199254740992"
  )
  assert.equal(
    calculate("max(9007199254740992, 9007199254740993)"),
    "9007199254740993"
  )
  assert.equal(calculate("max(2, 2.5) + min(2, 2.5)"), "4.5")
})

test("calculate: a function takes the arguments it has, all of them", () => {
  assert.equal(calculate("gcd(18, 12, 5)"), "1")
  assert.equal(calculate("gcd(12)"), "12")
  assert.equal(calculate("hypot(1, 2, 2)"), "3")
  assert.throws(() => calculate("sqrt(9, 16)"), {
    message: "sqrt takes 1 argument"
  })
  assert.throws(() => calculate("atan2(1)"), {
    message: "atan2 takes 2 arguments"
  })
  assert.throws(() => calculate("log(8, 2, 3)"), {
    message: "log takes 1 or 2 arguments"
  })
  assert.throws(() => calculate("min(3)"), {
    message: "min takes 2 or more arguments"
  })
  assert.throws(() => calculate("sqrt()"), { message: "sqrt takes 1 argument" })
})

test("calculate: floor division and the remainder of decimals, as Python works them out", () => {
  assert.equal(calculate("1.0 // 0.1"), "9")
  assert.equal(calculate("1.0 % 0.1"), "0.09999999999999995")
  assert.equal(calculate("-7.5 // 2"), "-4")
  assert.equal(calculate("-7.5 % 2"), "0.5")
  assert.equal(calculate("7.5 % -2"), "-0.5")
  assert.equal(calculate("7 // 2.0"), "3")
})

test("calculate: a step with no finite answer fails there, not in what's built on it", () => {
  const tooLarge = { message: "The result is too large" }
  assert.throws(() => calculate("1 / log(0)"), {
    message: "log needs a number above 0"
  })
  assert.throws(() => calculate("log10(-5) * 0"), {
    message: "log10 needs a number above 0"
  })
  assert.throws(() => calculate("min(5, exp(1000))"), tooLarge)
  assert.throws(() => calculate("1 / (1e308 * 10)"), tooLarge)
  assert.throws(() => calculate("1 / 1e999"), tooLarge)
  assert.throws(() => calculate("min(1, round(1.7e308, -308))"), tooLarge)
  // A whole number past a decimal's range has no decimal to work with, as in Python.
  assert.throws(() => calculate("atan(10 ** 400)"), tooLarge)
  assert.throws(() => calculate("1.5 / 10 ** 400"), tooLarge)
  assert.throws(() => calculate("2 ** -(10 ** 400)"), tooLarge)
  assert.throws(() => calculate("1 + 0 ** -1"), { message: "division by zero" })
  assert.throws(() => calculate("min(1, 0.0 ** -2)"), {
    message: "division by zero"
  })
  assert.throws(() => calculate("log(8, 1)"), { message: "division by zero" })
  assert.throws(() => calculate("max(1, (-8) ** 0.5)"), {
    message: "The result is not a number"
  })
})

test("calculate: floor, ceil and trunc give whole numbers, exact in what follows", () => {
  assert.equal(calculate("floor(1e16) + 1 - floor(1e16)"), "1")
  assert.equal(calculate("ceil(1e16) + 1 - ceil(1e16)"), "1")
  assert.equal(calculate("trunc(1e16) + 1 - trunc(1e16)"), "1")
  assert.equal(calculate("floor(-2.5)"), "-3")
  assert.equal(calculate("ceil(-2.5)"), "-2")
  assert.equal(calculate("trunc(-2.5)"), "-2")
  assert.equal(calculate("floor(1e22) % 7"), "4")
  assert.equal(calculate("floor(7)"), "7")
})

test("calculate: logarithms of whole numbers past a decimal's range, as Python works them out", () => {
  assert.equal(calculate("log2(2 ** 1024)"), "1024")
  assert.equal(calculate("log10(10 ** 400)"), "400")
  assert.equal(calculate("log(10 ** 400)"), "921.0340371976182")
  assert.equal(calculate("log10(7 ** 900)"), "760.5882360128312")
  assert.equal(calculate("log2(3 ** 5000)"), "7924.812503605781")
  assert.equal(calculate("log(3 ** 5000)"), "5493.061443340548")
  assert.equal(calculate("log(2 ** 2000, 2)"), "1999.9999999999998")
  assert.equal(calculate("log(2 ** 1023 * 3)"), "710.1881780014921")
  assert.equal(calculate("log(8, 2)"), "3")
  assert.equal(calculate("log(100, 10)"), "2")
  assert.equal(calculate("log2(8)"), "3")
  assert.equal(calculate("log(e)"), "1")
})

test("calculate: hypot and gcd of nothing are 0, as Python's are", () => {
  assert.equal(calculate("hypot()"), "0")
  assert.equal(calculate("gcd()"), "0")
  assert.equal(calculate("hypot(3, 4)"), "5")
  assert.equal(calculate("gcd(12)"), "12")
})

test("calculate: degrees and radians of a large angle are finite, as Python's are", () => {
  assert.equal(calculate("radians(1e308)"), "1.7453292519943295e+306")
  assert.equal(calculate("degrees(1e306)"), "5.729577951308232e+307")
  assert.equal(calculate("degrees(pi)"), "180")
  assert.equal(calculate("radians(180)"), "3.141592653589793")
  assert.equal(calculate("degrees(0.1)"), "5.729577951308233")
  assert.equal(calculate("radians(57.3)"), "1.0000736613927508")
  assert.equal(calculate("radians(90)"), "1.5707963267948966")
  assert.equal(calculate("degrees(2)"), "114.59155902616465")
})
