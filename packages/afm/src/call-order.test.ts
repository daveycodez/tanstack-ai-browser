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

// The native bridge (Capacitor and Electron alike) reports a turn's tool calls in the order the model wrote them,
// not the order the framework started their tools in: it runs them at once. On a Mac, "add a lightning bolt, then
// remove it again" reported the remove first 4 times in 9 before; 0 in 6 after.
test(
  "a batch of tool calls is reported in the order the model wrote them",
  { skip: swiftc ? false : "needs swiftc (a Mac with Xcode)" },
  () => {
    const out = mkdtempSync(path.join(tmpdir(), "afm-call-order-"))
    try {
      const binary = path.join(out, "check")
      // Through xcrun, which gives swiftc the SDK.
      execFileSync("xcrun", [
        "swiftc",
        path.join(root, "ios/Sources/AfmCore/CallOrder.swift"),
        path.join(root, "ios/Tests/CallOrderCheck/main.swift"),
        "-o",
        binary
      ])
      assert.equal(execFileSync(binary, { encoding: "utf8" }).trim(), "ok")
    } finally {
      rmSync(out, { recursive: true, force: true })
    }
  }
)
