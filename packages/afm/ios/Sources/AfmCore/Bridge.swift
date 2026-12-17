import Foundation
import FoundationModels

/// Apple's on-device model for a JavaScript host: the Capacitor plugin on iOS, the
/// Electron addon on macOS. Calls and events are JSON-shaped dictionaries, so each host
/// only passes them through.
///
/// Tools are the framework's own: a session calls them in the middle of a response.
/// Each tool here stands in for one the JavaScript side runs. When the model calls
/// tools, the bridge sends a `toolCalls` event once every call of the model's batch
/// has started (the session's transcript lists the batch), and each call waits for
/// `submitToolResult`. The response then goes on where it was: the session keeps
/// everything it has read, and nothing is sent to it again.
///
/// Events, each with the `sessionId` and the `turn` of the `respond` call:
/// - `{ type: "delta", text }`: more of the response.
/// - `{ type: "toolCalls", calls: [{ id, name, arguments }], usage }`: `arguments` in
///   JSON, and the tokens of the pass of the model that made the calls (see `done`).
/// - `{ type: "done", text, usage }`: the response, and the tokens of its
///   last pass of the model (a response that called tools made one pass per batch of
///   calls, then the answer's): `inputTokens`, `outputTokens`, and `cachedTokens` only
///   for a session without tools (see `usage()`). On iOS/macOS 27 they're the
///   framework's counts. Before, the framework reports none, and they're counted from
///   the transcript: by the model from 26.4, else estimated, with `estimated: true`
///   (see `countedPass`).
/// - `{ type: "error", code, message }`. Code "length": a structured answer cut off by
///   `maximumResponseTokens` (see `run`). Code "repeatedCalls": a response that made
///   the same calls over and over (`maximumRepeatedCalls`, see `endRepeating`), with `calls`,
///   each different one once, and the `usage` up to there. Code "cancelled": a response
///   stopped by `cancel` or its session's end, with the `usage` of its pass so far (iOS/macOS
///   27) and `writing`, the calls it was writing then, if any (see `BridgeSession.cancel`).
///   Code "systemError": an error that is none of the framework's own cases (see `code`).
///   Any error from the framework has its `domain` and `errorCode` as an NSError, and
///   `underlying`, the errors under it (see `underlying`).
@available(iOS 26.0, macOS 26.0, *)
public final class AfmBridge: @unchecked Sendable {
    public typealias Emit = @Sendable ([String: Any]) -> Void

    private let emit: Emit
    private let lock = NSLock()
    private var sessions: [String: BridgeSession] = [:]

    public init(emit: @escaping Emit) {
        self.emit = emit
    }

    /// The model with the guardrails `options` names: "permissiveContentTransformations",
    /// or the default ones. Apple's default guardrails can block ordinary text that
    /// sounds unsafe out of context (a card game's "Searing Blood", "Play with Fire").
    static func model(_ options: [String: Any]) -> SystemLanguageModel {
        switch options["guardrails"] as? String {
        case "permissiveContentTransformations": return SystemLanguageModel(guardrails: .permissiveContentTransformations)
        default: return .default
        }
    }

    /// The JSON Schema the framework makes of a native schema (`{ schema }`), as the model
    /// reads it: to check what the framework keeps of what the adapter sends.
    public static func schemaJSON(_ options: [String: Any]) throws -> String {
        let schema = try Schema.generationSchema(options["schema"])
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        return String(data: try encoder.encode(schema), encoding: .utf8) ?? ""
    }

    /// Whether the model can run here, why not, the tokens a session holds, and which
    /// Apple model it is (see `variant`): the model with the guardrails `options` names.
    public static func availability(_ options: [String: Any] = [:]) -> [String: Any] {
        let model = model(options)
        var result: [String: Any]
        switch model.availability {
        case .available:
            result = ["available": true]
        case .unavailable(let reason):
            let name: String
            switch reason {
            case .deviceNotEligible: name = "deviceNotEligible"
            case .appleIntelligenceNotEnabled: name = "appleIntelligenceNotEnabled"
            case .modelNotReady: name = "modelNotReady"
            @unknown default: name = "unavailable"
            }
            result = ["available": false, "reason": name]
        }
        // (Back-deployed: readable from iOS/macOS 26.0.)
        result["contextSize"] = model.contextSize
        // A session's own transcript can be changed from iOS/macOS 27 (see `BridgeSession.setTranscript`).
        if #available(iOS 27.0, macOS 27.0, *) { result["editsTranscript"] = true }
        // `toolCallingMode` holds the model to calling tools or not (iOS/macOS 27), and
        // `submitToolResult` can change it for the rest of the response it resumes.
        if #available(iOS 27.0, macOS 27.0, *) { result["toolCallingModes"] = true }
        // `rewriteTurn` puts a tool's output back in its result's place (`outputs`).
        result["rewritesToolOutputs"] = true
        // `rewriteResponse` sets a session's last response.
        result["rewritesResponses"] = true
        // `rewriteResponse` also takes out the prompt that response answered, and `rewriteTurn` takes `notes`.
        result["removesAnsweredPrompts"] = true
        if result["available"] as? Bool == true { result.merge(variant()) { _, new in new } }
        return result
    }

