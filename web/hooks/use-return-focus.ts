"use client"

import { useRef } from "react"

// The dialogs here are opened from wherever the page decides (a button, the
// keyboard), not from a Radix trigger - so Radix does not give the focus back
// when one closes. It went to the page itself, and a keyboard user was back
// at the top.
//
// What had the focus when the dialog opened is noted in the render that
// opens it: the dialog takes the focus in an effect, after that.

const focusedElement = () =>
  typeof document !== "undefined" && document.activeElement instanceof HTMLElement ? document.activeElement : null

// For what stays mounted and knows whether the dialog is open (the page, or
// a dialog component of its own). Unless "instead" names an element at the
// moment the dialog closes: the mail that was deleted is gone with its
// button, and the next one in the list gets the focus.
export function useReturnFocus(open: boolean, instead?: () => HTMLElement | null) {
  const opener = useRef<HTMLElement | null>(null)
  const wasOpen = useRef(false)
  if (open && !wasOpen.current) {
    wasOpen.current = true
    opener.current = focusedElement()
  } else if (!open) {
    wasOpen.current = false
  }
  return (event: Event) => {
    event.preventDefault()
    ;(instead?.() ?? opener.current)?.focus()
  }
}

// For what wraps a Radix content element (DialogContent, SheetContent,
// AlertDialogContent): such a wrapper is mounted for as long as the page is,
// open or not - only the element inside it comes and goes. So it cannot note
// the opener in its own render; <OpenerNote note={note} /> goes inside the
// content instead, which is mounted by the render that opens the dialog.
export function useOpener() {
  const opener = useRef<HTMLElement | null>(null)
  const note = () => {
    opener.current = focusedElement()
  }
  const returnFocus = (event: Event) => {
    event.preventDefault()
    opener.current?.focus()
  }
  return { note, returnFocus }
}

export function OpenerNote({ note }: { note: () => void }) {
  // Only when it appears: while the dialog closes the content is rendered
  // once more, with the focus somewhere inside of it by then.
  const noted = useRef(false)
  if (!noted.current) {
    noted.current = true
    note()
  }
  return null
}
