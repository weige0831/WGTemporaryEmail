"use client"

import { useEffect, useState } from "react"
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

// How much room the words of a language take in the header. The three other
// pages come in at xl and the name of the language at 2xl where the words
// are short; where they are long the pages come in at 1440; in Russian,
// whose mailboxes have the longest names, at 2xl, and its name not before
// 1920. (All at xl, the name of the site was cut short to make room in eight
// of the sixteen languages between 1280 and 1536, or the mailboxes stood up
// to 135px from the middle.) Measured: every language, 1024 to 1920.
type HeaderRoom = "short" | "long" | "longest"
const HEADER_ROOM: Record<string, HeaderRoom> = {
  de: "long", es: "long", fr: "long", ja: "long", pt: "long", tr: "long", vi: "long", ru: "longest",
}
const PAGES_AT: Record<HeaderRoom, string> = {
  short: "hidden items-center xl:flex",
  long: "hidden items-center min-[1440px]:flex",
  longest: "hidden items-center 2xl:flex",
}
const MORE_UNTIL: Record<HeaderRoom, string> = {
  short: "hidden lg:inline-flex xl:hidden",
  long: "hidden lg:inline-flex min-[1440px]:hidden",
  longest: "hidden lg:inline-flex 2xl:hidden",
}
// The name of the language beside its sign (the rest of the time only the sign).
export const LANGUAGE_NAME_AT: Record<HeaderRoom, string> = {
  short: "2xl:inline",
  long: "2xl:inline",
  longest: "min-[1920px]:inline",
}

export function useActivePath() {
  const pathname = usePathname()
  return pathname && pathname !== "/" ? pathname.replace(/\/+$/, "") : pathname
}

export function SiteHeader() {
  const { t, lang } = useI18n()
  const room: HeaderRoom = HEADER_ROOM[lang] ?? "short"
  const current = useActivePath()
  const [moreOpen, setMoreOpen] = useState(false)
  // -1 on a page that is none of the three: there is no chip there. Clamped
  // to 0, the first one looked in use on every other page - unseen while the
  // chip was white, and wrong from the day it took the colour of a mailbox.
  const activeIndex = PRIMARY_LINKS.findIndex((link) => link.href === current)

  // Once the page is scrolled under it, the header lifts: a shadow under it
  // says that the page goes on above what is seen. (Looked at again when the
  // page changes: a page that comes up starts at the top, where there is
  // nothing under the header.)
  const [raised, setRaised] = useState(false)
  useEffect(() => {
    const look = () => setRaised(window.scrollY > 6)
    look()
    window.addEventListener("scroll", look, { passive: true })
    return () => window.removeEventListener("scroll", look)
  }, [current])

  return (
    <header
      className={cn(
        "sticky top-0 z-30 border-b bg-background/80 backdrop-blur-md transition-[box-shadow,border-color] duration-slow supports-[backdrop-filter]:bg-background/65",
        raised ? "border-border shadow-[0_12px_24px_-18px_hsl(223_30%_20%/0.5)] dark:shadow-[0_12px_24px_-18px_hsl(0_0%_0%/0.9)]" : "border-border/70",
      )}
    >
      {/* Three columns of which the two at the sides are as wide as each
          other, each at least as wide as what is in it: the mailboxes stand
          on the middle line of the window, between the name and the rest,
          wherever each of them ends. (With the free room shared out among
          the margins of all three, they stood to the left of the middle:
          114 pixels at 1440 in Chinese.) Where the room is short the name
          keeps its width, and the mailboxes give way by a few pixels rather
          than run into it. */}
      <div className="app-container grid h-14 grid-cols-[minmax(max-content,1fr)_auto_minmax(max-content,1fr)] items-center gap-2 sm:gap-3">
        <Link
          href="/"
          aria-label={`${SITE_NAME} — ${t("nav.tempMailbox")}`}
          // min-w-0: the brand's name can then be cut short (it could not:
          // the link had no least width of nothing to be cut down to).
          className="col-start-1 min-w-0 justify-self-start rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Brand />
        </Link>

        {/* The mailboxes. Under lg there is no room here - not for them
            together with the rest, whatever the language (at md they were
            broken into a word a line): up to there they are the bar at the
            bottom of the screen (MobileTabBar). */}
        <SlidingTabs
          activeIndex={activeIndex}
          className="col-start-2 hidden justify-self-center lg:inline-flex"
          chips={PRIMARY_LINKS.map(({ tone }) => MAILBOX_TONES[tone].solid)}
          glows={PRIMARY_LINKS.map(({ tone }) => MAILBOX_TONES[tone].glow)}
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
        <nav aria-label={t("common.siteLinks")} className="col-start-3 flex items-center justify-self-end gap-0.5 lg:gap-1">
          <div className={PAGES_AT[room]}>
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
          <LanguageSwitcher nameAt={LANGUAGE_NAME_AT[room]} />
          <ThemeToggle />
          {/* Under lg the bar at the bottom of the screen has its own "more":
              there were two of them on a phone, and two menus. From lg to
              the width at which the three pages come in, it is here. */}
          <MoreMenuButton onClick={() => setMoreOpen(true)} className={MORE_UNTIL[room]} />
        </nav>
      </div>

      <MoreMenu open={moreOpen} onOpenChange={setMoreOpen} links={SECONDARY_LINKS.map(({ href, label }) => ({ href, label: t(label) }))} />
    </header>
  )
}
