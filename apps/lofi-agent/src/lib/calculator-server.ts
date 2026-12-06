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
 * exact, as Python's do, and `//`, `%` and `round` give Python's answers
 * (floored, and halves to the even neighbour). The app's own: `×`, `·` and
 * an `x` after a number or a `)` multiply (`17x23`), `÷` divides, `−`
 * subtracts and `^` is a power (Python's `^` is bitwise, which nobody asking
 * for 2^10 means), since models write sums the way people do; `abs`,
 * `round`, `min` and `max`, Python builtins the server leaves out; and a
 * whole result of a division is written `5`, not `5.0`.
 *
 * Nothing is run as code: the expression is parsed here. It runs on the
 * page's own thread, so its work is bounded (see `MAX_BITS`): a result too
 * large to work out quickly is an error, where Python would compute it, and
 * so is one past a decimal's range, at the step that produces it, so there's
 * no `inf` for a later step to turn into a number.
 */
import { toolDefinition } from "@tanstack/ai"

type Value = bigint | number

/** A failure the model reads. */
class CalculatorError extends Error {}

const fail = (message: string): never => {
  throw new CalculatorError(message)
}

/**
 * The work an expression can ask for is bounded, since it runs on the page's
 * own thread: an expression is at most `MAX_LENGTH` characters, so it holds
 * at most that many operations, and no whole number grows past `MAX_BITS`
 * bits (about 4,900 digits). Each operation's size is estimated from its
 * operands before it's worked out, so a power of a power is refused, not
 * computed and then found too large.
 */
const MAX_LENGTH = 1000
const MAX_BITS = 16_384
const tooLarge = () => fail("The result is too large")
const magnitude = (value: bigint) => (value < 0n ? -value : value)
const bitsOf = (value: bigint) => magnitude(value).toString(2).length
/** A whole number's base-2 logarithm, from its top 53 bits. */
function log2Of(value: bigint) {
  const bits = bitsOf(value)
  return bits <= 53
    ? Math.log2(Number(magnitude(value)))
    : bits - 53 + Math.log2(Number(magnitude(value) >> BigInt(bits - 53)))
}
const within = (bits: number) => (bits > MAX_BITS ? tooLarge() : undefined)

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
  if (expression.length > MAX_LENGTH) fail("The expression is too long")
  const out: Array<Token> = []
  // Python's literals in other bases first (0x10), then a decimal; a name; an operator.
  const pattern =
    /\s+|(0[xX][0-9a-fA-F]+|0[oO][0-7]+|0[bB][01]+|\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)|([A-Za-z_][A-Za-z_0-9]*)|(\*\*|\/\/|[-+*/%(),×·÷−^])/gy
  let at = 0
  while (at < expression.length) {
    // An x after a value, and not the start of a name, is a times sign, as people write one: 17x23, 2 x (3 + 4).
    const last = out.at(-1)
    const afterValue =
      last?.kind === "number" || (last?.kind === "op" && last.op === ")")
    if (afterValue && /^[xX](?![A-Za-z_])/.test(expression.slice(at, at + 2))) {
      out.push({ kind: "op", op: "*" })
      at++
      continue
    }
    pattern.lastIndex = at
    const match = pattern.exec(expression)
    if (!match) fail(`Invalid expression: unexpected "${expression[at]}"`)
    const [, number, name, op] = match as RegExpExecArray
    if (number !== undefined)
      out.push({
        kind: "number",
        value: /^(\d+|0[xXoObB].+)$/.test(number)
          ? BigInt(number)
          : finite(Number(number))
      })
    else if (name !== undefined) out.push({ kind: "name", name })
    else if (op !== undefined) out.push({ kind: "op", op: SYMBOLS[op] ?? op })
    at = pattern.lastIndex
  }
  return out
}

/**
 * A decimal the next step can use. Each step's result goes through here, so
 * one with no finite answer fails where it's produced: built on, an
 * infinity can come out as a plain number (1 / infinity is 0).
 */
const finite = (value: number) =>
  Number.isNaN(value)
    ? fail("The result is not a number")
    : Number.isFinite(value)
      ? value
      : tooLarge()

