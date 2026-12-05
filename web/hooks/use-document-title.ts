"use client"

import { useEffect } from "react"
import { SITE_NAME } from "@/lib/site"

// The title of the browser tab, in the language of the page: "Inbox ·
// WGTemporaryEmail". The pages are client components (a static export), so
// this cannot go through metadata. With "badge" (mail that arrived and was
// not seen yet) it reads "(2) Inbox · WGTemporaryEmail".
export function useDocumentTitle(title: string, badge = 0) {
  useEffect(() => {
    const text = `${badge > 0 ? `(${badge}) ` : ""}${title} · ${SITE_NAME}`
    const apply = () => {
      // Only when it differs: writing the same text is a change too, and
      // would wake the watcher below without end.
      if (document.title !== text) document.title = text
    }
    apply()
    // The <title> the page was sent with is put in place once more by the
    // framework shortly after the page has started, which overwrites this
    // one. It is watched for, and this one goes back at once - before
    // anything of the other one is shown.
    const watcher = new MutationObserver(apply)
    if (document.head) {
      watcher.observe(document.head, { childList: true, subtree: true, characterData: true })
    }
    return () => watcher.disconnect()
  }, [title, badge])
}
