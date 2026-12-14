// Checks RepeatedCalls (src/repeated-calls.test.ts compiles and runs it).
precondition(RepeatedCalls.count([String]()) == 0)
precondition(RepeatedCalls.count(["editCards {}", "undo {}"]) == 0)
// The iPhone's: one call, then another over and over.
precondition(RepeatedCalls.count(["editCards {}"] + Array(repeating: "undo {}", count: 695)) == 694)
// Two calls in turn are repeats too.
precondition(RepeatedCalls.count((0..<40).map { $0 % 2 == 0 ? "add {}" : "undo {}" }) == 38)
// Many calls with inputs of their own: none.
precondition(RepeatedCalls.count((0..<500).map { "add {\"card\": \($0)}" }) == 0)
// A new call after repeats starts the count again.
precondition(RepeatedCalls.count(Array(repeating: "roll {}", count: 20) + ["total {}"]) == 0)
print("ok")