/** A value as a decimal. A whole number past a decimal's range has none, as in Python. */
const num = (value: Value) =>
  typeof value === "bigint" ? finite(Number(value)) : value
const isZero = (value: Value) =>
  typeof value === "bigint" ? value === 0n : value === 0
const whole = (value: Value, what: string): bigint =>
  typeof value === "bigint"
    ? value
    : Number.isInteger(value)
      ? BigInt(value)
      : fail(`${what} needs whole numbers`)

/** Python's floor division for whole numbers: toward the lower one. */
function floorDivide(a: bigint, b: bigint) {
  const quotient = a / b
  return a % b !== 0n && a < 0n !== b < 0n ? quotient - 1n : quotient
}

/**
 * Python's true division of whole numbers: the quotient to 64 bits and a
 * sticky one, then scaled, so it's rounded once, and numbers past a
 * decimal's range still divide ((10 ** 400 + 1) / 10 ** 399 is 10).
 */
function divide(a: bigint, b: bigint) {
  const [x, y] = [magnitude(a), magnitude(b)]
  const scale = Math.max(0, 64 - (bitsOf(x) - bitsOf(y)))
  const scaled = x << BigInt(scale)
  const quotient = Number((scaled / y) | (scaled % y === 0n ? 0n : 1n))
  const half = scale >> 1
  const value = quotient * 2 ** -half * 2 ** -(scale - half)
  return a < 0n !== b < 0n ? -value : value
}

/**
 * Python's `divmod` for floats (`float_divmod`): the remainder first, with
 * the divisor's sign, then the quotient from it, so the two agree
 * (`1.0 // 0.1` is 9 and `1.0 % 0.1` is 0.09999999999999995, where dividing
 * and flooring gives 10 and 0).
 */
function floatDivmod(a: number, b: number): [number, number] {
  let remainder = a % b
  let quotient = (a - remainder) / b
  if (remainder) {
    if (b < 0 !== remainder < 0) {
      remainder += b
      quotient -= 1
    }
  } else remainder = b < 0 ? -0 : 0
  if (!quotient) return [a / b < 0 ? -0 : 0, remainder]
  const floored = Math.floor(quotient)
  return [quotient - floored > 0.5 ? floored + 1 : floored, remainder]
}

/** An operator on two decimals. */
function decimal(op: string, x: number, y: number) {
  switch (op) {
    case "+":
      return x + y
    case "-":
      return x - y
    case "*":
      return x * y
    case "/":
      return x / y
    case "//":
      return floatDivmod(x, y)[0]
    case "%":
      return floatDivmod(x, y)[1]
    default:
      // "**": Python's error for 0 to a negative power, where a double gives infinity.
      return x === 0 && y < 0 ? fail("division by zero") : x ** y
  }
}

function binary(op: string, a: Value, b: Value): Value {
  if ((op === "/" || op === "//" || op === "%") && isZero(b))
    fail("division by zero")
  if (typeof a !== "bigint" || typeof b !== "bigint")
    return finite(decimal(op, num(a), num(b)))
  switch (op) {
    case "+":
    case "-":
      within(Math.max(bitsOf(a), bitsOf(b)) + 1)
      return op === "+" ? a + b : a - b
    case "*":
      within(bitsOf(a) + bitsOf(b))
      return a * b
    case "/":
      // Exact where it divides evenly, so 10 ** 30 / 10 ** 10 isn't rounded.
      return a % b === 0n ? a / b : finite(divide(a, b))
    case "//":
      return floorDivide(a, b)
    case "%":
      return a - b * floorDivide(a, b)
    default: {
      // "**": exact for a whole power that isn't negative.
      if (b < 0n) return finite(decimal(op, num(a), num(b)))
      if (a !== 0n && a !== 1n && a !== -1n) {
        if (b > BigInt(MAX_BITS)) tooLarge()
        within(Math.ceil(log2Of(a) * Number(b)))
      }
      return a ** b
    }
  }
}

