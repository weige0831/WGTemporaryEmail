"use client"

import { Mail } from "lucide-react"
import Link from "next/link"
import { usePathname } from "next/navigation"

import { LanguageSwitcher } from "@/components/language-switcher"
import { ThemeToggle } from "@/components/theme-toggle"
import { useI18n } from "@/lib/i18n"

// The same six links on every user page; the one for the page that is open is marked.
const LINKS = [
  { href: "/about", label: "nav.about" },
  { href: "/privacy", label: "nav.privacy" },
  { href: "/api", label: "nav.api" },
  { href: "/", label: "nav.tempMailbox" },
  { href: "/short", label: "nav.shortMailbox" },
  { href: "/mailbox", label: "nav.permanentMailbox" },
]

export function SiteHeader() {
  const { t } = useI18n()
  const pathname = usePathname()
  const current = pathname && pathname !== "/" ? pathname.replace(/\/+$/, "") : pathname

  return (
    <header className="border-b">
      <div className="container mx-auto px-3 sm:px-4 py-2 sm:py-4 flex flex-wrap items-center gap-x-2 gap-y-1">
        <Link href="/" className="flex items-center gap-1.5 sm:gap-2 mr-auto">
          <Mail className="h-5 w-5 sm:h-6 sm:w-6 text-primary" />
          <h1 className="text-base sm:text-2xl font-bold whitespace-nowrap">WGTemporaryEmail</h1>
        </Link>
        <div className="flex items-center gap-1 sm:gap-2">
          <LanguageSwitcher />
          <ThemeToggle />
        </div>
        <nav className="flex items-center gap-3 sm:gap-4 order-3 w-full sm:w-auto justify-center sm:justify-end sm:order-none pt-1 sm:pt-0">
          {LINKS.map(({ href, label }) => {
            const open = current === href
            return (
              <Link
                key={href}
                href={href}
                aria-current={open ? "page" : undefined}
                className={"text-xs sm:text-sm whitespace-nowrap hover:text-foreground " + (open ? "font-medium text-primary" : "text-muted-foreground")}
              >
                {t(label)}
              </Link>
            )
          })}
        </nav>
      </div>
    </header>
  )
}
