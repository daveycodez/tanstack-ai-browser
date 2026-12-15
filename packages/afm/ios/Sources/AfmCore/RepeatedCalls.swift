import Foundation

/// The calls a batch has gone on to repeat, for a response that never ends.
///
/// Asked to "put in a lightning bolt and then take it back out" by an app with ten tools, nine of them without
/// parameters, AFM 3 Core (an iPhone, iOS 27) at times wrote `editCards {}` and then `undo {}` over and over in one
/// batch: 695 calls in 153 seconds, until the context was full. A batch is sent once it's whole, so none was.
enum RepeatedCalls {
    /// How many calls at the end of a batch each repeat an earlier one of it, name and arguments: those since its
    /// last new call. Two long calls alike are one repeat, however long they are.
    static func count<Call: Hashable>(_ calls: [Call]) -> Int {
        var seen: Set<Call> = []
        var repeats = 0
        for call in calls { repeats = seen.insert(call).inserted ? 0 : repeats + 1 }
        return repeats
    }

    /// A call as compared with the others: its name, and its arguments (JSON) with every object's keys sorted, since
    /// the model can write the same arguments in another order. A list keeps its order.
    static func key(_ name: String, _ arguments: String) -> String {
        guard let value = try? JSONSerialization.jsonObject(with: Data(arguments.utf8), options: .fragmentsAllowed),
              let sorted = try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys, .fragmentsAllowed])
        else { return "\(name) \(arguments)" }
        return "\(name) \(String(decoding: sorted, as: UTF8.self))"
    }
}