    /// Which Apple model runs here, checked as Apple's guide "Detecting available Apple
    /// Foundation Models" says: its variant from iOS/macOS 27, otherwise the OS version
    /// (AFM 2.1 Core from 26.4, AFM 2 Core before). `variant` is a stable key (core3,
    /// coreAdvanced3, core2_1, core2); a 27 variant the bridge doesn't know comes as
    /// `variantName`, its display name. (Apple's check names iPadOS too; Swift's availability
    /// reads iPadOS as iOS, and warns at the name.)
    static func variant() -> [String: String] {
        if #available(iOS 27.0, macOS 27.0, visionOS 27.0, *) {
            let variant = SystemLanguageModel.default.variant
            switch variant {
            case .core3: return ["variant": "core3"]
            case .coreAdvanced3: return ["variant": "coreAdvanced3"]
            default: return ["variantName": variant.displayName]
            }
        } else if #available(iOS 26.4, macOS 26.4, visionOS 26.4, *) {
            return ["variant": "core2_1"]
        } else {
            return ["variant": "core2"]
        }
    }

    /// Starts a session: `sessionId`, `instructions`, `tools` ([{ name, description,
    /// parameters }]), `messages`, the conversation it starts from, and `guardrails`
    /// ("default" or "permissiveContentTransformations"). A session with the same id
    /// is ended first.
    public func createSession(_ options: [String: Any]) throws {
        let id = try Self.string(options, "sessionId")
        deleteSession(id)
        let state = BridgeSession(id: id, emit: emit)
        let tools = try (options["tools"] as? [Any] ?? []).map { item -> BridgedTool in
            let spec = try Schema.object(item, "tool")
            return BridgedTool(
                name: spec["name"] as? String ?? "",
                description: spec["description"] as? String ?? "",
                parameters: try Schema.generationSchema(spec["parameters"]),
                state: state
            )
        }
        let transcript = try Conversation.transcript(
            instructions: options["instructions"] as? String,
            tools: tools.map { Transcript.ToolDefinition(tool: $0) },
            messages: options["messages"] as? [Any] ?? []
        )
        state.model = Self.model(options)
        state.instructions = options["instructions"] as? String
        state.tools = tools
        state.session = state.makeSession(Array(transcript))
        // As a session whose own transcript can't be changed (before iOS/macOS 27), whatever the OS: to try that way on 27.
        state.fixed = options["fixedTranscript"] as? Bool ?? false
        state.hasTools = !tools.isEmpty
        state.toolTexts = tools.map { TokenEstimate.text(ofTool: $0.name, description: $0.description, parameters: $0.parameters) }
        state.permissive = (options["guardrails"] as? String) == "permissiveContentTransformations"
        lock.withLock { sessions[id] = state }
    }

    /// Loads the session's model ahead of its first prompt.
    public func prewarm(_ options: [String: Any]) throws {
        try session(options).session.prewarm()
    }

    /// Prompts a session (`sessionId`, `prompt`, `turn`, `options`: `temperature`,
    /// `maximumResponseTokens`, `includeSchemaInPrompt`). The response comes as events.
    /// With a `schema` (as tools' parameters take it), the answer is held to it, and
    /// `done` has it in JSON; `includeSchemaInPrompt` false leaves the schema out of the
    /// model's prompt (the framework still holds the answer to it).
    /// `maximumRepeatedCalls`: how many calls in a row may repeat earlier ones of their batch,
    /// before the response ends with code "repeatedCalls". Left out, it isn't ended.
    public func respond(_ options: [String: Any]) throws {
        let state = try session(options)
        let settings = options["options"] as? [String: Any] ?? [:]
        var generation = GenerationOptions(
            samplingMode: BridgeSession.sampling(settings["sampling"]),
            temperature: (settings["temperature"] as? NSNumber)?.doubleValue,
            maximumResponseTokens: (settings["maximumResponseTokens"] as? NSNumber)?.intValue
        )
        // Whether the model may call tools ("allowed"), must ("required") or
        // mustn't ("disallowed"): iOS/macOS 27. Left out, the framework decides. It's
        // the session's mode, not the response's options: a response's options hold for
        // every pass of the model, and "required" there makes it call a tool again after
        // every result, so the response never ends (see `BridgeProfile`).
        state.setToolCallingMode(settings["toolCallingMode"] as? String)
        let schema = try options["schema"].map(Schema.generationSchema)
        let include = settings["includeSchemaInPrompt"] as? Bool ?? true
        let repeats = (settings["maximumRepeatedCalls"] as? NSNumber)?.intValue
        try state.respond(prompt: options["prompt"] as? String ?? "", turn: options["turn"] as? Int ?? 0, options: generation, schema: schema, includeSchemaInPrompt: include, maximumRepeatedCalls: repeats)
    }

    /// Takes a session's last `entries` entries back out of its transcript (`sessionId`,
    /// `entries`), between responses (see `BridgeSession.setTranscript`).
    public func trimTranscript(_ options: [String: Any]) throws {
        try session(options).trim((options["entries"] as? NSNumber)?.intValue ?? 0)
    }

    /// After a thinking turn's reply: the turn's entries in a session's transcript
    /// (`sessionId`), from the `prompts`-th last prompt on, become what a turn without
    /// thinking holds: the user's message (`prompt`; none where it's left out), the
    /// turn's tool calls and their results, and its last response. Between responses
    /// (see `BridgeSession.setTranscript`).
    ///
    /// `outputs` ({ callId: output }): a tool's output as the tool gave it, for a result
    /// that went into the session with more after it (a thinking step's notes about it).
    /// With `outputs`, `prompts` can be 0: only those results change.
    ///
    /// `notes`: how many responses just before the turn's first prompt are the turn's
    /// notes (see `rewriteResponse`), and go with the rest of its thinking.
    public func rewriteTurn(_ options: [String: Any]) throws {
        let outputs = options["outputs"] as? [String: String] ?? [:]
        try session(options).rewriteTurn(prompts: (options["prompts"] as? NSNumber)?.intValue ?? 1, prompt: options["prompt"] as? String, outputs: outputs, notes: (options["notes"] as? NSNumber)?.intValue ?? 0)
    }

    /// A session's last response becomes `text` (`sessionId`, `text`), and the prompt it
    /// answers is taken out, between responses (see `BridgeSession.setTranscript`): a
    /// structured answer as the text it holds, standing as the model's own turn with no
    /// prompt of its own. The next prompt then follows it.
    public func rewriteResponse(_ options: [String: Any]) throws {
        try session(options).rewriteResponse(options["text"] as? String ?? "")
    }

    /// A tool's result (`sessionId`, `callId`, `output`): the waiting call returns it.
    /// With `toolCallingMode` ("allowed", "required" or "disallowed", iOS/macOS 27), the
    /// response goes on in that mode from its next pass of the model, the one that reads
    /// the results: a step that made its calls under "required" can go on under "allowed".
    public func submitToolResult(_ options: [String: Any]) throws {
        let state = try session(options)
        if let mode = options["toolCallingMode"] as? String { state.setToolCallingMode(mode) }
        try state.resolve(callId: try Self.string(options, "callId"), output: options["output"] as? String ?? "")
    }

    /// Stops a session's response; the session stays.
    public func cancel(_ options: [String: Any]) throws {
        try session(options).cancel()
    }

    /// Ends a session.
    public func deleteSession(_ id: String) {
        lock.withLock { sessions.removeValue(forKey: id) }?.cancel()
    }

    private func session(_ options: [String: Any]) throws -> BridgeSession {
        let id = try Self.string(options, "sessionId")
        guard let state = lock.withLock({ sessions[id] }) else {
            throw Schema.Unsupported(description: "No session \(id)")
        }
        return state
    }

    private static func string(_ options: [String: Any], _ key: String) throws -> String {
        guard let value = options[key] as? String else { throw Schema.Unsupported(description: "Missing \(key)") }
        return value
    }
}

