"use client"

import type { ReactNode } from "react"
import { Mail } from "lucide-react"
import { KIND_TILE } from "@/components/tones"
import { cn } from "@/lib/utils"

// Nothing to show, on one side of the window: a tile with the sign, a line
// saying what is empty, and one under it. Both sides have it - the list
// ("No emails yet") and the reading pane - and in both the tile stands on
// the middle line of its side, so that the two are at one height when they
// are seen together. (Each stood where its own content put it: the list's
// under its heading, the pane's in its middle, in two sizes.)
//
// The element is put over its side (position absolute): the side is to be
// the element it is placed in (position relative), and to be tall enough
// for the tile.
export function EmptyState({
  title,
  hint,
  // Rings spread out from the tile: the list is listening for mail.
  pulse = false,
  className,
}: {
  title: ReactNode
  hint?: ReactNode
  pulse?: boolean
  className?: string
}) {
  return (
    <div className={cn("absolute inset-x-0 top-1/2 flex -translate-y-8 flex-col items-center gap-4 px-6 text-center", className)}>
      <div className="relative h-16 w-16" aria-hidden>
        {pulse && (
          <>
            <span className="animate-pulse-ring absolute inset-0 rounded-full border border-[hsl(var(--kind)/0.45)]" />
            <span className="animate-pulse-ring absolute inset-0 rounded-full border border-[hsl(var(--kind)/0.45)] [animation-delay:1.2s]" />
          </>
        )}
        <div className={cn("animate-scale-in absolute inset-0 grid place-items-center rounded-2xl", KIND_TILE)}>
          <Mail className="h-7 w-7" aria-hidden />
        </div>
      </div>
      <div className="space-y-1.5">
        <p className="text-sm font-medium text-foreground">{title}</p>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
    </div>
  )
}
