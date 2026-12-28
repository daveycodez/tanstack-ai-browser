import assert from "node:assert/strict"
import { test } from "node:test"

import { PreTrainedTokenizer, Tensor } from "@huggingface/transformers"

import { TransformersJsWorkerHandler } from "./handler.js"
import type { WorkerReply } from "./protocol.js"
import { toolCallReader } from "./tool-calls.js"

type Streamer = { put(value: Array<Array<bigint>>): void; end(): void }
/** `streamer` is left out of a prompt pass. */
type Generate = { input_ids: Tensor; streamer?: Streamer; past_key_values?: unknown }

const EOS = "<|im_end|>"

/** Each byte as byte-level BPE writes it (GPT-2's table: printable ones as themselves, the rest from U+0100). */
const BYTES = (() => {
  const printable = (byte: number) => (byte >= 33 && byte <= 126) || (byte >= 161 && byte <= 172) || byte >= 174
  let next = 256
  return Array.from({ length: 256 }, (_, byte) => String.fromCharCode(printable(byte) ? byte : next++))
})()

/**
 * A tokenizer like LFM3's: byte-level BPE, words written with the space
 * before them (` '` is one token), and a config that doesn't say whether to
 * clean up spaces when decoding.
 */
function byteLevelTokenizer(config: Record<string, unknown> = {}) {
  const space = BYTES[32]
  const merges = ["'", "!", ".", ","].map((mark) => `${space} ${mark}`)
  const vocab = Object.fromEntries([...BYTES, ...merges.map((merge) => merge.replace(" ", ""))].map((token, id) => [token, id]))
  const end = { id: Object.keys(vocab).length, content: EOS, single_word: false, lstrip: false, rstrip: false, normalized: false, special: true }
  const byteLevel = { type: "ByteLevel", add_prefix_space: false, trim_offsets: true, use_regex: true }
  return new PreTrainedTokenizer(
    {
      version: "1.0",
      added_tokens: [end],
      normalizer: null,
      pre_tokenizer: byteLevel,
      post_processor: null,
      decoder: byteLevel,
      model: { type: "BPE", dropout: null, unk_token: null, continuing_subword_prefix: null, end_of_word_suffix: null, vocab, merges }
    },
    { eos_token: EOS, chat_template: "{% for message in messages %}{{ message.content }}{% endfor %}", ...config }
  )
}

/** A handler holding `tokenizer` and a stand-in for the model, whose `generate()` is the test's. */
function handlerWith(tokenizer: PreTrainedTokenizer, generate: (settings: Generate) => unknown, onText?: (piece: string) => void) {
  let text = ""
  let finish: (reply: WorkerReply) => void = () => undefined
  const handler = new TransformersJsWorkerHandler((reply) => {
    if (reply.status === "update") {
      text += reply.output
      onText?.(reply.output)
    } else finish(reply)
  })
  const model = { sessions: {}, generation_config: { eos_token_id: tokenizer.eos_token_id }, generate: async (settings: Generate) => generate(settings) }
  Object.assign(handler, { loaded: { tokenizer, processor: null, model }, stopping: { interrupted: false, reset: () => undefined, interrupt: () => undefined } })
  return async (content: string) => {
    text = ""
    const done = new Promise<WorkerReply>((resolve) => (finish = resolve))
    handler.onmessage({ data: { type: "generate", messages: [{ role: "user", content }], options: { max_new_tokens: 1000 } } as never })
    const reply = await done
    assert.equal(reply.status, "complete", JSON.stringify(reply))
    return text
  }
}

/** Writes `reply` as generate() does: the prompt to the streamer first, then a token at a time. */
function write(tokenizer: PreTrainedTokenizer, { input_ids, streamer }: Generate, reply: string) {
  const prompt = Array.from(input_ids.data as BigInt64Array)
  const ids = tokenizer.encode(reply + EOS, { add_special_tokens: false }).map(BigInt)
  streamer?.put([prompt])
  for (const id of ids) streamer?.put([[id]])
  streamer?.end()
  const sequence = [...prompt, ...ids]
  return {
    sequences: new Tensor("int64", BigInt64Array.from(sequence), [1, sequence.length]),
    past_key_values: { get_seq_length: () => sequence.length - 1, dispose: async () => undefined }
  }
}