/// A session and its response in progress, with the tool calls waiting for results.
@available(iOS 26.0, macOS 26.0, *)
final class BridgeSession: @unchecked Sendable {
    let id: String
    var session: LanguageModelSession!
    /// The session's model: it counts the session's tokens before iOS/macOS 27 (see `countedPass`).
    var model = SystemLanguageModel.default
    /// The session's instructions and tools, for the session that takes its place (see `setTranscript`).
    var instructions: String?
    var tools: [BridgedTool] = []
    /// The tool-calling mode the session's model is held to now (iOS/macOS 27, see `BridgeProfile`).
    private var toolCallingMode: String?
    /// As before iOS/macOS 27 whatever the OS: the session's own transcript isn't changed (see `inPlace`).
    var fixed = false
    var hasTools = false
    /// Each tool's definition as text, for the token estimate (see `TokenEstimate`).
    var toolTexts: [String] = []
    /// Permissive guardrails: structured answers come as text (see `AfmBridge.respond`).
    var permissive = false

    private let emit: AfmBridge.Emit
    private let lock = NSLock()
    private var task: Task<Void, Never>?
    private var turn = 0
    private var waiting: [Call] = []
    private var answered: Set<String> = []
    /// The session's tokens when the current pass of the model began (see `usage()`).
    private var passStart: (input: Int, cached: Int, output: Int)?
    /// The error the response under way was ended with, for repeating its calls (see `endRepeating`).
    private var repeating: [String: Any]?
    /// How many entries the transcript held when the response under way began: the calls it writes come after them.
    private var startEntries = 0
    /// The calls the response under way was writing when it was stopped (see `cancel`).
    private var writing: [[String: Any]]?

