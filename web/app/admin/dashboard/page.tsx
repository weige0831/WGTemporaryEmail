"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  Activity,
  Clock,
  Database,
  Globe,
  HardDrive,
  Inbox,
  Mail,
  MailPlus,
  TrendingUp,
  Trash2,
  Users,
} from "lucide-react"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { toneOf } from "@/components/tones"
import {
  adminApi,
  ApiError,
  type StatsOverview,
  type StatsSeriesPoint,
  type StatsWindow,
  type SystemUsage,
  formatBytesZh,
  formatUptime,
} from "@/lib/admin-api"
import { translate, useI18n } from "@/lib/i18n"

const WINDOWS: StatsWindow[] = ["1d", "7d", "30d", "365d", "all"]

const WINDOW_LABEL: Record<StatsWindow, string> = {
  "1d": "admin.window1d",
  "7d": "admin.window7d",
  "30d": "admin.window30d",
  "365d": "admin.window365d",
  all: "admin.windowAll",
}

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
            t("admin.primaryActiveSub", {
              total: data.live.addresses_total,
              perm: data.live.addresses_permanent,
            }),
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
            size: formatBytesZh(data.live.storage_bytes + data.live.attachment_bytes + moduleBytes),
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
          sub: t("admin.kpiCreatedSub", {
            temp: data.created.temporary,
            perm: data.created.permanent,
          }),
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
      <header className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold">{t("admin.dashboard")}</h1>
          <p className="text-sm text-muted-foreground mt-1">{t("admin.dashboardSub")}</p>
        </div>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className="relative flex h-2 w-2">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-success opacity-60" />
            <span className="relative inline-flex h-2 w-2 rounded-full bg-success" />
          </span>
          {t("admin.liveRefresh")}
        </div>
      </header>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      <section className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="text-base sm:text-lg font-semibold">{t("admin.liveOverview")}</h2>
            <p className="text-xs text-muted-foreground">{t("admin.liveOverviewSub")}</p>
          </div>
          {data && (
            <Badge variant={data.live.db_ok ? "success" : "destructive"}>
              <Database className="h-3 w-3 mr-1" />
              {data.live.db_ok ? t("admin.dbHealthy") : t("admin.dbError")}
            </Badge>
          )}
        </div>
        <div className="grid grid-cols-2 xl:grid-cols-4 gap-3 sm:gap-4">
          {primaryKpis.map((k, index) => (
            <Card
              key={k.label}
              className={
                "h-full " +
                (index === 0
                  ? "border-primary/40 bg-gradient-to-br from-primary/10 via-background to-background shadow-sm"
                  : "")
              }
            >
              <CardContent className="p-4 sm:p-5">
                <div className="flex items-start justify-between gap-2">
                  <span className="text-sm font-medium text-muted-foreground">{k.label}</span>
                  <span className={`rounded-lg p-2 ${toneOf(index)}`}>
                    <k.icon className="h-4 w-4" />
                  </span>
                </div>
                <div className="mt-3 text-3xl sm:text-4xl font-bold tracking-tight tabular-nums">
                  {loading && !data ? "—" : k.value}
                </div>
                {/* Wraps rather than truncates: with the short-domain share added, the
                    line can be longer than a card at the four-column breakpoint. */}
                <p className="mt-1 text-xs leading-5 text-muted-foreground break-words">{k.sub}</p>
              </CardContent>
            </Card>
          ))}
        </div>
      </section>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6 items-start">
        <div className="xl:col-span-2 space-y-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h2 className="text-base sm:text-lg font-semibold">{t("admin.windowStatsTitle")}</h2>
              <p className="text-xs text-muted-foreground">{t("admin.windowStatsSub")}</p>
            </div>
            <div className="flex flex-wrap gap-1 rounded-md border p-1 w-fit">
              {WINDOWS.map((w) => (
                <button
                  key={w}
                  onClick={() => setSelected(w)}
                  // Which one is in use was said by its colour only.
                  aria-pressed={w === selected}
                  className={
                    "px-3 py-1 text-sm rounded transition-colors " +
                    (w === selected
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:bg-accent")
                  }
                >
                  {t(WINDOW_LABEL[w])}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {windowKpis.map((k) => (
              <div key={k.label} className="rounded-xl border bg-card p-3">
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <k.icon className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{k.label}</span>
                </div>
                <div className="mt-2 text-xl font-bold tabular-nums">
                  {loading && !data ? "—" : k.value}
                </div>
                <div className="text-[11px] text-muted-foreground truncate">{k.sub}</div>
              </div>
            ))}
          </div>
          {data?.from && (
            <p className="text-xs text-muted-foreground">
              {t("admin.windowRange", { from: data.from, to: data.to || "-" })}
            </p>
          )}

          <div className="space-y-6">
            <ActivityChartCard
              title={t("admin.chartReceivedTitle")}
              points={data?.series ?? []}
              bucketDays={data?.series_bucket_days ?? 1}
              from={data?.from ?? ""}
              to={data?.to ?? ""}
              barA={{ label: t("admin.trendReceived"), className: "bg-primary", value: (p) => p.emails_received }}
              barB={{ label: t("admin.tipPermanentLabel"), className: "bg-success/60", value: (p) => p.permanent_emails_received }}
              t={t}
            />
            <ActivityChartCard
              title={t("admin.chartCreatedTitle")}
              points={data?.series ?? []}
              bucketDays={data?.series_bucket_days ?? 1}
              from={data?.from ?? ""}
              to={data?.to ?? ""}
              barA={{ label: t("admin.legendTemp"), className: "bg-muted-foreground/50", value: (p) => p.addresses_created }}
              barB={{ label: t("admin.legendPermanentCreated"), className: "bg-success/60", value: (p) => p.permanent_created }}
              t={t}
            />
          </div>
        </div>

        <aside className="space-y-6">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base flex items-center justify-between gap-2">
                <span className="flex items-center gap-2">
                  <HardDrive className="h-4 w-4" />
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
                value={usage ? `${formatBytesZh(usage.server.memory.used_bytes)} / ${formatBytesZh(usage.server.memory.total_bytes)}` : "—"}
                detail={usage ? `${usage.server.memory.percent.toFixed(1)}%` : undefined}
                percent={usage?.server.memory.percent ?? 0}
              />
              <UsageBar
                label={t("admin.diskUsage")}
                value={usage ? `${formatBytesZh(usage.server.disk.used_bytes)} / ${formatBytesZh(usage.server.disk.total_bytes)}` : "—"}
                detail={usage ? `${usage.server.disk.percent.toFixed(1)}%` : undefined}
                percent={usage?.server.disk.percent ?? 0}
              />
              <div className="grid grid-cols-2 gap-3 pt-1">
                <div className="rounded-lg bg-muted/40 p-3">
                  <div className="text-[11px] uppercase tracking-wide text-muted-foreground">{t("admin.loadAverage")}</div>
                  <div className="mt-1 font-mono text-sm font-medium">
                    {usage ? `${usage.server.load1} / ${usage.server.load5} / ${usage.server.load15}` : "—"}
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    {usage ? `${usage.server.cpu_count} CPU` : "—"}
                  </div>
                </div>
                <div className="rounded-lg bg-muted/40 p-3">
                  <div className="text-[11px] uppercase tracking-wide text-muted-foreground">{t("admin.adaptivePolicy")}</div>
                  <div className="mt-1 text-xs font-medium leading-snug break-words">{adaptivePolicyLabel}</div>
                  <div className="text-[11px] text-muted-foreground">
                    {usage ? `${t("admin.adaptiveActive")}: ${usage.adaptive.active_requests}` : "—"}
                  </div>
                </div>
              </div>
              {usageError && (
                <p role="alert" className="text-xs text-destructive">
                  {usageError}
                </p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base flex items-center gap-2">
                <Activity className="h-4 w-4" />
                {t("admin.serviceStatus")}
              </CardTitle>
              <p className="text-xs text-muted-foreground">{t("admin.serviceStatusSub")}</p>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              <Row
                label={t("admin.apiProcess")}
                value={usage ? formatUptime(usage.service.api.uptime_seconds) : "—"}
                hint={usage?.service.api.cpu_percent != null
                  ? `CPU ${usage.service.api.cpu_percent.toFixed(1)}% · ${usage.service.api.rss_bytes != null ? formatBytesZh(usage.service.api.rss_bytes) : "—"}`
                  : undefined}
              />
              <Row
                label={t("admin.databaseConnections")}
                value={usage?.service.database.connections != null ? String(usage.service.database.connections) : "—"}
                hint={usage?.service.database.size_bytes != null ? formatBytesZh(usage.service.database.size_bytes) : undefined}
              />
              <Row
                label={t("admin.storageUsed")}
                // Both kinds of mail here; the caps are listed per module in "Current state".
                value={data ? formatBytesZh(storageBytes + moduleBytes) : "—"}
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

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        <Card className="xl:col-span-2">
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2">
              <Database className="h-4 w-4" />
              {t("admin.currentStateTitle")}
            </CardTitle>
          </CardHeader>
          <CardContent>
            {data && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2 text-sm">
                <Row
                  label={t("admin.activeAddresses")}
                  value={`${data.live.addresses_active} / ${data.live.addresses_total}`}
                  hint={t("admin.activeOfTotal")}
                />
                <Row
                  label={t("admin.permanentMailboxesLabel")}
                  value={String(data.live.addresses_permanent)}
                />
                <Row label={t("admin.totalEmails")} value={String(data.live.emails_stored)} />
                <Row label={t("admin.unreadLabel")} value={String(data.live.unread_emails)} />
                <Row
                  label={t("admin.emails24h")}
                  value={String(data.live.emails_24h)}
                  icon={<Clock className="h-3.5 w-3.5" />}
                />
                <Row
                  label={t("admin.storageLabel")}
                  value={formatBytesZh(storageBytes)}
                  hint={
                    data.live.max_storage_mb > 0
                      ? t("admin.storageCap", { n: data.live.max_storage_mb })
                      : t("admin.storageNoCap")
                  }
                />
                {share && (
                  <Row
                    label={t("admin.shortStorage")}
                    value={formatBytesZh(moduleBytes)}
                    hint={
                      share.max_storage_mb > 0
                        ? t("admin.storageCap", { n: share.max_storage_mb })
                        : t("admin.storageNoCap")
                    }
                  />
                )}
                <Row
                  label={t("admin.attachmentsTotal")}
                  value={`${data.live.attachments} · ${formatBytesZh(data.live.attachment_bytes)}`}
                />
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
              <CardTitle className="text-base flex items-center gap-2">
                <Globe className="h-4 w-4" />
                {t("admin.configuredDomains", { n: data?.live.domains.length ?? 0 })}
              </CardTitle>
              {data && (
                <Badge variant={data.live.db_ok ? "success" : "destructive"}>
                  <Database className="h-3 w-3 mr-1" />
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
                  <Badge
                    key={d}
                    variant={off ? "outline" : "secondary"}
                    className="font-mono"
                    title={off ? t("admin.domainDisabled") : t("admin.domainEnabled")}
                  >
                    {d}
                    {off && (
                      <span className="ml-1 opacity-70">·{t("admin.domainDisabled")}</span>
                    )}
                  </Badge>
                )
              })}
              {data && data.live.domains.length === 0 && (
                <span className="text-sm text-muted-foreground">{t("admin.noDomains")}</span>
              )}
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  )
}

type BarSpec = {
  label: string
  className: string
  value: (p: StatsSeriesPoint) => number
}

// 一张趋势图。收件与新建各一张：两者量级差得太多，共用比例尺时短的那根
// 几乎看不见。每张图有自己的比例尺、图例、峰值与悬停提示。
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
  t: (key: string, vars?: Record<string, string | number>) => string
}) {
  const chartRef = useRef<HTMLDivElement | null>(null)
  // The column pointed at: its number, and where it is (in px from the start
  // edge) - worked out when the pointer moves, not while drawing.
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

  // 高亮层与该列对齐：列宽 = (总宽 - 间距) / 列数
  // In a page that reads from the right the first column is at the right
  // edge: the distance was taken from the left one, and the figure shown was
  // that of the column at the other end.
  const columnAt = useCallback(
    (clientX: number) => {
      const el = chartRef.current
      if (!el || points.length === 0) return null
      const rect = el.getBoundingClientRect()
      const gap = 2
      const count = points.length
      const column = (rect.width - gap * (count - 1)) / count
      const rtl = getComputedStyle(el).direction === "rtl"
      const x = rtl ? rect.right - clientX : clientX - rect.left
      const index = Math.min(count - 1, Math.max(0, Math.floor(x / (column + gap))))
      return { index, start: index * (column + gap), width: column }
    },
    [points.length],
  )

  // The pointer (a finger too), and the arrow keys: the columns were reached
  // with a mouse only.
  const handleMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      setHover(columnAt(e.clientX))
    },
    [columnAt],
  )

  const handleKey = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      const count = points.length
      if (!count) return
      const el = chartRef.current
      if (!el) return
      const rtl = getComputedStyle(el).direction === "rtl"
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
      const gap = 2
      const column = (el.getBoundingClientRect().width - gap * (count - 1)) / count
      const index = Math.min(count - 1, Math.max(0, wanted))
      setHover({ index, start: index * (column + gap), width: column })
    },
    [points.length, hover],
  )

  const height = (v: number) => Math.round(((Number.isFinite(v) ? v : 0) / max) * 108)

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="text-base flex items-center gap-2">
            <Activity className="h-4 w-4" />
            {title}
          </CardTitle>
          <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
            <span className="flex items-center gap-1">
              <span className={"inline-block h-2.5 w-2.5 rounded-sm " + barA.className} />
              {barA.label}
            </span>
            <span className="flex items-center gap-1">
              <span className={"inline-block h-2.5 w-2.5 rounded-sm " + barB.className} />
              {barB.label}
            </span>
            {bucketDays > 1 && <span>{t("admin.trendBucket", { n: bucketDays })}</span>}
          </div>
        </div>
      </CardHeader>
      <CardContent>
        {points.length > 0 ? (
          <div
            /* 鼠标追踪：柱子可能只有几像素高、零值当天根本没有柱子，所以命中
               判定放在整块图表区域上，按 x 坐标换算到最近的一天。 */
            ref={chartRef}
            tabIndex={0}
            aria-label={title}
            className="relative rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onPointerMove={handleMove}
            onPointerDown={handleMove}
            onPointerLeave={() => setHover(null)}
            onKeyDown={handleKey}
          >
            {hover && points[hover.index] && (
              <div
                className="pointer-events-none absolute inset-y-0 rounded-sm bg-accent/60"
                // From the start edge, whichever end of the chart that is.
                style={{ insetInlineStart: `${hover.start}px`, width: `${hover.width}px` }}
              />
            )}
            <div className="relative flex items-end gap-[2px] h-32 overflow-hidden">
              {points.map((p) => (
                <div
                  key={p.day + (p.to ?? "")}
                  className="flex-1 min-w-[3px] flex items-end justify-center gap-[1px]"
                >
                  <div
                    className={"flex-1 rounded-sm " + barA.className}
                    style={{ height: `${height(barA.value(p))}px` }}
                  />
                  <div
                    className={"flex-1 rounded-sm " + barB.className}
                    style={{ height: `${height(barB.value(p))}px` }}
                  />
                </div>
              ))}
            </div>
            {hover && points[hover.index] && (
              <ChartTooltip
                point={points[hover.index]}
                align={hover.index < points.length / 2 ? "left" : "right"}
                t={t}
              />
            )}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground py-8 text-center">
            {t("admin.trendEmpty")}
          </p>
        )}
        {points.length > 0 && (
          <div className="flex flex-wrap justify-between gap-2 text-xs text-muted-foreground mt-2">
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
function ChartTooltip({
  point,
  align,
  t,
}: {
  point: StatsSeriesPoint
  align: "left" | "right"
  t: (key: string, vars?: Record<string, string | number>) => string
}) {
  const created = point.addresses_created + point.permanent_created
  const purged = point.addresses_deleted + point.emails_purged
  return (
    <div
      className={
        "pointer-events-none absolute top-0 z-10 min-w-[11rem] rounded-md border bg-popover px-3 py-2 text-xs shadow-md " +
        (align === "left" ? "left-0" : "right-0")
      }
    >
      <div className="font-medium mb-1">
        {point.to ? `${point.day} → ${point.to}` : point.day}
      </div>
      <div className="flex justify-between gap-4">
        <span className="text-muted-foreground">{t("admin.trendReceived")}</span>
        <span className="font-medium">{t("admin.tipReceived", { n: point.emails_received })}</span>
      </div>
      <div className="flex justify-between gap-4">
        <span className="text-muted-foreground">{t("admin.tipPermanentLabel")}</span>
        <span className="font-medium">
          {t("admin.tipPermanent", { n: point.permanent_emails_received })}
        </span>
      </div>
      <div className="flex justify-between gap-4">
        <span className="text-muted-foreground">{t("admin.trendCreated")}</span>
        <span className="font-medium">{t("admin.tipCreated", { n: created })}</span>
      </div>
      {purged > 0 && (
        <div className="flex justify-between gap-4">
          <span className="text-muted-foreground">{t("admin.tipPurgedLabel")}</span>
          <span className="font-medium">
            {t("admin.tipPurged", { a: point.addresses_deleted, e: point.emails_purged })}
          </span>
        </div>
      )}
    </div>
  )
}

function UsageBar({
  label,
  value,
  detail,
  percent,
}: {
  label: string
  value: string
  detail?: string
  percent: number
}) {
  const safe = Math.max(0, Math.min(100, Number.isFinite(percent) ? percent : 0))
  const tone = safe >= 90 ? "bg-destructive" : safe >= 75 ? "bg-warning" : "bg-primary"
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2 text-sm">
        <span className="text-muted-foreground">{label}</span>
        <span className="font-mono text-xs text-right">
          {value}
          {detail && <span className="ml-1 text-muted-foreground">({detail})</span>}
        </span>
      </div>
      <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
        <div className={`h-full rounded-full transition-all ${tone}`} style={{ width: `${safe}%` }} />
      </div>
    </div>
  )
}

function Row({
  label,
  value,
  hint,
  icon,
}: {
  label: string
  value: string
  hint?: string
  icon?: React.ReactNode
}) {
  return (
    <div className="flex items-center justify-between gap-3 border-b last:border-0 pb-1.5 last:pb-0">
      <span className="text-muted-foreground flex items-center gap-1.5">
        {icon}
        {label}
      </span>
      <span className="text-right">
        <span className="font-medium">{value}</span>
        {hint && <span className="text-xs text-muted-foreground ml-2">{hint}</span>}
      </span>
    </div>
  )
}
