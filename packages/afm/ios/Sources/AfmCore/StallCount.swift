/// The tokens a response has used since anything was last added to it.
///
/// At times the model goes on using tokens with nothing to show for them, until the
/// context is full. A long answer or a large tool input isn't that: the session's
/// transcript grows with it, a tool call's input included (macOS 27.2, AFM 3 Core
/// Advanced: it changed with every 10 tokens counted, over two calls of some 1,250 tokens).
struct StallCount {
    /// The most tokens without a change before the response counts as stalled.
    let limit: Int
    private var start: Int
    private var last: Int
    private var rises = 0

    init(limit: Int, tokens: Int) {
        self.limit = limit
        start = tokens
        last = tokens
    }

    /// Whether the response has stalled, at `tokens` written, `changed` if its transcript has since the last look.
    /// One rise isn't enough, however large: a count that comes all at once says nothing of what was written in it.
    mutating func stalled(tokens: Int, changed: Bool) -> Bool {
        if changed {
            start = tokens
            rises = 0
        } else if tokens > last {
            rises += 1
        }
        last = tokens
        return rises > 1 && tokens - start >= limit
    }
}
