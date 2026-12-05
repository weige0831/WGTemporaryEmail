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
import { MAILBOX_TONES } from "@/components/tones"
import { cn } from "@/lib/utils"

// The three mailboxes, and the pages that are not one. The link of the page
// that is open is marked, with aria-current for a screen reader.
export const PRIMARY_LINKS = [
  { href: "/", label: "nav.tempMailbox", icon: Mail, tone: 0 },
  { href: "/short", label: "nav.shortMailbox", icon: Globe, tone: 1 },
  { href: "/mailbox", label: "nav.permanentMailbox", icon: Inbox, tone: 2 },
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
  // -1 on a page that is none of the three: there is no chip there. Clamped
  // to 0, the first one looked in use on every other page - unseen while the
  // chip was white, and wrong from the day it took the colour of a mailbox.
  const activeIndex = PRIMARY_LINKS.findIndex((link) => link.href === current)

  return (
    <header className="sticky top-0 z-30 border-b border-border/70 bg-background/80 backdrop-blur-md supports-[backdrop-filter]:bg-background/65">
      <div className="app-container flex h-14 items-center gap-2 sm:gap-3">
        <Link
          href="/"
          aria-label={`${SITE_NAME} — ${t("nav.tempMailbox")}`}
          // min-w-0: the brand's name can then be cut short (it could not:
          // the link had no least width of nothing to be cut down to).
          className="min-w-0 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Brand />
        </Link>

        {/* The mailboxes. Under lg there is no room here - not for them
            together with the rest, whatever the language (at md they were
            broken into a word a line): up to there they are the bar at the
            bottom of the screen (MobileTabBar). */}
        <SlidingTabs
          activeIndex={activeIndex}
          className="mx-auto hidden lg:inline-flex"
          chips={PRIMARY_LINKS.map(({ tone }) => MAILBOX_TONES[tone].solid)}
        >
          {PRIMARY_LINKS.map(({ href, label, icon: Icon }) => (
            <Link
              key={href}
              href={href}
              data-tab
              aria-current={href === current ? "page" : undefined}
              className={cn(
                SLIDING_TAB_ITEM,
                // White on the coloured chip of the one in use.
                href === current ? "text-white focus-visible:ring-white/80" : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Icon className="h-4 w-4" aria-hidden />
              {t(label)}
            </Link>
          ))}
        </SlidingTabs>

        {/* The three pages are in the "more" menu under xl: on a phone and a
            tablet in the bar at the bottom of the screen, from lg in the
            button at the end of this row. In a language whose words are long
            (Russian, German, Japanese) there was not the room for them here
            under 1280, nor for the name of the language (LanguageSwitcher). */}
        <nav aria-label={t("common.siteLinks")} className="ms-auto flex items-center gap-0.5 lg:gap-1">
          <div className="hidden items-center xl:flex">
            {SECONDARY_LINKS.map(({ href, label }) => (
              <Link
                key={href}
                href={href}
                aria-current={href === current ? "page" : undefined}
                className={cn(
                  "whitespace-nowrap rounded-md px-3 py-1.5 text-sm transition-colors duration-fast hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  href === current ? "font-medium text-foreground" : "text-muted-foreground",
                )}
              >
                {t(label)}
              </Link>
            ))}
          </div>
          <LanguageSwitcher />
          <ThemeToggle />
          {/* Under lg the bar at the bottom of the screen has its own "more":
              there were two of them on a phone, and two menus. */}
          <MoreMenuButton onClick={() => setMoreOpen(true)} className="hidden lg:inline-flex xl:hidden" />
        </nav>
      </div>

      <MoreMenu open={moreOpen} onOpenChange={setMoreOpen} links={SECONDARY_LINKS.map(({ href, label }) => ({ href, label: t(label) }))} />
    </header>
  )
}
