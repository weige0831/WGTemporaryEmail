"use client"

import { useEffect, useRef, useState } from "react"
import Link from "next/link"
import { ArrowLeft, Gauge, RefreshCw, Save, LoaderCircle } from "lucide-react"
import { Button, buttonVariants } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Checkbox } from "@/components/ui/checkbox"
import { FormField } from "@/components/ui/field"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Alert } from "@/components/ui/alert"
import { PageHeader } from "@/components/admin/page-header"
import { useConfirm } from "@/components/admin/confirm-provider"
import { adminApi, ApiError } from "@/lib/admin-api"
import { useI18n } from "@/lib/i18n"
import { cn } from "@/lib/utils"

const FIELDS: { key: string; labelKey: string; defaultValue: number }[] = [
  { key: "address_create_per_minute", labelKey: "admin.rlAddressCreate", defaultValue: 50 },
  { key: "permanent_create_per_minute", labelKey: "admin.rlPermanentCreate", defaultValue: 20 },
  { key: "api_create_per_minute", labelKey: "admin.rlApiCreate", defaultValue: 0 },
  { key: "setup_per_minute", labelKey: "admin.rlSetup", defaultValue: 5 },
  { key: "admin_per_minute", labelKey: "admin.rlAdmin", defaultValue: 120 },
  { key: "email_read_per_minute", labelKey: "admin.rlEmailRead", defaultValue: 300 },
]

type Form = { limits: Record<string, string>; adaptiveEnabled: boolean; adaptiveStart: string }

