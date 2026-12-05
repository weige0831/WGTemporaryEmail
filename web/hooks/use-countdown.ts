"use client"

import { useEffect, useState } from "react"

// Milliseconds until a moment in the future, for the ring and the text next
// to it. Null until the page has started (a clock value in the prerendered
// HTML would not match the browser's), and null without a target: a mailbox
// that does not expire shows no countdown.
export function useCountdown(target: string | null | undefined) {
  const [remaining, setRemaining] = useState<number | null>(null)

  useEffect(() => {
    setRemaining(null)
    if (!target) return
    const end = new Date(target).getTime()
    const tick = () => setRemaining(end - Date.now())
    tick()
    // Close to the end the ring changes colour: look more often there.
    const left = Math.max(0, end - Date.now())
    const id = window.setInterval(tick, left < 30 * 60000 ? 10000 : 30000)
    return () => window.clearInterval(id)
  }, [target])

  return remaining
}
