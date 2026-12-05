/**
 * The native side of the adapter: Apple's Foundation Models framework, reached
 * through the Capacitor plugin on iOS (ios/Sources), or the Electron main
 * process (`serveAfm()`, whose preload puts it at `window.afm`). Any host can
 * stand in for them by implementing `AfmNative`.
 */
import type { PluginListenerHandle } from "@capacitor/core"

/** Why the model can't run: Apple's reasons, or an OS before 26. */
export type UnavailableReason =
  | "deviceNotEligible"
  | "appleIntelligenceNotEnabled"
  | "modelNotReady"
  | "unsupportedOS"
  | "unavailable"

export type NativeAvailability = {
  available: boolean
  reason?: UnavailableReason
  /** Tokens a session holds. */
  contextSize?: number
  /** Which Apple model runs, when it can (see system-language-model.ts): a key per branch of Apple's check. */
  variant?: "core3" | "coreAdvanced3" | "core2_1" | "core2"
  /** A 27 variant the bridge has no key for: its display name. */
  variantName?: string
  /**
   * Whether a session's own conversation can be changed: iOS/macOS 27, where what
   * the session read before the change stays cached. Before, another session takes
   * its place, which reads the conversation again: the adapter then leaves a turn's
   * notes in the session until one is made anyway.
   */
  editsTranscript?: boolean
  /** Whether a response can be ended at its tool calls (`finishToolCalls`). */
  stopsAtToolCalls?: boolean
  /** Whether `finishToolCalls` puts a result's `arguments` in its call's place in the conversation. */
  rewritesToolCalls?: boolean
}

/**
 * A schema as the framework takes it: JSON Schema read into an ordered form
 * (`schema.ts`), properties in the order given, and named definitions for
 * `reference`s.
 */
export type NativeSchema =
  | {
      kind: "object"
      name: string
      description?: string
      properties: Array<NativeProperty>
    }
  | {
      kind: "array"
      items: NativeSchema
      minimumElements?: number
      maximumElements?: number
    }
  | { kind: "string"; choices?: Array<string>; constant?: string }
  | { kind: "integer" | "number"; minimum?: number; maximum?: number }
  | { kind: "boolean" }
  | { kind: "null" }
  | {
      kind: "anyOf"
      name: string
      description?: string
      choices: Array<NativeSchema>
    }
  | { kind: "reference"; name: string }

export type NativeProperty = {
  name: string
  description?: string
  optional: boolean
  schema: NativeSchema
}

/** A root schema and the definitions its references name. */
export type NativeGenerationSchema = {
  root: NativeSchema
  definitions: Array<NativeSchema>
}

export type NativeTool = {
  name: string
  description: string
  parameters: NativeGenerationSchema
}

/** A message of the conversation a session starts from. */
export type NativeMessage =
  | { role: "user"; text: string }
  | {
      role: "assistant"
      text: string
      toolCalls?: Array<{ id: string; name: string; arguments: string }>
    }
  | { role: "tool"; toolCallId: string; name: string; text: string }

/**
 * The tokens of one pass of the model: a `toolCalls` event's for the pass that
 * made the calls, `done`'s for the last. `cachedTokens` only where the
 * framework counts it right: for a session without tools. Before iOS/macOS
 * 27, where the framework reports no tokens, the native side counts them from
 * the transcript: with the model's own count from 26.4, else an estimate
 * (`estimated`).
 */
export type NativeUsage = {
  inputTokens: number
  cachedTokens?: number
  outputTokens: number
  estimated?: boolean
}

/** What a session sends while it responds, for the `turn` of the `respond` call. */
export type NativeEvent = { sessionId: string; turn: number } & (
  | { type: "delta"; text: string }
  | {
      type: "toolCalls"
      calls: Array<{ id: string; name: string; arguments: string }>
      usage?: NativeUsage
    }
  | { type: "done"; text: string; usage?: NativeUsage }
  | { type: "error"; code: string; message: string }
  /** The response was ended at its tool calls (`finishToolCalls`): their results are in the session's conversation, after them. */
  | { type: "stopped" }
)

/**
 * Apple's guardrails for the model: "default", or "permissiveContentTransformations",
 * which lets through text the default ones can block out of context (a card game's
 * "Searing Blood" or "Play with Fire").
 */
export type AfmGuardrails = "default" | "permissiveContentTransformations"

/**
 * How a response picks its tokens: "greedy" (always the likeliest, so the same
 * prompt gives the same answer), or random among the `topK` likeliest or those
 * within `topP` of the probability mass, with a `seed` to repeat it.
 */
export type AfmSampling =
  "greedy" | { topK: number; seed?: number } | { topP: number; seed?: number }

