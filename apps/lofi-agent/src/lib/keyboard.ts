import { useEffect, useRef } from "react"

/**
 * The least height the layout keeps, in px: the header and the composer. With
 * less than that over the keyboard (a phone in landscape), the header is what
 * leaves the screen.
 */
const MIN_HEIGHT = 240

/**
 * The least an on-screen keyboard covers, in px. iOS 26 can leave the visible
 * part of the page 68px short after the keyboard has gone.
 */
const MIN_KEYBOARD = 100

/** What the keyboard opens for. */
const FIELD = "input, textarea, [contenteditable]"

/**
 * Keeps a full-height layout above the on-screen keyboard on iOS, in Safari
 * and in the app. iOS leaves the page as tall as it was and scrolls all of it
 * up, so the header leaves the screen and the keyboard can cover the bottom.
 * Returns what stops it.
 *
 * While the keyboard is open the layout gives up its height at the top (a
 * margin takes its place) and the page stays scrolled down by as much. The
 * bottom of the layout doesn't move on the page, so iOS's own scroll, which
 * brings the focused field above the keyboard, ends just where the layout
 * belongs, and the two rise together. Giving up the height at the bottom
 * instead makes the page jump: iOS scrolls all the same and has to be
 * scrolled back.
 *
 * Only for focus in the layout: a dialog over it moves itself clear of the
 * keyboard (React Aria), and needs the page's scroll left alone.
 *
 * Browsers that resize the page for the keyboard have nothing to give up:
 * Android's web view, and Android's browsers with the viewport's
 * interactive-widget=resizes-content (src/routes/__root.tsx), which iOS
 * doesn't know.
 */
export function keepAboveKeyboard(layout: HTMLElement): () => void {
  const viewport = window.visualViewport
  if (!viewport) return () => undefined
  let inset = 0
  let margin = ""
  let height = ""

  const update = () => {
    const focused = document.activeElement
    const pageHeight = document.documentElement.clientHeight
    // The page's height less the visible part's, at any pinch zoom.
    const covered = Math.round(pageHeight - viewport.height * viewport.scale)
    const isInLayout = layout.contains(focused)
    // With no field focused, a layout above the keyboard stays there until
    // the keyboard has gone.
    const isOurs =
      (isInLayout && focused?.matches(FIELD)) ||
      (inset > 0 &&
        covered >= MIN_KEYBOARD &&
        (isInLayout || !focused || focused === document.body))
    inset = isOurs ? Math.max(0, covered) : 0

    const top = Math.min(inset, Math.max(0, pageHeight - MIN_HEIGHT))
    const nextMargin = top ? `${top}px` : ""
    // Its height itself, not padding: Safari doesn't check the layout's
    // container queries again when only the padding changed.
    const nextHeight = top ? `${pageHeight - top}px` : ""
    // Both, as the page can change height under the same keyboard.
    const isChanged = nextMargin !== margin || nextHeight !== height
    if (isChanged) {
      margin = layout.style.marginTop = nextMargin
      height = layout.style.height = nextHeight
    }

    // Zoomed in, the page scrolls freely.
    if (!inset || viewport.scale !== 1) return
    // The transcript just changed height, and a message being edited in it
    // may be out of view.
    if (isChanged && isInLayout) {
      focused?.scrollIntoView({ block: "nearest" })
    }
    if (Math.round(window.scrollY) !== inset) window.scrollTo(0, inset)
  }

  update()
  viewport.addEventListener("resize", update)
  viewport.addEventListener("scroll", update)
  window.addEventListener("resize", update)
  // The keyboard can stay open as focus moves to or from a dialog.
  document.addEventListener("focusin", update)
  return () => {
    viewport.removeEventListener("resize", update)
    viewport.removeEventListener("scroll", update)
    window.removeEventListener("resize", update)
    document.removeEventListener("focusin", update)
    layout.style.marginTop = ""
    layout.style.height = ""
  }
}

/** The ref for a full-height layout to keep above the on-screen keyboard. */
export function useAboveKeyboard<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  useEffect(
    () => (ref.current ? keepAboveKeyboard(ref.current) : undefined),
    []
  )
  return ref
}
