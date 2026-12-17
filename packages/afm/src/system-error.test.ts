import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readdirSync, rmSync } from "node:fs"
import { release, tmpdir } from "node:os"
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
// FoundationModels, which the check runs against, is in macOS 26 (Darwin 25) and later.
const runs =
  process.platform === "darwin" && Number(release().split(".")[0]) >= 25

// The native bridge names an error that is none of the framework's own cases "systemError", with the errors under it,
// and keeps every case's own name, whichever domain it bridges to.
test(
  "a response's system errors are told from the framework's own cases",
  {
    skip:
      swiftc && runs ? false : "needs swiftc and macOS 26 (a Mac with Xcode)"
  },
  () => {
    const out = mkdtempSync(path.join(tmpdir(), "afm-system-error-"))
    try {
      const binary = path.join(out, "check")
      const core = path.join(root, "ios/Sources/AfmCore")
      // Through xcrun, which gives swiftc the SDK.
      execFileSync(
        "xcrun",
        [
          "swiftc",
          ...readdirSync(core)
            .filter((file) => file.endsWith(".swift"))
            .map((file) => path.join(core, file)),
          path.join(root, "ios/Tests/SystemErrorCheck/main.swift"),
          "-o",
          binary
        ],
        { stdio: "pipe" }
      )
      assert.equal(execFileSync(binary, { encoding: "utf8" }).trim(), "ok")
    } finally {
      rmSync(out, { recursive: true, force: true })
    }
  }
)
