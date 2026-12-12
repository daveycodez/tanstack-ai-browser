/// The order a batch of tool calls is reported in.
enum CallOrder {
    /// `items` in the order their ids come in `written` (a batch of calls as the model
    /// wrote them in the transcript), not the order their tools' `call`s started in:
    /// the framework runs a batch's tools at once. A Mac (AFM 3 Core Advanced) told to
    /// "add a lightning bolt, then remove it again" had its remove start first 4 times
    /// in 9. Items `written` doesn't hold keep their order, after the rest.
    static func inWrittenOrder<T>(_ items: [T], written: [String], id: (T) -> String) -> [T] {
        var rank: [String: Int] = [:]
        for (index, id) in written.enumerated() where rank[id] == nil { rank[id] = index }
        return items.enumerated()
            .sorted { a, b in
                (rank[id(a.element)] ?? written.count, a.offset) < (rank[id(b.element)] ?? written.count, b.offset)
            }
            .map(\.element)
    }
}
