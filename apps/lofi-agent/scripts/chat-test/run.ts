/**
 * The 7-turn chat test, without the UI: the app's own `chat()` setup (system
 * prompt, weather tool, location tool, Exa's MCP server, tool-result
 * compaction) driven by TanStack's ChatClient, as useChat drives it in the
 * page. The location tool answers Seattle. Two chats: `search`, with a web
 * search whose results can fill a small model's context, and `weather`, with
 * the app's own tools alone (no Exa), which always fits. Runs in Node (node.ts) and in the
 * browser (browser.ts); scripts/chat-test.mjs starts either.
 */
import { chat } from "@tanstack/ai"
import type { AnyTextAdapter } from "@tanstack/ai"
import { ChatClient, stream } from "@tanstack/ai-client"
import type { UIMessage } from "@tanstack/ai-client"
import { createMCPClient } from "@tanstack/ai-mcp"

import { systemPromptSetting } from "#/lib/settings"
import {
  LOCATION_TOOL,
  describeLocation,
  locationToolDefinition
} from "#/lib/location"
import { WEATHER_TOOL, weatherTool } from "#/lib/weather"

/**
 * The user's messages, the places each turn's weather must be for (every one
 * looked up, and none else), the turns whose place the location tool must
 * give first (a weather call for Seattle without it is a guess), and the
 * turns that need no tools. What's counted is the tools used: an answer's
 * facts (which of two cities is warmer) aren't checked.
 */
type Turn = {
  text: string
  weather?: Array<string>
  located?: true
  noTools?: true
}
const CHATS: Record<Chat, Array<Turn>> = {
  search: [
    { text: "hey!", noTools: true },
    {
      text: "What's the weather where I am?",
      weather: ["Seattle"],
      located: true
    },
    { text: "What do you think, is it a good day for a walk?" },
    { text: "Any fun indoor events happening in Seattle this weekend?" },
    { text: "How about the weather in Kyoto?", weather: ["Kyoto"] },
    { text: "Honestly, which would you rather be in today?" },
    { text: "thanks!", noTools: true }
  ],
  weather: [
    { text: "hey!", noTools: true },
    {
      text: "What's the weather where I am?",
      weather: ["Seattle"],
      located: true
    },
    { text: "What do you think, is it a good day for a walk?" },
    { text: "How about the weather in Kyoto?", weather: ["Kyoto"] },
    {
      text: "And in Paris and London? Which of the two is warmer?",
      weather: ["Paris", "London"]
    },
    { text: "Honestly, which of all these would you rather be in today?" },
    { text: "thanks!", noTools: true }
  ]
}
export type Chat = "search" | "weather"
export const CHAT_NAMES = Object.keys(CHATS) as Array<Chat>

const SEATTLE = {
  latitude: 47.61,
  longitude: -122.33,
  place: "Seattle, Washington, United States",
  city: "Seattle, Washington, United States",
  timeZone: "America/Los_Angeles"
}

type Args = {
  /** The model's name, for the log's title. */
  name: string
  adapter: AnyTextAdapter
  /** Left out for a model that doesn't reason. */
  reasoning?: "off" | "high"
  /** Each turn's line, as it ends. */
  progress?: (line: string) => void
  /** Messages to send instead of the 7-turn chat (no checks of place or tools). */
  ask?: Array<string>
  /** Which 7-turn chat: `search` (the default) or `weather`. */
  chat?: Chat
}

