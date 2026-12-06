"use client"

import type { ReactNode, TdHTMLAttributes, ThHTMLAttributes } from "react"
import { SearchX } from "lucide-react"
import { Card } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { useI18n } from "@/lib/i18n"
import { cn } from "@/lib/utils"

// The table of a page of the panel: the same frame, the same head, the same
// way of saying that it is loading or that there is nothing, on every page.
// What is in the rows stays the page's own.
//
//   <DataTable loading={loading} columns={6} empty={data.items.length === 0 && t("…")}>
//     <table>…<Th>…</Th>…</table>
//   </DataTable>

export function DataTable({
  loading,
  columns,
  empty,
  minWidth,
  className,
  children,
}: {
  // The list is being asked for: bars in place of the rows.
  loading?: boolean
  // How many columns a row has (for the bars).
  columns: number
  // Shown in place of the rows when there are none; nothing when the page
  // has not said yet.
  empty?: ReactNode
  minWidth?: number
  className?: string
  children: ReactNode
}) {
  const { t } = useI18n()
  return (
    <Card className={cn("overflow-hidden", className)}>
      <div className="overflow-x-auto">
        {loading ? (
          <div className="w-full p-3 sm:p-4" role="status" aria-busy style={{ minWidth }}>
            <span className="sr-only">{t("admin.loading")}</span>
            <div className="space-y-3.5" aria-hidden>
              {Array.from({ length: 6 }, (_, row) => (
                <div key={row} className="flex gap-4">
                  {Array.from({ length: columns }, (_, col) => (
                    <Skeleton key={col} className="h-4 flex-1" style={{ maxWidth: `${30 + ((col * 17 + row * 7) % 45)}%` }} />
                  ))}
                </div>
              ))}
            </div>
          </div>
        ) : empty != null ? (
          <div className="flex flex-col items-center gap-2 px-6 py-12 text-center text-muted-foreground">
            <SearchX className="h-8 w-8 text-muted-foreground/50" aria-hidden />
            <p className="text-sm">{empty}</p>
          </div>
        ) : (
          children
        )}
      </div>
    </Card>
  )
}

// A column head: said to be one, for whoever does not see the table.
export function Th({ className, ...props }: ThHTMLAttributes<HTMLTableCellElement>) {
  return <th scope="col" className={cn("p-3 text-start font-medium", className)} {...props} />
}

export function Td({ className, ...props }: TdHTMLAttributes<HTMLTableCellElement>) {
  return <td className={cn("p-3 align-middle", className)} {...props} />
}
