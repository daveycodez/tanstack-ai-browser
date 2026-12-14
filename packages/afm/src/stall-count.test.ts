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

// The native bridge ends a response that goes on using tokens with nothing added to it, and only that: a long answer
// or a large tool input grows as it's written.
test(
  "a response counts as stalled by its tokens without a change, not by its length or its wait for results",
  { skip: swiftc ? false : "needs swiftc (a Mac with Xcode)" },
  () => {
    const out = mkdtempSync(path.join(tmpdir(), "afm-stall-count-"))
    try {
      const binary = path.join(out, "check")
      // Through xcrun, which gives swiftc the SDK.
      execFileSync("xcrun", [
        "swiftc",
        path.join(root, "ios/Sources/AfmCore/StallCount.swift"),
        path.join(root, "ios/Tests/StallCountCheck/main.swift"),
        "-o",
        binary
      ])
      assert.equal(execFileSync(binary, { encoding: "utf8" }).trim(), "ok")
    } finally {
      rmSync(out, { recursive: true, force: true })
    }
  }
)
