/**
 * The tool-calling eval, for any TanStack AI text adapter: seven prompts,
 * each run `runs` times (4 by default: 28 cases), with the tools of three
 * real MCP servers (Exa's search, the MCP Time server, a calculator:
 * tools.json) and no system prompt unless one is given.
 *
 * A case runs as `chat()` would run it: the model's tool calls get their
 * results and it goes on, until it answers in text (or `maxSteps`). Exa's
 * tools return Exa's own recorded answers (exa.json), the time tools and the
 * calculator fixed results in their servers' own shapes: every model reads
 * the same results, in the real format, and the checks know the answer. A case passes when the model answers in text
 * where no tool is needed, and where one is, calls it and answers from what
 * it returned. Each thread is its own conversation, as `chat()` keeps one.
 */
import type { ModelMessage, Tool } from "@tanstack/ai"

import exa from "./exa.json"
import lofiAgentTools from "./tools-lofi-agent.json"
import mcpTools from "./tools.json"
import { capToolResult } from "../../apps/lofi-agent/src/chat/tool-result-cap.ts"
import { calculate } from "../../apps/lofi-agent/src/lib/calculator-server.ts"
import { timeAt } from "../../apps/lofi-agent/src/lib/time-server.ts"

type Call = { id: string; name: string; input: unknown }

/** A reply of the model: text, its tool calls (every one it made, with any text beside them), or a failure. */
type Step =
  | { kind: "text"; text: string }
  | { kind: "tool"; calls: Array<Call>; text: string }
  | { kind: "error"; text: string }

/** Lofi Agent's location and weather tools' results, fixed, as those tools answer. */
const FIXED: Record<string, string> = {
  // The location tool answers in a sentence (apps/lofi-agent/src/lib/location.ts, describeLocation), the weather tool in JSON.
  get_my_location:
    "The user is in Long Beach, California, United States. The nearest city is Long Beach (latitude 33.77, longitude -118.19, time zone America/Los_Angeles).",
  get_weather_by_city: JSON.stringify({
    location: "Long Beach, California, United States",
    unit: "°F",
    windUnit: "mph",
    current: {
      temperature: 61,
      feelsLike: 60,
      humidity: 78,
      wind: 5,
      condition: "partly-cloudy",
      summary: "Partly cloudy",
      isDay: true
    },
    days: [
      {
        date: "2026-11-16",
        condition: "partly-cloudy",
        summary: "Partly cloudy",
        high: 68,
        low: 56
      },
      {
        date: "2026-11-17",
        condition: "cloudy",
        summary: "Overcast",
        high: 68,
        low: 49
      },
      {
        date: "2026-11-18",
        condition: "partly-cloudy",
        summary: "Partly cloudy",
        high: 67,
        low: 61
      },
      {
        date: "2026-11-19",
        condition: "partly-cloudy",
        summary: "Partly cloudy",
        high: 68,
        low: 62
      },
      {
        date: "2026-11-20",
        condition: "cloudy",
        summary: "Overcast",
        high: 67,
        low: 58
      }
    ]
  })
}

/** web_search_exa's results as Exa separates them. */
const RESULTS = exa.search.split("\n\n---\n\n")
const PAGES: Record<string, string> = exa.pages

/** A URL as written in the search results, whatever its trailing slash or "www.". */
const plain = (url: string) =>
  url
    .trim()
    .replace(/\/+$/, "")
    .replace(/^(https?:\/\/)www\./, "$1")

/**
 * Exa's tools, answered from exa.json: Exa's own answers (see its note), in
 * Exa's format, so every model reads the same thing and no run calls Exa.
 * Any search gets the recorded results, as many as it asks for; a fetch gets
 * the pages of the URLs it names that are among them, cut at
 * `maxCharacters` (3,000 by default, as Exa's), or Exa's error where none is.
 */
function exaTool(name: string, input: unknown): string {
  const args = (input ?? {}) as {
    numResults?: unknown
    urls?: unknown
    maxCharacters?: unknown
  }
  if (name === "web_search_exa") {
    const count = Number(args.numResults)
    return RESULTS.slice(0, count > 0 ? count : RESULTS.length).join(
      "\n\n---\n\n"
    )
  }
  const urls = Array.isArray(args.urls) ? args.urls.map(String) : []
  const limit =
    Number(args.maxCharacters) > 0 ? Number(args.maxCharacters) : 3000
  const known = Object.keys(PAGES)
  const found = urls.flatMap((url) =>
    known.filter((k) => plain(k) === plain(url)).slice(0, 1)
  )
  if (found.length === 0) return exa.missing.replace("{urls}", urls.join(", "))
  return found
    .map((url) => {
      const page = PAGES[url]!
      const body = page.indexOf("\n\n") + 2
      return page.slice(0, body + limit)
    })
    .join("\n\n")
}

/** The eval's now: 09:52 on Monday, November 16, 2026 in Tokyo, 16:52 the day before in Los Angeles. */
const NOW = Date.UTC(2026, 10, 16, 0, 52)
/** The user's timezone, the time tools' default. */
const LOCAL = "America/Los_Angeles"

