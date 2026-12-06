"use client"

import type { ReactNode } from "react"
import { Alert } from "@/components/ui/alert"
import { useDocumentTitle } from "@/hooks/use-document-title"
import { cn } from "@/lib/utils"

// What the page of a mailbox puts in the middle of the shell (site-shell.tsx:
// the tint at the top, the header, the footer and - on a phone - the bar at
// the bottom, which stay while the pages change): the page's width and place
// in it, what it has to say that stays until it is seen to, and what the
// mailbox page itself lays out there.
export function MailboxPageShell({
  title,
  badge = 0,
  error,
  fill = false,
  children,
}: {
  // The name of the page, for the browser tab.
  title: string
  // Mail that arrived and was not seen yet: in the tab title.
  badge?: number
  // A mailbox is open: on a desktop the page is one screen, with the window
  // of the inbox reaching the bottom edge of it (the footer comes below).
  fill?: boolean
  // What the page has to say and that stays until it is seen to (a mailbox
  // that could not be created); shown above everything else.
  error?: string
  children: ReactNode
}) {
  useDocumentTitle(title, badge)

  return (
    <div
      className={cn(
        "app-container flex flex-col pb-10 pt-4 sm:pt-6 md:pb-16",
        // The main part is the screen under the header, whatever its height -
        // not a height worked out from the screen, which was wrong whenever the
        // address bar or the notice above the header was taller than usual. What
        // the page puts in it takes the height there is (InboxWindow).
        fill && "lg:min-h-[calc(100vh-3.5rem-1px)] lg:pb-4",
      )}
    >
      {error && (
        <Alert variant="destructive" className="animate-fade-down">
          {error}
        </Alert>
      )}
      <div className={cn("space-y-4 sm:space-y-5", fill && "lg:flex lg:flex-1 flex-col")}>{children}</div>
    </div>
  )
}
