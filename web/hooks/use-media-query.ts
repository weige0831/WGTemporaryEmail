"use client"

import { useEffect, useState } from "react"

// True once the query matches. False during the server render and the first
// client render, so it is for behaviour at the edges (where a message
// appears), never for layout: layout decisions belong in CSS.
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(false)

  useEffect(() => {
    const list = window.matchMedia(query)
    const onChange = () => setMatches(list.matches)
    onChange()
    list.addEventListener("change", onChange)
    return () => list.removeEventListener("change", onChange)
  }, [query])

  return matches
}
