/**
 * The built-in calculator: mcp-server-calculator's `calculate`
 * (https://pypi.org/project/mcp-server-calculator/), run in the page, so it
 * works offline. Its name, description, argument and result (the value as
 * text) are that server's. Read-only, so it never asks first.
 *
 * Small models reach for a tool on a sum. Gemini Nano (Chrome 158), asked
 * "What's 17 times 23?" with the app's other tools and no calculator, called
 * the time tool or the web search (26 times of 26), and the few answers it
 * gave itself were often wrong (701, 721, 771). With this tool in the list
 * it calls it.
 *
 * An expression is arithmetic as Python writes it, which the server
 * evaluates: numbers, `+ - * / // % **`, parentheses, and the `math`
 * module's functions and constants (`sqrt(2)`, `pi`). Whole numbers stay
 * exact at any size, as Python's do. The app's own: `×`, `·` and a lone `x`
 * multiply, `÷` divides, `−` subtracts and `^` is a power (Python's `^` is
 * bitwise, which nobody asking for 2^10 means), since models write sums the
 * way people do; `abs`, `round`, `min` and `max`, Python builtins the server
 * leaves out; and a whole result of a division is written `5`, not `5.0`.
 * Nothing is run as code: the expression is parsed here.
 */
import { toolDefinition } from "@tanstack/ai"

type Value = bigint | number

/** A failure the model reads. */
class CalculatorError extends Error {}

const fail = (message: string): never => {
  throw new CalculatorError(message)
}

type Token =
  | { kind: "number"; value: Value }
  | { kind: "name"; name: string }
  | { kind: "op"; op: string }

const SYMBOLS: Record<string, string> = {
  "×": "*",
  "·": "*",
  "÷": "/",
  "−": "-",
  "^": "**"
}

function tokens(expression: string): Array<Token> {
  const out: Array<Token> = []
  const pattern =
    /\s+|(\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)|([A-Za-z_][A-Za-z_0-9]*)|(\*\*|\/\/|[-+*/%(),×·÷−^])/gy
  let at = 0
  while (at < expression.length) {
    pattern.lastIndex = at
    const match = pattern.exec(expression)
    if (!match) fail(`Invalid expression: unexpected "${expression[at]}"`)
    const [, number, name, op] = match as RegExpExecArray
    if (number !== undefined)
      out.push({
        kind: "number",
        value: /^\d+$/.test(number) ? BigInt(number) : Number(number)
      })
    // A lone x between two values is a times sign, as people write one.
    else if (name !== undefined)
      out.push(
        /^[xX]$/.test(name) ? { kind: "op", op: "*" } : { kind: "name", name }
      )
    else if (op !== undefined) out.push({ kind: "op", op: SYMBOLS[op] ?? op })
    at = pattern.lastIndex
  }
  return out
}

const num = (value: Value) =>
  typeof value === "bigint" ? Number(value) : value
const whole = (value: Value, what: string): bigint =>
  typeof value === "bigint"
    ? value
    : Number.isInteger(value)
      ? BigInt(value)
      : fail(`${what} needs whole numbers`)

/** Python's floor division and modulo for whole numbers: the remainder takes the divisor's sign. */
function floorDivide(a: bigint, b: bigint) {
  const quotient = a / b
  return a % b !== 0n && a < 0n !== b < 0n ? quotient - 1n : quotient
}

function binary(op: string, a: Value, b: Value): Value {
  const exact = typeof a === "bigint" && typeof b === "bigint"
  if ((op === "/" || op === "//" || op === "%") && num(b) === 0)
    fail("division by zero")
  switch (op) {
    case "+":
      return exact ? a + b : num(a) + num(b)
    case "-":
      return exact ? a - b : num(a) - num(b)
    case "*":
      return exact ? a * b : num(a) * num(b)
    case "/": {
      // Exact where it divides evenly, so 10 ** 30 / 10 ** 10 isn't rounded.
      if (exact && a % b === 0n) return a / b
      return num(a) / num(b)
    }
    case "//":
      return exact ? floorDivide(a, b) : Math.floor(num(a) / num(b))
    case "%":
      return exact
        ? a - b * floorDivide(a, b)
        : num(a) - num(b) * Math.floor(num(a) / num(b))
    default: {
      // "**": exact for a whole base and a whole power that isn't negative, within reason.
      if (exact && b >= 0n) {
        if (b > 10_000n) fail("The result is too large")
        return a ** b
      }
      return num(a) ** num(b)
    }
  }
}

function factorial(value: Value) {
  const n = whole(value, "factorial")
  if (n < 0n) fail("factorial needs a number that isn't negative")
  if (n > 2_000n) fail("The result is too large")
  let product = 1n
  for (let i = 2n; i <= n; i++) product *= i
  return product
}

function gcd(a: Value, b: Value) {
  let [x, y] = [whole(a, "gcd"), whole(b, "gcd")]
  while (y !== 0n) [x, y] = [y, x % y]
  return x < 0n ? -x : x
}

const over =
  (fn: (...values: Array<number>) => number) =>
  (...values: Array<Value>) =>
    fn(...values.map(num))

