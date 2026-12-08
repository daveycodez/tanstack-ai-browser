/**
 * Tool calls by prompt. WebLLM takes OpenAI's `tools` for five Hermes models
 * only, and not with a system prompt, so the system prompt lists the tools
 * as JSON and says how a call is written, as JSON in a ```tool_call fence,
 * and nothing about when to call one; results go back in a ```tool_result
 * fence. The adapter reads calls out of the
 * streamed text; `chat()` checks them against the tools.
 */
import type { ModelMessage, Tool } from "@tanstack/ai"

/** A tool call read from the model's text. */
export type ParsedToolCall = { name: string; arguments: unknown }

/** Where a call starts and ends: the fence the prompt asks for, then other ways small models write one. */
type Delimiter = { start: string; end: string }
const DELIMITERS: Array<Delimiter> = [
  { start: "```tool_call", end: "```" },
  { start: "```tool-call", end: "```" },
  { start: "<tool_call>", end: "</tool_call>" },
  { start: "<|tool_call>", end: "<tool_call|>" },
  { start: "<|tool_call_start|>", end: "<|tool_call_end|>" }
]
/** A Python-style call, `[name(...)]`. */
const PYTHON_CALL = /\[(\w+)\(/

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value)

/**
 * The tools and their format, and nothing else: the tools as JSON, one a
 * line (name, description and schema, as given), how a call is written (one a reply:
 * the adapter reads the first) and how results come back. When to call a
 * tool, and how to answer, are the caller's system prompt's to say, as with
 * a model whose chat template lists its tools.
 *
 * The call's example names no parameters, as the prompt-api adapter's: there,
 * shown `{"param1": "value1"}`, Gemini Nano copied it into a call to a tool
 * with no inputs. Its arguments are `{}`, valid JSON as a copied call must be,
 * and the words before it say `{}` is for a tool with no parameters.
 */
function toolInstructions(tools: ReadonlyArray<Tool>) {
  const definitions = tools.map((tool) => ({ name: tool.name, description: tool.description, parameters: tool.inputSchema ?? { type: "object", properties: {} } }))
  // A tool a line, without indentation: the same list in about a fifth fewer characters.
  return `# Tools
${definitions.map((definition) => JSON.stringify(definition)).join("\n")}

To call a tool, write one JSON object in a \`tool_call\` fence. Use the tool’s name and supply the arguments its schema requires. For a tool with no parameters, use an empty object:

\`\`\`tool_call
{"name": "tool_name", "arguments": {}}
\`\`\`

Tool results come back in a \`\`\`tool_result fence, a line of JSON each:

\`\`\`tool_result
{"name": "tool_name", "result": {...}, "error": false, "id": "call_123"}
\`\`\``
}

/** The system prompt: the caller's, then the tools and their format; unchanged without tools. */
export function toolSystemPrompt(system: string, tools: ReadonlyArray<Tool>): string {
  if (tools.length === 0) return system
  const instructions = toolInstructions(tools)
  return system.trim() ? `${system.trim()}\n\n${instructions}` : instructions
}

/** Earlier tool calls in the conversation, as the model would have written them. */
export function toolCallFence(calls: NonNullable<ModelMessage["toolCalls"]>): string {
  const lines = calls.map((call) => {
    let args: unknown
    try {
      args = JSON.parse(call.function.arguments || "{}")
    } catch {
      args = call.function.arguments
    }
    return JSON.stringify({ name: call.function.name, arguments: args, ...(call.id && { id: call.id }) })
  })
  return `\`\`\`tool_call\n${lines.join("\n")}\n\`\`\``
}

/** A tool's result line for a ```tool_result fence. */
export function toolResultLine(id: string, name: string, content: string, error?: string): string {
  let result: unknown = error ?? content
  if (error === undefined) {
    try {
      result = JSON.parse(content)
    } catch {
      // Plain text.
    }
  }
  return JSON.stringify({ name, result: result ?? null, error: error !== undefined, ...(id && { id }) })
}

/** Tool results as the model reads them. */
export const toolResultFence = (lines: ReadonlyArray<string>) => `\`\`\`tool_result\n${lines.join("\n")}\n\`\`\``

/**
 * The first tool call in a fence's body: a JSON object (or an array of them,
 * or one per line) with `name` and `arguments` (or `parameters`), the
 * arguments possibly a JSON string; or a Python-style call,
 * `[name(key="v")]`; or `call:name{key:value}`. A body that is JSON is read
 * as JSON only, so call syntax inside its strings is text; the other forms
 * must start the body (`call:…` must be all of it).
 */
export function parseToolCall(body: string): ParsedToolCall | undefined {
  const text = body.trim()
  const candidates: Array<unknown> = []
  try {
    const value = JSON.parse(text) as unknown
    candidates.push(...(Array.isArray(value) ? value : [value]))
  } catch {
    // `call:name{key:value,…}`
    const colon = /^call:(\w+)\{([^}]*)\}$/.exec(text)
    if (colon) return { name: colon[1], arguments: parseColonArguments(colon[2]) }
    // Python style, `[name(key="value")]` or `name(key="value")`
    if (/^\[?\s*\w+\(/.test(text)) {
      const call = parsePythonCall(text)
      if (call) return call
    }
    for (const line of text.split("\n")) {
      try {
        candidates.push(JSON.parse(line) as unknown)
      } catch {
        // Not JSON.
      }
    }
  }
  for (const call of candidates) {
    if (!isObject(call) || typeof call.name !== "string" || !call.name) continue
    let args: unknown = call.arguments ?? call.parameters ?? {}
    if (typeof args === "string") {
      try {
        args = JSON.parse(args) as unknown
      } catch {
        // Left as the model wrote it.
      }
    }
    return { name: call.name, arguments: args }
  }
  return undefined
}

/** `key:value,…` pairs, values read as numbers, booleans or null where they are. */
function parseColonArguments(text: string): Record<string, unknown> {
  const args: Record<string, unknown> = {}
  for (const pair of text.split(",")) {
    const at = pair.indexOf(":")
    if (at <= 0) continue
    const key = pair.slice(0, at).trim()
    const raw = pair.slice(at + 1).trim()
    const number = Number(raw)
    args[key] =
      raw === "true" ? true : raw === "false" ? false : raw === "null" ? null : raw !== "" && !Number.isNaN(number) ? number : raw
  }
  return args
}

/** The index of the bracket that closes the one at `open`, past quoted text, or -1. */
function closing(text: string, open: number) {
  const pairs: Record<string, string> = { "(": ")", "[": "]", "{": "}" }
  const stack: Array<string> = []
  let quote = ""
  for (let i = open; i < text.length; i++) {
    const c = text[i]
    if (quote) {
      if (c === "\\") i++
      else if (c === quote) quote = ""
    } else if (c === '"' || c === "'") quote = c
    else if (pairs[c]) stack.push(pairs[c])
    else if (c === stack.at(-1)) {
      stack.pop()
      if (stack.length === 0) return i
    }
  }
  return -1
}

/** `text` split at its top-level commas (not inside quotes or brackets). */
function splitTopLevel(text: string) {
  const parts: Array<string> = []
  let depth = 0
  let quote = ""
  let from = 0
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quote) {
      if (c === "\\") i++
      else if (c === quote) quote = ""
    } else if (c === '"' || c === "'") quote = c
    else if ("([{".includes(c)) depth++
    else if (")]}".includes(c)) depth--
    else if (c === "," && depth === 0) {
      parts.push(text.slice(from, i))
      from = i + 1
    }
  }
  parts.push(text.slice(from))
  return parts.map((part) => part.trim()).filter(Boolean)
}

