"use client"

import { useCallback, useState } from "react"
import type { EmailSummary } from "@/lib/api"

// Asking before a mail is deleted. "asked" is the mail the question is
// about; a yes makes it "deleting", which is handed to the list: its row
// folds away while the request is made, and it is let go of (done) when both
// are over.
export function useDeleteRequest() {
  const [asked, setAsked] = useState<EmailSummary | null>(null)
  const [deleting, setDeleting] = useState<EmailSummary | null>(null)

  const confirm = useCallback(() => {
    // Asked again while an earlier one is still going: the earlier one keeps
    // its place until it is over.
    setDeleting((current) => current ?? asked)
    setAsked(null)
  }, [asked])

  // Only the deletion that was handed over is let go of.
  const done = useCallback((email: EmailSummary) => {
    setDeleting((current) => (current === email ? null : current))
  }, [])

  return { asked, deleting, ask: setAsked, cancel: () => setAsked(null), confirm, done }
}
