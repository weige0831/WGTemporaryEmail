"use client"

import { CopyButton } from "@/components/ui/copy-button"
import { useI18n } from "@/lib/i18n"
import { cn } from "@/lib/utils"

// A command as it is typed, under a bar that says what it is and offers to
// copy it. The bar is where the copy is, so the command itself stays plain
// text that can be selected.
export function CodeBlock({
  code,
  language,
  className,
}: {
  code: string
  // What is written in it ("bash"); shown on the bar.
  language?: string
  className?: string
}) {
  const { t } = useI18n()
  return (
    <div className={cn("overflow-hidden rounded-lg border bg-muted/40 dark:bg-muted/20", className)}>
      <div className="flex items-center justify-between gap-2 border-b border-border/60 py-1 ps-3 pe-1">
        <span className="font-mono text-xs font-medium text-muted-foreground">{language}</span>
        <CopyButton variant="ghost" size="sm" iconOnly label={t("home.copy")} value={code} className="h-7 w-7" />
      </div>
      <pre dir="ltr" className="overflow-x-auto p-3 text-left font-mono text-xs leading-relaxed text-foreground">
        <code>{code}</code>
      </pre>
    </div>
  )
}
