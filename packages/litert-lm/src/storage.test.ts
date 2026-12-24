import assert from "node:assert/strict"
import { beforeEach, test } from "node:test"

import {
  downloadFile,
  MODEL_CACHE,
  readFile,
  removeFile,
  storedFile
} from "./storage.js"
import type { StorageEnvironment } from "./storage.js"

const MODEL = "owner/model"
const FILE = {
  url: "https://huggingface.co/owner/model/resolve/abc123/model.litertlm"
}

/** Whether a stored URL answers a request, as Cache Storage's `ignoreSearch` has it. */
const matches = (url: string, request: string, options?: CacheQueryOptions) =>
  options?.ignoreSearch
    ? url.split("?")[0] === request.split("?")[0]
    : url === request

/** Cache Storage in memory: an entry appears once its body has been read whole. */
class FakeCaches {
  opened: Array<string> = []
  entries = new Map<string, { bytes: Uint8Array; headers: Headers }>()
  async open(name: string) {
    this.opened.push(name)
    const entries = this.entries
    return {
      async match(request: string) {
        const entry = entries.get(request)
        return entry
          ? new Response(entry.bytes.slice(), { headers: entry.headers })
          : undefined
      },
      async put(request: string, response: Response) {
        const bytes = new Uint8Array(await response.arrayBuffer())
        entries.set(request, { bytes, headers: response.headers })
      },
      async keys(request: string, options?: CacheQueryOptions) {
        return [...entries.keys()]
          .filter((url) => matches(url, request, options))
          .map((url) => new Request(url))
      },
      async delete(request: string, options?: CacheQueryOptions) {
        const found = [...entries.keys()].filter((url) =>
          matches(url, request, options)
        )
        for (const url of found) entries.delete(url)
        return found.length > 0
      }
    } as unknown as Cache
  }
}

let caches: FakeCaches
/** The model files stored, with or without a record that leads to them. */
const files = () =>
  [...caches.entries.keys()].filter(
    (url) => !url.startsWith("https://litert-lm.invalid/")
  )
let requests: Array<{ url: string; init: RequestInit | undefined }>
let answer: () => Response

const env = (): StorageEnvironment => ({
  caches,
  fetch: async (url, init) => {
    requests.push({ url, init })
    return answer()
  }
})

/** A response of `chunks` chunks of ten bytes each. */
const body = (
  chunks: number,
  headers: Record<string, string> = { "Content-Length": String(chunks * 10) }
) =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < chunks; i++)
          controller.enqueue(new Uint8Array(10).fill(i + 1))
        controller.close()
      }
    }),
    { headers }
  )

beforeEach(() => {
  caches = new FakeCaches()
  requests = []
  answer = () => body(4)
})

test("a download is stored under its URL, with what the name resolved to beside it", async () => {
  const heard: Array<number> = []
  assert.equal(await storedFile(MODEL, env()), undefined)
  await downloadFile(
    MODEL,
    FILE,
    { onProgress: (value) => heard.push(value) },
    env()
  )
  assert.deepEqual(heard, [0.25, 0.5, 0.75, 0.999])
  assert.deepEqual(await storedFile(MODEL, env()), { url: FILE.url, size: 40 })
  assert.ok(caches.opened.every((name) => name === MODEL_CACHE))
  const stream = await readFile(FILE, env())
  assert.equal((await new Response(stream).arrayBuffer()).byteLength, 40)
})

test("progress goes by the file's known size where the server gives none", async () => {
  answer = () => body(2, {})
  const heard: Array<number> = []
  await downloadFile(
    MODEL,
    { ...FILE, size: 20 },
    { onProgress: (value) => heard.push(value) },
    env()
  )
  assert.deepEqual(heard, [0.5, 0.999])
  const silent: Array<number> = []
  await downloadFile(
    "owner/other",
    { url: "https://example.com/other.litertlm" },
    { onProgress: (value) => silent.push(value) },
    env()
  )
  assert.deepEqual(silent, [])
})

test("an access token goes with the request and isn't stored", async () => {
  await downloadFile(MODEL, FILE, { accessToken: "hf_user" }, env())
  assert.deepEqual(requests[0].init?.headers, {
    Authorization: "Bearer hf_user"
  })
  for (const entry of caches.entries.values()) {
    assert.ok(!new TextDecoder().decode(entry.bytes).includes("hf_user"))
    assert.equal(entry.headers.get("Authorization"), null)
  }
})

test("a refused download fails with a code and stores nothing", async () => {
  answer = () => new Response("no", { status: 403 })
  await assert.rejects(
    downloadFile(MODEL, FILE, {}, env()),
    (error: { code?: string; message: string }) =>
      error.code === "unauthorized" && /gated/.test(error.message)
  )
  answer = () => new Response("gone", { status: 500 })
  await assert.rejects(
    downloadFile(MODEL, FILE, {}, env()),
    (error: { code?: string }) => error.code === "download-failed"
  )
  assert.equal(caches.entries.size, 0)
  assert.equal(await storedFile(MODEL, env()), undefined)
})