/** A Python literal (string, number, True/False/None, list, dict) as a value. */
function pythonValue(raw: string): unknown {
  const text = raw.trim()
  if (text === "True") return true
  if (text === "False") return false
  if (text === "None") return null
  if (/^(["']).*\1$/s.test(text)) return text.slice(1, -1).replace(/\\(["'\\])/g, "$1")
  const json = text
    .replace(/'((?:[^'\\]|\\.)*)'/g, (_, inner: string) => JSON.stringify(inner.replace(/\\'/g, "'")))
    .replace(/\bTrue\b/g, "true")
    .replace(/\bFalse\b/g, "false")
    .replace(/\bNone\b/g, "null")
  try {
    return JSON.parse(json) as unknown
  } catch {
    return text
  }
}

/** The first Python-style call in `text`: `name(key=value, …)`, maybe in brackets. */
function parsePythonCall(text: string): ParsedToolCall | undefined {
  const match = /(\w+)\(/.exec(text)
  if (!match) return undefined
  const open = match.index + match[1].length
  const close = closing(text, open)
  if (close === -1) return undefined
  const args: Record<string, unknown> = {}
  for (const part of splitTopLevel(text.slice(open + 1, close))) {
    const at = part.indexOf("=")
    if (at <= 0) continue
    args[part.slice(0, at).trim()] = pythonValue(part.slice(at + 1))
  }
  return { name: match[1], arguments: args }
}

/** Characters at the end of `text` that could start a fence. */
function partialFenceStart(text: string) {
  for (let size = Math.min(text.length, Math.max(...DELIMITERS.map((d) => d.start.length)) - 1); size > 0; size--) {
    const end = text.slice(-size)
    if (DELIMITERS.some((d) => d.start.startsWith(end))) return size
  }
  return 0
}

/**
 * Reads a streamed reply: `push` each piece and get back the text that can
 * be shown now; text inside a ```tool_call fence (or another call's
 * delimiters: `<tool_call>`, `<|tool_call>`, `<|tool_call_start|>`, or a
 * Python-style `[name(…)]`) is held back. The first fence that closes with
 * a call in it ends the reply (stop generating then): `call` is the call,
 * and `trailing` the text after it. A fence without a call, and other code
 * fences, are text. `end` gives the rest, an unclosed fence as text.
 */
export function toolCallReader() {
  let buffer = ""
  // The delimiter of the call being read; a Python-style call is read whole.
  let start: (Delimiter & { python?: boolean }) | undefined
  let call: ParsedToolCall | undefined
  // Text after the call, in the piece that closed it.
  let trailing = ""
  // The body of the fence the call was read from (between its delimiters).
  let callBody: string | undefined

  const read = (): string => {
    let shown = ""
    while (!call) {
      if (!start) {
        const python = PYTHON_CALL.exec(buffer)
        const found = [
          ...DELIMITERS.map((d) => ({ d, at: buffer.indexOf(d.start) })),
          ...(python ? [{ d: { start: python[0], end: ")]", python: true }, at: python.index }] : [])
        ]
          .filter((f) => f.at !== -1)
          .sort((a, b) => a.at - b.at)[0]
        if (!found) {
          const keep = partialFenceStart(buffer)
          shown += buffer.slice(0, buffer.length - keep)
          buffer = buffer.slice(buffer.length - keep)
          return shown
        }
        shown += buffer.slice(0, found.at)
        buffer = buffer.slice(found.at)
        start = found.d
      }
      const close = buffer.indexOf(start.end, start.start.length)
      if (close === -1) return shown
      const fence = buffer.slice(0, close + start.end.length)
      call = parseToolCall(start.python ? fence : fence.slice(start.start.length, close))
      if (call && !start.python) callBody = fence.slice(start.start.length, close)
      buffer = buffer.slice(fence.length)
      start = undefined
      if (call) trailing = buffer
      else shown += fence
    }
    return shown
  }

  return {
    get call() {
      return call
    },
    /**
     * The text so far between a call's delimiters (not a Python-style call's), while its fence is open, and
     * after it closed with the call: where a call written as JSON streams its arguments from.
     */
    get body() {
      if (call) return callBody
      return start && !start.python ? buffer.slice(start.start.length) : undefined
    },
    /** Text that came after the call: shown after it. */
    get trailing() {
      return trailing
    },
    push(piece: string): string {
      buffer += piece
      return read()
    },
    end(): string {
      if (call) return ""
      // A fence still open when the reply ends: the call, if it holds a whole one.
      if (start && !start.python) {
        const parsed = parseToolCall(buffer.slice(start.start.length))
        if (parsed) {
          callBody = buffer.slice(start.start.length)
          call = parsed
          buffer = ""
          return ""
        }
      }
      const rest = buffer
      buffer = ""
      return rest
    }
  }
}
