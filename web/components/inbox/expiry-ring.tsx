"use client"

import { cn } from "@/lib/utils"

type Level = "ok" | "warn" | "danger"

const STROKE: Record<Level, string> = {
  // In the colour of the mailbox the ring belongs to.
  ok: "stroke-[hsl(var(--kind))]",
  warn: "stroke-warning",
  danger: "stroke-destructive",
}

// How much of the mailbox's time is left, as a ring that empties. It turns
// amber in the last half hour and red in the last five minutes.
export function ExpiryRing({
  remainingMs,
  totalMs,
  className,
}: {
  remainingMs: number | null
  totalMs: number | null
  className?: string
}) {
  const radius = 8
  const circumference = 2 * Math.PI * radius
  const fraction =
    remainingMs !== null && totalMs && totalMs > 0
      ? Math.min(1, Math.max(0, remainingMs / totalMs))
      : 0
  const level: Level =
    remainingMs !== null && remainingMs < 5 * 60000
      ? "danger"
      : remainingMs !== null && remainingMs < 30 * 60000
        ? "warn"
        : "ok"

  return (
    <svg viewBox="0 0 20 20" className={cn("h-5 w-5 shrink-0 -rotate-90", className)} aria-hidden>
      <circle cx="10" cy="10" r={radius} className="fill-none stroke-border" strokeWidth="2" />
      <circle
        cx="10"
        cy="10"
        r={radius}
        // The stroke follows the minute change smoothly rather than jumping.
        className={cn("fill-none transition-[stroke-dashoffset] duration-1000 ease-linear", STROKE[level])}
        strokeWidth="2"
        strokeLinecap="round"
        strokeDasharray={circumference}
        strokeDashoffset={circumference * (1 - fraction)}
      />
    </svg>
  )
}