export default function RateLimitsPage() {
  const { t } = useI18n()
  const confirm = useConfirm()
  const [form, setForm] = useState<Form>({ limits: {}, adaptiveEnabled: true, adaptiveStart: "80" })
  // What the server has, as it was last read: what differs from it is a
  // change that was not saved.
  const [saved, setSaved] = useState<Form | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  // The fields that were refused the last time: said at the field.
  const [invalid, setInvalid] = useState<ReadonlySet<string>>(() => new Set())
  // The same request running twice in the same instant is refused here.
  const working = useRef(false)

  const dirty = saved !== null && JSON.stringify(form) !== JSON.stringify(saved)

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
      const adaptive = (res.config.adaptive || {}) as { enabled?: boolean; start_cpu_percent?: number }
      const loaded: Form = {
        limits: next,
        adaptiveEnabled: adaptive.enabled !== false,
        adaptiveStart: String(typeof adaptive.start_cpu_percent === "number" ? adaptive.start_cpu_percent : 80),
      }
      setForm(loaded)
      setSaved(loaded)
      setInvalid(new Set())
    } catch (e) {
      if (e instanceof ApiError) setError(e.message)
      else setError(t("admin.rateLimitsLoadFailed"))
    }
  }

  useEffect(() => {
    fetchConfig()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Asking again for what the server has throws away what was changed here
  // and not saved: said before, when there is such a change.
  const refresh = async () => {
    if (dirty) {
      const yes = await confirm({ title: t("admin.discardChanges"), description: t("admin.discardChangesConfirm"), confirmLabel: t("admin.refresh") })
      if (!yes) return
    }
    await fetchConfig()
  }

  const handleSave = async () => {
    if (working.current) return
    working.current = true
    setError("")
    setNotice("")
    setLoading(true)
    try {
      const patch: Record<string, number> = {}
      const bad = new Set<string>()
      for (const field of FIELDS) {
        const raw = (form.limits[field.key] ?? "").trim()
        const value = Number(raw)
        if (raw === "" || !Number.isInteger(value) || value < 0) bad.add(field.key)
        else patch[field.key] = value
      }
      const start = Number(form.adaptiveStart)
      if (!Number.isInteger(start) || start < 50 || start > 90) bad.add("adaptiveStart")
      setInvalid(bad)
      if (bad.size > 0) {
        setError(bad.has("adaptiveStart") ? t("admin.dynamicInvalid") : t("admin.rateLimitsInvalid"))
        return
      }
      await adminApi.updateConfig({
        rate_limits: patch,
        adaptive: { enabled: form.adaptiveEnabled, start_cpu_percent: start },
      })
      setNotice(t("admin.rateLimitsSaved"))
      await fetchConfig()
    } catch (e) {
      if (e instanceof ApiError) setError(e.message)
      else setError(t("admin.saveFailed"))
    } finally {
      setLoading(false)
      working.current = false
    }
  }

  const startNum = Number(form.adaptiveStart) || 80
  const midNum = startNum + 5
  const criticalNum = startNum + 10

  return (
    <div className="max-w-3xl space-y-4">
      <PageHeader
        title={
          <span className="flex items-center gap-2">
            <Gauge className="h-5 w-5" aria-hidden />
            {t("admin.rateLimitsTitle")}
          </span>
        }
        description={t("admin.rateLimitDesc")}
        actions={
          <>
            {/* The link is the button: a button inside a link is neither (and
                was read as both). */}
            <Link href="/admin/config" className={buttonVariants({ variant: "ghost", size: "sm" })}>
              <ArrowLeft className="me-1 h-4 w-4 rtl:rotate-180" aria-hidden />
              {t("admin.config")}
            </Link>
            <Button variant="outline" size="sm" onClick={refresh} disabled={loading} aria-label={t("admin.refresh")}>
              <RefreshCw className={cn("h-4 w-4", loading && "animate-spin")} aria-hidden />
            </Button>
          </>
        }
      />

      {error && (
        <Alert variant="destructive" role="alert">
          {error}
        </Alert>
      )}
      {notice && (
        <Alert variant="success" role="status">
          {notice}
        </Alert>
      )}

      <Card className="border-primary/25">
        <CardHeader className="pb-3">
          <CardTitle className="text-base">{t("admin.dynamicLimitTitle")}</CardTitle>
          <CardDescription>{t("admin.dynamicLimitDesc")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <FormField
            label={t("admin.dynamicEnabled")}
            description={t("admin.dynamicEnabledHint")}
            htmlFor="adaptive-enabled"
            className="max-w-md"
          >
            <Checkbox id="adaptive-enabled" checked={form.adaptiveEnabled} onCheckedChange={(value) => setForm((prev) => ({ ...prev, adaptiveEnabled: value === true }))} />
          </FormField>
          <FormField
            label={t("admin.dynamicStartCpu")}
            htmlFor="adaptive-start"
            description={t("admin.dynamicStartHint")}
            error={invalid.has("adaptiveStart") ? t("admin.dynamicInvalid") : undefined}
            className="max-w-xs"
          >
            <Input
              type="number"
              min={50}
              max={90}
              disabled={!form.adaptiveEnabled}
              value={form.adaptiveStart}
              onChange={(e) => setForm((prev) => ({ ...prev, adaptiveStart: e.target.value }))}
            />
          </FormField>
          <dl className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
            {(
              [
                ["normal", t("admin.dynamicStageNormal", { start: startNum }), t("admin.dynamicStageNormalHint"), "bg-success/10"],
                ["elevated", t("admin.dynamicStageElevated", { start: startNum, b: midNum }), t("admin.dynamicStageElevatedHint"), "bg-info/10"],
                ["high", t("admin.dynamicStageHigh", { b: midNum, c: criticalNum }), t("admin.dynamicStageHighHint"), "bg-warning/10"],
                ["critical", t("admin.dynamicStageCritical", { c: criticalNum }), t("admin.dynamicStageCriticalHint"), "bg-destructive/10"],
              ] as const
            ).map(([stage, name, hint, tint]) => (
              <div key={stage} className={cn("rounded-lg border p-3", tint)}>
                <dt className="font-medium">{name}</dt>
                <dd className="mt-0.5 text-muted-foreground">{hint}</dd>
              </div>
            ))}
          </dl>
          {!form.adaptiveEnabled && <p className="text-xs text-warning">{t("admin.dynamicOffNote")}</p>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">{t("admin.rateLimitSection")}</CardTitle>
          <CardDescription>{t("admin.rateLimitsHint")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {FIELDS.map((field) => (
              <FormField
                key={field.key}
                label={t(field.labelKey)}
                htmlFor={`limit-${field.key}`}
                error={invalid.has(field.key) ? t("admin.rateLimitsInvalid") : undefined}
              >
                <Input
                  type="number"
                  min={0}
                  value={form.limits[field.key] ?? ""}
                  onChange={(e) => setForm((prev) => ({ ...prev, limits: { ...prev.limits, [field.key]: e.target.value } }))}
                />
              </FormField>
            ))}
          </div>
          <div className="flex gap-2">
            <Button onClick={handleSave} disabled={loading} className="flex-1">
              {loading ? <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden /> : <Save className="me-2 h-4 w-4" aria-hidden />}
              {loading ? t("admin.saving") : t("admin.saveReload")}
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