/** Runs the chat and returns its log as markdown. */
export async function run({
  name,
  adapter,
  reasoning,
  progress,
  ask,
  chat: which = "search"
}: Args) {
  // Exa, as the app connects to it (src/lib/mcp.ts), for the chat that searches.
  const exa =
    which === "search"
      ? await createMCPClient({
          transport: {
            type: "http",
            url: "https://mcp.exa.ai/mcp",
            headers: {}
          },
          name: "lofi-agent",
          prior: { kind: "legacy" },
          needsApproval: (tool) => tool.annotations?.readOnlyHint !== true
        })
      : undefined

  // A run's error, which the client reports here rather than throwing.
  let runError: string | undefined
  const client = new ChatClient({
    threadId: "chat-test",
    onError: (error) => {
      runError = error.message
    },
    connection: stream(async function* (_messages, _data, signal, input) {
      const { chatParamsFromRequestBody } = await import("@tanstack/ai")
      const params = await chatParamsFromRequestBody(input)
      const abortController = new AbortController()
      signal?.addEventListener("abort", () => abortController.abort())
      yield* chat({
        adapter,
        messages: params.messages,
        threadId: params.threadId,
        runId: params.runId,
        ...(params.parentRunId && { parentRunId: params.parentRunId }),
        ...(params.resume && { resume: params.resume }),
        systemPrompts: [systemPromptSetting.get().trim()].filter(Boolean),
        tools: [weatherTool, locationToolDefinition],
        ...(exa && { mcp: { clients: [exa], connection: "keep-alive" } }),
        ...(reasoning && { reasoning }),
        abortController
      })
    }),
    tools: [
      locationToolDefinition.client(async () => describeLocation(SEATTLE))
    ]
  })

  const log: Array<string> = [
    `# ${name}: 7-turn ${which} chat (reasoning ${reasoning ?? "none"})`,
    ""
  ]
  const summary: Array<string> = []
  let total = 0
  let full = false
  const turns = ask?.length ? ask.map((text): Turn => ({ text })) : CHATS[which]
  for (const [i, { text, weather, located, noTools }] of turns.entries()) {
    if (full) {
      // The conversation no longer fits the model's context: every later turn would end the same way.
      summary.push(`| ${i + 1}. ${text} | — | skipped: context full | — |`)
      progress?.(`turn ${i + 1}: skipped (context full)`)
      continue
    }
    const before = client.getMessages().length
    const started = Date.now()
    let error: string | undefined
    runError = undefined
    try {
      await client.sendMessage(text)
      while (client.getIsLoading()) await new Promise((r) => setTimeout(r, 200))
    } catch (e) {
      error = e instanceof Error ? e.message : String(e)
    }
    error ??= runError
    const seconds = Math.round((Date.now() - started) / 1000)
    total += seconds
    const added = client.getMessages().slice(before + 1)
    const { body, answer, calls } = describe(added)
    // A conversation past the model's context (a long tool result) isn't the model's failure: the turn and
    // the rest of the run aren't counted.
    full = !!error && CONTEXT_FULL.test(error)
    const problems = full ? [] : check(answer, calls, error, weather, located)
    if (!full && noTools && calls.length)
      problems.push(`called ${calls.map((c) => c.name).join(", ")}`)
    summary.push(
      `| ${i + 1}. ${text} | ${calls.map((c) => c.name).join(", ") || "—"} | ${full ? "context full: not counted" : problems.length ? `✗ ${problems.join("; ")}` : "✓"} | ${seconds} s |`
    )
    log.push(
      `## Turn ${i + 1} (${seconds} s)`,
      "",
      `**You:** ${text}`,
      "",
      ...body
    )
    if (error) log.push(`**Error:** ${error}`, "")
    progress?.(
      `turn ${i + 1}: ${full ? "context full (not counted)" : problems.length ? problems.join("; ") : "ok"} (${seconds} s)${error ? ` ${error}` : ""}`
    )
  }
  await exa?.close?.()

  return [
    log[0],
    "",
    `${total} s in all.`,
    "",
    "| Turn | Tools | Answer | Time |",
    "|---|---|---|---|",
    ...summary,
    "",
    ...log.slice(2)
  ].join("\n")
}

/** An error that says the conversation is past the model's context window, as runtimes word it. */
const CONTEXT_FULL =
  /context (size|window)|maximum allowed is|exceeds the (maximum|max)|too many tokens/i

/**
 * A tool call. `at` is where it stands among the turn's parts, and `done` where its
 * result does: a call made in a later model step stands after that result, and one
 * made in the same step (a parallel batch) before it.
 */
