import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { test } from "node:test"

import type { TextOptions } from "@tanstack/ai"

import { afmText } from "./adapter.js"
import type { AfmNative } from "./native.js"

/** The Electron addon (the Swift bridge, Apple's schema builder in it): on a Mac only. */
const addon = (() => {
  if (process.platform !== "darwin") return undefined
  try {
    return createRequire(import.meta.url)("../electron/afm.node") as {
      call(method: string, json: string): string
    }
  } catch {
    return undefined
  }
})()

const noop = () => undefined

test(
  "before iOS/macOS 27, the schemas a tool that takes no arguments gets build in Apple's GenerationSchema, a root $ref's too",
  { skip: !addon && "needs the Electron addon on a Mac" },
  async (t) => {
    // The addon loads from macOS 13, and makes sessions from macOS 26: before, its availability says `unsupportedOS`.
    const availability = JSON.parse(addon!.call("availability", "{}")) as {
      result?: { reason?: string }
    }
    if (availability.result?.reason === "unsupportedOS") {
      t.skip("the addon makes no sessions before macOS 26")
      return
    }
    const created: Array<string> = []
    // Before iOS/macOS 27 as the adapter sees it (no tool-calling modes), with sessions made by the real bridge.
    const native = {
      availability: async () => ({ available: true, contextSize: 4096 }),
      addListener: async () => ({ remove: async () => undefined }),
      createSession: async (options: { sessionId: string }) => {
        const reply = JSON.parse(
          addon!.call("createSession", JSON.stringify(options))
        ) as { error?: string }
        if (reply.error) throw new Error(reply.error)
        created.push(options.sessionId)
        // A session made is all this checks: it answers nothing.
        throw Object.assign(new Error("made"), { code: "made" })
      },
      deleteSession: async (options: { sessionId: string }) => {
        addon!.call("deleteSession", JSON.stringify(options))
      }
    } as unknown as AfmNative
    for (const inputSchema of [
      { type: "object", properties: {} },
      {
        $ref: "#/$defs/Empty",
        $defs: { Empty: { type: "object", properties: {} } }
      }
    ]) {
      const chunks: Array<{ type: string; error?: { message?: string } }> = []
      for await (const chunk of afmText({ native }).chatStream({
        model: "system",
        logger: { request: noop, provider: noop, errors: noop, warn: noop },
        threadId: `schema-${created.length}`,
        messages: [{ role: "user", content: "Hi" }],
        tools: [
          { name: "lookupCards", description: "lookupCards", inputSchema }
        ]
      } as unknown as TextOptions))
        chunks.push(chunk as never)
      const error = chunks.at(-1)?.error?.message
      assert.equal(error, "made", `${JSON.stringify(inputSchema)}: ${error}`)
    }
    for (const sessionId of created)
      addon!.call("deleteSession", JSON.stringify({ sessionId }))
  }
)
