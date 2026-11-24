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
import { useI18n } from "@/lib/i18n"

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

  const load = useCallback(
    async (w: StatsWindow) => {
      setLoading(true)
      setError("")
      try {
        setData(await adminApi.getStatsOverview(w))
      } catch (e) {
        if (e instanceof ApiError) setError(e.message)
        else setError(t("admin.loadFailed"))
      } finally {
        setLoading(false)
      }
    },
    [t],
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
          setUsageError(e instanceof ApiError ? e.message : t("admin.loadFailed"))
        }
      }
    }
    fetchUsage()
    const timer = setInterval(fetchUsage, 15000)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [t])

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

  const kpis = data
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
          label: t("admin.kpiPermanentMailboxes"),
          value: data.live.addresses_permanent,
          sub: t("admin.kpiPermanentMailboxesSub", { n: data.live.emails_stored_permanent }),
          icon: Users,
        },
        {
          label: t("admin.kpiPermanentReceived"),
          value: data.received.permanent,
          sub: t("admin.kpiInWindow"),
          icon: Mail,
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

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl sm:text-2xl font-bold">{t("admin.dashboard")}</h1>
        <div className="flex flex-wrap gap-1 rounded-md border p-1">
          {WINDOWS.map((w) => (
            <button
              key={w}
              onClick={() => setSelected(w)}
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

      {error && <p className="text-sm text-destructive">{error}</p>}

      <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3">
        {kpis.map((k) => (
          <Card key={k.label}>
            <CardContent className="p-3 sm:p-4">
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <k.icon className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{k.label}</span>
              </div>
              <div className="text-lg sm:text-2xl font-bold mt-1 truncate">
                {loading && !data ? "—" : k.value}
              </div>
              {k.sub && (
                <div className="text-xs text-muted-foreground mt-1 truncate">{k.sub}</div>
              )}
            </CardContent>
          </Card>
        ))}
      </div>

      {/* 服务器与各项服务占用 */}
      <div className="space-y-2">
        <div>
          <h2 className="text-base sm:text-lg font-semibold">{t("admin.systemSectionTitle")}</h2>
          <p className="text-xs text-muted-foreground">{t("admin.systemSectionSub")}</p>
        </div>
        {usageError && <p className="text-sm text-destructive">{usageError}</p>}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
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
            <CardContent className="space-y-3">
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
              <Row
                label={t("admin.loadAverage")}
                value={usage ? `${usage.server.load1} / ${usage.server.load5} / ${usage.server.load15}` : "—"}
                hint={usage ? `${usage.server.cpu_count} CPU` : undefined}
              />
              <Row
                label={t("admin.adaptivePolicy")}
                value={usage
                  ? usage.adaptive.browser_policy.rate_per_second > 0
                    ? `Web ${usage.adaptive.browser_policy.rate_per_second} / API ${usage.adaptive.policy.rate_per_second} req/s`
                    : t("admin.adaptiveNormal")
                  : "—"}
              />
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base flex items-center gap-2">
                <Activity className="h-4 w-4" />
                {t("admin.apiProcess")}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <UsageBar
                label={t("admin.processCpu")}
                value={usage?.service.api.cpu_percent != null ? `${usage.service.api.cpu_percent.toFixed(1)}%` : "—"}
                percent={usage?.service.api.cpu_percent ?? 0}
              />
              <Row
                label={t("admin.processMemory")}
                value={usage?.service.api.rss_bytes != null ? formatBytesZh(usage.service.api.rss_bytes) : "—"}
                hint={usage?.service.api.threads != null ? `${usage.service.api.threads} ${t("admin.threads")}` : undefined}
              />
              <Row
                label={t("admin.processUptime")}
                value={usage ? formatUptime(usage.service.api.uptime_seconds) : "—"}
              />
              <Row
                label={t("admin.adaptiveActive")}
                value={usage ? String(usage.adaptive.active_requests) : "—"}
                hint={usage ? `${t("admin.adaptiveLevel")}: ${levelLabel}` : undefined}
              />
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base flex items-center gap-2">
                <Database className="h-4 w-4" />
                {t("admin.databaseResources")}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <Row
                label={t("admin.databaseSize")}
                value={usage?.service.database.size_bytes != null ? formatBytesZh(usage.service.database.size_bytes) : "—"}
              />
              <Row
                label={t("admin.databaseConnections")}
                value={usage?.service.database.connections != null ? String(usage.service.database.connections) : "—"}
                hint={usage?.service.database.active_connections != null
                  ? `${usage.service.database.active_connections} ${t("admin.databaseActive")}`
                  : undefined}
              />
              <Row
                label={t("admin.storageUsed")}
                value={data ? formatBytesZh(data.live.storage_bytes + data.live.attachment_bytes) : "—"}
                hint={data ? `${t("admin.emailsStoredShort")}: ${data.live.emails_stored}` : undefined}
              />
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base flex items-center gap-2">
                <Inbox className="h-4 w-4" />
                {t("admin.serviceData")}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <Row
                label={t("admin.mailboxesActive")}
                value={data ? `${data.live.addresses_active} / ${data.live.addresses_total}` : "—"}
                hint={data ? `${t("admin.permanentMailboxesShort")}: ${data.live.addresses_permanent}` : undefined}
              />
              <Row
                label={t("admin.emailsStoredShort")}
                value={data ? String(data.live.emails_stored) : "—"}
              />
              <Row
                label={t("admin.attachmentsShort")}
                value={data ? String(data.live.attachments) : "—"}
              />
              <Row
                label={t("admin.storageUsed")}
                value={data ? formatBytesZh(data.live.storage_bytes + data.live.attachment_bytes) : "—"}
              />
            </CardContent>
          </Card>
        </div>
      </div>

      {/* 收件与新建分开两张图：量级差得太多，同一比例尺下短的那根看不清 */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <ActivityChartCard
          title={t("admin.chartReceivedTitle")}
          points={data?.series ?? []}
          bucketDays={data?.series_bucket_days ?? 1}
          from={data?.from ?? ""}
          to={data?.to ?? ""}
          peak={data?.peak_day ?? null}
          peakField="emails_received"
          barA={{ label: t("admin.trendReceived"), className: "bg-primary", value: (p) => p.emails_received }}
          barB={{ label: t("admin.tipPermanentLabel"), className: "bg-emerald-500/60", value: (p) => p.permanent_emails_received }}
          t={t}
        />
        <ActivityChartCard
          title={t("admin.chartCreatedTitle")}
          points={data?.series ?? []}
          bucketDays={data?.series_bucket_days ?? 1}
          from={data?.from ?? ""}
          to={data?.to ?? ""}
          peak={data?.peak_day ?? null}
          peakField="addresses_created"
          barA={{ label: t("admin.legendTemp"), className: "bg-muted-foreground/50", value: (p) => p.addresses_created }}
          barB={{ label: t("admin.legendPermanentCreated"), className: "bg-emerald-500/60", value: (p) => p.permanent_created }}
          t={t}
        />
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2">
              <HardDrive className="h-4 w-4" />
              {t("admin.currentStateTitle")}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            {data && (
              <>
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
                  value={formatBytesZh(data.live.storage_bytes + data.live.attachment_bytes)}
                  hint={
                    data.live.max_storage_mb > 0
                      ? t("admin.storageCap", { n: data.live.max_storage_mb })
                      : t("admin.storageNoCap")
                  }
                />
                <Row
                  label={t("admin.attachmentsTotal")}
                  value={`${data.live.attachments} · ${formatBytesZh(data.live.attachment_bytes)}`}
                />
                <Row
                  label={t("admin.uptimeLabel")}
                  value={formatUptime(data.live.uptime_seconds)}
                  hint={t("admin.lifetimeSub", { n: data.config.address_lifetime_hours })}
                />
              </>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between">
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
  peak,
  peakField,
  barA,
  barB,
  t,
}: {
  title: string
  points: StatsSeriesPoint[]
  bucketDays: number
  from: string
  to: string
  peak: { day: string; received: number } | null
  peakField: "emails_received" | "addresses_created"
  barA: BarSpec
  barB: BarSpec
  t: (key: string, vars?: Record<string, string | number>) => string
}) {
  const chartRef = useRef<HTMLDivElement | null>(null)
  const [hover, setHover] = useState<number | null>(null)

  const max = useMemo(
    () => Math.max(1, ...points.map((p) => Math.max(barA.value(p), barB.value(p)))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [points],
  )

  const handleMove = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const el = chartRef.current
      if (!el || points.length === 0) return
      const rect = el.getBoundingClientRect()
      const gap = 2
      const count = points.length
      const column = (rect.width - gap * (count - 1)) / count
      const index = Math.floor((e.clientX - rect.left) / (column + gap))
      setHover(Math.min(count - 1, Math.max(0, index)))
    },
    [points.length],
  )

  // 高亮层与该列对齐：列宽 = (总宽 - 间距) / 列数
  const hoverStyle = (count: number, index: number): React.CSSProperties => {
    const el = chartRef.current
    const width = el ? el.getBoundingClientRect().width : 0
    if (!width || count === 0) return { display: "none" }
    const gap = 2
    const column = (width - gap * (count - 1)) / count
    return { left: `${index * (column + gap)}px`, width: `${column}px` }
  }

  const height = (value: number) => Math.round((value / max) * 108)

  const peakValue =
    peak && points.length
      ? Math.max(...points.map((p) => (peakField === "emails_received" ? p.emails_received : p.addresses_created + p.permanent_created)))
      : 0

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
            className="relative"
            onMouseMove={handleMove}
            onMouseLeave={() => setHover(null)}
          >
            {hover !== null && points[hover] && (
              <div
                className="pointer-events-none absolute inset-y-0 rounded-sm bg-accent/60"
                style={hoverStyle(points.length, hover)}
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
            {hover !== null && points[hover] && (
              <ChartTooltip
                point={points[hover]}
                align={hover < points.length / 2 ? "left" : "right"}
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
            {peakValue > 0 && <span>{t("admin.peakDay", { day: peak?.day ?? "", n: peakValue })}</span>}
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
  const tone = safe >= 90 ? "bg-destructive" : safe >= 75 ? "bg-amber-500" : "bg-primary"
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
