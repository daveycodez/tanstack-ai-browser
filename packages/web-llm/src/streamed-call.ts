/**
 * A tool call's arguments as the model writes them, read from a call written
 * as JSON (`{"name": …, "arguments": {…}}`) while it streams.
 *
 * Once the call's name is a whole string naming one of the tools and its
 * arguments' object has opened, `push` gives the name (once) and then each new
 * piece of the arguments' text as written, up to the object's close: an app
 * can show a tool's input while it's generated (`TOOL_CALL_ARGS` deltas).
 * Arguments written before the name, or as a string of JSON, aren't read here:
 * that call goes out whole at its end.
 */
/**
 * Why a call whose arguments streamed fails at its end, or undefined where the
 * whole call is the one that streamed. A JSON object with two "name" (or
 * "arguments") keys streams the first, and JSON.parse keeps the last: which one
 * the model meant can't be told, and TanStack runs a call under the name it
 * started with, so neither runs.
 */
export function differsFromStreamed(
  streamed: { name: string | undefined; arguments: string },
  whole: { name: string; arguments?: unknown }
): string | undefined {
  if (whole.name !== streamed.name)
    return `The model's tool call names two tools: "${String(streamed.name)}", which its arguments streamed under, and "${whole.name}"`
  let value: unknown
  try {
    value = JSON.parse(streamed.arguments)
  } catch {
    value = undefined
  }
  if (JSON.stringify(value) !== JSON.stringify(whole.arguments ?? {}))
    return `The model's tool call to "${whole.name}" has two sets of arguments: ${streamed.arguments}, which streamed, and ${JSON.stringify(whole.arguments ?? {})}`
  return undefined
}

export function streamedCall(names: ReadonlySet<string>) {
  let sent = -1
  let name: string | undefined
  let closed = false
  return {
    /** The whole text so far: the call's name when its arguments begin (`start`), and the arguments' new text. */
    push(text: string): { start?: string; delta: string } {
      if (closed) return { delta: "" }
      const read = readCall(text)
      let start: string | undefined
      if (name === undefined) {
        if (
          read.name === undefined ||
          !names.has(read.name) ||
          read.arguments === undefined ||
          read.argumentsBeforeName ||
          text[read.arguments] !== "{"
        )
          return { delta: "" }
        name = start = read.name
        sent = read.arguments
      }
      const end = read.argumentsEnd ?? text.length
      const delta = text.slice(sent, end)
      sent = Math.max(sent, end)
      if (read.argumentsEnd !== undefined) closed = true
      return start === undefined ? { delta } : { start, delta }
    },
    /** The call's name, once its arguments are streaming. */
    get name() {
      return name
    }
  }
}

type Read = {
  name?: string
  /** Where the arguments' value starts. */
  arguments?: number
  /** Where the arguments' value ends (past its last character), once it has. */
  argumentsEnd?: number
  argumentsBeforeName: boolean
}

/** A JSON object written so far: its "name" (once a whole string) and where its "arguments" value starts and ends. */
export function readCall(text: string): Read {
  const read: Read = { argumentsBeforeName: false }
  let i = skip(text, 0)
  if (text[i] !== "{") return read
  i++
  for (;;) {
    i = skip(text, i)
    if (text[i] !== '"') return read
    const keyEnd = stringEnd(text, i)
    if (keyEnd === -1) return read
    const key = parse(text.slice(i, keyEnd + 1))
    i = skip(text, keyEnd + 1)
    if (text[i] !== ":") return read
    i = skip(text, i + 1)
    if (i >= text.length) return read
    const end = valueEnd(text, i)
    if (key === "arguments") {
      read.arguments = i
      if (read.name === undefined) read.argumentsBeforeName = true
      if (end === -1) return read
      read.argumentsEnd = end
    } else if (key === "name") {
      if (end === -1) return read
      const value = parse(text.slice(i, end))
      if (typeof value === "string") read.name = value
    } else if (end === -1) return read
    i = skip(text, end)
    if (text[i] !== ",") return read
    i++
  }
}

const parse = (json: string): unknown => {
  try {
    return JSON.parse(json) as unknown
  } catch {
    return undefined
  }
}

const skip = (text: string, i: number) => {
  while (i < text.length && /\s/.test(text[i] as string)) i++
  return i
}

/** Where the string opened at `from` closes (its closing quote), or -1 where it doesn't yet. */
function stringEnd(text: string, from: number): number {
  for (let i = from + 1; i < text.length; i++) {
    if (text[i] === "\\") i++
    else if (text[i] === '"') return i
  }
  return -1
}

/** Where the JSON value at `from` ends (past it), or -1 where it may still go on. */
function valueEnd(text: string, from: number): number {
  const first = text[from]
  if (first === '"') {
    const end = stringEnd(text, from)
    return end === -1 ? -1 : end + 1
  }
  if (first === "{" || first === "[") {
    let depth = 0
    for (let i = from; i < text.length; i++) {
      const char = text[i]
      if (char === '"') {
        const end = stringEnd(text, i)
        if (end === -1) return -1
        i = end
      } else if (char === "{" || char === "[") depth++
      else if (char === "}" || char === "]") {
        depth--
        if (depth === 0) return i + 1
      }
    }
    return -1
  }
  // A number, true, false or null: it ends at the first character that can't be part of it.
  let i = from
  while (i < text.length && /[\w.+-]/.test(text[i] as string)) i++
  return i < text.length ? i : -1
}
