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
// The same arguments with their keys in another order, at any depth, are the same call.
let opt = RepeatedCalls.key("add", #"{"name":"Opt","quantity":1,"printing":{"set":"dom","foil":true}}"#)
precondition(opt == RepeatedCalls.key("add", #"{"printing":{"foil":true,"set":"dom"},"quantity":1,"name":"Opt"}"#))
// Another tool, value or type, or a list in another order, is another call.
precondition(opt != RepeatedCalls.key("remove", #"{"name":"Opt","quantity":1,"printing":{"set":"dom","foil":true}}"#))
precondition(RepeatedCalls.key("add", #"{"n":1}"#) != RepeatedCalls.key("add", #"{"n":2}"#))
precondition(RepeatedCalls.key("add", #"{"n":1}"#) != RepeatedCalls.key("add", #"{"n":true}"#))
precondition(RepeatedCalls.key("add", #"{"n":["a","b"]}"#) != RepeatedCalls.key("add", #"{"n":["b","a"]}"#))
// Arguments that aren't JSON are compared as they are.
precondition(RepeatedCalls.key("add", #"{"n":"#) == #"add {"n":"#)
print("ok")
