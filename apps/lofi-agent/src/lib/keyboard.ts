import { useEffect, useRef } from "react"

/**
 * The least height the layout keeps, in px: the header and the composer. With
 * less than that over the keyboard (a phone in landscape), the header is what
 * leaves the screen.
 */
const MIN_HEIGHT = 240

/**
 * Keeps a full-height layout above the on-screen keyboard on iOS, in Safari
 * and in the app. iOS leaves the page as tall as it was and scrolls all of it
 * up, so the header leaves the screen and the keyboard can cover the bottom.
 * Returns the ref for the layout's element.
 *
 * While the keyboard is open the layout gives up its height at the top (a
 * margin takes its place) and the page stays scrolled down by as much. The
 * bottom of the layout doesn't move on the page, so iOS's own scroll, which
 * brings the focused field above the keyboard, ends just where the layout
 * belongs, and the two rise together. Giving up the height at the bottom
 * instead makes the page jump: iOS scrolls all the same and has to be
 * scrolled back.
 *
 * Only for the layout's own fields: a dialog over it moves itself clear of the
 * keyboard (React Aria), and needs the page's scroll left alone.
 *
 * Browsers that resize the page for the keyboard have nothing to give up:
 * Android's web view, and Android's browsers with the viewport's
 * interactive-widget=resizes-content (src/routes/__root.tsx), which iOS
 * doesn't know.
 */
export function useKeyboardInset<T extends HTMLElement>() {
  const ref = useRef<T>(null)

  useEffect(() => {
    const viewport = window.visualViewport
    if (!viewport) return
    let inset = 0

    const update = () => {
      const layout = ref.current
      if (!layout) return
      // The page's height less the visible part's, at any pinch zoom.
      const height = document.documentElement.clientHeight
      const keyboard = Math.round(height - viewport.height * viewport.scale)
      const focused = document.activeElement
      const next = layout.contains(focused) ? Math.max(0, keyboard) : 0
      if (next !== inset) {
        inset = next
        const top = Math.min(inset, Math.max(0, height - MIN_HEIGHT))
        // Its height itself, not padding: Safari doesn't check the layout's
        // container queries again when only the padding changed.
        layout.style.marginTop = top ? `${top}px` : ""
        layout.style.height = top ? `${height - top}px` : ""
        // The transcript just got shorter, and a message being edited in it
        // may be out of view.
        if (inset) focused?.scrollIntoView({ block: "nearest" })
      }
      // Zoomed in, the page scrolls freely.
      if (
        inset &&
        viewport.scale === 1 &&
        Math.round(window.scrollY) !== inset
      ) {
        window.scrollTo(0, inset)
      }
    }

    update()
    viewport.addEventListener("resize", update)
    viewport.addEventListener("scroll", update)
    // The keyboard can stay open as focus moves to or from a dialog.
    document.addEventListener("focusin", update)
    return () => {
      viewport.removeEventListener("resize", update)
      viewport.removeEventListener("scroll", update)
      document.removeEventListener("focusin", update)
    }
  }, [])

  return ref
}
