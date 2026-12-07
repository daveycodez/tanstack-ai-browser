/**
 * Tool calls the model wrote out as text, read back as calls.
 *
 * AFM 3 Core (an iPhone on iOS 27) at times writes the call it means to make
 * into its reply as text instead of making it, and the framework, which only
 * sees a call that opens with the model's call token, takes the reply for
 * text: no tool runs. Through DeckGen's thread suite at reasoning None
 * (r2055t, 18 tools), 6 of 38 first turns wrote one, in two forms:
 *
 * - its own call format, string delimiters and all:
 *   `Call remove_cards_from_deck_by_name{cards:[{board:<ctrl46>deck<ctrl46>,card_name:<ctrl46>Searing Blood<ctrl46>,quantity:1}]}`
 *   (also in a ```bash fence, with no "Call");
 * - JSON in a ```json fence: `{"tool_calls": [{"name": "lookup_similar_cards", "arguments": {…}}]}`.
 *
 * The same requests on a Mac (AFM 3 Core Advanced) and an iPad (AFM 2 Core)
 * made real calls. A written call is read back only where it names a tool
 * the step offers and its arguments fit that tool's input schema; anything
 * else stays text.
 */
import type { Tool } from "@tanstack/ai"

import { conforms } from "./repair.js"

export type WrittenCall = { name: string; arguments: Record<string, unknown> }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** A value in the model's own call format, read from `at`: its value and where it ends. Undefined where it isn't one. */
function readValue(
  text: string,
  at: number
): { value: unknown; end: number } | undefined {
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
          const key = /^(?:"((?:[^"\\]|\\.)*)"|([A-Za-z_][\w-]*))\s*:/.exec(
            text.slice(i)
          )
          if (!key) return undefined
          const name =
            key[1] !== undefined
              ? (JSON.parse(`"${key[1]}"`) as string)
              : (key[2] as string)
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
      return {
        value: text.slice(i + token.length, end),
        end: end + token.length
      }
    }
    const json =
      /^(?:"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/.exec(
        text.slice(i)
      )?.[0]
    if (json !== undefined)
      return { value: JSON.parse(json) as unknown, end: i + json.length }
    return undefined
  }
  return value(at)
}

