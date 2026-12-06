"use client"

import type { ReactNode } from "react"
import { Mail } from "lucide-react"
import { KIND_TILE } from "@/components/tones"
import { cn } from "@/lib/utils"

// Nothing to show, on one side of the window: a tile with the sign, a line
// saying what is empty, one under it, and - where there is - what can be
// done from here and what to expect (the list offers to copy the address;
// the pane says in three steps how the mail gets here). Both sides have it
// - the list ("No emails yet") and the reading pane - and in both the tile
// stands on the middle line of its side, so that the two are at one height
// when they are seen together. (Each stood where its own content put it:
// the list's under its heading, the pane's in its middle, in two sizes.)
// What comes under the lines comes under that line, on both sides.
//
// While the list listens (the refresh is on), rings spread out from the tile
// and every few seconds a letter comes in from the corner above it and is
// taken in - the tile dips and is back: the mailbox is waiting, not dead.
// Both stop under "reduce motion" (globals.css).
//
// The element is put over its side (position absolute): the side is to be
// the element it is placed in (position relative), and to be tall enough
// for the tile.
export function EmptyState({
  title,
  hint,
  // The list is listening for mail.
  pulse = false,
  // What can be done from here (the list: copy the address).
  action,
  // What else is to be known, under it all.
  children,
  className,
}: {
  title: ReactNode
  hint?: ReactNode
  pulse?: boolean
  action?: ReactNode
  children?: ReactNode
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
        <div
          className={cn(
            "absolute inset-0 grid place-items-center rounded-2xl",
            KIND_TILE,
            // Listening: the tile comes in as ever, then takes a letter now and then.
            pulse ? "animate-catch" : "animate-scale-in",
          )}
        >
          <Mail className="h-7 w-7" />
        </div>
        {pulse && (
          // The letter on its way in, from the corner above the end of the tile.
          <svg
            viewBox="0 0 24 24"
            className="animate-fly-in absolute -end-2.5 -top-4 h-6 w-6 drop-shadow-[0_2px_5px_hsl(223_30%_20%/0.3)]"
          >
            <rect x="1.5" y="4.5" width="21" height="15" rx="3" className="fill-white [stroke:hsl(var(--kind))]" strokeWidth="1.5" />
            <path
              d="M3.5 8l8.5 5.5L20.5 8"
              className="fill-none [stroke:hsl(var(--kind))]"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        )}
      </div>
      <div className="space-y-1.5">
        <p className="text-sm font-medium text-foreground">{title}</p>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
      {action && <div className="animate-fade-up [animation-delay:200ms]">{action}</div>}
      {children}
    </div>
  )
}
