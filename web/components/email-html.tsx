"use client"

import { useEffect, useMemo, useState } from "react"
import { useTheme } from "next-themes"
import { Alert } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { useI18n } from "@/lib/i18n"
import { runtimeConfig } from "@/lib/runtime"
import { EMAIL_SANDBOX, cn, sanitizeEmailHtml } from "@/lib/utils"

// Shows a mail's HTML in a frame of its own. Images from other servers are
// left out unless the site allows them, or the reader asks for them in this
// one mail: a remote image tells the sender that the mail was opened.
//
// The frame is a column: the notice about left-out images (when there is
// one) on top, the frame taking the rest of the height it is given. The
// column fills what it is put in and the frame the rest of the column: a
// frame laid out by itself is its own 150 pixels high, and it scrolled
// inside them however much room the reading pane had below it.
export function EmailHtmlFrame({ html, className }: { html: string; className?: string }) {
  const { t } = useI18n()
  const { resolvedTheme } = useTheme()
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
  const dark = resolvedTheme === "dark"
  const { html: srcDoc, blockedImages } = useMemo(
    () => sanitizeEmailHtml(html, { remoteImages, blockedImageNote: t("mailView.imageBlocked"), dark }),
    [html, remoteImages, t, dark],
  )

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      {blockedImages > 0 && (
        <Alert variant="info" className="flex shrink-0 flex-wrap items-center gap-2 py-2 [&>svg]:hidden">
          <span className="min-w-0 flex-1">{t("mailView.remoteBlocked")}</span>
          <Button variant="outline" size="sm" onClick={() => setShowForThisMail(true)}>
            {t("mailView.showImages")}
          </Button>
        </Alert>
      )}
      <iframe
        srcDoc={srcDoc}
        sandbox={EMAIL_SANDBOX}
        referrerPolicy="no-referrer"
        title={t("ui.emailContent")}
        className={cn("w-full min-h-0 flex-1", className)}
      />
    </div>
  )
}
