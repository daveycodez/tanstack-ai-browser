// Checks StallCount (src/stall-count.test.ts compiles and runs it).
func run(_ looks: [(tokens: Int, changed: Bool)], from start: Int = 0) -> Int? {
    var count = StallCount(limit: 256, tokens: start)
    return looks.firstIndex { count.stalled(tokens: $0.tokens, changed: $0.changed) }
}
let silent = (1...60).map { (tokens: $0 * 10, changed: false) }
// 5,000 tokens that each add something: never stalled.
precondition(run((1...500).map { (tokens: $0 * 10, changed: true) }) == nil)
// Nothing added: stalled at the first look past the limit.
precondition(run(silent) == 25)
// The same from a session's earlier tokens: only this response's count.
precondition(run(silent.map { (tokens: $0.tokens + 4000, changed: false) }, from: 4000) == 25)
// A change starts the count again.
precondition(run(silent.enumerated().map { (tokens: $1.tokens, changed: $0 == 20) }) == 46)
// No new tokens (a response that waits for its tools' results): not stalled, however long.
precondition(run((1...500).map { _ in (tokens: 200, changed: false) }) == nil)
// Tokens counted all at once: not stalled by that alone.
precondition(run([(tokens: 900, changed: false), (tokens: 900, changed: false)]) == nil)
print("ok")
