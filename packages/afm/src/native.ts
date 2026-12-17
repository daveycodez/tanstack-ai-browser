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
  /**
   * Whether `toolCallingMode` holds the model to calling tools or not (iOS/macOS 27, as
   * `editsTranscript` says for a native side older than this flag), and
   * `submitToolResult` can change it for the rest of the response it resumes: a step
   * that made its calls under "required" goes on under "allowed". Before 27 the
   * framework has no tool-calling mode.
   */
  toolCallingModes?: boolean
  /** Whether `rewriteTurn` puts a tool's output back in its result's place (`outputs`). */
  rewritesToolOutputs?: boolean
  /** Whether the native side has `rewriteResponse`. */
  rewritesResponses?: boolean
  /**
   * Whether `rewriteResponse` also takes out the prompt the response answered, and
   * `rewriteTurn` takes `notes`. A native side that leaves that prompt in (an app
   * not yet rebuilt with this package's native code) is asked for the reply with
   * the message again, and the turn's end takes both prompts out.
   */
  removesAnsweredPrompts?: boolean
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
  | {
      type: "error"
      code: string
      message: string
      /** With the code "repeatedCalls": each different call of the batch once, in the order first made, and its tokens. */
      calls?: Array<{ id: string; name: string; arguments: string }>
      /** With "repeatedCalls", its tokens; with "cancelled", the tokens its pass had written when it was stopped. */
      usage?: NativeUsage
      /**
       * With the code "cancelled": the tool calls the response was writing when it was stopped, each one's name, the
       * start of its arguments and their whole length so far (iOS/macOS 27). Not in every host's native side.
       */
      writing?: Array<{ name: string; arguments?: string; length: number }>
      /**
       * The framework's error as an NSError: its domain and code, and the errors under it, outermost first. With the
       * code "systemError", an error that is none of the framework's own cases (a failure of the system's model
       * service, as Apple's generic "LanguageModelError error -1"). Not in every host's native side.
       */
      domain?: string
      errorCode?: number
      underlying?: Array<{ domain: string; code: number }>
    }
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
      /**
       * How many calls in a row may repeat earlier ones of the same batch (name and arguments) while the model
       * writes it, before the response ends with the error code "repeatedCalls" and its different `calls`. Left out,
       * it goes on until the context is full. Not in every host's native side.
       */
      maximumRepeatedCalls?: number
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
   *
   * `outputs` (`availability().rewritesToolOutputs`): by call id, a tool's output as the
   * tool gave it, for a result that went into the session with more after it (the notes
   * about it). With `outputs`, `prompts` can be 0: a turn that began with a tool's results.
   */
  rewriteTurn?(options: {
    sessionId: string
    prompts: number
    prompt?: string
    outputs?: Record<string, string>
    /** How many responses just before the turn's first prompt are its notes (see `rewriteResponse`). */
    notes?: number
  }): Promise<void>
  /**
   * A session's last response becomes `text`, and the prompt it answers is taken out
   * (`availability().removesAnsweredPrompts`), between responses: a structured answer
   * as the text it holds, standing as the model's own turn with no prompt of its own.
   * Not in every host's native side.
   */
  rewriteResponse?(options: { sessionId: string; text: string }): Promise<void>
  /** A tool's result: the session's waiting call returns it, and the response goes on. */
  submitToolResult(options: {
    sessionId: string
    callId: string
    output: string
    /**
     * The mode the response goes on in, from its pass that reads the results
     * (`availability().toolCallingModes`): the step's that resumes it.
     */
    toolCallingMode?: "allowed" | "required" | "disallowed"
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
  rewriteResponse: async (options) =>
    (await capacitor()).plugin.rewriteResponse?.(options),
  cancel: async (options) => (await capacitor()).plugin.cancel(options),
  deleteSession: async (options) =>
    (await capacitor()).plugin.deleteSession(options),
  addListener: async (name, listener) =>
    (await capacitor()).plugin.addListener(name, listener)
}
