"use client"

import { useState } from "react"
import { usePathname } from "next/navigation"
import { pageWay, type PageWay } from "@/lib/page-entrance"

// Written out here, not made from the way: the build that writes the
// stylesheet finds classes where they are written (pageWay answers the way).
const ENTRANCE: Record<PageWay, string> = {
  stay: "animate-page",
  next: "animate-page-next",
  prev: "animate-page-prev",
}

// A template is mounted again on every navigation, so what is here plays on
// each page change. The shell around it - the header, the footer, the bar at
// the bottom - is the layout and stays put: the anchor the eye keeps. The
// page comes in from the side the visitor is going to (page-entrance.ts):
// on to the mailbox at the end of the row of tabs, from that side; coming
// back, from the other.
//
// Asked for once, as the page starts, and only in the browser: the answer
// looks at the page that was shown before, which the build that writes the
// page out has no idea of - there it is always the plain fade, and so it is
// on the first picture the browser shows, which must be the same.
//
// The keyframes end on "transform: none", so nothing inside is left in a
// containing block.
export default function Template({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  const [entrance] = useState(() => ENTRANCE[pathname && typeof window !== "undefined" ? pageWay(pathname) : "stay"])
  return <div className={entrance}>{children}</div>
}