/** Calls in the model's own format: a tool's name right before its arguments' brace. */
function formatCalls(
  text: string,
  names: ReadonlySet<string>
): Array<WrittenCall> {
  const calls: Array<WrittenCall> = []
  for (const match of text.matchAll(/([A-Za-z_][\w-]*)\s*\{/g)) {
    const name = match[1] as string
    if (!names.has(name)) continue
    const read = readValue(text, (match.index ?? 0) + match[0].length - 1)
    if (read && isRecord(read.value))
      calls.push({ name, arguments: read.value })
  }
  return calls
}

/** The JSON objects and arrays in a text: each balanced run from a brace or bracket that parses. */
function jsonValues(text: string): Array<unknown> {
  const values: Array<unknown> = []
  let i = 0
  while (i < text.length) {
    const open = text[i]
    if (open !== "{" && open !== "[") {
      i++
      continue
    }
    let depth = 0
    let inString = false
    let end = -1
    for (let j = i; j < text.length; j++) {
      const char = text[j]
      if (inString) {
        if (char === "\\") j++
        else if (char === '"') inString = false
      } else if (char === '"') inString = true
      else if (char === "{" || char === "[") depth++
      else if (char === "}" || char === "]") {
        depth--
        if (depth === 0) {
          end = j
          break
        }
      }
    }
    if (end === -1) break
    try {
      values.push(JSON.parse(text.slice(i, end + 1)) as unknown)
      i = end + 1
    } catch {
      i++
    }
  }
  return values
}

/** A call as JSON writes one: `{name, arguments}` (or parameters, args, input), maybe under `function`. */
function jsonCall(value: unknown): WrittenCall | undefined {
  if (!isRecord(value)) return undefined
  const inner = isRecord(value.function) ? value.function : value
  const name = inner.name ?? inner.tool ?? inner.tool_name
  if (typeof name !== "string") return undefined
  let args: unknown =
    inner.arguments ?? inner.parameters ?? inner.args ?? inner.input ?? {}
  if (typeof args === "string") {
    try {
      args = JSON.parse(args) as unknown
    } catch {
      return undefined
    }
  }
  return isRecord(args) ? { name, arguments: args } : undefined
}

/** Calls written as JSON: `{"tool_calls": […]}`, `{"tool_call": {…}}`, a call, or a list of calls. */
function jsonCalls(text: string): Array<WrittenCall> {
  const calls: Array<WrittenCall> = []
  for (const value of jsonValues(text)) {
    const list = isRecord(value)
      ? Array.isArray(value.tool_calls)
        ? value.tool_calls
        : value.tool_call !== undefined
          ? [value.tool_call]
          : [value]
      : Array.isArray(value)
        ? value
        : []
    for (const item of list) {
      const call = jsonCall(item)
      if (call) calls.push(call)
    }
  }
  return calls
}

/**
 * The tool calls a reply wrote out as text: each names one of `tools`, with
 * arguments that fit its input schema. The same call written twice is one.
 * None for a reply that wrote no call, or none that fits.
 */
export function writtenCalls(
  text: string,
  tools: ReadonlyArray<Tool>
): Array<WrittenCall> {
  if (tools.length === 0 || !/[{[]/.test(text)) return []
  const byName = new Map(tools.map((tool) => [tool.name, tool]))
  const seen = new Set<string>()
  const calls: Array<WrittenCall> = []
  for (const call of [
    ...formatCalls(text, new Set(byName.keys())),
    ...jsonCalls(text)
  ]) {
    const tool = byName.get(call.name)
    if (!tool) continue
    const schema = tool.inputSchema ?? { type: "object", properties: {} }
    if (!conforms(call.arguments, schema)) continue
    const key = JSON.stringify([call.name, call.arguments])
    if (seen.has(key)) continue
    seen.add(key)
    calls.push(call)
  }
  return calls
}

/**
 * An assistant message's text as a session holds it beside its tool calls:
 * what it wrote before the first call it wrote out as text (a fence holding
 * one of `names`' calls, or a call in the model's own format, "Call" and all).
 * The session reads the calls only as the calls they became: left in, AFM 3
 * Core would read its own written call ahead of the real one, and copy the
 * form. What follows a written call is the model's guess at its result,
 * written before the tool ran ("The sideboard is now cleared!" in r2055t):
 * the tool's real result follows the calls instead.
 */
export function withoutWrittenCalls(
  text: string,
  names: ReadonlySet<string>
): string {
  if (names.size === 0 || !/[{[]/.test(text)) return text
  const spans: Array<[number, number]> = []
  // Fences that hold a call.
  for (const fence of text.matchAll(/```[\w-]*\n?([\s\S]*?)```/g)) {
    const body = fence[1] as string
    const named = [...formatCalls(body, names), ...jsonCalls(body)].some(
      (call) => names.has(call.name)
    )
    if (named)
      spans.push([fence.index ?? 0, (fence.index ?? 0) + fence[0].length])
  }
  // Calls in the model's own format outside them.
  for (const match of text.matchAll(
    /(?:\bcall\b[:\s]*)?([A-Za-z_][\w-]*)\s*\{/gi
  )) {
    const start = match.index ?? 0
    if (
      !names.has(match[1] as string) ||
      spans.some(([from, to]) => start >= from && start < to)
    )
      continue
    const read = readValue(text, start + match[0].length - 1)
    if (read && isRecord(read.value)) spans.push([start, read.end])
  }
  if (spans.length === 0) return text
  const first = Math.min(...spans.map(([from]) => from))
  return text.slice(0, first).trim()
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

/**
 * A reply as it streams, with the calls it writes out as text kept off the
 * screen (see `writtenCalls`). Text streams as it comes, but for what could
 * be the start of a written call: a code fence, a brace or bracket (with a
 * tool's name and "Call" right before it), or a word that could still become
 * a tool's name or "Call". That waits until it's known: text where it isn't a
 * call (a fence that closes holding none, braces that close on no call), and
 * where it is, the call, which ends the reply there. What the model wrote
 * after a written call is its guess at the call's result, written before the
 * tool ran, and is never shown.
 *
 * `push` takes the whole reply so far and gives the text to show now, and the
 * calls once a written call is complete; `end` gives what's left at the reply's end.
 */
export class WrittenCallStream {
  private shown = 0
  private readonly names: ReadonlySet<string>
  private readonly openers: ReadonlyArray<string>

  constructor(private readonly tools: ReadonlyArray<Tool>) {
    this.names = new Set(tools.map((tool) => tool.name))
    this.openers = [...this.names, "call", "Call"]
  }

  push(text: string): { text: string; calls: Array<WrittenCall> } {
    return this.scan(text, false)
  }

  end(text: string): { text: string; calls: Array<WrittenCall> } {
    return this.scan(text, true)
  }

  private scan(
    text: string,
    final: boolean
  ): { text: string; calls: Array<WrittenCall> } {
    const start = this.shown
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
    if (this.tools.length === 0) return show(text.length)
    let at = start
    for (;;) {
      const fence = text.indexOf("```", at)
      const brace = text.slice(at).search(/[{[]/)
      const bracket = brace === -1 ? -1 : at + brace
      const next = [fence, bracket]
        .filter((i) => i !== -1)
        .sort((a, b) => a - b)[0]
      if (next === undefined) break
      if (next === fence) {
        const close = text.indexOf("```", fence + 3)
        if (close === -1) return final ? show(text.length) : show(back(fence))
        const calls = writtenCalls(text.slice(fence + 3, close), this.tools)
        if (calls.length > 0) return show(fence, calls)
        at = close + 3
        continue
      }
      // A tool's name, and "Call", right before the bracket are the call's.
      const before = /(?:\bcall\b[:\s]*)?([A-Za-z_][\w-]*)\s*$/i.exec(
        text.slice(at, bracket)
      )
      const from =
        before && this.names.has(before[1] as string)
          ? at + before.index
          : bracket
      const close = closing(text, bracket)
      if (close === -1) return final ? show(text.length) : show(back(from))
      const calls = writtenCalls(text.slice(from, close + 1), this.tools)
      if (calls.length > 0) return show(from, calls)
      at = close + 1
    }
    if (final) return show(text.length)
    // A word at the end that could still become a tool's name or "Call" (or a fence's first backticks, or
    // whitespace) waits.
    const tail =
      /\s*(?:\bcall\b[:\s]*)?([A-Za-z_][\w-]*)?\s*$|\s*`{1,2}$/i.exec(
        text.slice(at)
      )
    if (tail && tail[0].length > 0) {
      const word = tail[1] ?? ""
      // Whitespace waits too: shown ahead of a written call, it would be left trailing the reply.
      const waits =
        tail[0].trimStart().startsWith("`") ||
        word.length === 0 ||
        (word.length > 0 &&
          this.openers.some((name) => name.startsWith(word))) ||
        /\bcall\b/i.test(tail[0])
      if (waits) return show(at + tail.index)
    }
    return show(text.length)
  }
}
