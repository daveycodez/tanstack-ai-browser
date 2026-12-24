import assert from "node:assert/strict"
import { afterEach, beforeEach, test } from "node:test"

import { keepAboveKeyboard } from "./keyboard.ts"

/** A page with a layout, a field and a button in it, and a dialog's field. */
function fakePage() {
  const element = (isField: boolean) => ({
    scrollIntoView: () => undefined,
    matches: () => isField
  })
  const field = element(true)
  const button = element(false)
  const dialogField = element(true)
  const body = {}
  const style = { marginTop: "", height: "" }
  const layout = {
    style,
    contains: (node: unknown) => node === field || node === button
  }
  const viewport = Object.assign(new EventTarget(), { height: 800, scale: 1 })
  const window = Object.assign(new EventTarget(), {
    visualViewport: viewport,
    scrollY: 0,
    scrollTo(_x: number, y: number) {
      window.scrollY = y
    }
  })
  const document = Object.assign(new EventTarget(), {
    activeElement: body as unknown,
    body,
    documentElement: { clientHeight: 800 }
  })
  return {
    window,
    document,
    style,
    layout: layout as unknown as HTMLElement,
    focus(on: "field" | "button" | "dialog" | "nothing") {
      document.activeElement = {
        field,
        button,
        dialog: dialogField,
        nothing: body
      }[on]
      if (on !== "nothing") document.dispatchEvent(new Event("focusin"))
    },
    resize(page: number, visible: number, scale = 1) {
      document.documentElement.clientHeight = page
      Object.assign(viewport, { height: visible, scale })
      viewport.dispatchEvent(new Event("resize"))
    }
  }
}

let page: ReturnType<typeof fakePage>
let stop: () => void

beforeEach(() => {
  page = fakePage()
  Object.assign(globalThis, { window: page.window, document: page.document })
  stop = keepAboveKeyboard(page.layout)
})

afterEach(() => {
  stop()
  Reflect.deleteProperty(globalThis, "window")
  Reflect.deleteProperty(globalThis, "document")
})

const fitted = (top: number, height: number) => ({
  marginTop: `${top}px`,
  height: `${height}px`
})
const untouched = { marginTop: "", height: "" }

test("the layout takes the space over the keyboard, and all of it after", () => {
  page.focus("field")
  assert.deepEqual(page.style, untouched)
  page.resize(800, 500)
  assert.deepEqual(page.style, fitted(300, 500))
  assert.equal(page.window.scrollY, 300)
  page.resize(800, 800)
  assert.deepEqual(page.style, untouched)
})

test("the page changing height under the same keyboard", () => {
  page.focus("field")
  page.resize(800, 500)
  page.resize(600, 300)
  assert.deepEqual(page.style, fitted(300, 300))
  page.resize(800, 500)
  assert.deepEqual(page.style, fitted(300, 500))
})

test("the page alone changing height", () => {
  page.focus("field")
  page.resize(800, 500)
  page.document.documentElement.clientHeight = 700
  page.window.dispatchEvent(new Event("resize"))
  assert.deepEqual(page.style, fitted(200, 500))
})

test("with little space the bottom of the layout stays in view", () => {
  page.focus("field")
  page.resize(400, 110)
  assert.deepEqual(page.style, fitted(160, 240))
  assert.equal(page.window.scrollY, 290)
})

test("a dialog's field is left to the dialog", () => {
  page.focus("dialog")
  page.resize(800, 500)
  assert.deepEqual(page.style, untouched)
  assert.equal(page.window.scrollY, 0)
  // The keyboard stays open as focus moves.
  page.focus("field")
  assert.deepEqual(page.style, fitted(300, 500))
  page.focus("dialog")
  assert.deepEqual(page.style, untouched)
})

for (const other of ["nothing", "button"] as const) {
  test(`the field losing focus to ${other} keeps the layout up until the keyboard has gone`, () => {
    page.focus("field")
    page.resize(800, 500)
    page.focus(other)
    // Its height can change a little, and the page can turn.
    page.resize(800, 501)
    assert.deepEqual(page.style, fitted(299, 501))
    page.resize(400, 250)
    assert.deepEqual(page.style, fitted(150, 250))
    page.resize(800, 500)
    assert.deepEqual(page.style, fitted(300, 500))
    page.resize(800, 800)
    assert.deepEqual(page.style, untouched)
    // No field focused and no keyboard before: not a keyboard.
    page.resize(800, 740)
    assert.deepEqual(page.style, untouched)
  })

  test(`a visible part left short after the keyboard, with ${other} focused`, () => {
    page.focus("field")
    page.resize(800, 500)
    page.focus(other)
    page.resize(800, 732)
    assert.deepEqual(page.style, untouched)
    page.focus("field")
    page.resize(800, 500)
    assert.deepEqual(page.style, fitted(300, 500))
  })
}

test("pinch zoom isn't a keyboard, and scrolls freely", () => {
  page.focus("field")
  page.resize(800, 400, 2)
  assert.deepEqual(page.style, untouched)
  page.resize(800, 250, 2)
  assert.deepEqual(page.style, fitted(300, 500))
  assert.equal(page.window.scrollY, 0)
})

test("stopping gives the layout its height back", () => {
  page.focus("field")
  page.resize(800, 500)
  stop()
  assert.deepEqual(page.style, untouched)
  page.resize(800, 400)
  assert.deepEqual(page.style, untouched)
})