    /// Whether the session's own transcript can be changed: iOS/macOS 27, unless it's `fixed`.
    private var inPlace: Bool {
        if #available(iOS 27.0, macOS 27.0, *) { return !fixed }
        return false
    }

    private struct Call {
        let id: String
        let name: String
        let arguments: String
        var reported: Bool
        let continuation: CheckedContinuation<String, Error>
    }

    init(id: String, emit: @escaping AfmBridge.Emit) {
        self.id = id
        self.emit = emit
    }

    /// A session holding `entries` (instructions first, if any). From iOS/macOS 27 it's
    /// made from a profile (`BridgeProfile`), which holds the model to the session's
    /// tool-calling mode as it is at each pass of the model.
    func makeSession(_ entries: [Transcript.Entry]) -> LanguageModelSession {
        if #available(iOS 27.0, macOS 27.0, *) {
            let history = entries.filter { if case .instructions = $0 { false } else { true } }
            return LanguageModelSession(profile: BridgeProfile(instructions: instructions, tools: tools, model: model, state: self), history: history)
        }
        return LanguageModelSession(model: model, tools: tools, transcript: Transcript(entries: entries))
    }

    func setToolCallingMode(_ mode: String?) {
        lock.withLock { toolCallingMode = mode }
    }

    /// The session's tool-calling mode, read at each pass of the model (see `BridgeProfile`).
    @available(iOS 27.0, macOS 27.0, *)
    var currentToolCallingMode: GenerationOptions.ToolCallingMode? {
        switch lock.withLock({ toolCallingMode }) {
        case "required": return .required
        case "disallowed": return .disallowed
        case nil: return nil
        default: return .allowed
        }
    }

    func respond(prompt: String, turn: Int, options: GenerationOptions, schema: GenerationSchema?, includeSchemaInPrompt: Bool = true, maximumRepeatedCalls: Int? = nil) throws {
        try lock.withLock {
            guard task == nil else { throw Schema.Unsupported(description: "Session \(id) is responding") }
            self.turn = turn
            answered = []
            repeating = nil
            writing = nil
            startEntries = session.transcript.count
            task = Task { [self] in await run(prompt, options, schema, includeSchemaInPrompt, maximumRepeatedCalls) }
        }
    }

    /// How a response picks its tokens: "greedy" (always the likeliest), `{ topK, seed? }`
    /// or `{ topP, seed? }` (random among the likeliest). Left out, the framework's default.
    static func sampling(_ value: Any?) -> GenerationOptions.SamplingMode? {
        if (value as? String) == "greedy" { return .greedy }
        guard let spec = value as? [String: Any] else { return nil }
        let seed = (spec["seed"] as? NSNumber)?.uint64Value
        if let k = (spec["topK"] as? NSNumber)?.intValue { return .random(top: k, seed: seed) }
        if let p = (spec["topP"] as? NSNumber)?.doubleValue { return .random(probabilityThreshold: p, seed: seed) }
        return nil
    }

    private func run(_ prompt: String, _ options: GenerationOptions, _ schema: GenerationSchema?, _ includeSchemaInPrompt: Bool, _ maximumRepeatedCalls: Int?) async {
        let before = usage()
        lock.withLock { passStart = before }
        let watch = maximumRepeatedCalls.map { limit in Task { [self] in await endRepeating(after: limit) } }
        var text = ""
        var end: [String: Any]
        do {
            if let schema {
                do {
                    text = try await session.respond(to: prompt, schema: schema, includeSchemaInPrompt: includeSchemaInPrompt, options: options).content.jsonString
                } catch where options.maximumResponseTokens != nil && Self.code(error) == "decodingFailure" && usage() == nil {
                    // iOS/macOS 26 throws when a structured answer reaches maximumResponseTokens, and
                    // reports no token counts to tell. Held to the schema as it's written, the answer
                    // can't fail to decode but by being cut off.
                    throw CutOff(cap: options.maximumResponseTokens ?? 0)
                }
            } else {
                // Text that is so far the word "null", or the name of one of the session's tools (or
                // the start of one), is held back until it's known whether it's the answer: before a
                // tool call, the model sometimes writes that and nothing else as its text (AFM 2 Core
                // on an iPad: "null" in replies after notes, 4 of 52 such responses; the name of the
                // tool it then calls, as in "lookupCardsByName" before that tool's call, 3 of 3 runs
                // of one app's input). The stream may give it after the calls were made, and a name
                // may come in parts. Text that goes on past it is sent whole; text that begins again
                // (the pass after a call) leaves it unsent. Held to the end, it's sent if it's the
                // response's answer: the transcript's last entry. Before a call, it isn't.
                let words = ["null"] + tools.map(\.name)
                var held = false
                for try await snapshot in session.streamResponse(to: prompt, options: options) {
                    let content = snapshot.content
                    let restarted = !content.hasPrefix(text)
                    if !content.isEmpty, text.isEmpty || held || restarted, words.contains(where: { $0.hasPrefix(content) }) {
                        text = content
                        held = true
                        continue
                    }
                    let delta = restarted || held ? content : String(content.dropFirst(text.count))
                    held = false
                    text = content
                    if !delta.isEmpty { send(["type": "delta", "text": delta]) }
                }
                if held {
                    let last = lock.withLock { session.transcript.last }
                    if case .response = last, TokenEstimate.text(of: last!) == text {
                        send(["type": "delta", "text": text])
                    } else {
                        text = ""
                    }
                }
            }
            // A stopped response's stream may just end.
            try Task.checkCancellation()
            // iOS/macOS 27 closes a structured answer cut off at maximumResponseTokens and returns
            // it ({"name": ""}), passing more output tokens than the cap: it isn't the answer.
            // (The session's own count: a count from the transcript is a few tokens off.)
            if schema != nil, let cap = options.maximumResponseTokens,
               let usage = lock.withLock({ passUsage() })?.usage,
               let output = usage["outputTokens"] as? Int, output >= cap {
                throw CutOff(cap: cap)
            }
            var done: [String: Any] = ["type": "done", "text": text]
            if let pass = lock.withLock({ passUsage() }) {
                done["usage"] = pass.usage
            } else if let counted = await countedPass(lock.withLock { Array(session.transcript) }) {
                done["usage"] = counted
            }
            end = done
        } catch is CancellationError {
            end = ["type": "error", "code": "cancelled", "message": "The response was stopped"]
            // What it had done by then, for a caller that stopped it for sending nothing: tokens written (the
            // framework still counts them once the transcript has lost them), and the calls they went to.
            lock.withLock {
                if let pass = passUsage() { end["usage"] = pass.usage }
                if let writing { end["writing"] = writing }
            }
        } catch let cut as CutOff {
            end = ["type": "error", "code": "length", "message": "The answer passed maximumResponseTokens (\(cut.cap)) before it was complete"]
        } catch {
            let failure = error as NSError
            end = [
                "type": "error", "code": Self.code(error), "message": String(describing: error),
                "domain": failure.domain, "errorCode": failure.code, "underlying": Self.underlying(failure)
            ]
        }
        watch?.cancel()
        if let error = lock.withLock({ repeating }) { end = error }
        // The response is over before its last event says so: what that event sets off
        // (the next prompt, a change to the transcript) finds the session free.
        lock.withLock { task = nil }
        send(end)
    }

    /// Ends the response under way once `limit` calls in a row repeat earlier ones of the batch the model is writing
    /// (see `RepeatedCalls`). Runs beside it until it's over: the session's transcript holds the batch as it's written,
    /// where the tools themselves are called once it's whole (iOS/macOS 27; not checked on 26).
    private func endRepeating(after limit: Int) async {
        while !Task.isCancelled {
            if case .toolCalls(let batch) = session.transcript.last, batch.count > limit {
                let calls = batch.map { RepeatedCalls.key($0.toolName, $0.arguments.jsonString) }
                if RepeatedCalls.count(calls) >= limit {
                    // Under the lock: a response that has just ended cancelled this first, and the next one isn't ended for it.
                    let response = lock.withLock { () -> Task<Void, Never>? in
                        // A batch whose tools have been called is whole: its calls are the response's, however many.
                        let started = Set(waiting.map(\.id)).union(answered)
                        guard !Task.isCancelled, !batch.contains(where: { started.contains($0.id) }) else { return nil }
                        // Each call once, in the order first made. The last call, which may be half written, is a repeat.
                        var seen: Set<String> = []
                        let made = zip(batch, calls).filter { seen.insert($1).inserted }.map(\.0)
                        var error: [String: Any] = [
                            "type": "error", "code": "repeatedCalls",
                            "message": "The model made the same tool calls over and over in one response: \(calls.count) calls, \(made.count) of them different",
                            "calls": made.map { ["id": $0.id, "name": $0.toolName, "arguments": $0.arguments.jsonString] }
                        ]
                        // The framework counts too few here: 59 tokens for 30 calls, where 695 took some 7,000 of the context.
                        if let pass = passUsage() { error["usage"] = pass.usage.merging(["estimated": true]) { _, new in new } }
                        repeating = error
                        return task
                    }
                    if let response {
                        response.cancel()
                        failWaiting(CancellationError())
                        return
                    }
                }
            }
            try? await Task.sleep(for: .milliseconds(500))
        }
    }

    /// A tool call: waits for its result, reporting the model's batch once it's whole.
    func call(name: String, arguments: GeneratedContent) async throws -> String {
        let json = arguments.jsonString
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                lock.withLock {
                    // Cancelled before this registers: the cancellation handler has
                    // already run (under this lock), so it would never see this call.
                    if Task.isCancelled {
                        continuation.resume(throwing: CancellationError())
                        return
                    }
                    // The model's batch of calls, from the transcript: its ids, and its size.
                    var batch: [Transcript.ToolCall] = []
                    if case .toolCalls(let calls) = session.transcript.last { batch = Array(calls) }
                    let taken = Set(waiting.map(\.id)).union(answered)
                    let match = batch.first { !taken.contains($0.id) && $0.toolName == name && $0.arguments.jsonString == json }
                        ?? batch.first { !taken.contains($0.id) && $0.toolName == name }
                    waiting.append(Call(id: match?.id ?? UUID().uuidString, name: name, arguments: json, reported: false, continuation: continuation))
                    // Every call of the batch has started (or the batch can't be read).
                    let started = Set(waiting.map(\.id)).union(answered)
                    if match == nil || batch.allSatisfy({ started.contains($0.id) }) { reportWaiting() }
                }
            }
        } onCancel: {
            self.failWaiting(CancellationError())
        }
    }

    /// Sends the waiting calls not sent yet, with the tokens of the pass that made
    /// them; the next pass starts. Called holding the lock.
    private func reportWaiting() {
        // In the order the model wrote them: the framework runs a batch's tools at once, so their
        // `call`s start in any order.
        var written: [String] = []
        if case .toolCalls(let batch) = session.transcript.last { written = batch.map(\.id) }
        let calls = CallOrder.inWrittenOrder(waiting.indices.filter { !waiting[$0].reported }, written: written) { waiting[$0].id }
        guard !calls.isEmpty else { return }
        for index in calls { waiting[index].reported = true }
        var event: [String: Any] = ["type": "toolCalls", "calls": calls.map { ["id": waiting[$0].id, "name": waiting[$0].name, "arguments": waiting[$0].arguments] }]
        if let pass = passUsage() {
            event["usage"] = pass.usage
            // The next pass, which reads the results, starts here.
            passStart = pass.now
            send(event)
            return
        }
        // Before iOS/macOS 27: the pass's tokens counted from the transcript, which takes
        // a moment. The model waits for these calls' results meanwhile, so nothing else is
        // sent before them; calls stopped while they're counted aren't sent.
        let entries = Array(session.transcript)
        let ids = Set(calls.map { waiting[$0].id })
        Task { [self, event] in
            var event = event
            if let counted = await countedPass(entries) { event["usage"] = counted }
            guard lock.withLock({ waiting.contains { ids.contains($0.id) } }) else { return }
            send(event)
        }
    }

    /// The current pass's tokens so far, as an event's `usage`, and the session's
    /// totals now. Called holding the lock.
    private func passUsage() -> (usage: [String: Any], now: (input: Int, cached: Int, output: Int))? {
        guard let now = usage(), let start = passStart else { return nil }
        var usage: [String: Any] = ["inputTokens": now.input - start.input, "outputTokens": now.output - start.output]
        if !hasTools { usage["cachedTokens"] = now.cached - start.cached }
        return (usage, now)
    }

    /// Takes the last `count` entries out of the transcript (see `AfmBridge.trimTranscript`).
    func trim(_ count: Int) throws {
        guard count > 0 else { return }
        try setTranscript(Array(session.transcript.dropLast(count)))
    }

    /// The transcript's last response becomes `text`, and the prompt it answers goes
    /// (see `AfmBridge.rewriteResponse`).
    func rewriteResponse(_ text: String) throws {
        var entries = Array(session.transcript)
        guard let index = entries.indices.last(where: { if case .response = entries[$0] { true } else { false } }) else {
            throw Schema.Unsupported(description: "Session \(id)'s transcript has no response")
        }
        entries[index] = .response(Transcript.Response(assetIDs: [], segments: Conversation.segments(text)))
        // The prompt it answers goes, with the schema it asked for. Left in with its schema, the next response
        // wrote the schema's shape out as its text. Left in without it, the message stood twice in the
        // conversation once it asked for the reply, and the reply took it for the user saying it again.
        if let at = entries[..<index].indices.last(where: { if case .prompt = entries[$0] { true } else { false } }) {
            entries.remove(at: at)
        }
        try setTranscript(entries)
    }

    /// A thinking turn's entries, from its first prompt (the `count`-th last), become a
    /// turn without thinking's (see `AfmBridge.rewriteTurn`): the message, the tool calls
    /// and their results, the last response.
    func rewriteTurn(prompts count: Int, prompt: String?, outputs: [String: String] = [:], notes: Int = 0) throws {
        let entries = Array(session.transcript)
        let prompts = entries.indices.filter { if case .prompt = entries[$0] { true } else { false } }
        guard count > 0 || !outputs.isEmpty, prompts.count >= count else {
            throw Schema.Unsupported(description: "Session \(id)'s transcript has \(prompts.count) prompts, not \(count)")
        }
        // No prompts: the turn's results alone (a turn that began with a tool's results), from the first to change.
        var start = count > 0
            ? prompts[prompts.count - count]
            : entries.indices.first { if case .toolOutput(let output) = entries[$0] { outputs[output.id] != nil } else { false } } ?? entries.count
        // The turn's notes that stand before its first prompt (their own prompt was taken out) are the turn's too.
        var before = count > 0 ? notes : 0
        while before > 0, start > 0, case .response = entries[start - 1] {
            start -= 1
            before -= 1
        }
        let answer = entries.indices.last { if case .response = entries[$0] { true } else { false } }
        var turn: [Transcript.Entry] = prompt.map { [.prompt(Transcript.Prompt(segments: Conversation.segments($0)))] } ?? []
        for index in start..<entries.count {
            switch entries[index] {
            case .prompt:
                // The notes' prompt, or the ask for the reply.
                continue
            case .response:
                // Notes, but for the last: the turn's reply.
                if index == answer { turn.append(entries[index]) }
            case .toolOutput(let output):
                if let original = outputs[output.id] {
                    turn.append(.toolOutput(Transcript.ToolOutput(id: output.id, toolName: output.toolName, segments: Conversation.segments(original))))
                } else {
                    turn.append(entries[index])
                }
            default:
                turn.append(entries[index])
            }
        }
        try setTranscript(Array(entries[..<start]) + turn)
    }

    /// Changes the transcript, between responses.
    ///
    /// From iOS/macOS 27 the session's own transcript is set: what the session read
    /// before the first changed entry stays cached.
    ///
    /// Before 27 a session's transcript can't be set and a session can't be copied, so a
    /// new session holding `entries` takes its place. It reads all of them again, and is
    /// prewarmed so that it does that now, not when it's next prompted: on an iPad on iOS
    /// 26, with a conversation of some 2,700 tokens, the first token came after 0.75 s
    /// from the session that had read it, 2.26 s from a new one, and 0.77 s from a new
    /// one prewarmed and left idle 4 s.
    private func setTranscript(_ entries: [Transcript.Entry]) throws {
        try lock.withLock {
            guard task == nil else { throw Schema.Unsupported(description: "Session \(id) is responding") }
        }
        if #available(iOS 27.0, macOS 27.0, *), inPlace {
            session.transcript = Transcript(entries: entries)
        } else {
            session = makeSession(entries)
            session.prewarm()
        }
    }

    func resolve(callId: String, output: String) throws {
        let continuation = try lock.withLock { () -> CheckedContinuation<String, Error> in
            guard let index = waiting.firstIndex(where: { $0.id == callId }) else {
                throw Schema.Unsupported(description: "No tool call \(callId) is waiting")
            }
            answered.insert(callId)
            return waiting.remove(at: index).continuation
        }
        continuation.resume(returning: output)
    }

    /// Stops the response under way. The calls it was writing are kept for its `cancelled` error first: once it's
    /// stopped, the framework takes the pass out of the transcript (macOS 27.2: back to the instructions at once,
    /// where its tokens stay counted).
    func cancel() {
        let task = lock.withLock { () -> Task<Void, Never>? in
            if self.task != nil, writing == nil { writing = callsBeingWritten() }
            return self.task
        }
        task?.cancel()
        failWaiting(CancellationError())
    }

    /// The tool calls of the batch the response under way is writing, from the transcript, which holds it as it's
    /// written (iOS/macOS 27): each one's name, the start of its arguments and their length so far. Nil if it's
    /// writing none. Called holding the lock.
    private func callsBeingWritten() -> [[String: Any]]? {
        let entries = Array(session.transcript)
        guard entries.count > startEntries, case .toolCalls(let batch) = entries.last else { return nil }
        return batch.map { call in
            let arguments = call.arguments.jsonString
            return ["name": call.toolName, "arguments": String(arguments.prefix(200)), "length": arguments.count]
        }
    }

    private func failWaiting(_ error: Error) {
        let calls = lock.withLock { () -> [Call] in
            defer { waiting = [] }
            return waiting
        }
        for call in calls { call.continuation.resume(throwing: error) }
    }

    private func send(_ event: [String: Any]) {
        var event = event
        event["sessionId"] = id
        event["turn"] = turn
        emit(event)
    }

    /// Before iOS/macOS 27, where a session reports no tokens: the current pass's, from
    /// the transcript. What the model wrote is its last entry (its response, or its tool
    /// calls), and what it read is everything before. From 26.4 the model counts them
    /// itself: the input exactly as the session would, the output within a few tokens.
    /// Before that, an estimate (see `TokenEstimate`), marked `estimated`. No cached count.
    private func countedPass(_ entries: [Transcript.Entry]) async -> [String: Any]? {
        guard let last = entries.last else { return nil }
        switch last {
        case .response, .toolCalls: break
        default: return nil
        }
        // A session without instructions reads the framework's own all the same: an
        // empty instructions entry counts them.
        var read = Array(entries.dropLast())
        if !read.contains(where: { if case .instructions = $0 { true } else { false } }) {
            read.insert(.instructions(Transcript.Instructions(segments: [], toolDefinitions: [])), at: 0)
        }
        if #available(iOS 26.4, macOS 26.4, *),
           let input = try? await model.tokenCount(for: read),
           let output = try? await model.tokenCount(for: [last]) {
            return ["inputTokens": input, "outputTokens": output]
        }
        return [
            "inputTokens": TokenEstimate.inputTokens(entries.dropLast(), tools: toolTexts),
            "outputTokens": TokenEstimate.outputTokens(last),
            "estimated": true
        ]
    }

    /// The session's tokens so far (iOS/macOS 27), over every pass of the model:
    /// `respond`'s usage is the difference, a tool call's pass included, which the
    /// response's own usage leaves out.
    ///
    /// The cached count is right for a session without tools: 0 for a cold
    /// prompt, the new message's tokens fewer for a follow-up, and 0 again once
    /// the framework has dropped the cache (a few seconds idle). With tools, the
    /// framework counts every token but one as cached, whether the cache was
    /// used (TTFT 1.5 s) or had been dropped (5.9 s), so it isn't reported.
    private func usage() -> (input: Int, cached: Int, output: Int)? {
        guard #available(iOS 27.0, macOS 27.0, *) else { return nil }
        let usage = session.usage
        return (usage.input.totalTokenCount, usage.input.cachedTokenCount, usage.output.totalTokenCount)
    }

    /// The errors under an error, outermost first, as `{ domain, code }`: its `underlyingErrors` (`NSUnderlyingErrorKey`
    /// and `NSMultipleUnderlyingErrorsKey`), theirs, and so on, a few levels down.
    static func underlying(_ error: NSError, depth: Int = 0) -> [[String: Any]] {
        guard depth < 6 else { return [] }
        return error.underlyingErrors.flatMap { inner -> [[String: Any]] in
            let inner = inner as NSError
            return [["domain": inner.domain, "code": inner.code]] + underlying(inner, depth: depth + 1)
        }
    }

    /// An error's case name (`exceededContextWindowSize`, `guardrailViolation`, …), or "systemError".
    static func code(_ error: Error) -> String {
        // An enum error's case: LanguageModelError (iOS/macOS 27) describes itself with its
        // message ("Response may contain sensitive or unsafe content"), not its case.
        if let label = Mirror(reflecting: error).children.first?.label { return label }
        // An NSError, not one of the framework's cases: a failure of the system underneath it, which the framework
        // passes on as it is. On an iPhone (iOS 27, December 2026), Apple's generic "LanguageModelError error -1",
        // over another -1, over ModelManagerServices' ModelManagerError 1041, failed one reply of a test that then
        // passed 8 times in 8. (Its description begins "Error Domain=", so its code was "Error".) The framework's
        // own cases bridge to the same domain with their index as the code (`timeout` is LanguageModelError 8).
        if type(of: error) is NSError.Type { return "systemError" }
        let text = String(describing: error)
        return String(text.prefix { $0 != "(" && $0 != ":" && $0 != " " })
    }
}

