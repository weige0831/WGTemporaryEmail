"use client"

import Link from "next/link"
import { useI18n } from "@/lib/i18n"

// The six pages again at the bottom, quietly. On a phone it clears the bar
// that is fixed there (pb-28 on small screens).
export function SiteFooter() {
  const { t } = useI18n()
  const links = [
    { href: "/", label: "nav.tempMailbox" },
    { href: "/short", label: "nav.shortMailbox" },
    { href: "/mailbox", label: "nav.permanentMailbox" },
    { href: "/api", label: "nav.api" },
    { href: "/about", label: "nav.about" },
    { href: "/privacy", label: "nav.privacy" },
  ]

  return (
    <footer className="mt-10 border-t md:mt-16">
      <div className="app-container flex flex-col items-center gap-3 pb-28 pt-8 text-center text-xs text-muted-foreground md:pb-8 md:text-sm">
        <p>{t("home.footerText")}</p>
        <nav aria-label={t("common.footerLinks")} className="flex flex-wrap justify-center gap-x-4 gap-y-1">
          {links.map(({ href, label }) => (
            <Link
              key={href}
              href={href}
              className="rounded-sm transition-colors duration-fast hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {t(label)}
            </Link>
          ))}
        </nav>
      </div>
    </footer>
  )
}
