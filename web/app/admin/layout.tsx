"use client"

import { useEffect, useState } from "react"
import { usePathname, useRouter } from "next/navigation"
import Link from "next/link"
import {
  LayoutDashboard, Mail, Users, Globe, Settings, Gauge, Trash2, LogOut, ExternalLink, ShieldCheck, Inbox, KeyRound, Layers,
  Menu, PanelLeftClose, PanelLeftOpen,
} from "lucide-react"
import { ThemeToggle } from "@/components/theme-toggle"
import { LanguageSwitcher } from "@/components/language-switcher"
import { DomainBanner } from "@/components/domain-banner"
import { IconButton } from "@/components/ui/icon-button"
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet"
import { ConfirmProvider } from "@/components/admin/confirm-provider"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import { getAdminToken, clearAdminToken, API_URL } from "@/lib/admin-api"
import { useDocumentTitle } from "@/hooks/use-document-title"
import { useI18n } from "@/lib/i18n"
import { cn } from "@/lib/utils"

const DASHBOARD = { href: "/admin/dashboard", key: "admin.dashboard", icon: LayoutDashboard }

// The pages by what they are about; the group is named over its items when
// the sidebar is open, and left out when it is only icons.
const NAV_GROUPS = [
  { key: "admin.groupOverview", items: [DASHBOARD] },
  {
    key: "admin.groupMail",
    items: [
      { href: "/admin/emails", key: "admin.emails", icon: Mail },
      { href: "/admin/addresses", key: "admin.addresses", icon: Users },
      { href: "/admin/mailboxes", key: "admin.mailboxes", icon: Inbox },
    ],
  },
  {
    key: "admin.groupDomains",
    items: [
      { href: "/admin/domains", key: "admin.domains", icon: Globe },
      { href: "/admin/short-domains", key: "admin.shortDomains", icon: Layers },
    ],
  },
  {
    key: "admin.groupSystem",
    items: [
      { href: "/admin/tokens", key: "admin.apiTokens", icon: KeyRound },
      { href: "/admin/config", key: "admin.config", icon: Settings },
      { href: "/admin/rate-limits", key: "admin.rateLimits", icon: Gauge },
      { href: "/admin/cleanup", key: "admin.cleanup", icon: Trash2 },
    ],
  },
]
const NAV_ITEMS = NAV_GROUPS.flatMap((group) => group.items)

// Whether the sidebar was left as a rail of icons.
const RAIL_KEY = "wgtempemail_admin_rail"

