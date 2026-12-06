"use client"

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import {
  Activity,
  Clock,
  Database,
  Globe,
  HardDrive,
  Inbox,
  Mail,
  MailPlus,
  Trash2,
  TrendingUp,
  Users,
} from "lucide-react"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { Alert } from "@/components/ui/alert"
import { toneOf } from "@/components/tones"
import { PageHeader } from "@/components/admin/page-header"
import { StatCard } from "@/components/admin/stat-card"
import {
  adminApi,
  ApiError,
  type StatsOverview,
  type StatsSeriesPoint,
  type StatsWindow,
  type SystemUsage,
  formatUptime,
} from "@/lib/admin-api"
import { translate, useI18n } from "@/lib/i18n"
import { cn, formatBytes } from "@/lib/utils"

const WINDOWS: StatsWindow[] = ["1d", "7d", "30d", "365d", "all"]

const WINDOW_LABEL: Record<StatsWindow, string> = {
  "1d": "admin.window1d",
  "7d": "admin.window7d",
  "30d": "admin.window30d",
  "365d": "admin.window365d",
  all: "admin.windowAll",
}

type Say = (key: string, vars?: Record<string, string | number>) => string

export default function AdminDashboard() {
  const { t } = useI18n()
  const [selected, setSelected] = useState<StatsWindow>("7d")
  const [data, setData] = useState<StatsOverview | null>(null)
  const [usage, setUsage] = useState<SystemUsage | null>(null)
  const [usageError, setUsageError] = useState("")
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  // The number of the latest request: a window chosen while an earlier one
  // is on its way leaves that answer alone (the "1d" numbers under the "30d"
  // tab, when the first answer was the slower).
  const loadSeq = useRef(0)

  // Neither this nor the usage poll below depends on the language (the
  // message is translated when it is shown): a switch of language asked for
  // everything again, and started the poll over.
  const load = useCallback(
    async (w: StatsWindow) => {
      const mine = ++loadSeq.current
      setLoading(true)
      setError("")
      try {
        const got = await adminApi.getStatsOverview(w)
        if (loadSeq.current !== mine) return
        setData(got)
      } catch (e) {
        if (loadSeq.current !== mine) return
        if (e instanceof ApiError) setError(e.message)
        else setError(translate("admin.loadFailed"))
      } finally {
        if (loadSeq.current === mine) setLoading(false)
      }
    },
    [],
  )

  useEffect(() => {
    load(selected)
  }, [load, selected])

  useEffect(() => {
    let cancelled = false
    const fetchUsage = async () => {
      try {
        const result = await adminApi.getSystemUsage()
        if (!cancelled) {
          setUsage(result)
          setUsageError("")
        }
      } catch (e) {
        if (!cancelled) {
          setUsageError(e instanceof ApiError ? e.message : translate("admin.loadFailed"))
        }
      }
    }
    fetchUsage()
    // Not while the tab is in the background: nobody is looking, and the
    // visit is asked for the moment it is shown again.
    const poll = () => {
      if (!document.hidden) fetchUsage()
    }
    const onVisible = () => {
      if (document.visibilityState === "visible") fetchUsage()
    }
    const timer = setInterval(poll, 15000)
    document.addEventListener("visibilitychange", onVisible)
    return () => {
      cancelled = true
      clearInterval(timer)
      document.removeEventListener("visibilitychange", onVisible)
    }
  }, [])

  const levelLabel = usage
    ? t(`admin.adaptive${usage.adaptive.level.charAt(0).toUpperCase()}${usage.adaptive.level.slice(1)}`)
    : "—"
  const levelVariant = !usage
    ? "secondary"
    : usage.adaptive.level === "critical"
      ? "destructive"
      : usage.adaptive.level === "high"
        ? "outline"
        : usage.adaptive.level === "elevated"
          ? "secondary"
          : "success"

  // The short-domain module's share of the numbers above (absent on an older API).
  const share = data?.live.short_domain
  const moduleBytes = (share?.storage_bytes ?? 0) + (share?.attachment_bytes ?? 0)
  const withShort = (text: string, count: number | undefined) =>
    count ? `${text} · ${t("admin.includesShort", { n: count })}` : text

  const primaryKpis = data
    ? [
        {
          label: t("admin.activeAddresses"),
          value: data.live.addresses_active,
          sub: withShort(
            t("admin.primaryActiveSub", { total: data.live.addresses_total, perm: data.live.addresses_permanent }),
            share?.addresses_active,
          ),
          icon: Users,
        },
        {
          label: t("admin.emails24h"),
          value: data.live.emails_24h,
          sub: withShort(t("admin.primary24hSub", { n: data.live.unread_emails }), share?.emails_24h),
          icon: Inbox,
        },
        {
          label: t("admin.totalEmails"),
          value: data.live.emails_stored,
          sub: t("admin.primaryStoredSub", {
            size: formatBytes(data.live.storage_bytes + data.live.attachment_bytes + moduleBytes),
          }),
          icon: Mail,
        },
        {
          label: t("admin.permanentMailboxesLabel"),
          value: data.live.addresses_permanent,
          sub: t("admin.primaryPermanentSub", { n: data.live.emails_stored_permanent }),
          icon: MailPlus,
        },
      ]
    : []

  const windowKpis = data
    ? [
        {
          label: t("admin.kpiCreated"),
          value: data.created.total,
          sub: t("admin.kpiCreatedSub", { temp: data.created.temporary, perm: data.created.permanent }),
          icon: MailPlus,
        },
        {
          label: t("admin.kpiReceived"),
          value: data.received.total,
          sub: t("admin.kpiReceivedSub", { n: data.received.permanent }),
          icon: Inbox,
        },
        {
          label: t("admin.kpiPurged"),
          value: data.purged.addresses + data.purged.emails,
          sub: t("admin.kpiPurgedSub", { a: data.purged.addresses, e: data.purged.emails }),
          icon: Trash2,
        },
        {
          label: t("admin.kpiAvgPerDay"),
          value: data.averages.received_per_day,
          sub: t("admin.kpiAvgCreatedSub", { n: data.averages.created_per_day }),
          icon: TrendingUp,
        },
      ]
    : []

  const storageBytes = data ? data.live.storage_bytes + data.live.attachment_bytes : 0
  const adaptivePolicyLabel = usage
    ? usage.adaptive.browser_policy.rate_per_second > 0
      ? `Web ${usage.adaptive.browser_policy.rate_per_second} / API ${usage.adaptive.policy.rate_per_second} req/s`
      : t("admin.adaptiveNormal")
    : "—"

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("admin.dashboard")}
        description={t("admin.dashboardSub")}
        actions={
          <span className="flex items-center gap-2 text-xs text-muted-foreground">
            <span className="relative flex h-2 w-2">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-success opacity-60" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-success" />
            </span>
            {t("admin.liveRefresh")}
          </span>
        }
      />

      {error && (
        <Alert variant="destructive" role="alert">
          {error}
        </Alert>
      )}

      <section className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="text-base sm:text-lg font-semibold">{t("admin.liveOverview")}</h2>
            <p className="text-xs text-muted-foreground">{t("admin.liveOverviewSub")}</p>
          </div>
          {data && (
            <Badge variant={data.live.db_ok ? "success" : "destructive"}>
              <Database className="me-1 h-3 w-3" aria-hidden />
              {data.live.db_ok ? t("admin.dbHealthy") : t("admin.dbError")}
            </Badge>
          )}
        </div>
        <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
          {primaryKpis.length === 0
            ? Array.from({ length: 4 }, (_, index) => (
                <StatCard key={index} label={<span className="inline-block h-4 w-24 rounded bg-muted" />} value={null} icon={<span className="inline-block h-4 w-4 rounded bg-muted" />} />
              ))
            : primaryKpis.map((k, index) => {
                const Icon = k.icon
                return (
                  <StatCard
                    key={k.label}
                    label={k.label}
                    value={data ? k.value : null}
                    hint={k.sub}
                    icon={<Icon className="h-4 w-4" aria-hidden />}
                    tone={index === 0 ? "bg-primary/15 text-primary" : toneOf(index)}
                    className={cn("h-full", index === 0 && "border-primary/40 bg-gradient-to-br from-primary/10 via-card to-card")}
                  />
                )
              })}
        </div>
      </section>

      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-3">
        <div className="space-y-6 xl:col-span-2">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h2 className="text-base sm:text-lg font-semibold">{t("admin.windowStatsTitle")}</h2>
              <p className="text-xs text-muted-foreground">{t("admin.windowStatsSub")}</p>
            </div>
            <ToggleGroup
              type="single"
              aria-label={t("admin.windowStatsTitle")}
              value={selected}
              onValueChange={(value) => {
                if (value) setSelected(value as StatsWindow)
              }}
              className="flex-wrap"
            >
              {WINDOWS.map((w) => (
                <ToggleGroupItem key={w} value={w} className="px-2.5 text-xs sm:px-3 sm:text-sm">
                  {t(WINDOW_LABEL[w])}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>

          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {windowKpis.length === 0
              ? Array.from({ length: 4 }, (_, index) => <StatCard key={index} label={<span className="inline-block h-4 w-20 rounded bg-muted" />} value={null} className="p-3" />)
              : windowKpis.map((k, index) => {
                  const Icon = k.icon
                  return (
                    <StatCard
                      key={k.label}
                      label={k.label}
                      value={data ? k.value : null}
                      hint={k.sub}
                      icon={<Icon className="h-3.5 w-3.5" aria-hidden />}
                      tone={index === 2 ? "bg-secondary text-muted-foreground" : toneOf((index + 1) % 8)}
                      className="p-3"
                    />
                  )
                })}
          </div>
          {data?.from && <p className="text-xs text-muted-foreground">{t("admin.windowRange", { from: data.from, to: data.to || "-" })}</p>}

          <div className="space-y-6">
            <ActivityChartCard
              title={t("admin.chartReceivedTitle")}
              points={data?.series ?? []}
              bucketDays={data?.series_bucket_days ?? 1}
              from={data?.from ?? ""}
              to={data?.to ?? ""}
              barA={{ label: t("admin.trendReceived"), bg: "bg-primary", fill: "fill-primary", value: (p) => p.emails_received }}
              barB={{ label: t("admin.tipPermanentLabel"), bg: "bg-success/60", fill: "fill-success/60", value: (p) => p.permanent_emails_received }}
              t={t}
            />
            <ActivityChartCard
              title={t("admin.chartCreatedTitle")}
              points={data?.series ?? []}
              bucketDays={data?.series_bucket_days ?? 1}
              from={data?.from ?? ""}
              to={data?.to ?? ""}
              barA={{ label: t("admin.legendTemp"), bg: "bg-muted-foreground/50", fill: "fill-muted-foreground/50", value: (p) => p.addresses_created }}
              barB={{ label: t("admin.legendPermanentCreated"), bg: "bg-success/60", fill: "fill-success/60", value: (p) => p.permanent_created }}
              t={t}
            />
          </div>
        </div>

        <aside className="space-y-6">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center justify-between gap-2 text-base">
                <span className="flex items-center gap-2">
                  <HardDrive className="h-4 w-4" aria-hidden />
                  {t("admin.serverResources")}
                </span>
                <Badge variant={levelVariant}>{levelLabel}</Badge>
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <UsageBar
                label={t("admin.cpuUsage")}
                value={usage ? `${usage.server.cpu_percent.toFixed(1)}%` : "—"}
                percent={usage?.server.cpu_percent ?? 0}
              />
              <UsageBar
                label={t("admin.memoryUsage")}
                value={usage ? `${formatBytes(usage.server.memory.used_bytes)} / ${formatBytes(usage.server.memory.total_bytes)}` : "—"}
                detail={usage ? `${usage.server.memory.percent.toFixed(1)}%` : undefined}
                percent={usage?.server.memory.percent ?? 0}
              />
              <UsageBar
                label={t("admin.diskUsage")}
                value={usage ? `${formatBytes(usage.server.disk.used_bytes)} / ${formatBytes(usage.server.disk.total_bytes)}` : "—"}
                detail={usage ? `${usage.server.disk.percent.toFixed(1)}%` : undefined}
                percent={usage?.server.disk.percent ?? 0}
              />
              <div className="grid grid-cols-2 gap-3 pt-1">
                <div className="rounded-lg bg-muted/40 p-3">
                  <div className="text-[11px] uppercase tracking-wide text-muted-foreground">{t("admin.loadAverage")}</div>
                  <div className="mt-1 font-mono text-sm font-medium tabular-nums">
                    {usage ? `${usage.server.load1} / ${usage.server.load5} / ${usage.server.load15}` : "—"}
                  </div>
                  <div className="text-[11px] text-muted-foreground">{usage ? `${usage.server.cpu_count} CPU` : "—"}</div>
                </div>
                <div className="rounded-lg bg-muted/40 p-3">
                  <div className="text-[11px] uppercase tracking-wide text-muted-foreground">{t("admin.adaptivePolicy")}</div>
                  <div className="mt-1 break-words text-xs font-medium leading-snug">{adaptivePolicyLabel}</div>
                  <div className="text-[11px] text-muted-foreground">
                    {usage ? `${t("admin.adaptiveActive")}: ${usage.adaptive.active_requests}` : "—"}
                  </div>
                </div>
              </div>
              {usageError && (
                <Alert variant="destructive" role="alert" className="px-3 py-2 text-xs">
                  {usageError}
                </Alert>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <Activity className="h-4 w-4" aria-hidden />
                {t("admin.serviceStatus")}
              </CardTitle>
              <p className="text-xs text-muted-foreground">{t("admin.serviceStatusSub")}</p>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              <Row
                label={t("admin.apiProcess")}
                value={usage ? formatUptime(usage.service.api.uptime_seconds) : "—"}
                hint={
                  usage?.service.api.cpu_percent != null
                    ? `CPU ${usage.service.api.cpu_percent.toFixed(1)}% · ${usage.service.api.rss_bytes != null ? formatBytes(usage.service.api.rss_bytes) : "—"}`
                    : undefined
                }
              />
              <Row
                label={t("admin.databaseConnections")}
                value={usage?.service.database.connections != null ? String(usage.service.database.connections) : "—"}
                hint={usage?.service.database.size_bytes != null ? formatBytes(usage.service.database.size_bytes) : undefined}
              />
              <Row
                label={t("admin.storageUsed")}
                // Both kinds of mail here; the caps are listed per module in "Current state".
                value={data ? formatBytes(storageBytes + moduleBytes) : "—"}
                hint={data ? `${t("admin.emailsStoredShort")}: ${data.live.emails_stored}` : undefined}
              />
              <Row
                label={t("admin.mailboxesActive")}
                value={data ? `${data.live.addresses_active} / ${data.live.addresses_total}` : "—"}
                hint={data ? `${t("admin.permanentMailboxesShort")}: ${data.live.addresses_permanent}` : undefined}
              />
            </CardContent>
          </Card>
        </aside>
      </div>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base">
              <Database className="h-4 w-4" aria-hidden />
              {t("admin.currentStateTitle")}
            </CardTitle>
          </CardHeader>
          <CardContent>
            {data && (
              <div className="grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
                <Row label={t("admin.activeAddresses")} value={`${data.live.addresses_active} / ${data.live.addresses_total}`} hint={t("admin.activeOfTotal")} />
                <Row label={t("admin.permanentMailboxesLabel")} value={String(data.live.addresses_permanent)} />
                <Row label={t("admin.totalEmails")} value={String(data.live.emails_stored)} />
                <Row label={t("admin.unreadLabel")} value={String(data.live.unread_emails)} />
                <Row label={t("admin.emails24h")} value={String(data.live.emails_24h)} icon={<Clock className="h-3.5 w-3.5" aria-hidden />} />
                <Row
                  label={t("admin.storageLabel")}
                  value={formatBytes(storageBytes)}
                  hint={data.live.max_storage_mb > 0 ? t("admin.storageCap", { n: data.live.max_storage_mb }) : t("admin.storageNoCap")}
                />
                {share && (
                  <Row
                    label={t("admin.shortStorage")}
                    value={formatBytes(moduleBytes)}
                    hint={share.max_storage_mb > 0 ? t("admin.storageCap", { n: share.max_storage_mb }) : t("admin.storageNoCap")}
                  />
                )}
                <Row label={t("admin.attachmentsTotal")} value={`${data.live.attachments} · ${formatBytes(data.live.attachment_bytes)}`} />
                <Row
                  label={t("admin.uptimeLabel")}
                  value={formatUptime(data.live.uptime_seconds)}
                  hint={t("admin.lifetimeSub", { n: data.config.address_lifetime_hours })}
                />
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between gap-2">
              <CardTitle className="flex items-center gap-2 text-base">
                <Globe className="h-4 w-4" aria-hidden />
                {t("admin.configuredDomains", { n: data?.live.domains.length ?? 0 })}
              </CardTitle>
              {data && (
                <Badge variant={data.live.db_ok ? "success" : "destructive"}>
                  <Database className="me-1 h-3 w-3" aria-hidden />
                  {data.live.db_ok ? t("admin.dbHealthy") : t("admin.dbError")}
                </Badge>
              )}
            </div>
          </CardHeader>
          <CardContent>
            <div className="flex flex-wrap gap-2">
              {data?.live.domains.map((d) => {
                const off = data.live.disabled_domains.includes(d)
                return (
                  <Badge key={d} variant={off ? "outline" : "secondary"} className="font-mono" title={off ? t("admin.domainDisabled") : t("admin.domainEnabled")}>
                    {d}
                    {off && <span className="ms-1 opacity-70">·{t("admin.domainDisabled")}</span>}
                  </Badge>
                )
              })}
              {data && data.live.domains.length === 0 && <span className="text-sm text-muted-foreground">{t("admin.noDomains")}</span>}
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  )
}

type BarSpec = {
  label: string
  // The colour of the legend's patch (a background) and of the column (a
  // fill): written out both, for the stylesheet - a class put together while
  // the page runs is not in it.
  bg: string
  fill: "fill-primary" | "fill-success/60" | "fill-muted-foreground/50"
  value: (p: StatsSeriesPoint) => number
}

// The width of an element, as it is and as it becomes (the chart is drawn in
// pixels, for columns with ends that stay round at any width).
function useWidth<T extends HTMLElement>(el: T | null) {
  const [width, setWidth] = useState(0)
  useEffect(() => {
    if (!el) return
    const measure = () => setWidth(Math.round(el.getBoundingClientRect().width))
    measure()
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure)
      return () => window.removeEventListener("resize", measure)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [el])
  return width
}

const CHART_HEIGHT = 124
const COLUMN_GAP = 2
const BAR_GAP = 1

// 一张趋势图。收件与新建各一张：两者量级差得太多，共用比例尺时短的那根
// 几乎看不见。每张图有自己的比例尺、图例、峰值与悬停提示。
// The columns are drawn in a picture (SVG): they grow from the ground when
// the figures come, their tops are round however wide they are, and the one
// pointed at - by the pointer, a finger too, or the arrow keys - is said.
function ActivityChartCard({
  title,
  points,
  bucketDays,
  from,
  to,
  barA,
  barB,
  t,
}: {
  title: string
  points: StatsSeriesPoint[]
  bucketDays: number
  from: string
  to: string
  barA: BarSpec
  barB: BarSpec
  t: Say
}) {
  // The chart's box is there only once there are figures: it is held as it
  // comes (a callback ref), and measured then and as it changes.
  const [area, setArea] = useState<HTMLDivElement | null>(null)
  const width = useWidth(area)
  // The column pointed at: its number, and how far it is from the start
  // edge of the chart (in px) - worked out when the pointer moves.
  const [hover, setHover] = useState<{ index: number; start: number; width: number } | null>(null)

  // A value the API left out counts as none, rather than as a column of
  // "NaN px".
  const columnValue = (p: StatsSeriesPoint) => {
    const a = barA.value(p)
    const b = barB.value(p)
    return (Number.isFinite(a) ? a : 0) + (Number.isFinite(b) ? b : 0)
  }

  // The tallest column, by the two bars of this chart alone. A day the API
  // names as the peak is the peak of received mail: that is not the peak of
  // every chart, and this chart may show another number for that day.
  const { max, peak } = useMemo(() => {
    let tallest = 1
    let best: { day: string; value: number } | null = null
    for (const p of points) {
      const v = columnValue(p)
      tallest = Math.max(tallest, v)
      if (v > 0 && (!best || v > best.value)) {
        best = { day: p.to ? `${p.day} → ${p.to}` : p.day, value: v }
      }
    }
    return { max: tallest, peak: best }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [points])

  const count = points.length
  const column = count ? Math.max(1, (width - COLUMN_GAP * (count - 1)) / count) : 0
  const barWidth = Math.max(1, (column - BAR_GAP) / 2)
  const height = (v: number) => Math.round(((Number.isFinite(v) ? v : 0) / max) * (CHART_HEIGHT - 4))

  // In a page that reads from the right the first column is at the right
  // edge; the distance from the start edge is what names a column here.
  const rtl = typeof document !== "undefined" && document.documentElement.dir === "rtl"
  const leftOf = (start: number, wide: number) => (rtl ? width - start - wide : start)

  // The column under a pointer: the chart area is hit as a whole (columns may
  // be a few pixels high, and a day with nothing has none at all), and the
  // place is turned into the nearest column.
  const columnAt = useCallback(
    (clientX: number) => {
      if (!area || points.length === 0 || column <= 0) return null
      const rect = area.getBoundingClientRect()
      const x = rtl ? rect.right - clientX : clientX - rect.left
      const index = Math.min(count - 1, Math.max(0, Math.floor(x / (column + COLUMN_GAP))))
      return { index, start: index * (column + COLUMN_GAP), width: column }
    },
    [area, points.length, column, rtl, count],
  )

  const handleMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      setHover(columnAt(e.clientX))
    },
    [columnAt],
  )

  const handleKey = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (!count) return
      // To the right is forwards in a page that reads from the left, and
      // backwards in one that reads from the right.
      const step = rtl ? -1 : 1
      const now = hover?.index ?? -1
      const wanted =
        e.key === "ArrowRight" ? now + step
        : e.key === "ArrowLeft" ? now - step
        : e.key === "Home" ? 0
        : e.key === "End" ? count - 1
        : null
      if (wanted === null) return
      e.preventDefault()
      const index = Math.min(count - 1, Math.max(0, wanted))
      setHover({ index, start: index * (column + COLUMN_GAP), width: column })
    },
    [count, hover, column, rtl],
  )

  // Pointed at, the column is said by the chart (the numbers come in the
  // note beside it).
  const pointed = hover && points[hover.index] ? hover : null

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2 text-base">
            <Activity className="h-4 w-4" aria-hidden />
            {title}
          </CardTitle>
          <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
            <span className="flex items-center gap-1">
              <span className={"inline-block h-2.5 w-2.5 rounded-sm " + barA.bg} aria-hidden />
              {barA.label}
            </span>
            <span className="flex items-center gap-1">
              <span className={"inline-block h-2.5 w-2.5 rounded-sm " + barB.bg} aria-hidden />
              {barB.label}
            </span>
            {bucketDays > 1 && <span>{t("admin.trendBucket", { n: bucketDays })}</span>}
          </div>
        </div>
      </CardHeader>
      <CardContent>
        {count > 0 ? (
          <div
            ref={setArea}
            tabIndex={0}
            role="group"
            aria-label={title}
            className="relative rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onPointerMove={handleMove}
            onPointerDown={handleMove}
            onPointerLeave={() => setHover(null)}
            onKeyDown={handleKey}
          >
            <svg width={width} height={CHART_HEIGHT} className="block overflow-visible" aria-hidden>
              {/* A baseline: where the columns stand. */}
              <line x1={0} x2={width} y1={CHART_HEIGHT - 0.5} y2={CHART_HEIGHT - 0.5} className="stroke-border" />
              {pointed && (
                <rect
                  key="pointed"
                  x={leftOf(pointed.start, pointed.width)}
                  y={0}
                  width={pointed.width}
                  height={CHART_HEIGHT}
                  rx={3}
                  className="fill-accent/70"
                />
              )}
              {points.map((p, index) => {
                const x = leftOf(index * (column + COLUMN_GAP), column)
                const ha = height(barA.value(p))
                const hb = height(barB.value(p))
                const round = Math.max(0, Math.min(2, (barWidth - BAR_GAP) / 2))
                const grow = "animate-grow [transform-box:fill-box] [transform-origin:50%_100%]"
                return (
                  <g key={p.day + (p.to ?? "")}>
                    <rect
                      x={x}
                      y={CHART_HEIGHT - ha}
                      width={barWidth}
                      height={Math.max(ha, 0)}
                      rx={ha > 0 ? round : 0}
                      className={cn(grow, barA.fill)}
                      style={{ animationDelay: `${Math.min(index, 40) * 6}ms` }}
                    />
                    <rect
                      x={x + barWidth + BAR_GAP}
                      y={CHART_HEIGHT - hb}
                      width={barWidth}
                      height={Math.max(hb, 0)}
                      rx={hb > 0 ? round : 0}
                      className={cn(grow, barB.fill)}
                      style={{ animationDelay: `${Math.min(index, 40) * 6 + 60}ms` }}
                    />
                  </g>
                )
              })}
            </svg>
            {pointed && (
              <div
                className="pointer-events-none absolute top-0 z-10 min-w-[11rem] rounded-md border bg-popover px-3 py-2 text-xs shadow-md animate-fade-in"
                // At the start edge for a column in the first half, at the end
                // edge otherwise: inside the chart either way.
                style={pointed.index < count / 2 ? { insetInlineStart: 0 } : { insetInlineEnd: 0 }}
              >
                <ChartTip point={points[pointed.index]} t={t} />
              </div>
            )}
          </div>
        ) : (
          <p className="py-8 text-center text-sm text-muted-foreground">{t("admin.trendEmpty")}</p>
        )}
        {count > 0 && (
          <div className="mt-2 flex flex-wrap justify-between gap-2 text-xs text-muted-foreground">
            <span>{from}</span>
            {peak && <span>{t("admin.peakDay", { day: peak.day, n: peak.value })}</span>}
            <span>{to}</span>
          </div>
        )}
      </CardContent>
    </Card>
  )
}

// 悬停提示：显示该天（或合并区间）的全部数字，零值天也有意义
function ChartTip({ point, t }: { point: StatsSeriesPoint; t: Say }) {
  const created = point.addresses_created + point.permanent_created
  const purged = point.addresses_deleted + point.emails_purged
  return (
    <>
      <div className="mb-1 font-medium">{point.to ? `${point.day} → ${point.to}` : point.day}</div>
      <TipRow label={t("admin.trendReceived")} value={t("admin.tipReceived", { n: point.emails_received })} />
      <TipRow label={t("admin.tipPermanentLabel")} value={t("admin.tipPermanent", { n: point.permanent_emails_received })} />
      <TipRow label={t("admin.trendCreated")} value={t("admin.tipCreated", { n: created })} />
      {purged > 0 && <TipRow label={t("admin.tipPurgedLabel")} value={t("admin.tipPurged", { a: point.addresses_deleted, e: point.emails_purged })} />}
    </>
  )
}

function TipRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-4">
      <span className="text-muted-foreground">{label}</span>
      <span className="font-medium tabular-nums">{value}</span>
    </div>
  )
}

