"use client"

import { useRef, type ReactNode } from "react"
import { useMediaQuery } from "@/hooks/use-media-query"
import { useInertAround } from "@/hooks/use-inert-around"

// The mailbox as one window: the list on the left, the mail on the right, a
// hairline between them. On a desktop the window takes the height the page
// leaves (MailboxPageShell, fill) and each side scrolls on its own.
//
// Under lg there is no room for two sides. The list is the page; when a
// mail is opened the reading pane slides in over the whole screen and the
// arrow at its top edge goes back to the list. That is a transform the CSS
// transitions - .reading-pane in globals.css puts the pane off the screen on
// the far side, whichever way the language reads - so the way back animates
// as well.
//
// On a desktop the reading pane is an item of the grid, and z-index counts
// for a grid item even when it is not positioned: left at the 40 it has on a
// phone it would stand over the header (30) and cover the menus that drop
// from it. So there it has none.
//
// The height of the window on a desktop is the height the page leaves, not
// the height of what is in it: each side is kept out of the window's own
// size (contain: size) from lg on, so that a long list, or a long mail,
// scrolls inside its side instead of making the window - and with it the
// page - as long as they are. (Without it the window was never shorter than
// its content: the page scrolled under eight mails on a 720-pixel-high
// screen, and under more mails anywhere.) When what the page leaves is less
// than the window's 30rem, the page grows, as it does on a phone.
//
// The list is wider the wider the screen is; the reading pane takes the rest.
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
  const pane = useRef<HTMLDivElement>(null)
  // Under lg the pane covers the screen when a mail is open: what is under
  // it is not to be reached (hooks/use-inert-around.ts). From lg on the
  // list stays next to it and both are used.
  const covering = useMediaQuery("(max-width: 1023px)")
  useInertAround(pane, open && covering)
  return (
    <section
      aria-label={label}
      className="animate-fade-up [animation-delay:80ms] overflow-hidden rounded-xl border bg-card shadow-card lg:grid lg:min-h-[30rem] lg:flex-1 lg:grid-cols-[minmax(19rem,22rem)_minmax(0,1fr)] min-[1536px]:grid-cols-[minmax(20rem,25rem)_minmax(0,1fr)] min-[1920px]:grid-cols-[minmax(22rem,27rem)_minmax(0,1fr)] min-[2560px]:grid-cols-[minmax(24rem,30rem)_minmax(0,1fr)]"
    >
      <div className="flex min-h-0 flex-col border-b lg:relative lg:border-b-0 lg:border-e lg:bg-muted/60 lg:[contain:size]">
        {/* The list fills this box and scrolls inside it: on a phone the box
            is at most 62vh high (the page goes on below it), on a desktop it
            is the side of the window. A column of its own, so that the list
            can be given the height the box ends up with. */}
        <div className="flex max-h-[62vh] min-h-0 flex-col lg:max-h-none lg:flex-1">{list}</div>
      </div>
      <div
        ref={pane}
        data-open={open || undefined}
        className="reading-pane fixed inset-0 z-40 flex flex-col bg-card shadow-drawer invisible transition-[transform,visibility] duration-300 ease-out data-[open]:visible lg:static lg:z-auto lg:visible lg:min-h-0 lg:flex-1 lg:shadow-none lg:transition-none lg:[contain:size]"
      >
        {reader}
      </div>
    </section>
  )
}