function factorial(value: Value) {
  const n = whole(value, "factorial")
  if (n < 0n) fail("factorial needs a number that isn't negative")
  // 1000! is 8,530 bits.
  if (n > 1_000n) tooLarge()
  let product = 1n
  for (let i = 2n; i <= n; i++) product *= i
  return product
}

function gcd(...values: Array<Value>) {
  let result = 0n
  for (const value of values) {
    let other = whole(value, "gcd")
    while (other !== 0n) [result, other] = [other, result % other]
  }
  return result < 0n ? -result : result
}

/** A double as the fraction it is exactly: a whole numerator over a power of two. */
function exact(x: number): [bigint, bigint] {
  const view = new DataView(new ArrayBuffer(8))
  view.setFloat64(0, x)
  const bits = view.getBigUint64(0)
  const exponent = Number((bits >> 52n) & 0x7ffn)
  const fraction = bits & 0xfffffffffffffn
  const mantissa =
    (bits >> 63n ? -1n : 1n) *
    (exponent === 0 ? fraction : fraction | (1n << 52n))
  const shift = (exponent === 0 ? 1 : exponent) - 1075
  return shift >= 0
    ? [mantissa << BigInt(shift), 1n]
    : [mantissa, 1n << BigInt(-shift)]
}

/** A fraction to the nearest whole number, a half to the even one, as Python rounds. */
function nearest(numerator: bigint, denominator: bigint) {
  const floor = floorDivide(numerator, denominator)
  const twice = 2n * (numerator - floor * denominator)
  return twice > denominator || (twice === denominator && floor % 2n !== 0n)
    ? floor + 1n
    : floor
}

/**
 * Python's `round`: to a whole number, or to `digits` decimal places
 * (negative ones round to tens, hundreds), halves to the even neighbour,
 * from the number's exact value (2.675 is a little under, so 2.67).
 */
function round(value: Value, digits?: Value): Value {
  if (digits === undefined)
    return typeof value === "bigint"
      ? value
      : Number.isFinite(value)
        ? nearest(...exact(value))
        : fail("round needs a finite number")
  const places =
    typeof digits === "bigint" || Number.isInteger(digits)
      ? Number(digits)
      : fail("round needs a whole number of digits")
  if (typeof value === "bigint") {
    if (places >= 0) return value
    // Past its own digits, it rounds to 0.
    if (-places > bitsOf(value)) return 0n
    const unit = 10n ** BigInt(-places)
    return nearest(value, unit) * unit
  }
  // A double has no digit past these places to round, or none before them.
  if (!Number.isFinite(value) || places > 330) return value
  if (places < -310) return 0
  const [numerator, denominator] = exact(value)
  const rounded =
    places >= 0
      ? nearest(numerator * 10n ** BigInt(places), denominator)
      : nearest(numerator, denominator * 10n ** BigInt(-places))
  return Number(`${rounded}e${-places}`)
}

const over =
  (fn: (...values: Array<number>) => number) =>
  (...values: Array<Value>) =>
    fn(...values.map(num))

/** A whole number as Python's `frexp` gives it: a decimal from 0.5 up to 1, times a power of two. */
function frexp(value: bigint): [number, number] {
  const bits = bitsOf(value)
  // The top 55 bits and a sticky one round once, to the nearest 53.
  const shift = BigInt(Math.max(0, bits - 55))
  const top = value >> shift
  const sticky = top << shift === value ? 0n : 1n
  const mantissa = Number(top | sticky) / 2 ** Math.min(bits, 55)
  return mantissa === 1 ? [0.5, bits + 1] : [mantissa, bits]
}

/**
 * A logarithm as Python's `math` works it out (`loghelper`): of a whole
 * number past a decimal's range too, from its leading bits and its length
 * (`log2(2 ** 1024)` is 1024). None for 0 or less, which is Python's error.
 */
const logarithm =
  (name: string, fn: (x: number) => number) =>
  (value: Value): number => {
    if (typeof value === "bigint" ? value <= 0n : value <= 0)
      fail(`${name} needs a number above 0`)
    if (typeof value === "number" || Number.isFinite(Number(value)))
      return fn(Number(value))
    // log(m * 2 ** e) is log(2) * e + log(m), rounded once (Python's `fma`), from the two decimals' exact values.
    const [mantissa, exponent] = frexp(value)
    const [a, b] = exact(fn(2))
    const [c, d] = exact(fn(mantissa))
    return divide(a * BigInt(exponent) * d + c * b, b * d)
  }
