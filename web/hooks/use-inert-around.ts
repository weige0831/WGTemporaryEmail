"use client"

import { useEffect, type RefObject } from "react"

// What was made inert by this hook carries this mark, and only that is taken
// off again (whatever else made something inert is left alone).
const MARK = "data-inert-around"

function release() {
  for (const el of Array.from(document.querySelectorAll(`[${MARK}]`))) {
    el.removeAttribute("inert")
    el.removeAttribute(MARK)
  }
}

// While an element covers the page - the reading pane of a phone - what is
// under it is not seen; it was still reached by Tab and read by a screen
// reader. Everything around the element is made inert: not to be focused,
// clicked or read. The element's own ancestors are left as they are (it is
// inside them), and so is whatever is not in the page's root - the dialogs
// and the messages, which are put over the page and are to be used on it.
function hold(target: Element) {
  release()
  let node: Element | null = target
  while (node?.parentElement && node.parentElement !== document.body) {
    for (const sibling of Array.from(node.parentElement.children)) {
      if (sibling === node || sibling instanceof HTMLScriptElement || sibling instanceof HTMLStyleElement) continue
      sibling.setAttribute("inert", "")
      sibling.setAttribute(MARK, "")
    }
    node = node.parentElement
  }
}

export function useInertAround(ref: RefObject<HTMLElement>, on: boolean) {
  useEffect(() => {
    if (!on || !ref.current) {
      release()
      return
    }
    hold(ref.current)
    return release
    // ref is the same object always; on is what changes.
  }, [ref, on])
}
