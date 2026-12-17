// Checks how the bridge names a response's errors (src/system-error.test.ts compiles and runs it, with AfmCore).
import Foundation
import FoundationModels

guard #available(macOS 26.0, iOS 26.0, *) else { fatalError("needs macOS 26") }

// The iPhone's (iOS 27, December 2026): Apple's generic -1, over another, over the model service's 1041.
let service = NSError(domain: "ModelManagerServices.ModelManagerError", code: 1041)
let inner = NSError(domain: "FoundationModels.LanguageModelError", code: -1, userInfo: [NSMultipleUnderlyingErrorsKey: [service]])
let failure = NSError(domain: "FoundationModels.LanguageModelError", code: -1, userInfo: [NSMultipleUnderlyingErrorsKey: [inner]])
precondition(BridgeSession.code(failure) == "systemError")
let chain = BridgeSession.underlying(failure).map { "\($0["domain"]!) \($0["code"]!)" }
precondition(chain == ["FoundationModels.LanguageModelError -1", "ModelManagerServices.ModelManagerError 1041"], "\(chain)")
// NSUnderlyingErrorKey too.
let single = NSError(domain: "FoundationModels.LanguageModelSession.GenerationError", code: -1, userInfo: [NSUnderlyingErrorKey: service])
precondition(BridgeSession.underlying(single).map { $0["code"] as! Int } == [1041])
precondition(BridgeSession.underlying(service).isEmpty)

// The framework's own cases keep their names: they're never a system error, though they bridge to the same domain.
precondition(BridgeSession.code(LanguageModelSession.GenerationError.guardrailViolation(.init(debugDescription: ""))) == "guardrailViolation")
precondition(BridgeSession.code(LanguageModelSession.GenerationError.assetsUnavailable(.init(debugDescription: ""))) == "assetsUnavailable")
if #available(macOS 27.0, iOS 27.0, *) {
    let timeout = LanguageModelError.timeout(.init(debugDescription: ""))
    precondition((timeout as NSError).domain == failure.domain)
    precondition(BridgeSession.code(timeout) == "timeout")
    precondition(BridgeSession.code(LanguageModelError.rateLimited(.init(resetDate: nil, debugDescription: ""))) == "rateLimited")
}
// Errors of the bridge's own aren't the system's.
precondition(BridgeSession.code(CutOff(cap: 1)) != "systemError")
print("ok")