test("a streamed reply keeps every character: spaces before punctuation and quotes, characters of several tokens", async () => {
  const replies = [
    "const mode = 'strict'",
    "a !== b && !done",
    "<|tool_call_start|>[search(types=['artifact', 'sorcery', 'creature'])]<|tool_call_end|>",
    "Wait . . . what ? It 's done , I 'm sure\n\n\tGrüße 你好 🫨"
  ]
  // LFM3's configs leave the cleanup out; LFM2.5-VL 450M's turns it on.
  for (const config of [{}, { clean_up_tokenization_spaces: true }]) {
    const tokenizer = byteLevelTokenizer(config)
    for (const reply of replies) assert.equal(await handlerWith(tokenizer, (settings) => write(tokenizer, settings, reply))("Hi"), reply)
  }
})

test("a bare tool call is read from the pieces TextStreamer sends it in", async () => {
  const tokenizer = byteLevelTokenizer()
  const reader = toolCallReader(new Set(["search"]))
  let shown = ""
  await handlerWith(tokenizer, (settings) => write(tokenizer, settings, 'Sure. [search(q="abc")]'), (piece) => (shown += reader.push(piece)))("Hi")
  assert.equal(shown, "Sure. ")
  assert.deepEqual(reader.call, { name: "search", arguments: { q: "abc" } })
})

test("a reused cache the model fails on: the reply is generated again without it, and the prompt stays out of it", async () => {
  const tokenizer = byteLevelTokenizer()
  let failed = 0
  const ask = handlerWith(tokenizer, (settings) => {
    if (settings.past_key_values) {
      // As generate() does: the streamer has the prompt before the model runs.
      settings.streamer?.put([Array.from(settings.input_ids.data as BigInt64Array)])
      failed++
      throw new Error("no such cache")
    }
    return write(tokenizer, settings, "Fine.")
  })
  assert.equal(await ask("Hi"), "Fine.")
  // Its prompt continues the first one's tokens, so the cache is reused.
  assert.equal(await ask(`HiFine.${EOS}Go on`), "Fine.")
  assert.equal(failed, 1)
})

test("a prompt the model can't read in passes: read again whole, without a cache, and the passes' cache is freed", async () => {
  const tokenizer = byteLevelTokenizer()
  const prompt = "a".repeat(200)
  // The first pass fails, or generate() does on the cache that pass left.
  for (const firstPassFails of [true, false]) {
    const calls: Array<{ tokens: number; cached: boolean }> = []
    let disposed = 0
    const ask = handlerWith(tokenizer, (settings) => {
      const tokens = settings.input_ids.dims.at(-1) as number
      calls.push({ tokens, cached: !!settings.past_key_values })
      if (settings.past_key_values || (firstPassFails && !settings.streamer)) throw new Error("no such cache")
      if (settings.streamer) return write(tokenizer, settings, "Fine.")
      return { past_key_values: { get_seq_length: () => tokens, dispose: async () => void disposed++ } }
    })
    assert.equal(await ask(prompt), "Fine.")
    assert.deepEqual(calls, [
      { tokens: 128, cached: false },
      ...(firstPassFails ? [] : [{ tokens: 200, cached: true }]),
      { tokens: 200, cached: false }
    ])
    assert.equal(disposed, firstPassFails ? 0 : 1)
  }
})

test("a prompt that fails whole isn't tried again", async () => {
  let calls = 0
  const ask = handlerWith(byteLevelTokenizer(), () => {
    calls++
    throw new Error("out of memory")
  })
  await assert.rejects(ask("Hi"), /out of memory/)
  assert.equal(calls, 1)
})

test("a prompt read whole because its pass left no usable cache isn't read whole again when that fails", async () => {
  const tokenizer = byteLevelTokenizer()
  // The pass returns no cache, or one that doesn't hold its tokens.
  for (const past_key_values of [undefined, { get_seq_length: () => 1, dispose: async () => undefined }]) {
    const calls: Array<number> = []
    const ask = handlerWith(tokenizer, (settings) => {
      calls.push(settings.input_ids.dims.at(-1) as number)
      if (!settings.streamer) return { past_key_values }
      throw new Error("out of memory")
    })
    await assert.rejects(ask("a".repeat(200)), /out of memory/)
    assert.deepEqual(calls, [128, 200])
  }
})