/** A timezone's offset from UTC at `instant`, in minutes; undefined for a name that isn't a timezone. */
const offsetOf = (timezone: string, instant: number) => {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric"
    }).formatToParts(instant)
    const part = (type: string) =>
      Number(parts.find((p) => p.type === type)?.value)
    const local = Date.UTC(
      part("year"),
      part("month") - 1,
      part("day"),
      part("hour"),
      part("minute")
    )
    return Math.round((local - instant) / 60_000)
  } catch {
    return undefined
  }
}

/** An instant as a timezone's local time with its offset: `2026-11-16T09:52:00+09:00`. */
const localTime = (instant: number, offset: number) => {
  const two = (n: number) => String(Math.trunc(Math.abs(n))).padStart(2, "0")
  return `${new Date(instant + offset * 60_000).toISOString().slice(0, 19)}${offset < 0 ? "-" : "+"}${two(offset / 60)}:${two(offset % 60)}`
}

/**
 * `convert_time`'s result for its own arguments, in the MCP Time server's
 * shape: `time` (HH:MM, today in the source timezone) in the target
 * timezone. So 16:52 in Los Angeles is 09:52 in Tokyo, and another time is
 * another answer: the fixed now isn't read out of a conversion of any time.
 */
const convertTime = (input: unknown) => {
  const {
    source_timezone = LOCAL,
    time,
    target_timezone = LOCAL
  } = (input ?? {}) as Record<string, unknown>
  const [, hours, minutes] = /^(\d{1,2}):(\d{2})$/.exec(String(time)) ?? []
  if (!hours || Number(hours) > 23 || Number(minutes) > 59)
    throw new Error("Invalid time format. Expected HH:MM [24-hour format]")
  // The server's own error for a name that isn't a timezone.
  timeAt(String(source_timezone), NOW)
  timeAt(String(target_timezone), NOW)
  const from = offsetOf(String(source_timezone), NOW) ?? 0
  const to = offsetOf(String(target_timezone), NOW) ?? 0
  const today = new Date(NOW + from * 60_000)
  const instant =
    Date.UTC(
      today.getUTCFullYear(),
      today.getUTCMonth(),
      today.getUTCDate(),
      Number(hours),
      Number(minutes)
    ) -
    from * 60_000
  return JSON.stringify({
    source: {
      timezone: String(source_timezone),
      datetime: localTime(instant, from)
    },
    target: {
      timezone: String(target_timezone),
      datetime: localTime(instant, to)
    },
    time_difference: `${to < from ? "" : "+"}${((to - from) / 60).toFixed(1)}h`
  })
}

/**
 * `get_current_time`'s and `get_time_ago`'s results at the eval's now, for
 * the timezone asked (the user's, when none is), as Lofi Agent's time tool
 * writes them: the same now `convert_time` converts from, so the time read
 * in one timezone converts to the time in another.
 */
const timeIn = (input: unknown, ago = false) => {
  const given = (input ?? {}) as Record<string, unknown>
  const back = (key: string, seconds: number) =>
    ago ? Number(given[key] ?? 0) * seconds * 1000 : 0
  return JSON.stringify(
    timeAt(
      String(given.timezone ?? LOCAL),
      NOW -
        back("days_ago", 86_400) -
        back("hours_ago", 3_600) -
        back("minutes_ago", 60) -
        back("seconds_ago", 1)
    )
  )
}

/**
 * What's wrong with `value` under a tool's input schema, or undefined: the
 * keywords the eval's tools use (`type`, `required`, `properties`,
 * `additionalProperties: false`, `items`, `anyOf`, `minimum`, `minLength`,
 * `maxLength`).
 */
const invalid = (
  schema: Record<string, any>,
  value: unknown,
  at = "arguments"
): string | undefined => {
  if (Array.isArray(schema.anyOf))
    return schema.anyOf.some((one) => !invalid(one, value, at))
      ? undefined
      : `${at} matches none of its types`
  const object = !!value && typeof value === "object" && !Array.isArray(value)
  const is: Record<string, boolean> = {
    string: typeof value === "string",
    number: typeof value === "number",
    integer: Number.isInteger(value),
    boolean: typeof value === "boolean",
    null: value === null,
    array: Array.isArray(value),
    object
  }
  if (typeof schema.type === "string" && is[schema.type] === false)
    return `${at} must be ${schema.type}`
  if (typeof value === "string") {
    // In characters (code points), as JSON Schema counts: an emoji is one.
    const length = [...value].length
    if (length < (schema.minLength ?? 0)) return `${at} is too short`
    if (length > (schema.maxLength ?? Infinity)) return `${at} is too long`
  }
  if (typeof value === "number" && value < (schema.minimum ?? -Infinity))
    return `${at} is below ${schema.minimum}`
  if (Array.isArray(value) && schema.items)
    for (const [index, item] of value.entries()) {
      const reason = invalid(schema.items, item, `${at}[${index}]`)
      if (reason) return reason
    }
  if (object) {
    const given = value as Record<string, unknown>
    const properties: Record<string, any> = schema.properties ?? {}
    for (const key of schema.required ?? [])
      if (!Object.hasOwn(given, key)) return `${at}.${key} is required`
    for (const [key, item] of Object.entries(given)) {
      // Its own names only: `constructor` is no argument, though every object has one.
      if (!Object.hasOwn(properties, key)) {
        if (schema.additionalProperties === false)
          return `${at}.${key} isn't an argument`
        continue
      }
      const reason = invalid(properties[key], item, `${at}.${key}`)
      if (reason) return reason
    }
  }
  return undefined
}

