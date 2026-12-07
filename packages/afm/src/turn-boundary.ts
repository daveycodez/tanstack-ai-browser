/**
 * Where a reply starts a turn of its own, which ends the reply there.
 *
 * AFM 3 Core (an iPhone on iOS 27) once wrote a `{"tool_calls": […]}` block in
 * a ```json fence and then, on the next line, a turn header as text:
 * `<start_of_turn>model`. After it came a turn the model made up: the fence
 * closed, then a "result" no tool gave and an answer to it ("Ah, the deck
 * whispers: … Nothing else dances in the shadows!"). It was 1 of 197 replies
 * through DeckGen's r2055t prompt (18 tools). Shown, that turn reads as if an
 * action had run.
 *
 * So the reply ends where such a header starts: the text before it stays, and
 * the header and everything after it are never shown, nor read for written
 * calls (written-calls.ts). Only the form and the places it was seen in count:
 * the line `<start_of_turn>model`, at a line's start with nothing else on it,
 * either outside code or in a fence whose body before it is one whole value
 * (run 3's `{"tool_calls": …}`). A header quoted in a sentence, in a code
 * span, in indented code or in any other fence (a chat template shown as an
 * example) is text. So is every header in a conversation that holds the text
 * `<start_of_turn>` itself: the adapter doesn't look for one there.
 */
import {
  closing,
  lineEnds,
  quoteEnd,
  run,
  spanEnd,
  startsLine
} from "./written-calls.js"

/** The turn header a reply ends at. */
export const TURN_HEADER = "<start_of_turn>model"

/**
 * Where the turn header the reply writes starts (`at`), or, where it has
 * none, how much of it can be passed on now (`safe`): all of it but the start
 * of what could still become a header at its end. `final` is the reply's end:
 * nothing more comes.
 */
export function turnBoundary(
  text: string,
  final: boolean
): { at: number } | { safe: number } {
  // The fence the text is in: its character, its run's length and where its body starts.
  let fence: { char: string; size: number; body: number } | undefined
  // A code span opened that hasn't closed by the text's end: one that never closes is text, so a header
  // after its start waits until it's known.
  let open = false
  // A header that could start at line start `i`: undefined where it can't, else whether it's whole.
  const header = (i: number): "whole" | "partial" | undefined => {
    if (text.startsWith(TURN_HEADER, i)) {
      // Its line ends after it (a line feed or CR LF); a CR at the end waits for what follows.
      const ends = lineEnds(text, i + TURN_HEADER.length, final)
      return ends === "end" ? "whole" : ends === "open" ? "partial" : undefined
    }
    return !final && TURN_HEADER.startsWith(text.slice(i))
      ? "partial"
      : undefined
  }
  let i = 0
  while (i < text.length) {
    const lineStart = i === 0 || text[i - 1] === "\n"
    if (fence) {
      // In a fence, only a line's start matters: a closing line, or a header just after the body's one value.
      if (lineStart) {
        const closer = new RegExp(
          ` {0,3}${fence.char}{${fence.size},}[ \\t]*(?:\\r?\\n|\\r?$)`,
          "y"
        )
        closer.lastIndex = i
        const line = closer.exec(text)
        if (line) {
          // A closing line at the end of unfinished text could still go on: nothing after it has come.
          if (!line[0].endsWith("\n") && !final) return { safe: text.length }
          fence = undefined
          i += line[0].length
          continue
        }
        const found = header(i)
        if (found && valueThen(text, fence.body) === i) {
          if (found === "partial") return { safe: i }
          return { at: i }
        }
      }
      // A value or a string in the body is one unit, as written-calls.ts reads it: a closing line inside it
      // (a JSON string documenting a fence) doesn't close the fence.
      const char = text[i]
      if (char === "{" || char === "[") {
        const close = closing(text, i)
        if (close === -1) return { safe: text.length }
        i = close + 1
        continue
      }
      if (char === '"') {
        const close = quoteEnd(text, i + 1)
        if (close === -1) return { safe: text.length }
        i = close + 1
        continue
      }
      i++
      continue
    }
    if (lineStart) {
      const found = header(i)
      if (found === "partial") return { safe: i }
      // In a code span that may still close, it waits; one that never closes was text.
      if (found === "whole") return open && !final ? { safe: i } : { at: i }
    }
    const mark = text[i] as string
    if (mark === "`" || mark === "~") {
      const size = run(text, i, mark)
      const end = text.indexOf("\n", i + size)
      const info = text.slice(i + size, end === -1 ? text.length : end)
      if (
        size >= 3 &&
        startsLine(text, i) &&
        !(mark === "`" && info.includes("`"))
      ) {
        // A fence: its body from the next line. Until that line ends, nothing after it has come.
        if (end === -1) return { safe: text.length }
        fence = { char: mark, size, body: end + 1 }
        i = end + 1
        continue
      }
      if (mark === "`") {
        const close = spanEnd(text, i + size, size, final)
        if (close !== -1) {
          i = close + size
          continue
        }
        // Not closed yet (or never, at the end: then it's text).
        if (!final) open = true
      }
      i += size
      continue
    }
    i++
  }
  return { safe: text.length }
}

/** Where the line after a fence body's one whole value (`{…}` or `[…]`, whitespace before it) starts, or -1. */
function valueThen(text: string, body: number): number {
  let i = body
  while (/\s/.test(text[i] ?? "")) i++
  if (text[i] !== "{" && text[i] !== "[") return -1
  const close = closing(text, i)
  if (close === -1) return -1
  let j = close + 1
  while (text[j] === " " || text[j] === "\t") j++
  if (text[j] === "\n") return j + 1
  return text.startsWith("\r\n", j) ? j + 2 : -1
}
