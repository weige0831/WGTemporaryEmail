"use client"

import { useEffect, useMemo, useState } from "react"
import { Button } from "@/components/ui/button"
import { useI18n } from "@/lib/i18n"
import { runtimeConfig } from "@/lib/runtime"
import { EMAIL_SANDBOX, sanitizeEmailHtml } from "@/lib/utils"

// Shows a mail's HTML in a frame of its own. Images from other servers are
// left out unless the site allows them, or the reader asks for them in this
// one mail: a remote image tells the sender that the mail was opened.
export function EmailHtmlFrame({ html, className }: { html: string; className?: string }) {
  const { t } = useI18n()
  // What the site allows; null until it is known, which counts as "no".
  const [siteAllows, setSiteAllows] = useState<boolean | null>(null)
  const [showForThisMail, setShowForThisMail] = useState(false)

  useEffect(() => {
    let current = true
    runtimeConfig().then((config) => {
      if (current) setSiteAllows(config.remote_images)
    })
    return () => {
      current = false
    }
  }, [])

  // Another mail starts with its images left out again.
  useEffect(() => {
    setShowForThisMail(false)
  }, [html])

  const remoteImages = siteAllows === true || showForThisMail
  const { html: srcDoc, blockedImages } = useMemo(
    () => sanitizeEmailHtml(html, { remoteImages, blockedImageNote: t("mailView.imageBlocked") }),
    [html, remoteImages, t],
  )

  return (
    <div>
      {blockedImages > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/50 px-3 py-2 text-xs sm:text-sm">
          <span className="flex-1 min-w-0">{t("mailView.remoteBlocked")}</span>
          <Button variant="outline" size="sm" onClick={() => setShowForThisMail(true)}>
            {t("mailView.showImages")}
          </Button>
        </div>
      )}
      <iframe
        srcDoc={srcDoc}
        className={className}
        sandbox={EMAIL_SANDBOX}
        referrerPolicy="no-referrer"
        title="Email content"
      />
    </div>
  )
}
