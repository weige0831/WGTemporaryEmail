"use client"

import { useEffect, useState } from "react"
import { X } from "lucide-react"
import { useI18n } from "@/lib/i18n"

const DISMISS_KEY = "wgtempemail_domain_banner_dismissed"

// 域名引导横幅：当用户通过非正式域名（MX 主机名、IP 等）访问时，
// 顶部提示切换到配置的面板访问域名。
export function DomainBanner({ webHostname }: { webHostname: string }) {
  const { t } = useI18n()
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    if (!webHostname) return
    const target = webHostname.toLowerCase()
    const current = (window.location.hostname || "").toLowerCase()
    if (current === target) return
    try {
      if (localStorage.getItem(DISMISS_KEY) === target) return
    } catch {
      // localStorage 不可用时忽略
    }
    setVisible(true)
  }, [webHostname])

  if (!visible) return null

  const dismiss = () => {
    try {
      localStorage.setItem(DISMISS_KEY, webHostname.toLowerCase())
    } catch {
      // 忽略存储失败
    }
    setVisible(false)
  }

  // Stay on the scheme the visitor can actually load. A default HTTP
  // deployment only has the bundled self-signed placeholder on 443; sending
  // the banner link to https:// would show a certificate error.
  const scheme =
    typeof window !== "undefined" && window.location.protocol === "https:" ? "https" : "http"
  const targetUrl = `${scheme}://${webHostname}/`

  return (
    <div className="animate-fade-down border-b border-warning/25 bg-warning/10 text-warning">
      <div className="app-container flex items-center justify-between gap-3 py-2 text-xs sm:text-sm">
        {/* It wraps rather than being cut short with an ellipsis: on a
            phone one line ended at "You are accessing via 192.16…" and the
            address to go to was never seen. */}
        <p className="min-w-0 leading-snug">
          {t("banner.text", { host: window.location.hostname })}{" "}
          <a href={targetUrl} className="font-semibold underline underline-offset-2 break-all">
            {targetUrl}
          </a>
        </p>
        <div className="flex shrink-0 items-center gap-1">
          <a
            href={targetUrl}
            className="inline-flex items-center rounded-md px-2 py-1 font-semibold transition-colors duration-fast hover:bg-warning/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring whitespace-nowrap"
          >
            {t("banner.goto")}
          </a>
          <button
            type="button"
            onClick={dismiss}
            aria-label={t("banner.dismiss")}
            title={t("banner.dismiss")}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors duration-fast hover:bg-warning/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>
      </div>
    </div>
  )
}
