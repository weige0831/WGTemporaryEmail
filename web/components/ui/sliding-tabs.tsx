"use client"

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { cn } from "@/lib/utils"

// A row of items with one of them chosen, and a raised chip that glides over
// to it. The children carry "data-tab" and their own padding; the chip
// measures the chosen one, so the items need not be the same width.
//
// The chip glides from where it was to where it goes, and takes the colour
// of the one it comes to as it goes. For that the tabs must keep their place
// from one page to the next: they are in the header, which stays while the
// pages change (site-shell.tsx). Made again with each page, as they were,
// the chip had nowhere to come from and could only arrive from the left,
// whichever tab was left. With nothing chosen (a page that is none of them)
// it fades out where it is, and when something is chosen again it comes
// back there and glides over.
export function SlidingTabs({
  className,
  activeIndex,
  chips,
  glows,
  children,
}: {
  className?: string
  // Which item is chosen; below 0, none.
  activeIndex: number
  // The chip of each item in turn (a colour per item); white is the look
  // when there are none.
  chips?: readonly string[]
  // The shadow under the chip of each item, in the colour of that item.
  glows?: readonly string[]
  children: ReactNode
}) {
  const container = useRef<HTMLDivElement>(null)
  const [indicator, setIndicator] = useState<{ x: number; width: number } | null>(null)
  // Where the chip was last: it fades out there with nothing chosen.
  const last = useRef<{ x: number; width: number } | null>(null)
  // No gliding until the chip has been seen in its place once: it is simply
  // there when the page comes up.
  const [ready, setReady] = useState(false)

  useLayoutEffect(() => {
    const el = container.current
    // Nothing chosen (activeIndex below 0): no chip, also when there was one
    // on the page before.
    if (!el || activeIndex < 0) {
      setIndicator(null)
      return
    }
    const item = el.querySelectorAll<HTMLElement>("[data-tab]")[activeIndex] as HTMLElement | undefined
    const update = () => {
      if (!item) return
      const next = { x: item.offsetLeft, width: item.offsetWidth }
      last.current = next
      setIndicator(next)
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    if (item) observer.observe(item)
    window.addEventListener("resize", update)
    return () => {
      observer.disconnect()
      window.removeEventListener("resize", update)
    }
  }, [activeIndex])

  useEffect(() => {
    const frame = requestAnimationFrame(() => setReady(true))
    return () => cancelAnimationFrame(frame)
  }, [])

  const place = indicator ?? last.current
  // While nothing is chosen the chip keeps the colour of the one that was.
  const colour = Math.max(activeIndex, 0)

  return (
    <div
      ref={container}
      className={cn("relative inline-flex items-center gap-0.5 rounded-full bg-muted p-1", className)}
    >
      <span
        aria-hidden
        className={cn(
          // Physical, both of them (left + offsetLeft): in a right-to-left
          // language the first tab is at the right, and "start" would put the
          // chip there and then push it out of the page.
          "absolute inset-y-1 left-0 rounded-full",
          chips
            ? // A colour, and a shadow in the colour of the chip: not
              // --kind, which is that of the new page the moment the page
              // changes, before the chip has arrived there.
              cn(chips[colour] ?? chips[0], glows?.[colour] ?? "shadow-xs")
            : "bg-card shadow-xs",
          // The way is longer than the change of width and goes a little
          // past its end: the chip stretches as it goes, and settles.
          ready &&
            "[transition:transform_560ms_cubic-bezier(0.3,1.18,0.5,1),width_380ms_var(--ease-out),background-color_380ms_var(--ease-out),box-shadow_380ms_var(--ease-out),opacity_220ms_var(--ease-out)]",
        )}
        style={
          place
            ? { width: place.width, transform: `translateX(${place.x}px)`, ...(indicator ? {} : { opacity: 0 }) }
            : { opacity: 0 }
        }
      />
      {children}
    </div>
  )
}

export const SLIDING_TAB_ITEM =
  "relative z-10 inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors duration-fast focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
