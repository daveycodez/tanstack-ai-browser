/**
 * Tool calls the model wrote out as text, read back as calls.
 *
 * AFM 3 Core (an iPhone on iOS 27) at times writes the call it means to make
 * into its reply as text instead of making it, and the framework, which only
 * sees a call that opens with the model's call token, takes the reply for
 * text: no tool runs. Through DeckGen's thread suite at reasoning None
 * (r2055t, 18 tools), 6 of 38 first turns wrote one, in two forms:
 *
 * - its own call format, its strings between control tokens:
 *   `Call remove_cards_from_deck_by_name{cards:[{board:<ctrl46>deck<ctrl46>,card_name:<ctrl46>Searing Blood<ctrl46>,quantity:1}]}`
 *   (also in a ```bash fence, with no "Call");
 * - JSON in a ```json fence: `{"tool_calls": [{"name": "lookup_similar_cards", "arguments": {…}}]}`.
 *
 * The same requests on a Mac (AFM 3 Core Advanced) and an iPad (AFM 2 Core)
 * made real calls.
 *
 * A reply's text is often a call shown on purpose (an example the user asked
 * for), so only what can't be one is read back as a call:
 *
 * - the model's own format with its strings between control tokens, which
 *   text doesn't hold (or, with no strings at all, opened by "Call");
 * - a `tool_calls` (or `tool_call`) list, each call with its name and its
 *   arguments written out.
 *
 * A bare `{"name": …, "arguments": …}`, arguments with no tool named, or the
 * model's format with ordinary quoted strings (`add_label{label:"Draft"}`)
 * stay text. So does a call to a tool the step doesn't offer, or one whose
 * arguments don't fit the tool's whole input schema (a schema keyword the
 * check doesn't know counts as not fitting). The reply is read with one
 * cursor: text inside a value (a call written in a note's body) is part of
 * that value, never a call of its own.
 */
import type { Tool } from "@tanstack/ai"

import { conforms } from "./repair.js"

export type WrittenCall = { name: string; arguments: Record<string, unknown> }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const parseJson = (text: string): { value: unknown } | undefined => {
  try {
    return { value: JSON.parse(text) as unknown }
  } catch {
    return undefined
  }
}