test("a download whose bytes can't be stored fails, and the model isn't stored", async () => {
  const failing: StorageEnvironment = {
    fetch: env().fetch,
    caches: {
      open: async () =>
        ({
          match: async () => undefined,
          put: async () => {
            throw new DOMException("no room", "QuotaExceededError")
          },
          delete: async () => false
        }) as unknown as Cache
    }
  }
  await assert.rejects(
    downloadFile(MODEL, FILE, {}, failing),
    (error: { code?: string }) => error.code === "storage-full"
  )
})

test("a model whose file is gone isn't stored, whatever its record says", async () => {
  await downloadFile(MODEL, FILE, {}, env())
  caches.entries.delete(FILE.url)
  assert.equal(await storedFile(MODEL, env()), undefined)
  assert.equal(await readFile(FILE, env()), undefined)
})

test("removing a model removes its file", async () => {
  await downloadFile(MODEL, FILE, {}, env())
  assert.equal(await removeFile(MODEL, env()), true)
  assert.deepEqual(files(), [])
  assert.equal(await storedFile(MODEL, env()), undefined)
  assert.equal(await removeFile(MODEL, env()), false)
})

test("removing a model removes the files earlier versions stored for a backend too", async () => {
  // Earlier versions kept a file per backend, under a record that named it.
  const store = (model: string, query: string, url: string) => {
    const headers = new Headers()
    const bytes = (value: string) => new TextEncoder().encode(value)
    caches.entries.set(url, { bytes: bytes("weights"), headers })
    caches.entries.set(
      `https://litert-lm.invalid/resolved/${encodeURIComponent(model)}${query}`,
      { bytes: bytes(JSON.stringify({ url })), headers }
    )
  }
  store(MODEL, "?backend=1", "https://huggingface.co/a-gpu.litertlm")
  store(MODEL, "?backend=3", "https://huggingface.co/a.litertlm")
  store("owner/model-2", "?backend=3", "https://huggingface.co/b.litertlm")
  assert.equal(await removeFile(MODEL, env()), true)
  assert.deepEqual(files(), ["https://huggingface.co/b.litertlm"])
  assert.equal(await removeFile(MODEL, env()), false)
})

/** Cache Storage as a removal has it when a download of `file` ends right after the removal's `step`th step. */
const downloadEndsAfter = (
  step: number,
  file: { url: string }
): StorageEnvironment => {
  let steps = 0
  const then =
    <T>(run: (...asked: Array<never>) => Promise<T>) =>
    async (...asked: Array<never>) => {
      const result = await run(...asked)
      if (++steps === step) await downloadFile(MODEL, file, {}, env())
      return result
    }
  return {
    ...env(),
    caches: {
      open: async (name) => {
        const cache = await caches.open(name)
        return {
          keys: then(cache.keys),
          match: then(cache.match),
          delete: then(cache.delete)
        } as unknown as Cache
      }
    }
  }
}

test("a download that ends while its model is being removed stays whole", async () => {
  // The removal has looked for records and found none when the download ends.
  assert.equal(await removeFile(MODEL, downloadEndsAfter(1, FILE)), false)
  assert.equal((await storedFile(MODEL, env()))?.url, FILE.url)
  assert.equal(await removeFile(MODEL, env()), true)
  assert.deepEqual(files(), [])
})

test("a download that ends at any step of a removal leaves no file the next removal can't find", async () => {
  const newer = { url: FILE.url.replace("abc123", "def456") }
  for (const file of [FILE, newer])
    for (const step of [1, 2, 3]) {
      // The model's record is there and its file isn't: why it's downloaded again.
      caches = new FakeCaches()
      await downloadFile(MODEL, FILE, {}, env())
      caches.entries.delete(FILE.url)
      await removeFile(MODEL, downloadEndsAfter(step, file))
      const stored = await storedFile(MODEL, env())
      const at = `${file.url}, step ${step}`
      assert.deepEqual(files(), stored ? [stored.url] : [], at)
      // Once the removal has deleted its file, the download's is a new one, and stays.
      if (step === 3) assert.equal(stored?.url, file.url, at)
      await removeFile(MODEL, env())
      assert.deepEqual(files(), [], at)
    }
})

test("without Cache Storage nothing is stored, and a download says so", async () => {
  assert.equal(await storedFile(MODEL, undefined), undefined)
  assert.equal(await removeFile(MODEL, undefined), false)
  // (Node has no `caches`: the default environment is none.)
  await assert.rejects(
    downloadFile(MODEL, FILE),
    (error: { code?: string }) => error.code === "unavailable"
  )
})
