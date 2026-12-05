"use client"

import { useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { cn } from "@/lib/utils"

// A row of items with one of them chosen, and a raised chip that glides over
// to it. The children carry "data-tab" and their own padding; the chip
// measures the chosen one, so the items need not be the same width.
export function SlidingTabs({
  className,
  activeIndex,
  chips,
  children,
}: {
  className?: string
  // Which item is chosen; below 0, none.
  activeIndex: number
  // The chip of each item in turn (a colour per item); white is the look
  // when there are none.
  chips?: readonly string[]
  children: ReactNode
}) {
  const container = useRef<HTMLDivElement>(null)
  const [indicator, setIndicator] = useState<{ x: number; width: number } | null>(null)
  // No gliding on the first frame: the chip is simply there.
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
      setIndicator({ x: item.offsetLeft, width: item.offsetWidth })
      setReady(true)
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
          chips
            ? // A colour, and a shadow of the colour of the page under it.
              cn("absolute inset-y-1 left-0 rounded-full", chips[activeIndex], "shadow-[0_3px_10px_-3px_hsl(var(--kind)/0.6)]")
            : "absolute inset-y-1 left-0 rounded-full bg-card shadow-xs",
          ready && "transition-[transform,width] duration-base ease-out",
        )}
        style={
          indicator
            ? { width: indicator.width, transform: `translateX(${indicator.x}px)` }
            : { opacity: 0 }
        }
      />
      {children}
    </div>
  )
}

export const SLIDING_TAB_ITEM =
  "relative z-10 inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors duration-fast focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
