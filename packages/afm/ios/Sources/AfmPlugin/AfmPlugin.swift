import Capacitor
import Foundation
import AfmCore

/// The Capacitor plugin: AfmBridge's calls, with its events sent to
/// JavaScript as `event`. Below iOS 26 the model is unavailable.
@objc(AfmPlugin)
public class AfmPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "AfmPlugin"
    public let jsName = "Afm"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "availability", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "createSession", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "prewarm", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "respond", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "submitToolResult", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "trimTranscript", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "rewriteTurn", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "rewriteResponse", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancel", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "deleteSession", returnType: CAPPluginReturnPromise)
    ]

    /// The AfmBridge, made on first use.
    private var afmObject: AnyObject?

    @available(iOS 26.0, *)
    private var afm: AfmBridge {
        if let bridge = afmObject as? AfmBridge { return bridge }
        // Events go out on the Capacitor bridge's queue, where it runs every plugin call, addListener and
        // removeListener included: Capacitor's listener list has no lock. Sent from the response's own task,
        // an event read the list while a listener was taken off it, and the app crashed in notifyListeners
        // (an iPhone on iOS 27, twice in two adapter runs, each adding a listener and destroy() removing it).
        // The queue is serial, so events keep their order.
        let queue = (self.bridge as? CapacitorBridge)?.dispatchQueue ?? .main
        let bridge = AfmBridge { [weak self] event in
            // Capacitor's plugins aren't Sendable; it calls this one's methods from that queue itself.
            nonisolated(unsafe) let plugin = self
            queue.async { plugin?.notifyListeners("event", data: event) }
        }
        afmObject = bridge
        return bridge
    }

    @objc func availability(_ call: CAPPluginCall) {
        guard #available(iOS 26.0, *) else {
            call.resolve(["available": false, "reason": "unsupportedOS"])
            return
        }
        call.resolve(AfmBridge.availability(call.options as? [String: Any] ?? [:]))
    }

    @objc func createSession(_ call: CAPPluginCall) {
        guard #available(iOS 26.0, *) else { return unsupported(call) }
        perform(call) { try self.afm.createSession($0) }
    }

    @objc func prewarm(_ call: CAPPluginCall) {
        guard #available(iOS 26.0, *) else { return unsupported(call) }
        perform(call) { try self.afm.prewarm($0) }
    }

    @objc func respond(_ call: CAPPluginCall) {
        guard #available(iOS 26.0, *) else { return unsupported(call) }
        perform(call) { try self.afm.respond($0) }
    }

    @objc func submitToolResult(_ call: CAPPluginCall) {
        guard #available(iOS 26.0, *) else { return unsupported(call) }
        perform(call) { try self.afm.submitToolResult($0) }
    }

    @objc func trimTranscript(_ call: CAPPluginCall) {
        guard #available(iOS 26.0, *) else { return unsupported(call) }
        perform(call) { try self.afm.trimTranscript($0) }
    }

    @objc func rewriteTurn(_ call: CAPPluginCall) {
        guard #available(iOS 26.0, *) else { return unsupported(call) }
        perform(call) { try self.afm.rewriteTurn($0) }
    }

    @objc func rewriteResponse(_ call: CAPPluginCall) {
        guard #available(iOS 26.0, *) else { return unsupported(call) }
        perform(call) { try self.afm.rewriteResponse($0) }
    }

    @objc func cancel(_ call: CAPPluginCall) {
        guard #available(iOS 26.0, *) else { return unsupported(call) }
        perform(call) { try self.afm.cancel($0) }
    }

    @objc func deleteSession(_ call: CAPPluginCall) {
        guard #available(iOS 26.0, *) else { return unsupported(call) }
        perform(call) { self.afm.deleteSession($0["sessionId"] as? String ?? "") }
    }

    private func unsupported(_ call: CAPPluginCall) {
        call.reject("Apple's on-device model needs iOS 26 or later", "unsupportedOS")
    }

    /// Runs a bridge call with the call's options, resolving or rejecting it.
    private func perform(_ call: CAPPluginCall, _ body: ([String: Any]) throws -> Void) {
        var options: [String: Any] = [:]
        for (key, value) in call.options {
            if let key = key as? String { options[key] = value }
        }
        do {
            try body(options)
            call.resolve()
        } catch {
            call.reject(String(describing: error))
        }
    }
}