// How much of something is in use: the share as a bar that fills from the
// start edge, in the colour of how full it is.
function UsageBar({ label, value, detail, percent }: { label: string; value: string; detail?: string; percent: number }) {
  const safe = Math.max(0, Math.min(100, Number.isFinite(percent) ? percent : 0))
  const tone =
    safe >= 90
      ? "from-destructive/70 to-destructive"
      : safe >= 75
        ? "from-warning/70 to-warning"
        : "from-primary/70 to-[hsl(var(--brand-to))]"
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2 text-sm">
        <span className="text-muted-foreground">{label}</span>
        <span className="text-end font-mono text-xs tabular-nums">
          {value}
          {detail && <span className="ms-1 text-muted-foreground">({detail})</span>}
        </span>
      </div>
      <div
        className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(safe)}
        aria-valuetext={value}
      >
        <div
          className={`h-full rounded-full bg-gradient-to-r transition-[width] duration-slow ease-out ${tone}`}
          style={{ width: `${safe}%` }}
        />
      </div>
    </div>
  )
}

function Row({ label, value, hint, icon }: { label: string; value: string; hint?: string; icon?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b pb-1.5 last:border-0 last:pb-0">
      <span className="flex items-center gap-1.5 text-muted-foreground">
        {icon}
        {label}
      </span>
      <span className="text-end">
        <span className="font-medium tabular-nums">{value}</span>
        {hint && <span className="ms-2 text-xs text-muted-foreground">{hint}</span>}
      </span>
    </div>
  )
}
