"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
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

  // 图表高度归一化：收件与新建共用同一比例尺，柱高最多 60px
  const peakMax = useMemo(
    () =>
      Math.max(
        1,
        ...(data?.series ?? []).map((p) =>
          Math.max(p.emails_received, p.addresses_created + p.permanent_created),
        ),
      ),
    [data],
  )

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

      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-base flex items-center gap-2">
              <Activity className="h-4 w-4" />
              {t("admin.trendTitle")}
            </CardTitle>
            <div className="flex items-center gap-3 text-xs text-muted-foreground">
              <span className="flex items-center gap-1">
                <span className="inline-block h-2.5 w-2.5 rounded-sm bg-primary" />
                {t("admin.trendReceived")}
              </span>
              <span className="flex items-center gap-1">
                <span className="inline-block h-2.5 w-2.5 rounded-sm bg-muted-foreground/50" />
                {t("admin.trendCreated")}
              </span>
              {data && data.series_bucket_days > 1 && (
                <span>{t("admin.trendBucket", { n: data.series_bucket_days })}</span>
              )}
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {data && data.series.length > 0 ? (
            <div className="flex items-end gap-[2px] h-32 overflow-hidden">
              {data.series.map((p: StatsSeriesPoint) => (
                <div
                  key={p.day + (p.to ?? "")}
                  className="flex-1 min-w-[2px] flex flex-col justify-end gap-[1px]"
                  title={`${p.day}${p.to ? " → " + p.to : ""} · ${t("admin.trendReceived")} ${p.emails_received} · ${t("admin.trendCreated")} ${p.addresses_created + p.permanent_created}`}
                >
                  <div
                    className="bg-muted-foreground/50 rounded-sm"
                    style={{
                      height: `${Math.round(
                        ((p.addresses_created + p.permanent_created) / peakMax) * 60,
                      )}px`,
                    }}
                  />
                  <div
                    className="bg-primary rounded-sm"
                    style={{
                      height: `${Math.round((p.emails_received / peakMax) * 60)}px`,
                    }}
                  />
                </div>
              ))}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground py-8 text-center">
              {t("admin.trendEmpty")}
            </p>
          )}
          {data && data.series.length > 0 && (
            <div className="flex flex-wrap justify-between gap-2 text-xs text-muted-foreground mt-2">
              <span>{data.from}</span>
              {data.peak_day && (
                <span>{t("admin.peakDay", { day: data.peak_day.day, n: data.peak_day.received })}</span>
              )}
              <span>{data.to}</span>
            </div>
          )}
        </CardContent>
      </Card>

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
