"use client"

import { useState } from "react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { Globe, Inbox, Mail } from "lucide-react"
import { Brand } from "@/components/brand"
import { LanguageSwitcher } from "@/components/language-switcher"
import { ThemeToggle } from "@/components/theme-toggle"
import { MoreMenu, MoreMenuButton } from "@/components/more-menu"
import { SLIDING_TAB_ITEM, SlidingTabs } from "@/components/ui/sliding-tabs"
import { SITE_NAME } from "@/lib/site"
import { useI18n } from "@/lib/i18n"
import { cn } from "@/lib/utils"

// The three mailboxes, and the pages that are not one. The link of the page
// that is open is marked, with aria-current for a screen reader.
export const PRIMARY_LINKS = [
  { href: "/", label: "nav.tempMailbox", icon: Mail },
  { href: "/short", label: "nav.shortMailbox", icon: Globe },
  { href: "/mailbox", label: "nav.permanentMailbox", icon: Inbox },
]

export const SECONDARY_LINKS = [
  { href: "/api", label: "nav.api" },
  { href: "/about", label: "nav.about" },
  { href: "/privacy", label: "nav.privacy" },
]

export function useActivePath() {
  const pathname = usePathname()
  return pathname && pathname !== "/" ? pathname.replace(/\/+$/, "") : pathname
}

export function SiteHeader() {
  const { t } = useI18n()
  const current = useActivePath()
  const [moreOpen, setMoreOpen] = useState(false)
  const activeIndex = Math.max(
    0,
    PRIMARY_LINKS.findIndex((link) => link.href === current),
  )

  return (
    <header className="sticky top-0 z-30 border-b border-border/70 bg-background/80 backdrop-blur-md supports-[backdrop-filter]:bg-background/65">
      <div className="app-container flex h-14 items-center gap-2 sm:gap-3">
        <Link
          href="/"
          aria-label={`${SITE_NAME} — ${t("nav.tempMailbox")}`}
          className="rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Brand />
        </Link>

        {/* The mailboxes. On a phone there is no room here: they are the bar
            at the bottom of the screen (MobileTabBar). */}
        <SlidingTabs activeIndex={activeIndex} className="mx-auto hidden md:inline-flex">
          {PRIMARY_LINKS.map(({ href, label, icon: Icon }) => (
            <Link
              key={href}
              href={href}
              data-tab
              aria-current={href === current ? "page" : undefined}
              className={cn(
                SLIDING_TAB_ITEM,
                href === current ? "text-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Icon className="h-4 w-4" aria-hidden />
              {t(label)}
            </Link>
          ))}
        </SlidingTabs>

        <nav aria-label={t("common.siteLinks")} className="ms-auto flex items-center gap-0.5 md:gap-1">
          <div className="hidden items-center md:flex">
            {SECONDARY_LINKS.map(({ href, label }) => (
              <Link
                key={href}
                href={href}
                aria-current={href === current ? "page" : undefined}
                className={cn(
                  "rounded-md px-3 py-1.5 text-sm transition-colors duration-fast hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  href === current ? "font-medium text-foreground" : "text-muted-foreground",
                )}
              >
                {t(label)}
              </Link>
            ))}
          </div>
          <LanguageSwitcher />
          <ThemeToggle />
          <MoreMenuButton onClick={() => setMoreOpen(true)} className="md:hidden" />
        </nav>
      </div>

      <MoreMenu open={moreOpen} onOpenChange={setMoreOpen} links={SECONDARY_LINKS.map(({ href, label }) => ({ href, label: t(label) }))} />
    </header>
  )
}
