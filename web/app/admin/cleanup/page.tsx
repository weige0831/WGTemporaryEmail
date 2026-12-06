"use client"

import { useEffect, useState } from "react"
import { Trash2, CircleCheck, Mail, FileText, HardDrive, Package, ScrollText, LoaderCircle } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Alert } from "@/components/ui/alert"
import { PageHeader } from "@/components/admin/page-header"
import { useConfirm } from "@/components/admin/confirm-provider"
import { toneOf } from "@/components/tones"
import { adminApi, ApiError, type AdminStats, formatDateTime } from "@/lib/admin-api"
import { useI18n } from "@/lib/i18n"
import { formatBytes } from "@/lib/utils"

export default function AdminCleanup() {
  const { t } = useI18n()
  const confirm = useConfirm()
  const [stats, setStats] = useState<AdminStats | null>(null)
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<{
    deleted: number
    emails: number
    retention: number
    before: number
    after: number
    at: string
  } | null>(null)
  const [error, setError] = useState("")

  const fetchStats = async () => {
    try {
      setStats(await adminApi.getStats())
    } catch (e) {
      if (e instanceof ApiError) setError(e.message)
    }
  }

  useEffect(() => {
    fetchStats()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const handleRun = async () => {
    const yes = await confirm({ title: t("admin.runNow"), description: t("admin.cleanupConfirm"), confirmLabel: t("admin.runNow") })
    if (!yes) return
    setRunning(true)
    setError("")
    setResult(null)
    try {
      const res = await adminApi.runCleanup()
      setResult({
        deleted: res.deleted_addresses,
        emails: res.deleted_emails,
        retention: res.retention_deleted_emails,
        before: res.storage_bytes_before,
        after: res.storage_bytes_after,
        // In the language of the panel, not wherever the browser was made.
        at: formatDateTime(new Date().toISOString()),
      })
      await fetchStats()
    } catch (e) {
      if (e instanceof ApiError) setError(e.message)
      else setError(t("admin.cleanupFailed"))
    } finally {
      setRunning(false)
    }
  }

  // 0 is a setting (no cap), not a number of megabytes: said so, in place
  // of "0 MB" and of "30" before the figures are in.
  const hours = stats?.cleanup_interval_hours
  const capOn = stats != null && stats.max_storage_mb > 0
  const hourText = hours == null ? "-" : String(hours)

  // 自动清理机制清单
  const autoItems = [
    {
      icon: Mail,
      tone: toneOf(2),
      text: stats == null || capOn ? t("admin.autoCleanupMail", { h: hourText, m: stats?.max_storage_mb ?? "-" }) : t("admin.autoCleanupMailOff", { h: hourText }),
    },
    { icon: ScrollText, tone: toneOf(8), text: t("admin.autoCleanupLogs") },
    {
      icon: FileText,
      tone: toneOf(6),
      // 0 is a setting, not a missing number: nothing is deleted by age.
      text: stats?.permanent_email_retention_days === 0 ? t("admin.autoCleanupRetentionOff") : t("admin.autoCleanupRetention", { d: stats?.permanent_email_retention_days ?? "-" }),
    },
    { icon: HardDrive, tone: toneOf(5), text: t("admin.autoCleanupBuild") },
    { icon: Package, tone: toneOf(4), text: t("admin.autoCleanupApt") },
    { icon: ScrollText, tone: "bg-secondary text-muted-foreground", text: t("admin.autoCleanupJournald") },
  ]

  return (
    <div className="max-w-3xl space-y-4">
      <PageHeader title={t("admin.cleanupTitle")} description={t("admin.cleanupSub")} />

      {/* 自动清理机制总览 */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">{t("admin.autoCleanupTitle")}</CardTitle>
        </CardHeader>
        <CardContent>
          <ul className="space-y-3">
            {autoItems.map((item, index) => {
              const Icon = item.icon
              return (
                <li key={index} className="flex items-start gap-3 text-sm">
                  <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg ${item.tone}`}>
                    <Icon className="h-4 w-4" aria-hidden />
                  </span>
                  <span className="pt-1.5 text-muted-foreground">{item.text}</span>
                </li>
              )
            })}
          </ul>
        </CardContent>
      </Card>

      {/* 手动清理 */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Trash2 className="h-4 w-4" aria-hidden />
            {t("admin.cleanupCardTitle")}
          </CardTitle>
          <CardDescription>
            {stats != null && !capOn ? t("admin.cleanupDescOff", { h: hourText }) : t("admin.cleanupDesc", { h: hourText, m: stats?.max_storage_mb ?? "-" })}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">
            {t("admin.currentAddresses", { total: stats?.total_addresses ?? "-", active: stats?.active_addresses ?? "-" })}
          </p>
          <Button onClick={handleRun} disabled={running} variant="destructive">
            {running ? <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden /> : <Trash2 className="me-2 h-4 w-4" aria-hidden />}
            {running ? t("admin.cleaning") : t("admin.runNow")}
          </Button>

          {error && (
            <Alert variant="destructive" role="alert">
              {error}
            </Alert>
          )}
          {result && (
            <Alert variant="success" role="status">
              <p className="flex items-center gap-2 font-medium">
                <CircleCheck className="h-4 w-4 shrink-0" aria-hidden />
                {t("admin.cleanupDone", { time: result.at })}
              </p>
              <ul className="mt-2 list-disc space-y-0.5 ps-5 text-xs text-muted-foreground">
                <li>{t("admin.deletedAddresses", { n: result.deleted })}</li>
                <li>{t("admin.deletedEmails", { n: result.emails })}</li>
                {result.retention > 0 && <li>{t("admin.retentionDeletedEmails", { n: result.retention })}</li>}
                <li>
                  {t("admin.storageChanged", { a: formatBytes(result.before), b: formatBytes(result.after) })}
                </li>
              </ul>
            </Alert>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