function PanelName() {
  const { t } = useI18n()
  return (
    <span className="flex items-center gap-2 min-w-0">
      <ShieldCheck className="h-5 w-5 shrink-0 text-primary" aria-hidden />
      <span className="truncate font-bold">{t("admin.adminPanel")}</span>
    </span>
  )
}

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  const router = useRouter()
  const { t } = useI18n()
  const [ready, setReady] = useState(false)
  const [webHostname, setWebHostname] = useState("")
  const [maintenanceOn, setMaintenanceOn] = useState(false)
  const [rail, setRail] = useState(false)
  // The navigation of a phone, drawn over the page from its side.
  const [drawer, setDrawer] = useState(false)

  const isLoginPage = pathname === "/admin"
  // The name of the page that is open, for the browser tab and for the bar above the page.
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

  // The sidebar as it was left, and the dialog of the questions fetched
  // ahead of the first one.
  useEffect(() => {
    try {
      setRail(localStorage.getItem(RAIL_KEY) === "1")
    } catch (e) {
      // Left as it is: expanded.
    }
    const idle = window.setTimeout(() => ConfirmDialog.preload(), 1500)
    return () => window.clearTimeout(idle)
  }, [])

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

  // Another page: the drawer of a phone goes.
  useEffect(() => {
    setDrawer(false)
  }, [pathname])

  const toggleRail = () => {
    setRail((current) => {
      const next = !current
      try {
        localStorage.setItem(RAIL_KEY, next ? "1" : "0")
      } catch (e) {
        // Kept for this visit only.
      }
      return next
    })
  }

  const logout = () => {
    clearAdminToken()
    router.replace("/admin")
  }

  if (!ready) {
    return <div className="min-h-screen bg-background" />
  }

  if (isLoginPage) {
    return (
      <ConfirmProvider>
        <>{children}</>
      </ConfirmProvider>
    )
  }

  const pageName = t(openItem?.key ?? "admin.adminPanel")

  const navList = (
    <nav className="flex-1 space-y-4 p-2" aria-label={t("common.mainNav")}>
      {NAV_GROUPS.map((group) => (
        <div key={group.key}>
          {/* The name of the group: read by everyone, seen when there is the
              room. In the whole muted colour: at 80 % of it the names were
              3.4:1 on the sidebar (contrast_sum.py). */}
          <p id={`nav-${group.key}`} className={cn("px-3 pb-1 text-xs font-medium text-muted-foreground", rail && "sr-only")}>
            {t(group.key)}
          </p>
          <ul className="space-y-0.5">
            {group.items.map((item) => {
              const Icon = item.icon
              const active = pathname.startsWith(item.href)
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    aria-current={active ? "page" : undefined}
                    title={rail ? t(item.key) : undefined}
                    className={cn(
                      "relative flex items-center gap-3 rounded-md text-sm transition-colors duration-fast",
                      rail ? "justify-center px-0 py-2.5" : "px-3 py-2",
                      active
                        ? "bg-accent font-medium text-accent-foreground before:absolute before:inset-y-2 before:start-0 before:w-0.5 before:rounded-full before:bg-primary"
                        : "text-muted-foreground hover:bg-accent/60 hover:text-accent-foreground",
                    )}
                  >
                    <Icon className="h-4 w-4 shrink-0" aria-hidden />
                    <span className={cn("truncate", rail && "sr-only")}>{t(item.key)}</span>
                  </Link>
                </li>
              )
            })}
          </ul>
        </div>
      ))}
    </nav>
  )

  const links = (
    <div className="space-y-0.5 border-t p-2">
      <Link
        href="/"
        className={cn(
          "flex items-center gap-3 rounded-md text-sm text-muted-foreground hover:bg-accent/60 hover:text-accent-foreground",
          rail ? "justify-center px-0 py-2.5" : "px-3 py-2",
        )}
        title={rail ? t("admin.userSite") : undefined}
      >
        <ExternalLink className="h-4 w-4 shrink-0 rtl:-scale-x-100" aria-hidden />
        <span className={cn(rail && "sr-only")}>{t("admin.userSite")}</span>
      </Link>
      <button
        type="button"
        onClick={logout}
        title={rail ? t("admin.logout") : undefined}
        className={cn(
          "flex w-full items-center gap-3 rounded-md text-sm text-muted-foreground hover:bg-accent/60 hover:text-accent-foreground",
          rail ? "justify-center px-0 py-2.5" : "px-3 py-2",
        )}
      >
        <LogOut className="h-4 w-4 shrink-0 rtl:-scale-x-100" aria-hidden />
        <span className={cn(rail && "sr-only")}>{t("admin.logout")}</span>
      </button>
    </div>
  )

  return (
    <ConfirmProvider>
      {/* A column from md on: the banner (when there is one) above, the sidebar
          and the page taking the rest of the screen. The sidebar was a whole
          screen high on its own, so with a banner above it every short page
          scrolled by the height of the banner. */}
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

        {/* The bar of a phone: the way into the navigation, the name of the
            panel, the language and the theme. From md on the sidebar is
            always there. */}
        <header className="sticky top-0 z-30 flex h-14 items-center gap-1 border-b bg-background/85 px-3 backdrop-blur md:static md:z-auto md:bg-background md:px-4 md:backdrop-blur-none">
          <Sheet open={drawer} onOpenChange={setDrawer}>
            <SheetTrigger asChild>
              <IconButton label={t("admin.openMenu")} className="md:hidden">
                <Menu className="h-5 w-5" aria-hidden />
              </IconButton>
            </SheetTrigger>
            <SheetContent side="start" className="flex w-72 flex-col gap-0 p-0">
              <div className="flex h-14 items-center border-b px-4">
                <SheetTitle className="font-bold">
                  <PanelName />
                </SheetTitle>
              </div>
              {navList}
              {links}
            </SheetContent>
          </Sheet>
          <div className="min-w-0 flex-1 md:hidden">
            <PanelName />
          </div>
          <div className="ms-auto hidden min-w-0 flex-1 truncate text-base font-semibold md:block">{pageName}</div>
          <IconButton
            label={rail ? t("admin.expandSidebar") : t("admin.collapseSidebar")}
            className="hidden md:inline-flex"
            onClick={toggleRail}
            aria-pressed={rail}
          >
            {rail ? <PanelLeftOpen className="h-4 w-4 rtl:-scale-x-100" aria-hidden /> : <PanelLeftClose className="h-4 w-4 rtl:-scale-x-100" aria-hidden />}
          </IconButton>
          <LanguageSwitcher />
          <ThemeToggle />
          <IconButton label={t("admin.logout")} className="hidden md:inline-flex" onClick={logout}>
            <LogOut className="h-4 w-4 rtl:-scale-x-100" aria-hidden />
          </IconButton>
        </header>

        <div className="flex flex-1">
          {/* 侧边导航（桌面端）：展开是 15rem，收起是一列图标；上次留下的样子被记住 */}
          <aside
            className={cn(
              "sticky top-0 hidden h-screen shrink-0 flex-col self-start border-r transition-[width] duration-slow md:flex",
              rail ? "w-[4.25rem]" : "w-60",
            )}
          >
            <Link
              href={DASHBOARD.href}
              className={cn("flex h-14 shrink-0 items-center gap-2 border-b font-bold", rail ? "justify-center px-0" : "px-4")}
              title={rail ? t("admin.adminPanel") : undefined}
            >
              <ShieldCheck className={cn("h-5 w-5 shrink-0 text-primary", !rail && "ms-2")} aria-hidden />
              <span className={cn("truncate", rail && "sr-only")}>{t("admin.adminPanel")}</span>
            </Link>
            {navList}
            {links}
          </aside>

          {/* 主区域 */}
          <div className="flex min-w-0 flex-1 flex-col">
            <main id="main" className="flex-1 p-3 sm:p-6">
              {children}
            </main>
          </div>
        </div>
      </div>
    </ConfirmProvider>
  )
}
