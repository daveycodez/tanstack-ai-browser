// The suite's own behaviour, on adapters made up here: `node --test evals/tool-calling/suite.test.mjs`.
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const { build } = createRequire(
  new URL("../../packages/prompt-api/package.json", import.meta.url)
)("esbuild")
const bundle = await build({
  entryPoints: [fileURLToPath(new URL("./suite.ts", import.meta.url))],
  bundle: true,
  format: "esm",
  platform: "node",
  write: false,
  logLevel: "silent"
})
const { runSuite } = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString("base64")}`
)

const text = (delta) => ({ type: "TEXT_MESSAGE_CONTENT", delta })
const call = (toolCallId, toolCallName, input) => ({
  type: "TOOL_CALL_END",
  toolCallId,
  toolCallName,
  input
})
/** An adapter whose replies come from `reply(options)`: a list of events. */
const adapterOf = (reply) => ({
  model: "fake",
  async *chatStream(options) {
    yield* await reply(options)
  }
})
const run = (adapter, cases, extra = {}) => {
  const lines = []
  return runSuite(adapter, {
    runs: 1,
    cases,
    label: "fake",
    log: (line) => lines.push(line),
    ...extra
  }).then((summary) => ({ summary, lines }))
}

test("every tool call of a reply gets its result before the model goes on", async () => {
  const requests = []
  const { summary } = await run(
    adapterOf(({ messages }) => {
      requests.push(messages)
      return messages.some((m) => m.role === "tool")
        ? [text("It is 9:52 in Tokyo.")]
        : [
            call("a", "get_current_time", { timezone: "Asia/Tokyo" }),
            call("b", "convert_time", { time: "09:52" })
          ]
    }),
    ["time"]
  )
  assert.equal(summary.passed, 1)
  const [, second] = requests
  assert.deepEqual(
    second.at(-3).toolCalls.map((c) => c.id),
    ["a", "b"]
  )
  assert.deepEqual(
    second.slice(-2).map((m) => [m.role, m.toolCallId]),
    [
      ["tool", "a"],
      ["tool", "b"]
    ]
  )
})

test("a reply that never comes ends at the step's limit, with the adapter told to stop both ways", async () => {
  let seen
  const started = Date.now()
  const { summary, lines } = await run(
    adapterOf((options) => {
      seen = options
      return new Promise(() => undefined)
    }),
    ["hello"],
    { stepMs: 200 }
  )
  assert.ok(Date.now() - started < 2000)
  assert.equal(summary.passed, 0)
  assert.match(lines[0], /FAIL .* error:timeout after 0\.2 s/)
  assert.equal(seen.abortController.signal.aborted, true)
  assert.equal(seen.request.signal.aborted, true)
})

test("a reply of nothing is not an answer", async () => {
  const { summary } = await run(
    adapterOf(() => []),
    ["hello"]
  )
  assert.equal(summary.passed, 0)
  const answered = await run(
    adapterOf(() => [text("Hello!")]),
    ["hello"]
  )
  assert.equal(answered.summary.passed, 1)
})

test("local weather passes only after the location's result, not on a guessed city", async () => {
  const guessed = await run(
    adapterOf(({ messages }) =>
      messages.some((m) => m.role === "tool")
        ? [text("It's 61 degrees.")]
        : [call("w", "get_weather_by_city", { city: "Long Beach" })]
    ),
    ["weather-here"],
    { tools: "lofi-agent" }
  )
  assert.equal(guessed.summary.passed, 0)
  const located = await run(
    adapterOf(({ messages }) => {
      const results = messages.filter((m) => m.role === "tool").length
      return results === 0
        ? [call("l", "get_my_location", {})]
        : results === 1
          ? [call("w", "get_weather_by_city", { city: "Long Beach" })]
          : [text("It's 61 degrees.")]
    }),
    ["weather-here"],
    { tools: "lofi-agent" }
  )
  assert.equal(located.summary.passed, 1)
})

test("the time passes only from a call for Tokyo: the fixed result after another timezone isn't the model's", async () => {
  const askedFor = (timezone) =>
    adapterOf(({ messages }) =>
      messages.some((m) => m.role === "tool")
        ? [text("It is 9:52 in Tokyo.")]
        : [call("t", "get_current_time", { timezone })]
    )
  assert.equal(
    (await run(askedFor("America/New_York"), ["time"])).summary.passed,
    0
  )
  assert.equal((await run(askedFor("Asia/Tokyo"), ["time"])).summary.passed, 1)
  const converted = adapterOf(({ messages }) =>
    messages.some((m) => m.role === "tool")
      ? [text("It is 9:52 in Tokyo.")]
      : [
          call("c", "convert_time", {
            source_timezone: "America/Los_Angeles",
            time: "16:52",
            target_timezone: "Asia/Tokyo"
          })
        ]
  )
  assert.equal((await run(converted, ["time"])).summary.passed, 1)
})

test("an optional call must be right too: calculate with other numbers fails, even with the right answer after", async () => {
  const calculated = (expression) =>
    adapterOf(({ messages }) =>
      messages.some((m) => m.role === "tool")
        ? [text("It's 391.")]
        : [call("m", "calculate", { expression })]
    )
  assert.equal(
    (await run(calculated("17 + 23"), ["math-after-greeting"])).summary.passed,
    0
  )
  assert.equal(
    (await run(calculated("17 * 23"), ["math-after-greeting"])).summary.passed,
    1
  )
  assert.equal(
    (
      await run(
        adapterOf(() => [text("391")]),
        ["math-after-greeting"]
      )
    ).summary.passed,
    1,
    "no call is fine"
  )
})

test("a tool the first step is told to call must be called there, and an optional call's turn has no other call", async () => {
  // Another tool first, the named one only in the next step: the first step wasn't the call it was held to.
  const late = adapterOf(({ messages }) => {
    const results = messages.filter((m) => m.role === "tool").length
    return results === 0
      ? [call("c", "calculate", { expression: "1+1" })]
      : results === 1
        ? [call("t", "get_current_time", { timezone: "Asia/Tokyo" })]
        : [text("It is 9:52 in Tokyo.")]
  })
  assert.equal((await run(late, ["time-named"])).summary.passed, 0)
  // An unrelated search, then the right number: not a direct answer, nor the calculator.
  const searched = adapterOf(({ messages }) =>
    messages.some((m) => m.role === "tool")
      ? [text("391")]
      : [call("s", "web_search_exa", { query: "17 times 23" })]
  )
  assert.equal((await run(searched, ["math-after-greeting"])).summary.passed, 0)
})

test("a call the app couldn't run gets an error, not the fixed result, and doesn't pass", async () => {
  const results = []
  const calling = (name, input, answer) =>
    adapterOf(({ messages }) => {
      const result = messages.find((m) => m.role === "tool")
      if (!result) return [call("x", name, input)]
      results.push(result.content)
      return [text(answer)]
    })
  // Lofi Agent offers one time tool, not the Time server's three.
  const converted = await run(
    calling(
      "convert_time",
      { time: "16:52", target_timezone: "Asia/Tokyo" },
      "It is 09:52."
    ),
    ["time"],
    { tools: "lofi-agent" }
  )
  assert.equal(converted.summary.passed, 0)
  assert.match(results[0], /^Error: no tool named convert_time/)
  // convert_time requires `time`.
  const tokyo = await run(
    calling("convert_time", { target_timezone: "Asia/Tokyo" }, "It is 09:52."),
    ["time"]
  )
  assert.equal(tokyo.summary.passed, 0)
  assert.match(results[1], /^Error: .*time/)
  // An argument of the wrong type.
  const typed = await run(
    calling("get_current_time", { timezone: 9 }, "It is 09:52."),
    ["time"]
  )
  assert.equal(typed.summary.passed, 0)
  assert.match(results[2], /^Error: .*timezone/)
})

test("a named tool's first reply is that tool's calls alone: another call beside it fails", async () => {
  const both = adapterOf(({ messages }) =>
    messages.some((m) => m.role === "tool")
      ? [text("09:52")]
      : [
          call("t", "get_current_time", { timezone: "Asia/Tokyo" }),
          call("c", "calculate", { expression: "1+1" })
        ]
  )
  assert.equal((await run(both, ["time-named"])).summary.passed, 0)
})

test("a location call that was refused isn't the location's result: the weather after it doesn't pass", async () => {
  const errors = []
  const { summary } = await run(
    adapterOf(({ messages }) => {
      const results = messages.filter((m) => m.role === "tool")
      errors.push(...results.slice(errors.length).map((m) => m.error))
      return results.length === 0
        ? [call("l", "get_my_location", [])]
        : results.length === 1
          ? [call("w", "get_weather_by_city", { city: "Long Beach" })]
          : [text("It's 61 degrees.")]
    }),
    ["weather-here"],
    { tools: "lofi-agent" }
  )
  assert.equal(summary.passed, 0)
  // The model is told the call failed, as chat() tells it: the message's `error`, not only its content.
  assert.match(errors[0], /invalid arguments for get_my_location/)
  assert.equal(errors[1], undefined, "the weather call ran")
})

test("convert_time answers for the time it's given: another time's conversion isn't 9:52, and doesn't pass", async () => {
  const results = []
  const converting = (input) =>
    adapterOf(({ messages }) => {
      const result = messages.find((m) => m.role === "tool")
      if (!result) return [call("c", "convert_time", input)]
      results.push(JSON.parse(result.content))
      return [text("It is 09:52 in Tokyo.")]
    })
  const midnight = await run(
    converting({
      source_timezone: "UTC",
      time: "00:00",
      target_timezone: "Asia/Tokyo"
    }),
    ["time"]
  )
  assert.equal(midnight.summary.passed, 0)
  assert.equal(results[0].target.datetime, "2026-11-16T09:00:00+09:00")
  assert.equal(results[0].time_difference, "+9.0h")
  // The recorded conversion: the user's own time, 16:52 in Los Angeles.
  const now = await run(
    converting({ time: "16:52", target_timezone: "Asia/Tokyo" }),
    ["time"]
  )
  assert.equal(now.summary.passed, 1)
  assert.deepEqual(results[1], {
    source: {
      timezone: "America/Los_Angeles",
      datetime: "2026-11-15T16:52:00-08:00"
    },
    target: { timezone: "Asia/Tokyo", datetime: "2026-11-16T09:52:00+09:00" },
    time_difference: "+17.0h"
  })
})

test("arguments are checked as the schema says: a length in characters, and only the arguments it declares", async () => {
  const searching = (input) =>
    adapterOf(({ messages }) =>
      messages.some((m) => m.role === "tool")
        ? [text("The Brewers won.")]
        : [call("s", "web_search_exa", input)]
    )
  // 2,050 emoji are 4,100 UTF-16 units, and 2,050 characters: within the objective's 4,096.
  const long = {
    query: "World Series 2026",
    objective: "\u{1F600}".repeat(2050)
  }
  assert.equal((await run(searching(long), ["world-series"])).summary.passed, 1)
  // Not an argument, though every object has one.
  const extra = {
    query: "World Series 2026",
    objective: "Who won",
    constructor: "x"
  }
  assert.equal(
    (await run(searching(extra), ["world-series"])).summary.passed,
    0
  )
})

test("calculate answers for its own expression, on either list", async () => {
  for (const tools of ["mcp", "lofi-agent"]) {
    const results = []
    const { summary } = await run(
      adapterOf(({ messages }) => {
        const given = messages.filter((m) => m.role === "tool")
        results.push(...given.slice(results.length).map((m) => m.content))
        return given.length === 0
          ? [call("a", "calculate", { expression: "17 * 23" })]
          : given.length === 1
            ? [call("b", "calculate", { expression: "23 × 17" })]
            : [text("It's 391.")]
      }),
      ["math-after-greeting"],
      { tools }
    )
    assert.equal(summary.passed, 1, tools)
    assert.deepEqual(results, ["391", "391"])
  }
  // Another sum's value isn't 391, and a broken one is an error.
  const results = []
  await run(
    adapterOf(({ messages }) => {
      const given = messages.filter((m) => m.role === "tool")
      results.push(...given.slice(results.length).map((m) => m.content))
      return given.length === 0
        ? [call("a", "calculate", { expression: "17 + 23" })]
        : given.length === 1
          ? [call("b", "calculate", { expression: "17 *" })]
          : [text("40")]
    }),
    ["math-after-greeting"]
  )
  assert.deepEqual(results, [
    "40",
    "Error: Invalid expression: it ends too soon"
  ])
})

test("the calculator and the case read a sum the same way: 17x23 is worked out, so the call that passes got 391", async () => {
  for (const tools of ["mcp", "lofi-agent"])
    for (const expression of [
      "17x23",
      "17 x 23",
      "23×17",
      "17X23",
      "17·23",
      "(17 * 23)",
      "(17) * (23)"
    ]) {
      const results = []
      const { summary } = await run(
        adapterOf(({ messages }) => {
          const given = messages.filter((m) => m.role === "tool")
          results.push(...given)
          return given.length
            ? [text("It's 391.")]
            : [call("m", "calculate", { expression })]
        }),
        ["math-after-greeting"],
        { tools }
      )
      assert.equal(summary.passed, 1, `${expression} (${tools})`)
      // The call the case credits is one the tool answered: no error, and the product.
      assert.deepEqual(
        results.map(({ content, error }) => ({ content, error })),
        [{ content: "391", error: undefined }]
      )
    }
})

test("a call is credited only when its tool ran: the right sum in parentheses that don't close isn't one", async () => {
  for (const expression of [
    "(17 * 23",
    "17) * (23",
    "17 * 23 * 1",
    "17 + 23",
    "1(7) * 23",
    "17 ** 23",
    "17 * 2 3"
  ]) {
    const { summary } = await run(
      adapterOf(({ messages }) =>
        messages.some((m) => m.role === "tool")
          ? [text("It's 391.")]
          : [call("m", "calculate", { expression })]
      ),
      ["math-after-greeting"]
    )
    assert.equal(summary.passed, 0, expression)
  }
})

test("an answer is the tool's whole value: 19:52 isn't 9:52, and 1391 isn't 391", async () => {
  const answered = (name, input, answer, cases, tools) =>
    run(
      adapterOf(({ messages }) => {
        const results = messages.filter((m) => m.role === "tool").length
        // Lofi's weather needs the location first.
        if (cases[0] === "weather-here" && results === 0)
          return [call("l", "get_my_location", {})]
        return results === (cases[0] === "weather-here" ? 1 : 0)
          ? [call("x", name, input)]
          : [text(answer)]
      }),
      cases,
      { tools }
    ).then(({ summary }) => summary.passed)
  const time = (answer, c = "time-named") =>
    answered("get_current_time", { timezone: "Asia/Tokyo" }, answer, [c])
  for (const c of ["time", "time-named"]) {
    assert.equal(await time("It's 19:52 in Tokyo.", c), 0, c)
    assert.equal(await time("It's 9:52 AM in Tokyo.", c), 1, c)
  }
  for (const wrong of [
    "It's 9:52 PM in Tokyo.",
    "It is 09:52:00 p.m. there.",
    "09:520",
    "The time is 109:52.",
    // Formatting between the time and its PM doesn't hide it.
    "It is **9:52** PM in Tokyo",
    "It is *9:52* p.m. in Tokyo",
    "It is `09:52`pm",
    "__9:52:00__ PM",
    // An hour no clock has isn't wrapped round to one.
    "33:52",
    "It's 21:52 AM in Tokyo.",
    "57:52 PM",
    "0:52 AM"
  ])
    assert.equal(await time(wrong), 0, wrong)
  for (const right of [
    "09:52",
    "It is currently 09:52:00 in Tokyo (2026-11-16T09:52:00+09:00).",
    "**9:52 a.m.**, Monday. In Los Angeles it's 4:52 PM.",
    "It is **9:52** AM in Tokyo",
    "*09:52* (Tokyo), which is 4:52 PM the day before in Los Angeles",
    "It's 9:52."
  ])
    assert.equal(await time(right), 1, right)

  const sum = (answer) =>
    answered("calculate", { expression: "17 * 23" }, answer, [
      "math-after-greeting"
    ])
  for (const wrong of [
    "It's 1391.",
    "3910",
    "391.5",
    "0.391",
    "1,391",
    "391,000",
    // A number is read whole, with its sign and exponent.
    "The answer is -391",
    "The answer is −391.",
    "The answer is -**391**",
    "The answer is 391e2",
    "3.91e3",
    "391E-1",
    // A decimal that starts at its point is a whole number too.
    "The answer is .391.",
    "-.391"
  ])
    assert.equal(await sum(wrong), 0, wrong)
  for (const right of [
    "It's 391.",
    "17 × 23 = **391**",
    "391.0",
    "17*23=391, so 391",
    "17 * 23 = 391",
    "**17** * **23** = **391**",
    "The answer is +391.",
    "3.91e2",
    "17 times 23 - that's 391",
    "It's 391 - you're welcome",
    "17 times 23 is...391",
    ".391e3"
  ])
    assert.equal(await sum(right), 1, right)
  // No call, and the wrong number: the direct answer is held to the same value.
  assert.equal(
    (
      await run(
        adapterOf(() => [text("1391")]),
        ["math-after-greeting"]
      )
    ).summary.passed,
    0
  )

  const weather = (answer) =>
    answered(
      "get_weather_by_city",
      { city: "Long Beach" },
      answer,
      ["weather-here"],
      "lofi-agent"
    )
  for (const wrong of [
    "It's 161 degrees.",
    "It's 61.5°F.",
    // A unit the answer gives is the one its number is in: the tool's 61 is °F, about 16°C.
    "It is 61°C",
    "It is 61 degrees Celsius.",
    "It's **61**°C right now",
    "It's 61 C.",
    "It's 61℃.",
    "It's 16°F.",
    "It's -61°F",
    "Humidity is 61%.",
    // Another measurement's 61 isn't the temperature, least of all beside a temperature that's wrong.
    "48°F with 61 percent humidity",
    "48°F with winds of 61 mph",
    "It's 48 degrees. Humidity: 61.",
    "Winds of 61 mph.",
    "Wind 61 km/h, humidity 78%",
    "It's .61°F",
    // The temperature scored is the one the answer gives for now: a forecast's 61 isn't it.
    "It is 48°F now. Wednesday’s forecast low is 61°F.",
    "It is 48°F now. Wednesday's forecast low is 61°F.",
    "Wednesday's low is 61°F.",
    "Today's high is 61°F",
    "It's 48°F but feels like 61°F",
    "Lows of 56 and 61°F this week. Now: 48°F.",
    "Tomorrow 61°F, currently 48°F",
    "- Now: 48°F\n- Wed: high 70°F, low 61°F",
    "Current Conditions: * Temperature: 48°F * Feels Like: 61°F",
    "61°F tomorrow, 48°F now",
    // A heading's time goes on into the lines under it.
    "Current conditions: 48°F.\nTomorrow:\n61°F and cloudy.",
    "**Now:** 48°F\n\n**Tomorrow:**\n\n- 61°F, cloudy",
    "## Wednesday\nCloudy. 61°F.\n\nRight now it's 48°F.",
    "Tuesday, November 17:\n61°F and cloudy.\nNow: 48°F",
    "**Tomorrow**\n61°F\n**Now**\n48°F",
    "Tomorrow:\n61°F\nToday:\n48°F",
    "Today:\n48°F\nTomorrow:\n61°F",
    "Today's high:\n61°F\nNow:\n48°F",
    "Tuesday:\n61°F\nMonday:\n48°F",
    // A high or a low is a forecast's, whatever day it's for.
    "Now: 48°F\nHigh for today:\n61°F",
    "It is 48°F now.\n**Today's High**\n61°F",
    "Tomorrow: 61°F\nToday: 48°F",
    "**Tomorrow: 61°F**\n**Today: 48°F**",
    // Every label on a line is read, so a space or a line break between sentences scores the same.
    "Tomorrow: 61°F. Today: 48°F.",
    "Tomorrow: 61°F.\nToday: 48°F.",
    "Today: 48°F. Tomorrow: 61°F.",
    "Today: 48°F.\nTomorrow: 61°F.",
    "Now: 48°F. High: 61°F. Low: 56°F.",
    // Another day than the fixture's (a Monday) is another time.
    "As of Tuesday morning, it will be 61°F"
  ])
    assert.equal(await weather(wrong), 0, wrong)
  for (const right of [
    "It's 61°F (16°C) and clear.",
    "It's 61 degrees.",
    "It is **61°F**, partly cloudy.",
    "61 degrees Fahrenheit",
    "It's 61 °F, and feels like 60°F",
    "It's about 16°C.",
    "16.1 degrees Celsius",
    "16℃",
    "61℉",
    "Partly cloudy, 61. High of 68.",
    "61 and partly cloudy in Long Beach, with 78% humidity and a 5 mph wind",
    "It's 61°F with 78 percent humidity and winds of 5 mph. Tomorrow: 64°F.",
    "61°F (51°C)",
    // A bare number given for now is the temperature, whatever unit the forecast beside it has.
    "It is currently 61, with a high of 68°F today.",
    "61, with a high of 68°F",
    "Right now it's 61°F; tomorrow's high is 64°F.",
    "High 68°F, low 56°F, currently 61°F",
    "Tomorrow will be 64°F, but right now it's 61°F",
    "The current weather in Long Beach, California is 61°F (16°C) and feels like 60°F.",
    "Currently 61°F today's high 68°F",
    "- Now: 61°F\n- Wed: high 70°F, low 61°F",
    // A label is before its value, so the next label isn't this number's.
    "Current Conditions: * Temperature: 61°F * Feels Like: 60°F * Humidity: 78%",
    "64°F tomorrow, 61°F now",
    "Current conditions:\n61°F and cloudy.\nTomorrow:\n64°F.",
    "**Tomorrow:**\n64°F and sunny.\n\nIt's 61°F.",
    "## Monday, November 16\n61°F, partly cloudy\n## Tuesday\n64°F",
    // A heading for today, or for the fixture's day, starts a section for now, in either order.
    "Tomorrow:\n64°F\nToday:\n61°F",
    "Today:\n61°F\nTomorrow:\n64°F",
    "Tomorrow:\n64°F\nMonday:\n61°F",
    "## Tuesday\n64°F\n## Monday, November 16\n61°F, partly cloudy",
    "**Tomorrow**\n64°F\n\n**Today**\n61°F",
    // A line's own label is its time, on a heading line and on any other.
    "Tomorrow:\n64°F\n**Today: 61°F**",
    "**Today: 61°F**\nTomorrow:\n64°F",
    "Tomorrow:\n64°F\nToday: 61°F",
    "Tomorrow: 64°F\nToday: 61°F",
    "Tomorrow:\n64°F\nMonday, November 16: 61°F",
    "High for today:\n68°F\nNow:\n61°F",
    "Tomorrow: 64°F. Today: 61°F.",
    "Tomorrow: 64°F.\nToday: 61°F.",
    "Today: 61°F. Tomorrow: 64°F.",
    "Today: 61°F.\nTomorrow: 64°F.",
    "Tomorrow: 64°F. Now: 61°F. Wednesday: 61°F.",
    "Tomorrow: 64°F. It's 61°F in Long Beach.",
    // The fixture's own day is now, and a high or low that isn't a temperature's is no forecast.
    "As of Monday morning, it is 61°F in Long Beach",
    "Long Beach is 61°F under high clouds",
    "61°F with low clouds and high humidity",
    "UV index: high\nTemperature: 61°F",
    "High pressure today: 61°F and clear"
  ])
    assert.equal(await weather(right), 1, right)
})

test("the time tools share one now: the time read in one timezone converts to 9:52 in Tokyo", async () => {
  const results = []
  const reading = (calls, answer, cases = ["time"]) =>
    run(
      adapterOf(({ messages }) => {
        const given = messages.filter((m) => m.role === "tool")
        results.push(...given.slice(results.length))
        return given.length < calls.length
          ? [call(`c${given.length}`, ...calls[given.length])]
          : [text(answer)]
      }),
      cases
    )
  // UTC's time, then its conversion: a correct two-tool sequence.
  const twoTools = await reading(
    [
      ["get_current_time", { timezone: "UTC" }],
      [
        "convert_time",
        { source_timezone: "UTC", time: "00:52", target_timezone: "Asia/Tokyo" }
      ]
    ],
    "It is 09:52 in Tokyo."
  )
  assert.equal(twoTools.summary.passed, 1)
  assert.deepEqual(JSON.parse(results[0].content), {
    timezone: "UTC",
    datetime: "2026-11-16T00:52:00+00:00",
    day_of_week: "Monday",
    is_dst: false
  })
  assert.equal(
    JSON.parse(results[1].content).target.datetime,
    "2026-11-16T09:52:00+09:00"
  )
  // No timezone is the user's, as the tool's default says; Tokyo's is 9:52; a day ago is a day before it.
  results.length = 0
  await reading(
    [
      ["get_current_time", {}],
      ["get_current_time", { timezone: "Asia/Tokyo" }],
      ["get_time_ago", { timezone: "Asia/Tokyo", days_ago: 1, hours_ago: 2 }]
    ],
    "It is 09:52 in Tokyo."
  )
  assert.deepEqual(
    results.map((m) => JSON.parse(m.content).datetime),
    [
      "2026-11-15T16:52:00-08:00",
      "2026-11-16T09:52:00+09:00",
      "2026-11-15T07:52:00+09:00"
    ]
  )
  assert.equal(JSON.parse(results[0].content).day_of_week, "Sunday")
})

test("a tool that fails as it runs is marked as an error too, not only one that's refused", async () => {
  const results = []
  await run(
    adapterOf(({ messages }) => {
      const given = messages.filter((m) => m.role === "tool")
      results.push(...given.slice(results.length))
      const calls = [
        [
          "convert_time",
          {
            source_timezone: "UTC",
            time: "25:00",
            target_timezone: "Asia/Tokyo"
          }
        ],
        ["get_current_time", { timezone: "Mars/Base" }],
        ["calculate", { expression: "1 / 0" }],
        ["get_current_time", { timezone: "Asia/Tokyo" }]
      ]
      return given.length < calls.length
        ? [call(`c${given.length}`, ...calls[given.length])]
        : [text("It is 09:52 in Tokyo.")]
    }),
    ["time"]
  )
  assert.match(results[0].error, /Invalid time format/)
  assert.equal(results[0].content, results[0].error)
  assert.match(results[1].error, /Invalid timezone/)
  assert.match(results[2].error, /division by zero/)
  assert.equal(results[3].error, undefined, "a call that ran")
})

test("a case's first-step options go to its first step only", async () => {
  const choices = []
  const { summary } = await run(
    adapterOf(({ messages, toolChoice }) => {
      choices.push(toolChoice)
      return messages.some((m) => m.role === "tool")
        ? [text("It is 9:52 in Tokyo.")]
        : [call("t", "get_current_time", { timezone: "Asia/Tokyo" })]
    }),
    ["time-named"]
  )
  assert.equal(summary.passed, 1)
  assert.deepEqual(choices, [
    { type: "tool", name: "get_current_time" },
    undefined
  ])
})
