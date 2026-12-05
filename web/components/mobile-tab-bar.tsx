"use client"

import { useState } from "react"
import Link from "next/link"
import { Ellipsis } from "lucide-react"
import { MoreMenu } from "@/components/more-menu"
import { PRIMARY_LINKS, SECONDARY_LINKS, useActivePath } from "@/components/site-header"
import { useI18n } from "@/lib/i18n"
import { cn } from "@/lib/utils"

// Where the three mailboxes are reached from under lg - on a phone, and on a
// tablet held upright: a bar that stays at the bottom of the screen, with
// room for the home indicator below it. (Up to md the header had the three as
// tabs; at that width there was not the room for them and the rest of it.)
export function MobileTabBar() {
  const { t } = useI18n()
  const current = useActivePath()
  const [moreOpen, setMoreOpen] = useState(false)

  return (
    <nav
      id="mobile-tab-bar"
      aria-label={t("common.mainNav")}
      className="fixed inset-x-0 bottom-0 z-30 border-t border-border/70 bg-background/90 pb-[env(safe-area-inset-bottom)] backdrop-blur-md supports-[backdrop-filter]:bg-background/75 lg:hidden"
    >
      <ul className="grid h-16 grid-cols-4">
        {PRIMARY_LINKS.map(({ href, label, icon: Icon }) => {
          const active = href === current
          return (
            <li key={href}>
              <Link
                href={href}
                aria-current={active ? "page" : undefined}
                className="flex h-full flex-col items-center justify-center gap-1 text-[11px] font-medium transition-colors duration-fast focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <Icon
                  className={cn(
                    "h-5 w-5 transition-[color,transform] duration-base ease-out",
                    active ? "scale-110 text-primary" : "text-muted-foreground",
                  )}
                  aria-hidden
                />
                <span className={cn(active ? "text-primary" : "text-muted-foreground")}>{t(label)}</span>
              </Link>
            </li>
          )
        })}
        <li>
          <button
            type="button"
            onClick={() => setMoreOpen(true)}
            className="flex h-full w-full flex-col items-center justify-center gap-1 text-[11px] font-medium text-muted-foreground transition-colors duration-fast hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <Ellipsis className="h-5 w-5" aria-hidden />
            <span>{t("common.more")}</span>
          </button>
        </li>
      </ul>

      <MoreMenu open={moreOpen} onOpenChange={setMoreOpen} links={SECONDARY_LINKS.map(({ href, label }) => ({ href, label: t(label) }))} />
    </nav>
  )
}
