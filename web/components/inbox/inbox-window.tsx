"use client"

import type { ReactNode } from "react"

// The mailbox as one window: the list on the left, the mail on the right, a
// hairline between them. On a desktop the window takes the height the page
// leaves (MailboxPageShell, fill) and each side scrolls on its own.
//
// On a phone there is no room for two sides. The list is the page; when a
// mail is opened the reading pane slides in over the whole screen and the
// arrow at its top edge goes back to the list. That is a transform the CSS
// transitions, from the right in a left-to-right language and from the left
// in the other, so the way back animates as well.
export function InboxWindow({
  label,
  open,
  list,
  reader,
}: {
  label: string
  // A mail is open: on a phone the reading pane is over the screen.
  open: boolean
  list: ReactNode
  reader: ReactNode
}) {
  return (
    <section
      aria-label={label}
      className="animate-fade-up [animation-delay:80ms] overflow-hidden rounded-xl border bg-card shadow-card lg:grid lg:min-h-[30rem] lg:flex-1 lg:grid-cols-[minmax(19rem,22rem)_minmax(0,1fr)]"
    >
      <div className="flex min-h-0 flex-col border-b lg:border-b-0 lg:border-e">
        <div className="max-h-[62vh] min-h-0 lg:max-h-none lg:flex-1">{list}</div>
      </div>
      <div
        data-open={open || undefined}
        className="fixed inset-0 z-40 flex translate-x-full flex-col bg-card shadow-drawer invisible transition-[transform,visibility] duration-300 ease-out rtl:-translate-x-full data-[open]:visible data-[open]:translate-x-0 lg:static lg:visible lg:min-h-0 lg:flex-1 lg:translate-x-0 lg:shadow-none lg:transition-none"
      >
        {reader}
      </div>
    </section>
  )
}
