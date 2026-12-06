"use client"

import type { ReactNode } from "react"
import { usePathname } from "next/navigation"
import { DomainBanner } from "@/components/domain-banner"
import { MobileTabBar } from "@/components/mobile-tab-bar"
import { SiteFooter } from "@/components/site-footer"
import { SiteHeader } from "@/components/site-header"
import { useSiteHostname } from "@/lib/site-hostname"

// The shell of the public pages: the tint at the top, the notice about the
// address the visitor came in on, the header, what the page puts in the
// middle, the footer and - on a phone - the bar at the bottom. It is the
// layout of these pages, so it stays as they change: the header does not
// come up again at every page, and the chip of the mailboxes in it glides
// from the tab that is left to the one that is chosen (it used to be made
// again with each page, and could only ever come in from the left).
//
// Which mailbox the page is for is read from the address: its colour (--kind,
// "The three mailboxes" in globals.css) is on everything inside from here
// down - the tint at the top of the page and what the page itself colours.
// (The chip of the header and the mark of the bar have their own, written
// out per mailbox: they take the colour of the one they glide to, while
// --kind is that of the new page from the first moment of the change.)
const KIND: Record<string, "temp" | "short" | "permanent"> = {
  "/": "temp",
  "/short": "short",
  "/mailbox": "permanent",
}

export function SiteShell({ children }: { children: ReactNode }) {
  const pathname = usePathname()
  const webHostname = useSiteHostname()
  const page = (pathname || "").replace(/\/+$/, "") || "/"

  return (
    <div data-mailbox={KIND[page]} className="relative flex min-h-screen flex-col">
      {/* A soft tint of the accent at the very top of the page. */}
      <div aria-hidden className="pointer-events-none fixed inset-x-0 top-0 -z-10 h-80 bg-glow" />
      {/* Two soft spots of colour, far apart in the page, that are never
          quite still (the first 13 seconds there, 13 back; the second
          slower and not in step with the first; only their transform
          moves): the page has depth where nothing else stands, and does not
          look pasted on. The first is in the colour of the mailbox, which
          changes with the page; under "reduce motion" they stand still. */}
      <div aria-hidden className="pointer-events-none fixed inset-0 -z-10 overflow-hidden">
        <div className="animate-drift absolute -left-40 top-[16%] h-[36rem] w-[36rem] rounded-full bg-[hsl(var(--kind)/0.12)] blur-3xl transition-colors duration-slow dark:bg-[hsl(var(--kind)/0.14)] sm:-left-24" />
        <div className="animate-drift absolute -right-40 top-[56%] h-[32rem] w-[32rem] rounded-full bg-[hsl(262_84%_62%/0.1)] blur-3xl [animation-duration:34s] [animation-delay:-16s] dark:bg-[hsl(262_86%_76%/0.09)] sm:-right-24" />
      </div>
      <DomainBanner webHostname={webHostname} />
      <SiteHeader />
      {/* overflow-x-clip: a page that comes in from a side stands, for a
          moment, past the edge of the window on the other side - without the
          clip that was a scrollbar along the bottom of a phone for that
          moment. (Clip, not hidden: hidden would make this the box the page
          is scrolled in, in place of the window, which the header sticks
          to.) */}
      <main className="flex flex-1 flex-col overflow-x-clip">{children}</main>
      <SiteFooter />
      <MobileTabBar />
    </div>
  )
}