/// A structured answer cut off by `maximumResponseTokens` (see `run`): code "length", as the
/// Prompt API adapter's capped answer is.
struct CutOff: Error {
    let cap: Int
}

/// A session's instructions, tools and model, as a profile (iOS/macOS 27): the framework
/// reads its body again at each pass of the model, so the tool-calling mode it holds the
/// model to is the session's as it is then. A response's own options hold for all of
/// its passes, and under "required" (macOS 27.2, AFM 3 Core Advanced) the model called
/// a tool again after every result, never answering: asked to add a card, it added it,
/// then removed it, and went on removing it. Under this profile the mode can change
/// while the response waits for its tools' results (`submitToolResult`): required for
/// the pass that makes the calls, allowed for the one that reads their results, it made
/// the call and then answered, 3 times in 3.
@available(iOS 27.0, macOS 27.0, *)
struct BridgeProfile: LanguageModelSession.DynamicProfile {
    let instructions: String?
    let tools: [BridgedTool]
    let model: SystemLanguageModel
    weak var state: BridgeSession?
    /// Read so the body depends on each pass's transcript, and is read again at each.
    @SessionProperty(\.history) var history

    var body: some LanguageModelSession.DynamicProfile {
        let _ = history.count
        LanguageModelSession.Profile {
            if let instructions, !instructions.isEmpty { Instructions(instructions) }
            tools as [any Tool]
        }
        .model(model)
        .toolCallingMode(state?.currentToolCallingMode)
    }
}

/// A tool the JavaScript side runs, as the framework sees it.
@available(iOS 26.0, macOS 26.0, *)
struct BridgedTool: Tool {
    let name: String
    let description: String
    let parameters: GenerationSchema
    /// Weak: the session's `LanguageModelSession` holds its tools, so a strong
    /// reference back would keep a deleted session alive.
    weak let state: BridgeSession?

    func call(arguments: GeneratedContent) async throws -> String {
        guard let state else { throw CancellationError() }
        return try await state.call(name: name, arguments: arguments)
    }
}
