"use client"

import type { ReactNode } from "react"
import { DomainBanner } from "@/components/domain-banner"
import { MobileTabBar } from "@/components/mobile-tab-bar"
import { SiteFooter } from "@/components/site-footer"
import { SiteHeader } from "@/components/site-header"
import { Alert } from "@/components/ui/alert"
import { useDocumentTitle } from "@/hooks/use-document-title"
import { cn } from "@/lib/utils"

// The page of a mailbox: the tint at the top, the notice about the address
// the visitor came in on, the header, what the mailbox page itself puts in
// the middle, the footer and - on a phone - the bar at the bottom.
export function MailboxPageShell({
  webHostname,
  title,
  badge = 0,
  error,
  fill = false,
  kind = "temp",
  children,
}: {
  webHostname: string
  // The name of the page, for the browser tab.
  title: string
  // Which mailbox the page is for. Its colour is then the one the page
  // uses where it stands for the mailbox ("The three mailboxes" in
  // globals.css).
  kind?: "temp" | "short" | "permanent"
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
    <div className="relative flex min-h-screen flex-col" data-mailbox={kind}>
      {/* A soft tint of the accent at the very top of the page. */}
      <div aria-hidden className="pointer-events-none fixed inset-x-0 top-0 -z-10 h-80 bg-glow" />
      <DomainBanner webHostname={webHostname} />
      <SiteHeader />
      <main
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
        <div className={cn("space-y-4 sm:space-y-5", fill && "lg:flex lg:flex-1 lg:flex-col")}>{children}</div>
      </main>
      <SiteFooter />
      <MobileTabBar />
    </div>
  )
}
