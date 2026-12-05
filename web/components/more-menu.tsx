"use client"

import Link from "next/link"
import { ChevronRight, Ellipsis } from "lucide-react"
import { LanguageSwitcher } from "@/components/language-switcher"
import { ThemeToggle } from "@/components/theme-toggle"
import { Sheet, SheetClose, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Separator } from "@/components/ui/separator"
import { useI18n } from "@/lib/i18n"
import { cn } from "@/lib/utils"

// The pages that are not mailboxes (API, About, Privacy). On a desktop they
// are quiet links in the header; on a phone, where there is no room, they are
// in this sheet, which comes up from the bottom.
export function MoreMenu({
  open,
  onOpenChange,
  links,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  links: { href: string; label: string }[]
}) {
  const { t } = useI18n()

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="pb-[max(1.5rem,env(safe-area-inset-bottom))]">
        <SheetHeader>
          <SheetTitle>{t("common.more")}</SheetTitle>
        </SheetHeader>
        <nav aria-label={t("common.siteLinks")} className="flex flex-col gap-1">
          {links.map(({ href, label }) => (
            <SheetClose asChild key={href}>
              <Link
                href={href}
                className="flex min-h-11 items-center justify-between gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors duration-fast hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {label}
                <ChevronRight className="h-4 w-4 text-muted-foreground rtl:rotate-180" aria-hidden />
              </Link>
            </SheetClose>
          ))}
        </nav>
        <Separator />
        <div className="flex min-h-11 items-center justify-between gap-3 ps-3">
          <span className="text-sm text-muted-foreground">{t("common.appearance")}</span>
          <div className="flex items-center gap-0.5">
            <LanguageSwitcher />
            <ThemeToggle />
          </div>
        </div>
      </SheetContent>
    </Sheet>
  )
}

// The button that opens it: an icon where it sits next to other controls.
export function MoreMenuButton({ onClick, className }: { onClick: () => void; className?: string }) {
  const { t } = useI18n()
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={t("common.more")}
      className={cn(
        "inline-flex h-9 w-9 items-center justify-center rounded-md text-muted-foreground transition-colors duration-fast hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:scale-95",
        className,
      )}
    >
      <Ellipsis className="h-5 w-5" aria-hidden />
    </button>
  )
}