/** Where the bracket opened at `from` closes (strings in double quotes or control tokens skipped), or -1 where it doesn't yet. */
function closing(text: string, from: number): number {
  let depth = 0
  for (let i = from; i < text.length; i++) {
    const char = text[i]
    if (char === '"') {
      i++
      while (i < text.length && text[i] !== '"') i += text[i] === "\\" ? 2 : 1
      if (i >= text.length) return -1
    } else if (char === "<") {
      const token = /^<ctrl\d+>/.exec(text.slice(i))?.[0]
      if (token) {
        const end = text.indexOf(token, i + token.length)
        if (end === -1) return -1
        i = end + token.length - 1
      }
    } else if (char === "{" || char === "[") depth++
    else if (char === "}" || char === "]") {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

type Read = { value: unknown; end: number; tokens: number; quoted: number }

/**
 * A value in the model's own call format, read from `at` to its end: its
 * value, where it ends, and how many of its strings were between control
 * tokens or in quotes. Undefined where it isn't one (a key or string that
 * doesn't decode included).
 */
function readValue(text: string, at: number): Read | undefined {
  let tokens = 0
  let quoted = 0
  const skip = (i: number) => {
    while (i < text.length && /\s/.test(text[i] as string)) i++
    return i
  }
  const value = (i: number): { value: unknown; end: number } | undefined => {
    i = skip(i)
    const char = text[i]
    if (char === "{" || char === "[") {
      const close = char === "{" ? "}" : "]"
      const object: Record<string, unknown> = {}
      const array: Array<unknown> = []
      i = skip(i + 1)
      if (text[i] === close)
        return { value: char === "{" ? object : array, end: i + 1 }
      for (;;) {
        if (char === "{") {
          i = skip(i)
          const key = /^(?:("(?:[^"\\]|\\.)*")|([A-Za-z_][\w-]*))\s*:/.exec(
            text.slice(i)
          )
          if (!key) return undefined
          const name = key[1] !== undefined ? parseJson(key[1])?.value : key[2]
          if (typeof name !== "string") return undefined
          const item = value(i + key[0].length)
          if (!item) return undefined
          object[name] = item.value
          i = item.end
        } else {
          const item = value(i)
          if (!item) return undefined
          array.push(item.value)
          i = item.end
        }
        i = skip(i)
        if (text[i] === ",") {
          i++
          continue
        }
        if (text[i] === close)
          return { value: char === "{" ? object : array, end: i + 1 }
        return undefined
      }
    }
    // A string between two of the same control token, as the model writes one: <ctrl46>…<ctrl46>.
    const token = /^<ctrl\d+>/.exec(text.slice(i))?.[0]
    if (token) {
      const end = text.indexOf(token, i + token.length)
      if (end === -1) return undefined
      tokens++
      return {
        value: text.slice(i + token.length, end),
        end: end + token.length
      }
    }
    const literal =
      /^(?:"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/.exec(
        text.slice(i)
      )?.[0]
    if (literal === undefined) return undefined
    const parsed = parseJson(literal)
    if (!parsed) return undefined
    if (typeof parsed.value === "string") quoted++
    return { value: parsed.value, end: i + literal.length }
  }
  const read = value(at)
  return read && { ...read, tokens, quoted }
}

/** A call in a `tool_calls` list: its name, and its arguments written out (an object, or JSON of one). */
function listedCall(item: unknown): WrittenCall | undefined {
  if (!isRecord(item)) return undefined
  const call = isRecord(item.function) ? item.function : item
  if (typeof call.name !== "string") return undefined
  const key = ["arguments", "parameters"].find((k) => Object.hasOwn(call, k))
  if (!key) return undefined
  const args =
    typeof call[key] === "string" ? parseJson(call[key])?.value : call[key]
  return isRecord(args) ? { name: call.name, arguments: args } : undefined
}

/** The calls a JSON value lists: `{"tool_calls": […]}` or `{"tool_call": {…}}`, every one a call. None for any other value. */
function listedCalls(value: unknown): Array<WrittenCall> {
  if (!isRecord(value)) return []
  const list = Array.isArray(value.tool_calls)
    ? value.tool_calls
    : value.tool_call !== undefined
      ? [value.tool_call]
      : undefined
  if (!list || list.length === 0) return []
  const calls = list.map(listedCall)
  return calls.every((call) => call !== undefined)
    ? (calls as Array<WrittenCall>)
    : []
}

/** Annotations, which constrain nothing. */
const ANNOTATIONS = new Set([
  "title",
  "description",
  "default",
  "examples",
  "$schema",
  "$id",
  "$comment",
  "deprecated",
  "readOnly",
  "writeOnly"
])
/** What `conforms` checks. */
const CHECKED = new Set([
  "type",
  "enum",
  "const",
  "properties",
  "required",
  "additionalProperties",
  "minProperties",
  "maxProperties",
  "items",
  "prefixItems",
  "additionalItems",
  "minItems",
  "maxItems",
  "uniqueItems",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minLength",
  "maxLength",
  "pattern",
  "anyOf",
  "oneOf",
  "allOf",
  "not",
  "$ref",
  "$defs",
  "definitions"
])

/** Whether every keyword of a schema, and of the schemas in it, is one `conforms` checks or constrains nothing. */
function checkable(schema: unknown): boolean {
  if (typeof schema === "boolean") return true
  if (!isRecord(schema)) return false
  for (const [key, value] of Object.entries(schema)) {
    if (ANNOTATIONS.has(key)) continue
    if (!CHECKED.has(key)) return false
    const inner =
      key === "properties" || key === "$defs" || key === "definitions"
        ? isRecord(value)
          ? Object.values(value)
          : []
        : key === "items" ||
            key === "prefixItems" ||
            key === "anyOf" ||
            key === "oneOf" ||
            key === "allOf"
          ? Array.isArray(value)
            ? value
            : [value]
          : key === "additionalProperties" ||
              key === "additionalItems" ||
              key === "not"
            ? [value]
            : []
    if (!inner.every(checkable)) return false
  }
  return true
}

/** Whether a call names one of `tools` and its arguments fit that tool's whole input schema. */
function fits(call: WrittenCall, tools: ReadonlyMap<string, Tool>): boolean {
  const tool = tools.get(call.name)
  if (!tool) return false
  const schema = tool.inputSchema ?? { type: "object", properties: {} }
  return checkable(schema) && conforms(call.arguments, schema)
}

/**
 * A reply as it streams, with the calls it writes out as text kept off the
 * screen. Text streams as it comes, but for what could be the start of a
 * written call: a code fence, a brace or bracket, a tool's name (or "Call")
 * before one, a word at the end that could still become one, and the
 * whitespace before them. That waits until it's known: where it isn't a call,
 * it's shown as it was; where it is, the call ends the reply there. What the
 * model wrote after a written call is its guess at the call's result, written
 * before the tool ran, and is never shown.
 *
 * `push` takes the whole reply so far and gives the text to show now, and the
 * calls once a written call is complete; `end` gives what's left at the
 * reply's end. `from` is where the reply starts in the text (what an earlier
 * step of the same response already read).
 */
export class WrittenCallStream {
  private shown: number
  private readonly tools: ReadonlyMap<string, Tool>
  private readonly openers: ReadonlyArray<string>

  constructor(tools: ReadonlyArray<Tool>, from = 0) {
    this.shown = from
    this.tools = new Map(tools.map((tool) => [tool.name, tool]))
    this.openers = [...this.tools.keys(), "call"]
  }

  push(text: string): { text: string; calls: Array<WrittenCall> } {
    return this.scan(text, false)
  }

  end(text: string): { text: string; calls: Array<WrittenCall> } {
    return this.scan(text, true)
  }

  /** The calls a complete piece of text writes (a fence's body), where they all fit. */
  private callsIn(text: string): Array<WrittenCall> {
    return new WrittenCallStream([...this.tools.values()]).end(text).calls
  }

  private scan(
    text: string,
    final: boolean
  ): { text: string; calls: Array<WrittenCall> } {
    const start = Math.min(this.shown, text.length)
    const show = (to: number, calls: Array<WrittenCall> = []) => {
      const piece = text.slice(start, Math.max(start, to))
      this.shown = Math.max(start, to)
      return { text: calls.length > 0 ? piece.trimEnd() : piece, calls }
    }
    // Where text held from `i` on starts: the whitespace before it waits with it.
    const back = (i: number) => {
      while (i > start && /\s/.test(text[i - 1] as string)) i--
      return i
    }
    const found = (calls: Array<WrittenCall>) =>
      calls.length > 0 && calls.every((call) => fits(call, this.tools))
    if (this.tools.size === 0) return show(text.length)
    let i = start
    while (i < text.length) {
      if (text.startsWith("```", i)) {
        const close = text.indexOf("```", i + 3)
        if (close === -1) return final ? show(text.length) : show(back(i))
        const calls = this.callsIn(
          text.slice(
            text.indexOf("\n", i) > -1 && text.indexOf("\n", i) < close
              ? text.indexOf("\n", i) + 1
              : i + 3,
            close
          )
        )
        if (found(calls)) return show(i, calls)
        i = close + 3
        continue
      }
      // The model's own call: a tool's name (with "Call" before it) and its arguments' brace, at a word's start.
      if (i === 0 || !/[\w-]/.test(text[i - 1] as string)) {
        const own = /(call\b[:\s]*)?([A-Za-z_][\w-]*)\s*\{/iy
        own.lastIndex = i
        const match = own.exec(text)
        if (match && this.tools.has(match[2] as string)) {
          const brace = i + match[0].length - 1
          if (closing(text, brace) === -1) {
            if (!final) return show(back(i))
          } else {
            const read = readValue(text, brace)
            if (read) {
              // The signal that it's a call: its strings between control tokens, or "Call" and no strings at all.
              const signal =
                read.tokens > 0 || (match[1] !== undefined && read.quoted === 0)
              const calls =
                isRecord(read.value) && signal
                  ? [{ name: match[2] as string, arguments: read.value }]
                  : []
              if (found(calls)) return show(i, calls)
              i = read.end
              continue
            }
          }
        }
      }
      const char = text[i]
      if (char === "{" || char === "[") {
        const close = closing(text, i)
        if (close === -1) {
          if (!final) return show(back(i))
          i++
          continue
        }
        const parsed = parseJson(text.slice(i, close + 1))
        const calls = parsed ? listedCalls(parsed.value) : []
        if (found(calls)) return show(i, calls)
        // Whatever the value holds is its own: nothing inside it is read as a call.
        i = close + 1
        continue
      }
      i++
    }
    if (final) return show(text.length)
    // A word at the end that could still become a tool's name or "Call" (or a fence's first backticks, or
    // whitespace) waits.
    const tail =
      /\s*(?:\bcall\b[:\s]*)?([A-Za-z_][\w-]*)?\s*$|\s*`{1,2}$/i.exec(
        text.slice(start)
      )
    if (tail && tail[0].length > 0) {
      const word = (tail[1] ?? "").toLowerCase()
      const waits =
        tail[0].trimStart().startsWith("`") ||
        word.length === 0 ||
        this.openers.some((name) => name.toLowerCase().startsWith(word)) ||
        /\bcall\b/i.test(tail[0])
      if (waits) return show(back(start + tail.index))
    }
    return show(text.length)
  }
}

/**
 * The tool calls a whole reply writes out as text, where they're unmistakably
 * calls and fit (see the module's notes): the first written call, or the
 * calls of the first list. None for a reply that wrote none.
 */
export function writtenCalls(
  text: string,
  tools: ReadonlyArray<Tool>
): Array<WrittenCall> {
  return new WrittenCallStream(tools).end(text).calls
}
