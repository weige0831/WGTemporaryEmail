"use client"

import { useEffect, useState } from "react"
import { usePathname, useRouter } from "next/navigation"
import Link from "next/link"
import { LayoutDashboard, Mail, Users, Globe, Settings, Gauge, Trash2, LogOut, ExternalLink, ShieldCheck, Inbox, KeyRound, Layers } from "lucide-react"
import { ThemeToggle } from "@/components/theme-toggle"
import { LanguageSwitcher } from "@/components/language-switcher"
import { DomainBanner } from "@/components/domain-banner"
import { getAdminToken, clearAdminToken, API_URL } from "@/lib/admin-api"
import { useDocumentTitle } from "@/hooks/use-document-title"
import { useI18n } from "@/lib/i18n"

const NAV_ITEMS = [
  { href: "/admin/dashboard", key: "admin.dashboard", icon: LayoutDashboard },
  { href: "/admin/emails", key: "admin.emails", icon: Mail },
  { href: "/admin/addresses", key: "admin.addresses", icon: Users },
  { href: "/admin/mailboxes", key: "admin.mailboxes", icon: Inbox },
  { href: "/admin/domains", key: "admin.domains", icon: Globe },
  { href: "/admin/short-domains", key: "admin.shortDomains", icon: Layers },
  { href: "/admin/tokens", key: "admin.apiTokens", icon: KeyRound },
  { href: "/admin/config", key: "admin.config", icon: Settings },
  { href: "/admin/rate-limits", key: "admin.rateLimits", icon: Gauge },
  { href: "/admin/cleanup", key: "admin.cleanup", icon: Trash2 },
]

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  const router = useRouter()
  const { t } = useI18n()
  const [ready, setReady] = useState(false)
  const [webHostname, setWebHostname] = useState("")
  const [maintenanceOn, setMaintenanceOn] = useState(false)

  const isLoginPage = pathname === "/admin"
  // The name of the page that is open, for the browser tab.
  const openItem = NAV_ITEMS.find((item) => pathname.startsWith(item.href))
  useDocumentTitle(t(openItem?.key ?? "admin.adminPanel"))

  // Shown at once: whether there is a token is known without asking. Every
  // page of the panel - the login form too, after two requests in turn -
  // was a blank screen until the server had answered, on every page opened.
  useEffect(() => {
    if (isLoginPage || getAdminToken()) {
      setReady(true)
    } else {
      router.replace("/admin")
    }
  }, [isLoginPage, router])

  // Whether the instance has been set up at all is asked once, when the
  // panel opens; an answer that says it has not sends the visitor to the
  // wizard.
  useEffect(() => {
    let current = true
    ;(async () => {
      // 未完成首次初始化时，跳转到 /setup 向导
      try {
        const res = await fetch(`${API_URL}/api/v1/setup/status`)
        if (!res.ok) {
          // A 429/5xx here means the backend is busy, not that this instance
          // is uninitialized. Never redirect an existing admin session to the
          // setup wizard because of a transient error.
          throw new Error(`setup status ${res.status}`)
        }
        const data = await res.json()
        if (!current) return
        if (data.initialized === false) {
          router.replace("/setup")
          return
        }
        setWebHostname(data.web_hostname || "")
      } catch {
        // 后端不可达时按已初始化处理，避免管理面板完全不可用
      }
    })()
    return () => {
      current = false
    }
  }, [router])

  // While maintenance is on the public site answers with the maintenance page,
  // but the admin panel keeps working - so say on every page that the site is
  // closed, lest the mode be forgotten. The health check is open during
  // maintenance and says so; it is asked when a page opens and once a minute.
  useEffect(() => {
    let cancelled = false
    const ask = async () => {
      try {
        const res = await fetch(`${API_URL}/api/v1/health`, { cache: "no-store" })
        const data = res.ok ? await res.json() : null
        if (!cancelled) setMaintenanceOn(data?.maintenance === true)
      } catch {
        // Unreachable backend: nothing to announce.
      }
    }
    ask()
    const timer = window.setInterval(ask, 60000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [pathname])

  useEffect(() => {
    const onUnauthorized = () => router.replace("/admin")
    window.addEventListener("tempmail-admin-unauthorized", onUnauthorized)
    return () => window.removeEventListener("tempmail-admin-unauthorized", onUnauthorized)
  }, [router])

  if (!ready) {
    return <div className="min-h-screen bg-background" />
  }

  if (isLoginPage) {
    return <>{children}</>
  }

  return (
    // A column from md on: the banner (when there is one) above, the sidebar
    // and the page taking the rest of the screen. The sidebar was a whole
    // screen high on its own, so with a banner above it every short page
    // scrolled by the height of the banner.
    <div className="min-h-screen bg-background md:flex md:flex-col">
      {maintenanceOn && (
        <div
          role="status"
          data-testid="maintenance-banner"
          className="border-b border-warning/40 bg-warning/10 px-4 py-2 text-center text-sm leading-6 text-warning"
        >
          {t("admin.maintenanceOn")}
        </div>
      )}
      <DomainBanner webHostname={webHostname} />
      {/* 移动端顶部导航 */}
      <div className="md:hidden border-b">
        <div className="flex items-center justify-between px-3 py-2">
          <Link href="/admin/dashboard" className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-primary" />
            <span className="font-bold text-sm">{t("admin.adminPanel")}</span>
          </Link>
          <div className="flex items-center gap-1">
            <LanguageSwitcher />
            <ThemeToggle />
            <button
              onClick={() => {
                clearAdminToken()
                router.replace("/admin")
              }}
              className="flex items-center gap-1 px-2 py-1 rounded-md text-xs text-muted-foreground hover:bg-accent"
            >
              <LogOut className="h-3.5 w-3.5" />
              {t("admin.logout")}
            </button>
          </div>
        </div>
        <nav className="flex gap-1 overflow-x-auto px-2 pb-2">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon
            const active = pathname.startsWith(item.href)
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs whitespace-nowrap ${
                  active
                    ? "bg-accent text-accent-foreground font-medium"
                    : "text-muted-foreground hover:bg-accent hover:text-accent-foreground"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {t(item.key)}
              </Link>
            )
          })}
        </nav>
      </div>

      <div className="flex flex-1">
        {/* 侧边导航（桌面端） */}
        <aside className="hidden md:flex w-56 shrink-0 border-r flex-col">
          <Link href="/admin/dashboard" className="p-4 border-b flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-primary" />
            <span className="font-bold">{t("admin.adminPanel")}</span>
          </Link>
          <nav className="flex-1 p-2 space-y-1">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon
              const active = pathname.startsWith(item.href)
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  className={`flex items-center gap-2 px-3 py-2 rounded-md text-sm ${
                    active
                      ? "bg-accent text-accent-foreground font-medium"
                      : "text-muted-foreground hover:bg-accent hover:text-accent-foreground"
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  {t(item.key)}
                </Link>
              )
            })}
          </nav>
          <div className="p-3 border-t space-y-1">
            <Link
              href="/"
              className="flex items-center gap-2 px-3 py-2 rounded-md text-sm text-muted-foreground hover:bg-accent hover:text-accent-foreground"
            >
              <ExternalLink className="h-4 w-4" />
              {t("admin.userSite")}
            </Link>
            <button
              onClick={() => {
                clearAdminToken()
                router.replace("/admin")
              }}
              className="w-full flex items-center gap-2 px-3 py-2 rounded-md text-sm text-muted-foreground hover:bg-accent hover:text-accent-foreground"
            >
              <LogOut className="h-4 w-4" />
              {t("admin.logout")}
            </button>
          </div>
        </aside>

        {/* 主区域 */}
        <div className="flex-1 flex flex-col min-w-0">
          <header className="hidden md:flex border-b h-14 items-center justify-end px-4 gap-2">
            <LanguageSwitcher />
            <ThemeToggle />
          </header>
          <main className="flex-1 p-3 sm:p-6 overflow-auto">{children}</main>
        </div>
      </div>
    </div>
  )
}
