// Checks CallOrder.inWrittenOrder, compiled with it alone (src/call-order.test.ts): prints "ok", or the first failure.
import Foundation
struct Call { let id: String; let started: Int }

func check(_ name: String, _ got: [String], _ expected: [String]) {
    guard got == expected else {
        print("FAIL \(name): \(got) != \(expected)")
        exit(1)
    }
}

// The model wrote add, then remove; the framework started remove's tool first.
let started = [Call(id: "remove", started: 0), Call(id: "add", started: 1)]
check(
    "a batch in the order written",
    CallOrder.inWrittenOrder(started, written: ["add", "remove"]) { $0.id }.map(\.id),
    ["add", "remove"]
)
// Already in order: unchanged.
check(
    "in order already",
    CallOrder.inWrittenOrder(["a", "b", "c"], written: ["a", "b", "c"]) { $0 },
    ["a", "b", "c"]
)
// Three, started in any order.
check(
    "three",
    CallOrder.inWrittenOrder(["c", "a", "b"], written: ["a", "b", "c"]) { $0 },
    ["a", "b", "c"]
)
// A call the batch doesn't name (the transcript couldn't be read) keeps its place, after the rest.
check(
    "unwritten after",
    CallOrder.inWrittenOrder(["x", "b", "y", "a"], written: ["a", "b"]) { $0 },
    ["a", "b", "x", "y"]
)
// No batch read: the order they started in.
check(
    "no batch",
    CallOrder.inWrittenOrder(["b", "a"], written: []) { $0 },
    ["b", "a"]
)
print("ok")
