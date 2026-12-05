"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { ArrowLeft, Gauge, RefreshCw, Save } from "lucide-react"
import { Button, buttonVariants } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { adminApi, ApiError } from "@/lib/admin-api"
import { useI18n } from "@/lib/i18n"

const FIELDS: { key: string; labelKey: string; defaultValue: number }[] = [
  { key: "address_create_per_minute", labelKey: "admin.rlAddressCreate", defaultValue: 50 },
  { key: "permanent_create_per_minute", labelKey: "admin.rlPermanentCreate", defaultValue: 20 },
  { key: "api_create_per_minute", labelKey: "admin.rlApiCreate", defaultValue: 0 },
  { key: "setup_per_minute", labelKey: "admin.rlSetup", defaultValue: 5 },
  { key: "admin_per_minute", labelKey: "admin.rlAdmin", defaultValue: 120 },
  { key: "email_read_per_minute", labelKey: "admin.rlEmailRead", defaultValue: 300 },
]

export default function RateLimitsPage() {
  const { t } = useI18n()
  const [form, setForm] = useState<Record<string, string>>({})
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [adaptiveEnabled, setAdaptiveEnabled] = useState(true)
  const [adaptiveStart, setAdaptiveStart] = useState("80")

  const fetchConfig = async () => {
    setError("")
    try {
      const res = await adminApi.getConfig()
      const limits = ((res.config.rate_limits || {}) as Record<string, number>)
      const next: Record<string, string> = {}
      for (const field of FIELDS) {
        const value = limits[field.key]
        next[field.key] = String(typeof value === "number" ? value : field.defaultValue)
      }
      setForm(next)
      const adaptive = (res.config.adaptive || {}) as {
        enabled?: boolean
        start_cpu_percent?: number
      }
      setAdaptiveEnabled(adaptive.enabled !== false)
      setAdaptiveStart(String(typeof adaptive.start_cpu_percent === "number" ? adaptive.start_cpu_percent : 80))
    } catch (e) {
      if (e instanceof ApiError) setError(e.message)
      else setError(t("admin.rateLimitsLoadFailed"))
    }
  }

  useEffect(() => {
    fetchConfig()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const handleSave = async () => {
    setError("")
    setNotice("")
    setLoading(true)
    try {
      const patch: Record<string, number> = {}
      for (const field of FIELDS) {
        const raw = (form[field.key] ?? "").trim()
        const value = Number(raw)
        if (raw === "" || !Number.isInteger(value) || value < 0) {
          setError(t("admin.rateLimitsInvalid"))
          return
        }
        patch[field.key] = value
      }
      const start = Number(adaptiveStart)
      if (!Number.isInteger(start) || start < 50 || start > 90) {
        setError(t("admin.dynamicInvalid"))
        return
      }
      await adminApi.updateConfig({
        rate_limits: patch,
        adaptive: { enabled: adaptiveEnabled, start_cpu_percent: start },
      })
      setNotice(t("admin.rateLimitsSaved"))
      await fetchConfig()
    } catch (e) {
      if (e instanceof ApiError) setError(e.message)
      else setError(t("admin.saveFailed"))
    } finally {
      setLoading(false)
    }
  }

  const startNum = Number(adaptiveStart) || 80
  const midNum = startNum + 5
  const criticalNum = startNum + 10

  return (
    <div className="space-y-4 max-w-3xl">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold flex items-center gap-2">
            <Gauge className="h-5 w-5" />
            {t("admin.rateLimitsTitle")}
          </h1>
          <p className="text-sm text-muted-foreground mt-1">{t("admin.rateLimitDesc")}</p>
        </div>
        {/* The link is the button: a button inside a link is neither (and
            was read as both). */}
        <Link href="/admin/config" className={buttonVariants({ variant: "ghost", size: "sm" })}>
          <ArrowLeft className="h-4 w-4 mr-1" />
          {t("admin.config")}
        </Link>
      </div>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="text-sm text-primary">
          {notice}
        </p>
      )}

      <Card className="border-primary/25">
        <CardHeader className="pb-3">
          <CardTitle className="text-base">{t("admin.dynamicLimitTitle")}</CardTitle>
          <CardDescription>{t("admin.dynamicLimitDesc")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-1">
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <input
                type="checkbox"
                checked={adaptiveEnabled}
                onChange={(e) => setAdaptiveEnabled(e.target.checked)}
                className="h-4 w-4"
              />
              {t("admin.dynamicEnabled")}
            </label>
            <p className="text-xs text-muted-foreground pl-6">{t("admin.dynamicEnabledHint")}</p>
          </div>
          <div className="space-y-1 max-w-xs">
            <label htmlFor="rate-limits-field-1" className="text-sm font-medium">{t("admin.dynamicStartCpu")}</label>
            <Input
              id="rate-limits-field-1"
              type="number"
              min={50}
              max={90}
              disabled={!adaptiveEnabled}
              value={adaptiveStart}
              onChange={(e) => setAdaptiveStart(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">{t("admin.dynamicStartHint")}</p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
            <div className="rounded-md border bg-muted/30 p-2.5">
              <div className="font-medium">{t("admin.dynamicStageNormal", { start: startNum })}</div>
              <div className="text-muted-foreground">{t("admin.dynamicStageNormalHint")}</div>
            </div>
            <div className="rounded-md border bg-muted/30 p-2.5">
              <div className="font-medium">{t("admin.dynamicStageElevated", { start: startNum, b: midNum })}</div>
              <div className="text-muted-foreground">{t("admin.dynamicStageElevatedHint")}</div>
            </div>
            <div className="rounded-md border bg-muted/30 p-2.5">
              <div className="font-medium">{t("admin.dynamicStageHigh", { b: midNum, c: criticalNum })}</div>
              <div className="text-muted-foreground">{t("admin.dynamicStageHighHint")}</div>
            </div>
            <div className="rounded-md border bg-muted/30 p-2.5">
              <div className="font-medium">{t("admin.dynamicStageCritical", { c: criticalNum })}</div>
              <div className="text-muted-foreground">{t("admin.dynamicStageCriticalHint")}</div>
            </div>
          </div>
          {!adaptiveEnabled && (
            <p className="text-xs text-warning">{t("admin.dynamicOffNote")}</p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">{t("admin.rateLimitSection")}</CardTitle>
          <CardDescription>{t("admin.rateLimitsHint")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {FIELDS.map((field) => (
              <div key={field.key} className="space-y-1">
                <label htmlFor={`limit-${field.key.replace(/[^a-zA-Z0-9]/g, "-")}`} className="text-sm font-medium">{t(field.labelKey)}</label>
                <Input
                  id={`limit-${field.key.replace(/[^a-zA-Z0-9]/g, "-")}`}
                  type="number"
                  min={0}
                  value={form[field.key] ?? ""}
                  onChange={(e) => setForm((prev) => ({ ...prev, [field.key]: e.target.value }))}
                />
              </div>
            ))}
          </div>
          <div className="flex gap-2">
            <Button onClick={handleSave} disabled={loading} className="flex-1">
              <Save className="h-4 w-4 mr-2" />
              {loading ? t("admin.saving") : t("admin.saveReload")}
            </Button>
            <Button
              variant="outline"
              onClick={fetchConfig}
              disabled={loading}
              aria-label={t("admin.refresh")}
              title={t("admin.refresh")}
            >
              <RefreshCw className="h-4 w-4" />
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">{t("admin.rateLimitsEdgeTitle")}</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">{t("admin.rateLimitsEdgeDesc")}</p>
        </CardContent>
      </Card>
    </div>
  )
}
