"use client"

import Link from "next/link"
import { ArrowLeft, RefreshCw } from "lucide-react"
import { buttonVariants } from "@/components/ui/button"
import { useDocumentTitle } from "@/hooks/use-document-title"
import { useI18n } from "@/lib/i18n"

// The page a route that does not exist gets: nginx sends every 404 here, and
// the router shows it for a link inside the app. It comes up in the
// visitor's language once the page has started.
export default function NotFound() {
  const { t } = useI18n()
  useDocumentTitle(t("notFound.title"))

  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-6 px-6 pb-24 text-center md:pb-6">
      <p
        aria-hidden
        className="animate-fade-up font-mono text-8xl font-semibold tracking-tight text-primary/25 sm:text-9xl"
      >
        404
      </p>
      <div className="animate-fade-up space-y-2 [animation-delay:60ms]">
        <h1 className="text-2xl font-semibold tracking-tight">{t("notFound.title")}</h1>
        <p className="mx-auto max-w-md text-sm text-muted-foreground">{t("notFound.desc")}</p>
      </div>
      <div className="animate-fade-up flex flex-wrap items-center justify-center gap-2 [animation-delay:120ms]">
        <Link href="/" className={buttonVariants()}>
          <ArrowLeft className="h-4 w-4" aria-hidden />
          {t("notFound.back")}
        </Link>
        <button type="button" className={buttonVariants({ variant: "outline" })} onClick={() => window.location.reload()}>
          <RefreshCw className="h-4 w-4" aria-hidden />
          {t("common.reload")}
        </button>
      </div>
    </main>
  )
}
