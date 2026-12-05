"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { copyToClipboard } from "@/lib/utils"

// "Copied" for a moment after a copy went through, then back to the resting
// state. The timer is cleared on unmount, so a page that goes away never
// sets state on a component that is gone.
export function useCopy(resetAfter = 2000) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<number | undefined>(undefined)

  const copy = useCallback(
    async (text: string) => {
      try {
        await copyToClipboard(text)
      } catch {
        return false
      }
      setCopied(true)
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => setCopied(false), resetAfter)
      return true
    },
    [resetAfter],
  )

  useEffect(() => () => window.clearTimeout(timer.current), [])

  return { copied, copy }
}