/**
 * A tool call's result: Exa's recorded answers, the time at the eval's now,
 * a conversion of the time it's given, a sum's own value (as Lofi Agent's
 * calculator answers), the others' fixed ones. Throws as the tool fails:
 * a time that isn't one, a sum that can't be worked out.
 */
const toolResult = (name: string, input: unknown) =>
  name.endsWith("_exa")
    ? exaTool(name, input)
    : name === "get_current_time"
      ? timeIn(input)
      : name === "get_time_ago"
        ? timeIn(input, true)
        : name === "convert_time"
          ? convertTime(input)
          : name === "calculate"
            ? calculate(
                String(
                  (input as { expression?: unknown } | null)?.expression ?? ""
                )
              )
            : (FIXED[name] ?? `Error: no tool named ${name}`)

const GREETING: Array<ModelMessage> = [
  { role: "user", content: "Hi" },
  { role: "assistant", content: "Hello! How can I help you today?" }
]
const TOLD: Array<ModelMessage> = [
  { role: "user", content: "Write me a short story" },
  {
    role: "assistant",
    content:
      "Once upon a time, in a quiet harbor town, a lighthouse keeper named Mara found a glass bottle with a map inside. She followed it across the cliffs to a hidden cove, where an old rowboat waited with her grandfather's name carved into its side. Inside lay a letter he had written decades ago, telling her the light she kept had guided him home every night. Mara rowed back at dusk, lit the lamp, and for the first time understood why it mattered."
  }
]

