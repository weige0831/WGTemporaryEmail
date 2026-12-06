"use client"

import { useEffect, useRef, useState, type ReactNode } from "react"
import { Card } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"

// A number that rolls to the one it is given: from what was shown to the new
// value, over a moment, in a way that eases out. The first value is shown as
// it is (the page is not to move under the hand before it was looked at),
// and nothing rolls for a system set to "reduce motion".
function useCountUp(value: number, ms = 700) {
  const [shown, setShown] = useState(value)
  const current = useRef(value)
  useEffect(() => {
    const from = current.current
    if (from === value) return
    if (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      current.current = value
      setShown(value)
      return
    }
    let frame = 0
    const start = performance.now()
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / ms)
      const eased = 1 - Math.pow(1 - t, 3)
      current.current = from + (value - from) * eased
      setShown(current.current)
      if (t < 1) frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [value, ms])
  return shown
}

// One number of a page of the panel ("13 mails", "30 days", "1.78 KB"):
// what it counts, the number, a line under it, an icon in the tint of what
// it counts, and - where there is one - what can be done from here.
export function StatCard({
  label,
  // null while it is not known yet (a bar stands in); anything that is not
  // a number is shown as it is.
  value,
  // How a number is written out (a size in KB); a count by default.
  format,
  unit,
  hint,
  icon,
  // The classes of the icon's tile (tones.ts).
  tone,
  footer,
  className,
}: {
  label: ReactNode
  value: number | ReactNode | null
  format?: (value: number) => string
  unit?: ReactNode
  hint?: ReactNode
  icon?: ReactNode
  tone?: string
  footer?: ReactNode
  className?: string
}) {
  const number = typeof value === "number" ? value : null
  const rolled = useCountUp(number ?? 0)
  return (
    // The card is three rows of the grid it stands in (a subgrid): a label
    // that wraps to two lines makes the row of the labels higher for every
    // card beside it, so that the numbers stand on one line. (Each card on
    // its own, the number under a label of two lines stood 36px lower than
    // its neighbours: on a phone, where two cards share the width, and in
    // the languages whose words are long.) Where subgrids are not known,
    // the three are stacked as they always were.
    <Card className={cn("animate-fade-up grid row-span-3 grid-rows-subgrid gap-y-0 p-4 sm:p-5", className)}>
      <div className="flex items-start justify-between gap-3 self-start">
        {/* As high as the tile beside it, when there is one: centred on each
            other (top to top, the tile's middle was 8px below the line's). */}
        <p className={cn("text-sm text-muted-foreground", icon && "leading-9")}>{label}</p>
        {icon && (
          <span className={cn("grid h-9 w-9 shrink-0 place-items-center rounded-lg", tone ?? "bg-secondary text-muted-foreground")}>
            {icon}
          </span>
        )}
      </div>
      <div className="mt-2 min-h-8 self-start">
        {value === null ? (
          <Skeleton className="h-8 w-20" />
        ) : number !== null ? (
          <p className="text-2xl font-semibold tabular-nums tracking-tight">
            {(format ?? ((n: number) => Math.round(n).toLocaleString()))(rolled)}
            {unit && <span className="ms-1 text-base font-normal text-muted-foreground">{unit}</span>}
          </p>
        ) : (
          // A word or a sentence in place of a number ("no limit").
          <p className="text-base font-medium leading-snug">{value}</p>
        )}
      </div>
      {/* The third row, there when it is empty: the card spans three. */}
      <div className="self-start">
        {hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
        {footer && <div className="mt-3">{footer}</div>}
      </div>
    </Card>
  )
}
