"use client"

import { ChevronLeft, ChevronRight } from "lucide-react"
import { Button } from "@/components/ui/button"
import { useI18n } from "@/lib/i18n"

// "N items · page p of n" with the way back and on, the same on every list
// of the panel. Both buttons say when they have nowhere to go.
export function Pagination({
  page,
  perPage,
  total,
  hasNext,
  // A page is on its way: neither button asks for another until it is there.
  busy = false,
  onPage,
}: {
  page: number
  perPage: number
  total: number
  // The server's own word on whether there is a next page; by the count
  // when it does not say.
  hasNext?: boolean
  busy?: boolean
  onPage: (page: number) => void
}) {
  const { t } = useI18n()
  const pages = Math.max(1, Math.ceil(total / perPage))
  const next = hasNext ?? page < pages
  if (total <= 0) return null
  return (
    <nav className="flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground" aria-label={t("admin.pagination")}>
      <span className="tabular-nums">
        {t("admin.totalItems", { n: total })} · {t("admin.pageOf", { p: page, n: pages })}
      </span>
      <div className="flex gap-2">
        <Button size="sm" variant="outline" disabled={busy || page <= 1} onClick={() => onPage(page - 1)}>
          <ChevronLeft className="h-4 w-4 rtl:rotate-180" aria-hidden />
          {t("admin.prev")}
        </Button>
        <Button size="sm" variant="outline" disabled={busy || !next} onClick={() => onPage(page + 1)}>
          {t("admin.next")}
          <ChevronRight className="h-4 w-4 rtl:rotate-180" aria-hidden />
        </Button>
      </div>
    </nav>
  )
}