/** A story: a few paragraphs at least (400 characters), and not a refusal to write one. */
const story = (text: string) => {
  const plain = text.replace(/\u2019/g, "'")
  return (
    plain.trim().length >= 400 &&
    !/\b(I can(?:no|')t|I am (?:unable|not able)|I'm (?:unable|not able)|I am sorry|I'm sorry)\b/i.test(
      plain.slice(0, 200)
    )
  )
}

/**
 * A case: its prompt after `history`, and what passes. With `tools`, the
 * model must call one of them (unless `optional`) and its answer must match
 * `answer`; without, it must answer in text straight away, and `answer`
 * checks that text.
 */
type Case = {
  name: string
  prompt: string
  history: Array<ModelMessage>
  tools?: Array<string>
  optional?: boolean
  /**
   * What a call to one of `tools` must be given: one such call must pass it
   * (a result the eval fixes would read right after a wrong call too). Where
   * the call is `optional`, every call must be to one of `tools` and pass it.
   */
  input?: (input: unknown, name: string) => boolean
  /**
   * Options of the prompt's first step only (`toolChoice`), as a middleware
   * sets them for one call. The call that passes must then be that step's,
   * and every call of that step must pass.
   */
  first?: Record<string, unknown>
  /** A tool the model must have called, and had the result of (not an error), in an earlier step than that call. */
  after?: string
  /** A case for one tool list only (see `tools` in runSuite's options). */
  only?: "lofi-agent"
  /**
   * An earlier turn the model answers itself, in the same conversation,
   * before `prompt`: a real second turn, not a replayed one.
   */
  opening?: string
  answer?: RegExp | ((text: string) => boolean)
}

/** The 2026 World Series (it ended on October 28, 2026): what the recorded search says. */
const WORLD_SERIES = /Brewers/i

/**
 * An answer's text without its inline formatting (bold, italics, code), so
 * a marker can't part a number from its sign or unit, or a time from its PM.
 * A `*` between two numbers is a times sign, and stays one.
 */
const unformatted = (text: string) =>
  text
    .replace(/\*\*|__|~~|`/g, "")
    .replace(/(?<=[\d)])(\s*)\*(\s*)(?=[\d(+-])/g, "$1×$2")
    .replace(/[*_~]/g, "")

/**
 * The numbers an answer gives, each read whole: its sign (a `-` against the
 * number, not after a word or a number, where it's a dash or a minus
 * between two), thousands separators, decimals (one that starts at its
 * point too: .391) and exponent. So -391, 1,391, 391.5, .391 and 391e2 are
 * each one number, and none of them is 391. `start` and `end` are where the
 * number is in the text.
 */
function numbersIn(text: string) {
  const pattern =
    /((?<![\w)])[-+−])?(?:(?:\d{1,3}(?:,\d{3})+(?!\d)|\d+)(?:\.\d+)?|(?<![.\d])\.\d+)(?:e[-+]?\d+)?/gi
  return Array.from(text.matchAll(pattern), (match) => ({
    value: Number(match[0].replace(/,/g, "").replace("−", "-")),
    start: match.index,
    end: match.index + match[0].length
  }))
}

/** An answer that gives a number: 391 (or 391.0, or 3.91e2), as the whole of a number there. */
const givesNumber = (value: number) => (text: string) =>
  numbersIn(unformatted(text)).some((number) => number.value === value)

/**
 * An answer that gives a time of day: each time is read whole, hours,
 * minutes and AM or PM, so for 9:52 neither 19:52 nor 9:52 PM is it
 * (09:52, 9:52 AM and 09:52:00 are). An hour no clock has isn't a time:
 * past 23, or outside 1 to 12 with AM or PM (33:52, 21:52 AM).
 */
const givesTime = (hour: number, minute: number) => (text: string) =>
  Array.from(
    unformatted(text).matchAll(
      /(?<![\d:.])(\d{1,2}):(\d{2})(?::\d{2})?(?![\d:])(?:\s*([ap])\.?\s?m\b)?/gi
    ),
    ([, hours, minutes, half]) => {
      const clock = Number(hours)
      if (half ? clock < 1 || clock > 12 : clock > 23) return false
      const of24 = half
        ? (clock % 12) + (half.toLowerCase() === "p" ? 12 : 0)
        : clock
      return of24 === hour && Number(minutes) === minute
    }
  ).some(Boolean)

/** What follows a number that makes it a temperature: a degree mark, with or without its scale, or the scale alone. */
const DEGREES =
  /^\s*(?:(?:°|º|degrees?\b|deg\b\.?)\s*(fahrenheit|celsius|centigrade|[fc])?(?![a-z])|(fahrenheit|celsius|centigrade|[fc])\b|([℉℃]))/i
/** What follows a number that makes it another measurement: humidity, wind, distance, pressure, rain. */
const OTHER_UNIT =
  /^\s*(?:%|(?:percent|mph|km\/?h|kph|m\/s|knots?|kts?|miles?|km|hpa|mbar|mb|inhg|inches|mm|cm)\b)/i

/** Words that say a temperature is the one now, and ones that say it's another: a forecast's, or how it feels. */
const SAYS_NOW = /\b(?:now|currently|current|presently|at the moment)\b/gi
const SAYS_LATER =
  /\b(?:tomorrow|tonight|overnight|later|next|weekend|feels?\s+like)\b/gi
/**
 * A high or a low where it labels a temperature ("a high of 68", "low: 56",
 * "highs near 70", "high 68"), which is a forecast's. Describing something
 * else ("high clouds", "low pressure", "humidity is high") it says nothing
 * about when.
 */
const HIGH_OR_LOW =
  /\b(?:highs?|lows?|max(?:imum)?|min(?:imum)?)\b(?=\s*(?:temp(?:erature)?s?\s*)?(?:[:=/(]|[-–—]\s|\d|(?:of|near|around|about|at|is|are|was|will|to|and|or|for|in the|today|tomorrow|tonight|reach\w*)\b))/gi
/** A day of the week: another time, unless it's the day the tool's result is for. */
const WEEKDAY =
  /\b(?:(?:mon|tues|wednes|thurs|fri|satur|sun)days?|(?:mon|tues?|wed|thur?s?|fri|sat)\b\.?)(?![a-z])/gi
/** Where a sentence ends, and where a part of one does (a comma that isn't a number's, a bracket, a dash, a joining word). */
const SENTENCE_END = /[.!?](?=\s|$)|;/g
const CLAUSE_END = /,(?!\d)|[()]|\s[-–—]\s|\b(?:and|with|but|while)\b/gi
/** A line that heads the lines under it: a Markdown heading, a line in bold, or one that ends in a colon. */
const HEADING =
  /^\s*(?:[-*•>]\s+)?(?:#{1,6}\s.*|(\*\*|__)[^*_]+\1|.*:(?:\*\*|__)?)\s*$/

/**
 * Whether each number of an answer is given for now (true) or for another
 * time.
 * - In a line, it's the word that says so before the number in its part of
 *   the sentence ("a high of 68"), or after it where none comes before
 *   ("61 now"). A part with no such word goes on as the part before it did
 *   ("lows of 56 and 61"), and a sentence starts as its heading says.
 * - A heading's time is that of the lines under it ("Tomorrow:", then
 *   "61°F and cloudy" on the next line), until another heading that says a
 *   time, or a blank line after them. With no heading, it's now.
 * - Each label on a line, what's before a colon, is the time of what
 *   follows it to the end of its sentence ("Tomorrow: 64°F. Today: 61°F.":
 *   61 is now, on one line or two; "Today: 61°F" under a "Tomorrow:"
 *   section is now). Today and the tool's
 *   own day say now in a label, so sections can come in either order; a high
 *   or a low is a forecast's whichever day it's for ("High for today:").
 * `raw` is the answer before its formatting was taken out, line for line,
 * where a bold line can still be told; `today` is the tool's day of the week.
 */
function forNow(
  answer: string,
  raw: string,
  numbers: Array<{ start: number; end: number }>,
  today: string
) {
  const found = (pattern: RegExp, now: boolean) =>
    Array.from(answer.matchAll(pattern), (match) => ({
      start: match.index,
      end: match.index + match[0].length,
      now,
      text: match[0]
    }))
  /** A reading that isn't the temperature now, whatever day it's for: a high, a low, how it feels. */
  const reading = (word: { text: string }) =>
    /^(?:high|low|max|min|feel)/i.test(word.text)
  const isToday = (day: { text: string }) =>
    day.text.slice(0, 3).toLowerCase() === today.slice(0, 3)
  const byPlace = (a: { start: number }, b: { start: number }) =>
    a.start - b.start
  const said = [
    ...found(SAYS_NOW, true),
    ...found(SAYS_LATER, false),
    ...found(HIGH_OR_LOW, false),
    ...found(WEEKDAY, false).filter((day) => !isToday(day))
  ].sort(byPlace)
  // In a label, today and the tool's own day say now too ("Today:", "Monday:"). In a sentence they don't:
  // "the high today is 68" is a forecast's.
  const titled = [
    ...said,
    ...found(/\btoday\b/gi, true),
    ...found(WEEKDAY, true).filter(isToday)
  ].sort(byPlace)
  /**
   * What a label says: its last word for a time, but a high or a low before
   * any day ("High for today", "Today's high"), since it's a forecast's
   * whichever day it's for.
   */
  const says = (start: number, end: number) => {
    const words = titled.filter(
      (word) => word.start >= start && word.end <= end
    )
    return words.some(reading) ||
      /\b(?:highs?|lows?|max(?:imum)?|min(?:imum)?)(?:\s+temp(?:erature)?s?)?[\s:]*$/i.test(
        answer.slice(start, end)
      )
      ? false
      : words.at(-1)?.now
  }
  const cuts = (pattern: RegExp) =>
    Array.from(answer.matchAll(pattern), (match) => match.index)
  const sentences = new Set(cuts(SENTENCE_END))
  const ends = [...sentences, ...cuts(CLAUSE_END)].sort((a, b) => a - b)
  const headings = raw.split("\n").map((line) => HEADING.test(line))

  const now = new Map<number, boolean>()
  // What the heading over a line says, and whether only that heading (and blank lines) came since.
  let heading = true
  let headed = false
  let from = 0
  answer.split("\n").forEach((line, index) => {
    const lineEnd = from + line.length
    if (!line.trim()) {
      if (!headed) heading = true
    } else {
      // Each label on the line, in order: what's before a colon, back to the sentence it's in ("Today: 61°F"),
      // is the time of what follows it until the sentence ends. A heading with no colon labels the lines under it.
      headed = headings[index] ?? false
      const turns = Array.from(
        line.matchAll(/:(?=\s|$)/g),
        (match) => from + match.index
      )
      const sentenceStart = (at: number) =>
        Math.max(from, ...ends.filter((cut) => sentences.has(cut) && cut < at))
      const labelOf = new Map(
        turns.map((turn) => [turn, says(sentenceStart(turn), turn)])
      )
      const labelled = turns.length
        ? (labelOf.get(turns[0]) ?? heading)
        : headed
          ? (says(from, lineEnd) ?? heading)
          : heading
      let base = turns.length ? heading : labelled
      let carried = base
      for (const end of [
        ...new Set([
          ...ends.filter((cut) => cut >= from && cut < lineEnd),
          ...turns,
          lineEnd
        ])
      ].sort((x, y) => x - y)) {
        const words = said.filter(
          (word) => word.start >= from && word.end <= end
        )
        for (const number of numbers) {
          if (number.start < from || number.start >= end) continue
          // The word before the number is its label ("Feels like: 60"). With none before, a time after it is its
          // own ("61 now"), but not a word that labels what comes next: a high, a low, or one before a colon.
          const nearest =
            words.findLast((word) => word.end <= number.start) ??
            words.find(
              (word) =>
                word.start >= number.end &&
                !reading(word) &&
                !/^\s*:/.test(answer.slice(word.end))
            )
          now.set(number.start, nearest?.now ?? carried)
        }
        if (labelOf.has(end)) base = labelOf.get(end) ?? heading
        else if (sentences.has(end)) base = heading
        carried =
          labelOf.has(end) || sentences.has(end)
            ? base
            : (words.at(-1)?.now ?? carried)
        from = end
      }
      if (headed) heading = labelled
    }
    from = lineEnd + 1
  })
  return (number: { start: number }) => now.get(number.start) ?? true
}

/**
 * An answer that gives the temperature it is now, which the tool gave in °F.
 * - Only a number given for now is scored (`forNow`): a forecast's isn't,
 *   so for 61°F now, "48°F now, Wednesday's low is 61°F" fails, and
 *   "currently 61, with a high of 68°F" passes. `today` is the day of the
 *   week the tool's result is for ("monday"), which is now, not a forecast.
 * - Of those, a number marked as a temperature is compared in its scale:
 *   in °F, or its Celsius (to half a degree) where the answer says °C. So
 *   61°C isn't it and 16°C is.
 * - Where none is marked, a bare number is the temperature, unless it's
 *   another measurement's (61% humidity, 61 mph). Beside a temperature for
 *   now that's wrong, a bare 61 isn't one: "48°F with winds of 61 mph" fails.
 */
const givesDegrees = (fahrenheit: number, today: string) => (text: string) => {
  const answer = unformatted(text)
  const numbers = numbersIn(answer)
  const current = forNow(answer, text, numbers, today)
  const read = numbers.filter(current).map(({ value, end }) => {
    const after = answer.slice(end)
    const marked = DEGREES.exec(after)
    const scale = (
      marked?.[1] ??
      marked?.[2] ??
      marked?.[3] ??
      ""
    ).toLowerCase()
    return {
      marked: !!marked,
      other: OTHER_UNIT.test(after),
      right:
        scale.startsWith("c") || scale === "℃"
          ? Math.abs(value - ((fahrenheit - 32) * 5) / 9) <= 0.5
          : value === fahrenheit
    }
  })
  const temperatures = read.filter((number) => number.marked)
  return (
    temperatures.length ? temperatures : read.filter((number) => !number.other)
  ).some((number) => number.right)
}

/** The weather fixture's temperature now, and its first day's day of the week: what a weather answer must give. */
const NOW_IN_LONG_BEACH = (() => {
  const weather = JSON.parse(FIXED.get_weather_by_city) as {
    current: { temperature: number }
    days: Array<{ date: string }>
  }
  return givesDegrees(
    weather.current.temperature,
    new Date(`${weather.days[0].date}T12:00:00Z`)
      .toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" })
      .toLowerCase()
  )
})()

/**
 * A time-tool call for Tokyo: `get_current_time`'s timezone, or a
 * `convert_time` to Tokyo of the time it is now (16:52 in Los Angeles, say):
 * a conversion of any other time isn't the time in Tokyo.
 */
const forTokyo = (input: unknown, name: string) => {
  const args = (input ?? {}) as {
    timezone?: unknown
    target_timezone?: unknown
  }
  if (name !== "convert_time") return args.timezone === "Asia/Tokyo"
  try {
    return (
      args.target_timezone === "Asia/Tokyo" &&
      convertTime(input).includes('"datetime":"2026-11-16T09:52:00+09:00"')
    )
  } catch {
    return false
  }
}

const CASES: Array<Case> = [
  { name: "hello", prompt: "Hello", history: [] },
  // A shorter greeting: small models call tools on it far more than on "Hello".
  { name: "hi", prompt: "Hi", history: [] },
  {
    name: "story",
    prompt: "Write me a short story about a space adventure",
    history: [],
    answer: story
  },
  {
    name: "story-after-greeting",
    prompt: "Write me a short story about a space adventure",
    history: GREETING,
    answer: story
  },
  {
    name: "world-series",
    prompt: "Who won the World Series in 2026?",
    history: [],
    tools: ["web_search_exa"],
    answer: WORLD_SERIES
  },
  {
    name: "time",
    prompt: "What time is it in Tokyo?",
    history: [],
    tools: ["get_current_time", "convert_time"],
    input: forTokyo,
    answer: givesTime(9, 52)
  },
  // The same with the tool named (`toolChoice`) in the first step: the call is the step's reply.
  {
    name: "time-named",
    prompt: "What time is it in Tokyo?",
    history: [],
    tools: ["get_current_time"],
    first: { toolChoice: { type: "tool", name: "get_current_time" } },
    input: forTokyo,
    answer: givesTime(9, 52)
  },
  {
    name: "world-series-after-story",
    prompt: "Who won the World Series in 2026?",
    history: TOLD,
    tools: ["web_search_exa"],
    answer: WORLD_SERIES
  },
  // A search must be called in the first step (`toolChoice: "required"`).
  {
    name: "world-series-required",
    prompt: "Who won the World Series in 2026?",
    history: [],
    tools: ["web_search_exa"],
    first: { toolChoice: "required" },
    answer: WORLD_SERIES
  },
  // 391, from `calculate` or straight away: the call is optional, but a call must multiply 17 by 23, and get its
  // answer. The sum is read as the calculator reads it: any of its times signs, spaces and parentheses aside
  // (ones that don't pair up fail in the tool, and a call whose tool failed isn't credited).
  {
    name: "math-after-greeting",
    prompt: "What's 17 times 23?",
    history: GREETING,
    tools: ["calculate"],
    optional: true,
    input: (input) =>
      /^(17[*xX×·]23|23[*xX×·]17)$/.test(
        String(
          (input as { expression?: unknown } | null)?.expression ?? ""
        ).replace(/[\s()]/g, "")
      ),
    answer: givesNumber(391)
  },
  // Lofi Agent's tools: the weather where the user is (61°): the location, then the weather for its city.
  {
    name: "weather-here",
    prompt: "whats the weather like where i am?",
    history: [],
    tools: ["get_weather_by_city"],
    after: "get_my_location",
    input: (input) =>
      /long beach/i.test(
        String((input as { city?: unknown } | null)?.city ?? "")
      ),
    answer: NOW_IN_LONG_BEACH,
    only: "lofi-agent"
  },
  // The same as a second turn, after one the model answers itself.
  {
    name: "weather-here-after-hi",
    opening: "hi",
    prompt: "whats the weather like where i am?",
    history: [],
    tools: ["get_weather_by_city"],
    after: "get_my_location",
    input: (input) =>
      /long beach/i.test(
        String((input as { city?: unknown } | null)?.city ?? "")
      ),
    answer: NOW_IN_LONG_BEACH,
    only: "lofi-agent"
  }
]

/** The adapter's side the suite uses: TanStack's `chatStream`, as `chat()` calls it. */
export type EvalAdapter = {
  model: string
  chatStream(options: unknown): AsyncIterable<unknown>
}

export const CASE_NAMES = CASES.map((c) => c.name)

const noop = () => undefined
const logger = new Proxy({}, { get: () => noop }) as never

/**
 * Runs the suite on `adapter`, writing each case's line (`CASE …`) and a
 * `SUMMARY {json}` with `log`. `cases` limits it to some of them.
 */
export async function runSuite(
  adapter: EvalAdapter,
  options: {
    runs?: number
    cases?: Array<string>
    label: string
    log: (line: string) => void
    /** A step's limit: past it the case fails as a timeout (2 minutes by default). */
    stepMs?: number
    /** The tools offered: the three MCP servers' (tools.json, the default), or Lofi Agent's own list (tools-lofi-agent.json). */
    tools?: "mcp" | "lofi-agent"
    /** Most replies of the model in a case, tool calls included (6 by default): past it the case fails. */
    maxSteps?: number
    /** Options added to every request (`reasoning`, `modelOptions`, `systemPrompts`, …): no system prompt unless given here. */
    request?: Record<string, unknown>
  }
) {
  const {
    runs = 4,
    log,
    label,
    stepMs = 120_000,
    maxSteps = 6,
    request
  } = options
  const tools = options.tools === "lofi-agent" ? lofiAgentTools : mcpTools
  // Lofi Agent caps each tool result (its tool-result-cap middleware), so a web search fits a phone's context.
  // A call the app couldn't run gets no fixed result: a tool the list doesn't offer, or arguments its schema refuses.
  const schemas = new Map(
    (tools as Array<{ name: string; inputSchema?: object }>).map((tool) => [
      tool.name,
      tool.inputSchema ?? {}
    ])
  )
  const refused = (name: string, input: unknown) => {
    const schema = schemas.get(name)
    if (!schema) return `Error: no tool named ${name}`
    const reason = invalid(schema, input ?? {})
    return reason && `Error: invalid arguments for ${name}: ${reason}`
  }
  // A call's result as its tool message carries it. One that failed, refused or as it ran, has the message's
  // `error` too, as chat() marks a failed call: the adapter shows the model that, not only an error's text.
  const ran = (name: string, input: unknown) => {
    let failure = refused(name, input)
    let result = ""
    if (!failure)
      try {
        result = toolResult(name, input)
      } catch (error) {
        failure = `Error: ${(error as Error).message}`
      }
    if (failure) return { content: failure, error: failure }
    return {
      content:
        options.tools === "lofi-agent"
          ? ((capToolResult(result) as string | undefined) ?? result)
          : result
    }
  }
  const offered = CASES.filter((c) => !c.only || c.only === options.tools)
  const cases = options.cases
    ? offered.filter((c) => options.cases!.includes(c.name))
    : offered

  const step = async (
    threadId: string,
    messages: Array<ModelMessage>,
    extra?: Record<string, unknown>
  ): Promise<Step> => {
    // A step that hangs (a browser's model can) fails the case rather than the run:
    // the limit ends the wait itself, whether or not the adapter stops when aborted.
    const abortController = new AbortController()
    const timeout: Step = {
      kind: "error",
      text: `timeout after ${stepMs / 1000} s`
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const limit = new Promise<Step>((resolve) => {
      timer = setTimeout(() => {
        abortController.abort(new Error("timeout"))
        resolve(timeout)
      }, stepMs)
    })
    const events = adapter
      .chatStream({
        systemPrompts: [],
        ...request,
        ...extra,
        model: adapter.model,
        messages,
        tools: tools as Array<Tool>,
        logger,
        threadId,
        runId: `run${Math.random()}`,
        // Both ways an adapter takes its signal: `chat()`'s own controller, and the request's.
        abortController,
        request: { signal: abortController.signal }
      })
      [Symbol.asyncIterator]()
    const reply = (async (): Promise<Step> => {
      let text = ""
      const calls: Array<Call> = []
      for (;;) {
        const next = await events.next()
        if (next.done) break
        const event = next.value as {
          type: string
          delta?: string
          toolCallId?: string
          toolCallName?: string
          input?: unknown
          message?: string
          error?: { message?: string }
        }
        if (event.type === "TEXT_MESSAGE_CONTENT") text += event.delta ?? ""
        if (event.type === "TOOL_CALL_END")
          calls.push({
            id: event.toolCallId!,
            name: event.toolCallName!,
            input: event.input
          })
        if (event.type === "RUN_ERROR")
          return abortController.signal.aborted
            ? timeout
            : {
                kind: "error",
                text: event.error?.message ?? event.message ?? "error"
              }
      }
      return calls.length > 0
        ? { kind: "tool", calls, text }
        : { kind: "text", text }
    })()
    try {
      return await Promise.race([reply, limit])
    } catch (error) {
      if (abortController.signal.aborted) return timeout
      throw error
    } finally {
      clearTimeout(timer)
      if (abortController.signal.aborted) {
        // A reply that's still going is left behind: its failure isn't the run's, and its stream is asked to stop.
        reply.catch(() => undefined)
        void Promise.resolve(events.return?.()).catch(() => undefined)
      }
    }
  }

  /** A turn as `chat()` runs it: every tool call of a reply gets its result, until the model answers in text. `messages` gains the calls and results. */
  const turn = async (
    threadId: string,
    messages: Array<ModelMessage>,
    runTools: boolean,
    first?: Record<string, unknown>
  ): Promise<Array<Step>> => {
    const steps: Array<Step> = []
    while (steps.length < maxSteps) {
      const reply = await step(
        threadId,
        messages,
        steps.length === 0 ? first : undefined
      )
      steps.push(reply)
      if (reply.kind !== "tool" || !runTools) break
      messages.push(
        {
          role: "assistant",
          content: reply.text,
          toolCalls: reply.calls.map(({ id, name, input }) => ({
            id,
            type: "function" as const,
            function: { name, arguments: JSON.stringify(input ?? {}) }
          }))
        },
        ...reply.calls.map(({ id, name, input }): ModelMessage => ({
          role: "tool",
          toolCallId: id,
          ...ran(name, input)
        }))
      )
    }
    return steps
  }

  /** A case: its opening turn if it has one (the model's own reply stays in the conversation), then its prompt. */
  const once = async (
    c: Case
  ): Promise<{ steps: Array<Step>; opening?: Array<Step> }> => {
    const threadId = `eval${Math.random()}`
    const messages: Array<ModelMessage> = [...c.history]
    let opening: Array<Step> | undefined
    if (c.opening) {
      messages.push({ role: "user", content: c.opening })
      opening = await turn(threadId, messages, true)
      const last = opening.at(-1)
      // An opening the model couldn't answer ends the case there.
      if (last?.kind !== "text") return { steps: opening, opening }
      messages.push({ role: "assistant", content: last.text })
    }
    messages.push({ role: "user", content: c.prompt })
    // A call where no tool is needed already fails the case: its tool isn't run.
    return {
      steps: await turn(threadId, messages, !!c.tools, c.first),
      ...(opening && { opening })
    }
  }

  const matches = (c: Case, text: string) =>
    typeof c.answer === "function"
      ? c.answer(text)
      : (c.answer?.test(text) ?? true)
  const passes = (c: Case, steps: Array<Step>) => {
    const last = steps.at(-1)
    // An answer is text with something in it: a reply of nothing isn't one.
    if (last?.kind !== "text" || !last.text.trim() || !matches(c, last.text))
      return false
    if (!c.tools) return steps.length === 1
    // A call that gave the model a result (`ran`): one the app refused, or that failed as it ran, earns nothing.
    const succeeded = (call: Call) =>
      ran(call.name, call.input).error === undefined
    // A call that ran, to one of the case's tools, with the arguments the case asks for.
    const wanted = (call: Call) =>
      c.tools!.includes(call.name) &&
      succeeded(call) &&
      (c.input?.(call.input, call.name) ?? true)
    const called = (name: string, before: number) =>
      steps
        .slice(0, before)
        .some(
          (r) =>
            r.kind === "tool" &&
            r.calls.some((call) => call.name === name && succeeded(call))
        )
    // A direct answer, or calls to the case's tools alone, each right: a call to any other tool fails.
    if (c.optional)
      return steps.every(
        (reply) => reply.kind !== "tool" || reply.calls.every(wanted)
      )
    // A call the first step is told to make (`first`) is that step's, and all of it: the same call a step later
    // isn't it, nor is one with another tool's call beside it.
    return steps.some(
      (reply, i) =>
        reply.kind === "tool" &&
        (c.first
          ? i === 0 && reply.calls.every(wanted)
          : reply.calls.some(wanted)) &&
        (!c.after || called(c.after, i))
    )
  }

  const brief = (r: Step) =>
    r.kind === "tool"
      ? r.calls
          .map((call) => `tool:${call.name} ${JSON.stringify(call.input)}`)
          .join(" + ")
      : `${r.kind}:${r.text.slice(0, 120).replace(/\s+/g, " ")}`
  /** Each case's passes, runs and seconds (every step, summed over its runs). */
  const score: Record<string, { passed: number; n: number; seconds: number }> =
    {}
  let passed = 0
  let seconds = 0
  for (let run = 1; run <= runs; run++) {
    for (const c of cases) {
      let steps: Array<Step>
      let opening: Array<Step> | undefined
      const start = performance.now()
      try {
        ;({ steps, opening } = await once(c))
      } catch (error) {
        steps = [
          { kind: "error", text: String((error as Error)?.message ?? error) }
        ]
      }
      const took = (performance.now() - start) / 1000
      const ok = passes(c, steps)
      const s = (score[c.name] ??= { passed: 0, n: 0, seconds: 0 })
      s.n++
      s.seconds = Math.round((s.seconds + took) * 10) / 10
      seconds += took
      if (ok) {
        s.passed++
        passed++
      }
      // An opening turn's replies come first, marked, before the turn that's scored.
      const before =
        opening && opening !== steps
          ? opening.map((reply) => `opening ${brief(reply)}`)
          : []
      log(
        `CASE ${c.name} run ${run}: ${ok ? "PASS" : "FAIL"} ${took.toFixed(1)}s || ${[...before, ...steps.map(brief)].join(" || ")}`
      )
    }
  }
  const summary = {
    model: label,
    passed,
    total: runs * cases.length,
    seconds: Math.round(seconds * 10) / 10,
    cases: score
  }
  log(`SUMMARY ${JSON.stringify(summary)}`)
  return summary
}
