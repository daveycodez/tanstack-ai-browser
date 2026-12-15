import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..")
const swiftc = (() => {
  try {
    return execFileSync("xcrun", ["--find", "swiftc"], {
      encoding: "utf8"
    }).trim()
  } catch {
    return undefined
  }
})()

// The native bridge ends a response that makes the same calls over and over in one batch, and only that: many calls
// with inputs of their own, or a large input, aren't repeats.
test(
  "a batch's repeated calls are those since its last new one",
  { skip: swiftc ? false : "needs swiftc (a Mac with Xcode)" },
  () => {
    const out = mkdtempSync(path.join(tmpdir(), "afm-repeated-calls-"))
    try {
      const binary = path.join(out, "check")
      // Through xcrun, which gives swiftc the SDK.
      execFileSync("xcrun", [
        "swiftc",
        path.join(root, "ios/Sources/AfmCore/RepeatedCalls.swift"),
        path.join(root, "ios/Tests/RepeatedCallsCheck/main.swift"),
        "-o",
        binary
      ])
      assert.equal(execFileSync(binary, { encoding: "utf8" }).trim(), "ok")
    } finally {
      rmSync(out, { recursive: true, force: true })
    }
  }
)
