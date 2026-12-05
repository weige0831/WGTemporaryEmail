"use client"

import { RefreshCw, TriangleAlert } from "lucide-react"
import { Button } from "@/components/ui/button"
import { useDocumentTitle } from "@/hooks/use-document-title"
import { useI18n } from "@/lib/i18n"

// A page that threw while it was rendering. Only this page is affected;
// "reset" asks React to render it again.
export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  const { t } = useI18n()
  useDocumentTitle(t("error.title"))

  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-6 px-6 pb-24 text-center md:pb-6">
      <div className="flex h-14 w-14 animate-scale-in items-center justify-center rounded-2xl bg-destructive/10 text-destructive">
        <TriangleAlert className="h-7 w-7" aria-hidden />
      </div>
      <div className="animate-fade-up space-y-2 [animation-delay:60ms]">
        <h1 className="text-2xl font-semibold tracking-tight">{t("error.title")}</h1>
        <p className="mx-auto max-w-md text-sm text-muted-foreground">{t("error.desc")}</p>
      </div>
      <div className="animate-fade-up flex flex-wrap items-center justify-center gap-2 [animation-delay:120ms]">
        <Button onClick={reset}>
          <RefreshCw className="h-4 w-4" aria-hidden />
          {t("common.retry")}
        </Button>
        <Button variant="outline" onClick={() => window.location.reload()}>
          {t("common.reload")}
        </Button>
      </div>
    </main>
  )
}