type Call = {
  name: string
  args: string
  output?: unknown
  at: number
  done?: number
}

/** A turn's messages as markdown, its answer, and its tool calls. */
function describe(messages: Array<UIMessage>) {
  const body: Array<string> = []
  const calls: Array<Call> = []
  const byId = new Map<string, Call>()
  let answer = ""
  let at = 0
  for (const message of messages) {
    for (const part of message.parts) {
      at += 1
      if (part.type === "tool-result") {
        const call = byId.get(part.toolCallId)
        if (call) call.done ??= at
      } else if (part.type === "thinking") {
        body.push("**Notes:**", "", quote(part.content), "")
      } else if (part.type === "tool-call") {
        const call: Call = {
          name: part.name,
          args: part.arguments,
          output: part.output,
          at
        }
        calls.push(call)
        byId.set(part.id, call)
        const output = JSON.stringify(part.output ?? "")
        body.push(
          `**Tool:** \`${part.name}\` \`${part.arguments}\` → ${output.slice(0, 160)}${output.length > 160 ? "…" : ""}`,
          ""
        )
      } else if (part.type === "text" && message.role === "assistant") {
        answer = part.content
        body.push("**Answer:**", "", quote(answer), "")
      }
    }
  }
  return { body, answer, calls }
}

/** What's wrong with a turn's answer, if anything. */
function check(
  answer: string,
  calls: Array<Call>,
  error?: string,
  weather?: Array<string>,
  located?: boolean
) {
  const problems: Array<string> = []
  // The user's own place comes from the location tool: its answer, then, in a later step, the weather for it.
  // A weather call in the same step as the location call named its city before the location was known.
  if (located) {
    const found = calls.find(
      (call) =>
        call.name === LOCATION_TOOL && !!call.output && call.done !== undefined
    )
    const looked = calls.find((call) => call.name === WEATHER_TOOL)
    if (!found) problems.push("no location lookup")
    else if (looked && looked.at < found.done!)
      problems.push("weather before the location's answer")
  }
  // The weather looked up must be for each place asked about, and only those, every time.
  const places = calls
    .filter((call) => call.name === WEATHER_TOOL)
    .map((call) => placeOf(call.output))
  for (const asked of weather ?? [])
    if (!places.some((place) => place.includes(asked)))
      problems.push(`no weather for ${asked}`)
  for (const place of places)
    if (weather && !weather.some((asked) => place.includes(asked)))
      problems.push(`weather for "${place}"`)
  if (error) problems.push("error")
  if (!answer.trim()) problems.push("no answer")
  if (/^\s*[{[]|"action"\s*:/.test(answer)) problems.push("JSON answer")
  if (/Tasks Completed|Final Response|^\s*\**Notes\**:/im.test(answer))
    problems.push("scaffolding")
  // An answer about writing notes is about the draft's instruction, not the
  // user. ("It also notes the parade" is fine.)
  if (
    /working notes|(write|writing|wrote) (the |these |my |some )?notes|notes (for|to) (my|your)self|notes"? structure|own "?notes|notes for (responding|replying)/i.test(
      answer
    )
  )
    problems.push("answered the notes instruction")
  const seen = new Set<string>()
  for (const call of calls) {
    const key = `${call.name}:${sorted(call.args)}`
    if (seen.has(key)) problems.push(`repeated ${call.name}`)
    seen.add(key)
  }
  return problems
}

/** The place a weather result is for. */
function placeOf(output: unknown) {
  let value = output
  if (typeof value === "string") {
    try {
      value = JSON.parse(value)
    } catch {
      return ""
    }
  }
  return value && typeof value === "object" && "location" in value
    ? String(value.location)
    : ""
}

function sorted(args: string) {
  try {
    const value = JSON.parse(args || "{}") as Record<string, unknown>
    return JSON.stringify(Object.fromEntries(Object.entries(value).sort()))
  } catch {
    return args
  }
}

const quote = (text: string) =>
  text
    .trim()
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n")