const ln = logarithm("log", Math.log)

/**
 * Python's `math` functions, and the builtins a sum uses, each with the
 * fewest and the most arguments it takes (no most: any number).
 */
const FUNCTIONS: Record<
  string,
  [run: (...values: Array<Value>) => Value, least: number, most?: number]
> = {
  sqrt: [over(Math.sqrt), 1, 1],
  cbrt: [over(Math.cbrt), 1, 1],
  exp: [over(Math.exp), 1, 1],
  log: [
    (x, base) => {
      if (base === undefined) return ln(x)
      const [numerator, denominator] = [ln(x), ln(base)]
      return denominator === 0
        ? fail("division by zero")
        : numerator / denominator
    },
    1,
    2
  ],
  log2: [logarithm("log2", Math.log2), 1, 1],
  log10: [logarithm("log10", Math.log10), 1, 1],
  pow: [over(Math.pow), 2, 2],
  sin: [over(Math.sin), 1, 1],
  cos: [over(Math.cos), 1, 1],
  tan: [over(Math.tan), 1, 1],
  asin: [over(Math.asin), 1, 1],
  acos: [over(Math.acos), 1, 1],
  atan: [over(Math.atan), 1, 1],
  atan2: [over(Math.atan2), 2, 2],
  sinh: [over(Math.sinh), 1, 1],
  cosh: [over(Math.cosh), 1, 1],
  tanh: [over(Math.tanh), 1, 1],
  hypot: [over(Math.hypot), 0],
  // By Python's own factors: multiplying first overflows for a large angle.
  degrees: [over((x) => x * (180 / Math.PI)), 1, 1],
  radians: [over((x) => x * (Math.PI / 180)), 1, 1],
  fabs: [over(Math.abs), 1, 1],
  fmod: [over((x, y) => x % y), 2, 2],
  // Whole numbers, as Python's are, so what's worked out from one stays exact.
  floor: [(x) => (typeof x === "bigint" ? x : BigInt(Math.floor(x))), 1, 1],
  ceil: [(x) => (typeof x === "bigint" ? x : BigInt(Math.ceil(x))), 1, 1],
  trunc: [(x) => (typeof x === "bigint" ? x : BigInt(Math.trunc(x))), 1, 1],
  abs: [(x) => (typeof x === "bigint" ? (x < 0n ? -x : x) : Math.abs(x)), 1, 1],
  round: [round, 1, 2],
  // Compared as given: a whole number and a decimal compare exactly, at any size.
  min: [(...values) => values.reduce((a, b) => (b < a ? b : a)), 2],
  max: [(...values) => values.reduce((a, b) => (b > a ? b : a)), 2],
  factorial: [factorial, 1, 1],
  gcd: [gcd, 0]
}

const CONSTANTS: Record<string, number> = {
  pi: Math.PI,
  e: Math.E,
  tau: 2 * Math.PI
}

/** How many arguments a function takes, for the error that says so. */
const takes = (least: number, most?: number) =>
  most === undefined
    ? `${least} or more arguments`
    : least === most
      ? `${least} argument${least === 1 ? "" : "s"}`
      : `${least} or ${most} arguments`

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
      const [run, least, most] = Object.hasOwn(FUNCTIONS, token.name)
        ? FUNCTIONS[token.name]
        : fail(`Unknown function: ${token.name}`)
      const given: Array<Value> = []
      if (!take(")")) {
        do given.push(sum())
        while (take(","))
        if (!take(")")) fail('Invalid expression: a ")" is missing')
      }
      if (given.length < least || given.length > (most ?? Infinity))
        fail(`${token.name} takes ${takes(least, most)}`)
      // Python raises where a function has no answer (sqrt(-1), exp(1000)), so it never reaches the next step.
      const result = run(...given)
      return typeof result === "number" ? finite(result) : result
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
  return String(evaluate(expression))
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
