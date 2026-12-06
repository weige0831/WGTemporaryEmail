"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { Ellipsis } from "lucide-react"
import { MoreMenu } from "@/components/more-menu"
import { MAILBOX_TONES } from "@/components/tones"
import { PRIMARY_LINKS, SECONDARY_LINKS, useActivePath } from "@/components/site-header"
import { useI18n } from "@/lib/i18n"
import { cn } from "@/lib/utils"

// Where the three mailboxes are reached from under lg - on a phone, and on a
// tablet held upright: a bar that stays at the bottom of the screen, with
// room for the home indicator below it. (Up to md the header had the three as
// tabs; at that width there was not the room for them and the rest of it.)
//
// The mailbox in use has a wash of its colour under its name, which glides
// from the one that was in use to the one that is chosen - the chip of the
// header, along the bottom. The bar stays while the pages change (it is in
// the shell), so the wash keeps its place from one page to the next.
export function MobileTabBar() {
  const { t } = useI18n()
  const current = useActivePath()
  const [moreOpen, setMoreOpen] = useState(false)
  const activeIndex = PRIMARY_LINKS.findIndex(({ href }) => href === current)
  // The one that was in use while none is (a page that is not a mailbox):
  // the wash fades out in its colour, and comes back in it.
  const [lastActive, setLastActive] = useState(0)
  if (activeIndex >= 0 && activeIndex !== lastActive) setLastActive(activeIndex)
  // No gliding until the wash has been seen in its place once.
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const frame = requestAnimationFrame(() => setReady(true))
    return () => cancelAnimationFrame(frame)
  }, [])

  return (
    <nav
      id="mobile-tab-bar"
      aria-label={t("common.mainNav")}
      className="fixed inset-x-0 bottom-0 z-30 border-t border-border/70 bg-background/90 pb-[env(safe-area-inset-bottom)] backdrop-blur-md supports-[backdrop-filter]:bg-background/75 lg:hidden"
    >
      {/* min-h, not h: a label that needs a third line on a narrow phone
          (Russian at 360 px) grows the bar instead of poking above it. */}
      <ul className="relative grid min-h-16 grid-cols-4">
        {/* Four columns of one width, so the place of the wash is a quarter
            of the bar for each: the third (--bar-way turns it round where
            the page reads from the right, and the first is at that side). */}
        <span
          aria-hidden
          className={cn(
            "pointer-events-none absolute inset-y-1.5 left-0 w-1/4 rounded-xl",
            MAILBOX_TONES[lastActive].wash,
            ready && "[transition:transform_560ms_cubic-bezier(0.3,1.18,0.5,1),background-color_380ms_var(--ease-out),opacity_220ms_var(--ease-out)]",
          )}
          style={{
            transform: `translateX(calc(${lastActive} * var(--bar-way, 1) * 100%))`,
            ...(activeIndex < 0 ? { opacity: 0 } : {}),
          }}
        />
        {PRIMARY_LINKS.map(({ href, label, icon: Icon, tone }) => {
          const active = href === current
          // The one in use is in the colour of its mailbox.
          const colour = active ? MAILBOX_TONES[tone].ink : "text-muted-foreground"
          return (
            <li key={href} className="relative">
              <Link
                href={href}
                aria-current={active ? "page" : undefined}
                className="flex min-h-16 w-full flex-col items-center justify-center gap-1 px-1 py-1.5 text-[11px] font-medium leading-tight transition-colors duration-fast focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <Icon
                  className={cn(
                    "h-5 w-5 shrink-0 transition-[color,transform] duration-slow ease-out",
                    active ? cn("scale-110", colour) : colour,
                  )}
                  aria-hidden
                />
                <span className={cn("line-clamp-2 break-words", colour)}>{t(label)}</span>
              </Link>
            </li>
          )
        })}
        <li className="relative">
          <button
            type="button"
            onClick={() => setMoreOpen(true)}
            className="flex min-h-16 w-full flex-col items-center justify-center gap-1 px-1 py-1.5 text-[11px] font-medium leading-tight text-muted-foreground transition-colors duration-fast hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <Ellipsis className="h-5 w-5 shrink-0" aria-hidden />
            <span className="line-clamp-2 break-words">{t("common.more")}</span>
          </button>
        </li>
      </ul>

      <MoreMenu open={moreOpen} onOpenChange={setMoreOpen} links={SECONDARY_LINKS.map(({ href, label }) => ({ href, label: t(label) }))} />
    </nav>
  )
}