/** Python's `math` functions, and the builtins a sum uses. */
const FUNCTIONS: Record<string, (...values: Array<Value>) => Value> = {
  sqrt: over(Math.sqrt),
  cbrt: over(Math.cbrt),
  exp: over(Math.exp),
  log: over((x, base) =>
    base === undefined ? Math.log(x) : Math.log(x) / Math.log(base)
  ),
  log2: over(Math.log2),
  log10: over(Math.log10),
  pow: over(Math.pow),
  sin: over(Math.sin),
  cos: over(Math.cos),
  tan: over(Math.tan),
  asin: over(Math.asin),
  acos: over(Math.acos),
  atan: over(Math.atan),
  atan2: over(Math.atan2),
  sinh: over(Math.sinh),
  cosh: over(Math.cosh),
  tanh: over(Math.tanh),
  hypot: over(Math.hypot),
  degrees: over((x) => (x * 180) / Math.PI),
  radians: over((x) => (x * Math.PI) / 180),
  fabs: over(Math.abs),
  fmod: over((x, y) => x % y),
  floor: (x) => (typeof x === "bigint" ? x : Math.floor(x)),
  ceil: (x) => (typeof x === "bigint" ? x : Math.ceil(x)),
  trunc: (x) => (typeof x === "bigint" ? x : Math.trunc(x)),
  abs: (x) => (typeof x === "bigint" ? (x < 0n ? -x : x) : Math.abs(x)),
  round: (x, digits) => {
    if (typeof x === "bigint") return x
    const scale = 10 ** num(digits ?? 0)
    return Math.round(x * scale) / scale
  },
  min: (...values) => values.reduce((a, b) => (num(b) < num(a) ? b : a)),
  max: (...values) => values.reduce((a, b) => (num(b) > num(a) ? b : a)),
  factorial,
  gcd
}

const CONSTANTS: Record<string, number> = {
  pi: Math.PI,
  e: Math.E,
  tau: 2 * Math.PI,
  inf: Infinity
}

/** An expression's value. Throws what's wrong with it, for the model to read. */
export function evaluate(expression: string): Value {
  const list = tokens(expression)
  let at = 0
  const peek = (op: string) => {
    const token = list[at]
    return token?.kind === "op" && token.op === op
  }
  const take = (op: string) => (peek(op) ? (at++, true) : false)

  // Python's precedence: + and -, then * / // %, then a sign, then ** (which binds tighter than a sign on its left).
  const sum = (): Value => {
    let value = product()
    for (;;) {
      const op = ["+", "-"].find(peek)
      if (!op) return value
      at++
      value = binary(op, value, product())
    }
  }
  const product = (): Value => {
    let value = signed()
    for (;;) {
      const op = ["*", "/", "//", "%"].find(peek)
      if (!op) return value
      at++
      value = binary(op, value, signed())
    }
  }
  const signed = (): Value => {
    if (take("+")) return signed()
    if (take("-")) {
      const value = signed()
      return typeof value === "bigint" ? -value : -value
    }
    const base = atom()
    return take("**") ? binary("**", base, signed()) : base
  }
  const atom = (): Value => {
    const token = list[at++]
    if (!token) return fail("Invalid expression: it ends too soon")
    if (token.kind === "number") return token.value
    if (token.kind === "op" && token.op === "(") {
      const value = sum()
      if (!take(")")) fail('Invalid expression: a ")" is missing')
      return value
    }
    if (token.kind === "name") {
      if (!take("("))
        return Object.hasOwn(CONSTANTS, token.name)
          ? CONSTANTS[token.name]
          : fail(`Unknown name: ${token.name}`)
      const fn = Object.hasOwn(FUNCTIONS, token.name)
        ? FUNCTIONS[token.name]
        : fail(`Unknown function: ${token.name}`)
      const given: Array<Value> = []
      if (!take(")")) {
        do given.push(sum())
        while (take(","))
        if (!take(")")) fail('Invalid expression: a ")" is missing')
      }
      if (given.length === 0) fail(`${token.name} needs a number`)
      return fn(...given)
    }
    return fail(`Invalid expression: unexpected "${token.op}"`)
  }

  if (list.length === 0) fail("Invalid expression: it is empty")
  const value = sum()
  if (at < list.length) {
    const rest = list[at]
    fail(
      `Invalid expression: unexpected "${rest.kind === "op" ? rest.op : rest.kind === "name" ? rest.name : rest.value}"`
    )
  }
  return value
}

/** The server's `calculate`: the expression's value as text. */
export function calculate(expression: string): string {
  const value = evaluate(expression)
  if (typeof value === "number" && Number.isNaN(value))
    fail("The result is not a number")
  return String(value)
}

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false
}

export const CALCULATOR_TOOL = "calculate"

/** The calculator models see, run in the page by `chat()` (see chat/connection.ts): mcp-server-calculator's `calculate`, as that server publishes it. */
export const calculatorTool = toolDefinition({
  name: CALCULATOR_TOOL,
  description: "Calculates/evaluates the given expression.",
  inputSchema: {
    properties: { expression: { title: "Expression", type: "string" } },
    required: ["expression"],
    title: "calculateArguments",
    type: "object"
  },
  metadata: { annotations: READ_ONLY }
}).server((args) => {
  const { expression } = args as { expression?: unknown }
  if (typeof expression !== "string" || !expression.trim())
    throw new CalculatorError("Missing required argument: expression")
  return calculate(expression)
})