export interface AfmNative {
  availability(options?: {
    guardrails?: AfmGuardrails
  }): Promise<NativeAvailability>
  createSession(options: {
    sessionId: string
    instructions?: string
    tools: Array<NativeTool>
    messages: Array<NativeMessage>
    guardrails?: AfmGuardrails
    /** As a session whose own conversation can't be changed, whatever the OS: iOS/macOS 26's way, to try it on 27. */
    fixedTranscript?: boolean
  }): Promise<void>
  prewarm(options: { sessionId: string }): Promise<void>
  /** Prompts a session; the response comes as events. A `schema` holds the answer to it (JSON in `done`). */
  respond(options: {
    sessionId: string
    turn: number
    prompt: string
    options?: {
      temperature?: number
      maximumResponseTokens?: number
      /** Whether the model may call the session's tools, must, or mustn't (iOS/macOS 27). Left out, the framework decides. */
      toolCallingMode?: "allowed" | "required" | "disallowed"
      /** How the response picks its tokens. Left out, the framework's default. */
      sampling?: AfmSampling
      /** False: the schema stays out of the model's prompt (the framework still holds the answer to it). */
      includeSchemaInPrompt?: boolean
    }
    schema?: NativeGenerationSchema
  }): Promise<void>
  /**
   * Takes a session's last `entries` entries (prompts, responses) back out of its
   * conversation, between responses. From iOS/macOS 27 the session's own conversation
   * is changed, and what it read before those entries stays cached; before, a new
   * session takes its place and reads the conversation again. Not in every host's
   * native side.
   */
  trimTranscript?(options: {
    sessionId: string
    entries: number
  }): Promise<void>
  /**
   * After a thinking turn's reply: the turn's part of a session's conversation, from
   * the `prompts`-th last prompt on, becomes what a turn without thinking holds. That
   * is the user's message (`prompt`; none where it's left out), the turn's tool calls
   * and their results, and its last response: its other prompts and responses go.
   * Between responses. Not in every host's native side.
   */
  rewriteTurn?(options: {
    sessionId: string
    prompts: number
    prompt?: string
  }): Promise<void>
  /**
   * Ends a session's response at the tool calls it waits on, instead of returning their
   * results into it (`availability().stopsAtToolCalls`). A `stopped` event follows, with
   * the results in the conversation after the calls; the session's next prompt then
   * comes where the response would have gone on to its answer. Not in every host's
   * native side.
   *
   * `prompts` and `prompt`, where another session takes the session's place for it
   * (before iOS/macOS 27): the turn's last `prompts` prompts aren't in that session, and
   * `prompt` (the user's message) is where the first of them was; what they were
   * answered with stays.
   *
   * A result's `arguments` (JSON), where the tool was run with other arguments than the
   * model's (control-tokens.ts): its call holds them in the conversation, as the tool got them.
   */
  finishToolCalls?(options: {
    sessionId: string
    results: Array<{ callId: string; output: string; arguments?: string }>
    prompts?: number
    prompt?: string
  }): Promise<void>
  /** A tool's result: the session's waiting call returns it, and the response goes on. */
  submitToolResult(options: {
    sessionId: string
    callId: string
    output: string
  }): Promise<void>
  /** Stops a session's response. */
  cancel(options: { sessionId: string }): Promise<void>
  deleteSession(options: { sessionId: string }): Promise<void>
  addListener(
    eventName: "event",
    listener: (event: NativeEvent) => void
  ): Promise<PluginListenerHandle>
}

let loading: Promise<{ plugin: AfmNative }> | undefined
/**
 * The plugin, loading Capacitor on first use: pages elsewhere never load it.
 * It's wrapped: a Capacitor plugin answers every property, `then` too, so a
 * promise of the plugin itself would wait on it forever.
 */
const capacitor = () =>
  (loading ??= import("@capacitor/core").then(({ registerPlugin }) => ({
    plugin: registerPlugin<AfmNative>("Afm")
  })))

/**
 * The Capacitor plugin (iOS), loading Capacitor on its first call. Elsewhere
 * its calls reject: Capacitor has no web version of it.
 */
export const Afm: AfmNative = {
  availability: async (options) =>
    (await capacitor()).plugin.availability(options),
  createSession: async (options) =>
    (await capacitor()).plugin.createSession(options),
  prewarm: async (options) => (await capacitor()).plugin.prewarm(options),
  respond: async (options) => (await capacitor()).plugin.respond(options),
  submitToolResult: async (options) =>
    (await capacitor()).plugin.submitToolResult(options),
  trimTranscript: async (options) =>
    (await capacitor()).plugin.trimTranscript?.(options),
  rewriteTurn: async (options) =>
    (await capacitor()).plugin.rewriteTurn?.(options),
  finishToolCalls: async (options) =>
    (await capacitor()).plugin.finishToolCalls?.(options),
  cancel: async (options) => (await capacitor()).plugin.cancel(options),
  deleteSession: async (options) =>
    (await capacitor()).plugin.deleteSession(options),
  addListener: async (name, listener) =>
    (await capacitor()).plugin.addListener(name, listener)
}
