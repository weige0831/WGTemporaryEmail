"use client"

import { useEffect, useId, useRef, useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { Save, RefreshCw, KeyRound, ShieldCheck, Copy, Gauge, LoaderCircle } from "lucide-react"
import { Button, buttonVariants } from "@/components/ui/button"
import { CopyButton } from "@/components/ui/copy-button"
import { Input } from "@/components/ui/input"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Alert } from "@/components/ui/alert"
import { PageHeader } from "@/components/admin/page-header"
import { useConfirm } from "@/components/admin/confirm-provider"
import { Checkbox } from "@/components/ui/checkbox"
import { adminApi, ApiError, clearAdminToken, type TlsStatus } from "@/lib/admin-api"
import { copyToClipboard, cn } from "@/lib/utils"
import { useI18n } from "@/lib/i18n"
import { toast } from "@/lib/notify"

interface ConfigData {
  server?: {
    max_message_size_mb?: number
    max_connections?: number
    max_messages_per_hour_per_ip?: number
    max_mime_parts?: number
    docs_enabled?: boolean
    hostname?: string
  }
  tempmail?: {
    address_lifetime_hours?: number
    max_emails_per_address?: number
    max_storage_mb?: number
    cleanup_interval_hours?: number
    permanent_email_retention_days?: number
    max_permanent_addresses?: number
    address_format?: string
    allow_custom_usernames?: boolean
    min_username_length?: number
    max_username_length?: number
    reserved_usernames?: string[]
  }
  validation?: {
    check_dkim?: boolean
    check_spf?: boolean
    check_dmarc?: boolean
    store_results?: boolean
  }
  cors?: {
    allow_origins?: string[]
    allow_credentials?: boolean
    allow_methods?: string[]
    allow_headers?: string[]
  }
  integration?: { allow_creation?: boolean }
  maintenance?: { enabled?: boolean }
  database?: { pool_size?: number; max_overflow?: number }
  tls?: { enabled?: boolean }
  web?: { hostname?: string; allow_ip_access?: boolean }
  [key: string]: unknown
}

const INT_FIELDS: { section: keyof ConfigData; key: string; labelKey: string; hintKey?: string; min?: number; allowZero?: boolean }[] = [
  { section: "server", key: "max_message_size_mb", labelKey: "admin.maxMsgSizeMb", min: 1 },
  { section: "server", key: "max_connections", labelKey: "admin.maxConnections", hintKey: "admin.maxConnectionsHint", min: 1 },
  { section: "server", key: "max_messages_per_hour_per_ip", labelKey: "admin.maxMessagesPerHourIp", hintKey: "admin.maxMessagesPerHourIpHint", allowZero: true },
  { section: "server", key: "max_mime_parts", labelKey: "admin.maxMimeParts", hintKey: "admin.maxMimePartsHint", allowZero: true },
  { section: "tempmail", key: "address_lifetime_hours", labelKey: "admin.addressLifetime", min: 1 },
  { section: "tempmail", key: "max_emails_per_address", labelKey: "admin.maxEmailsPerAddress", min: 1 },
  { section: "tempmail", key: "permanent_email_retention_days", labelKey: "admin.permanentRetentionDays", hintKey: "admin.permanentRetentionHint", allowZero: true },
  { section: "tempmail", key: "max_permanent_addresses", labelKey: "admin.maxPermanentAddresses", hintKey: "admin.maxPermanentAddressesHint", allowZero: true },
  { section: "tempmail", key: "max_storage_mb", labelKey: "admin.maxStorageMb", hintKey: "admin.storageCapHint", allowZero: true },
  { section: "tempmail", key: "cleanup_interval_hours", labelKey: "admin.cleanupInterval", min: 1 },
  { section: "tempmail", key: "min_username_length", labelKey: "admin.minUsernameLength", min: 1 },
  { section: "tempmail", key: "max_username_length", labelKey: "admin.maxUsernameLength", min: 1 },
  { section: "database", key: "pool_size", labelKey: "admin.poolSize", min: 1 },
  { section: "database", key: "max_overflow", labelKey: "admin.maxOverflow", min: 1 },
]

const BOOL_FIELDS: { section: keyof ConfigData; key: string; labelKey: string; hintKey?: string }[] = [
  { section: "server", key: "docs_enabled", labelKey: "admin.docsEnabled" },
  { section: "tempmail", key: "allow_custom_usernames", labelKey: "admin.allowCustomUsernames" },
  { section: "validation", key: "check_dkim", labelKey: "admin.checkDkim" },
  { section: "validation", key: "check_spf", labelKey: "admin.checkSpf" },
  { section: "validation", key: "check_dmarc", labelKey: "admin.checkDmarc" },
  { section: "validation", key: "store_results", labelKey: "admin.storeResults" },
  { section: "tls", key: "enabled", labelKey: "admin.tlsEnabledLabel" },
  { section: "web", key: "allow_ip_access", labelKey: "admin.allowIpAccessLabel", hintKey: "admin.allowIpAccessHint" },
  { section: "cors", key: "allow_credentials", labelKey: "admin.corsAllowCredentials", hintKey: "admin.corsAllowCredentialsHint" },
  { section: "integration", key: "allow_creation", labelKey: "admin.allowApiCreation", hintKey: "admin.allowApiCreationHint" },
  { section: "maintenance", key: "enabled", labelKey: "admin.maintenanceMode", hintKey: "admin.maintenanceModeHint" },
]

function getValue(config: ConfigData, section: keyof ConfigData, key: string): string | boolean {
  const sec = config[section]
  if (typeof sec === "object" && sec !== null && key in sec) {
    return (sec as Record<string, unknown>)[key] as string | boolean
  }
  return ""
}

export default function AdminConfig() {
  const router = useRouter()
  const { t } = useI18n()
  const confirm = useConfirm()
  const [config, setConfig] = useState<ConfigData | null>(null)
  const [form, setForm] = useState<Record<string, string | boolean>>({})
  // What the form showed when it was filled: a boolean is written only where
  // the visitor turned it since.
  const loaded = useRef<Record<string, string | boolean>>({})
  // The lists in their boxes as they were filled too: what differs
  // from all of that is a change that was not saved.
  const loadedLists = useRef({ corsOrigins: "", corsMethods: "", corsHeaders: "", reservedUsernames: "" })
  const [corsOrigins, setCorsOrigins] = useState("")
  const [corsMethods, setCorsMethods] = useState("")
  const [corsHeaders, setCorsHeaders] = useState("")
  const [reservedUsernames, setReservedUsernames] = useState("")
  const [adminTokenInput, setAdminTokenInput] = useState("")
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  // TLS 证书状态
  const [tlsStatus, setTlsStatus] = useState<TlsStatus | null>(null)
  const [tlsEmail, setTlsEmail] = useState("")
  const [tlsBusy, setTlsBusy] = useState(false)
  const [tlsNotice, setTlsNotice] = useState("")
  const [tlsError, setTlsError] = useState("")
  // 集成 API 密钥。 null while on its way, "unavailable" when it could not
  // be had (the error says so): both were shown as "not configured yet".
  const [apiKeyStatus, setApiKeyStatus] = useState<{ configured: boolean; masked: string } | null | "unavailable">(null)
  const apiKey = typeof apiKeyStatus === "object" ? apiKeyStatus : null
  const [apiKeyNew, setApiKeyNew] = useState("")
  const [apiKeyBusy, setApiKeyBusy] = useState(false)
  const dirty =
    adminTokenInput.trim().length > 0 ||
    Object.keys(loaded.current).some((name) => form[name] !== loaded.current[name]) ||
    corsOrigins !== loadedLists.current.corsOrigins ||
    corsMethods !== loadedLists.current.corsMethods ||
    corsHeaders !== loadedLists.current.corsHeaders ||
    reservedUsernames !== loadedLists.current.reservedUsernames

  const fetchConfig = async () => {
    setError("")
    try {
      const res = await adminApi.getConfig()
      const cfg = res.config as ConfigData
      setConfig(cfg)
      const f: Record<string, string | boolean> = {}
      for (const field of INT_FIELDS) {
        const v = getValue(cfg, field.section, field.key)
        f[`${field.section}.${field.key}`] = v === "" ? "" : String(v)
      }
      for (const field of BOOL_FIELDS) {
        const raw = getValue(cfg, field.section, field.key)
        // What the file says; what is in force where the file says nothing
        // (the API reports it). Shown as off instead, whatever the default
        // was, and written as false on the next save of anything else:
        // API creation, IP access to the panel and the mail checks were
        // switched off by saving the lifetime of a mailbox.
        f[`${field.section}.${field.key}`] =
          typeof raw === "boolean" ? raw : res.defaults?.[field.section]?.[field.key] === true
      }
      f["server.hostname"] = typeof getValue(cfg, "server", "hostname") === "string" ? String(getValue(cfg, "server", "hostname")) : ""
      f["web.hostname"] = typeof getValue(cfg, "web", "hostname") === "string" ? String(getValue(cfg, "web", "hostname")) : ""
      setForm(f)
      loaded.current = f
      setCorsOrigins((cfg.cors?.allow_origins || []).join("\n"))
      setCorsMethods((cfg.cors?.allow_methods || []).join("\n"))
      setCorsHeaders((cfg.cors?.allow_headers || []).join("\n"))
      setReservedUsernames((cfg.tempmail?.reserved_usernames || []).join("\n"))
      loadedLists.current = {
        corsOrigins: (cfg.cors?.allow_origins || []).join("\n"),
        corsMethods: (cfg.cors?.allow_methods || []).join("\n"),
        corsHeaders: (cfg.cors?.allow_headers || []).join("\n"),
        reservedUsernames: (cfg.tempmail?.reserved_usernames || []).join("\n"),
      }
    } catch (e) {
      if (e instanceof ApiError) setError(e.message)
      else setError(t("admin.loadFailed"))
    }
  }

  useEffect(() => {
    fetchConfig()
    fetchTlsStatus()
    fetchApiKeyStatus()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const fetchApiKeyStatus = async () => {
    try {
      setApiKeyStatus(await adminApi.getApiKeyStatus())
    } catch (e) {
      setApiKeyStatus("unavailable")
      if (e instanceof ApiError) setError(e.message)
    }
  }

  // Asking again for what the server has puts back what it has: said
  // before, when something was changed on the page and not saved.
  const refresh = async () => {
    if (dirty) {
      const goOn = await confirm({ title: t("admin.discardChanges"), description: t("admin.discardChangesConfirm"), confirmLabel: t("admin.refresh") })
      if (!goOn) return
    }
    await fetchConfig()
  }

  const handleRegenerateApiKey = async () => {
    const yes = await confirm({ title: t("admin.apiKeyRegenerate"), description: t("admin.apiKeyConfirm"), confirmLabel: t("admin.apiKeyRegenerate") })
    if (!yes) return
    setApiKeyBusy(true)
    setError("")
    setApiKeyNew("")
    try {
      const res = await adminApi.regenerateApiKey()
      setApiKeyNew(res.api_key)
      await fetchApiKeyStatus()
    } catch (e) {
      if (e instanceof ApiError) setError(e.message)
    } finally {
      setApiKeyBusy(false)
    }
  }

  const fetchTlsStatus = async () => {
    try {
      setTlsStatus(await adminApi.getTlsStatus())
    } catch (e) {
      if (e instanceof ApiError) setTlsError(e.message)
    }
  }

  // The polling of an issued certificate stops when the operator leaves the
  // page: it would go on asking for minutes, for a page that is gone.
  const onPage = useRef(true)
  useEffect(() => {
    onPage.current = true
    return () => {
      onPage.current = false
    }
  }, [])

  const handleIssueCert = async () => {
    const email = tlsEmail.trim()
    // Said as what is missing. The label of the field was shown as the error.
    if (!email) {
      setTlsError(t("admin.tlsEmailRequired"))
      return
    }
    setTlsBusy(true)
    setTlsError("")
    setTlsNotice("")
    try {
      await adminApi.issueCertificate(email)
      setTlsNotice(t("admin.tlsIssueSubmitted"))
      // 轮询签发状态（最多 3 分钟）
      for (let i = 0; i < 36; i++) {
        await new Promise((r) => setTimeout(r, 5000))
        if (!onPage.current) break
        const st = await adminApi.getTlsStatus()
        setTlsStatus(st)
        if (!st.job_pending) {
          if (st.job_result?.ok) {
            setTlsNotice(t("admin.tlsIssueSuccess"))
          } else {
            setTlsError(t("admin.tlsIssueFailed", { msg: st.job_result?.message || "" }))
          }
          break
        }
      }
    } catch (e) {
      if (e instanceof ApiError) setTlsError(e.message)
      else setTlsError(t("admin.loadFailed"))
    } finally {
      setTlsBusy(false)
    }
  }

  const handleSave = async () => {
    setError("")
    setNotice("")
    setLoading(true)
    try {
      const patch: Record<string, Record<string, unknown>> = {}

      for (const field of INT_FIELDS) {
        const raw = form[`${field.section}.${field.key}`]
        if (raw === "" || raw === undefined) continue
        const num = Number(raw)
        const minAllowed = field.allowZero ? 0 : (field.min ?? 1)
        if (isNaN(num) || !Number.isInteger(num) || num < minAllowed) {
          setError(t("admin.intMinError", { n: minAllowed }))
          setLoading(false)
          return
        }
        ;(patch[field.section as string] ||= {})[field.key] = num
      }

      for (const field of BOOL_FIELDS) {
        const name = `${field.section}.${field.key}`
        // Only what the visitor turned. It was compared with the value in the
        // file, and a key the file does not have (shown as off) came out as
        // a change every time.
        if (form[name] !== loaded.current[name]) {
          ;(patch[field.section as string] ||= {})[field.key] = form[name] === true
        }
      }

      const hostname = (form["server.hostname"] ?? "").toString().trim()
      const currentHostname = getValue(config as ConfigData, "server", "hostname")
      if (hostname && hostname !== currentHostname) {
        ;(patch.server ||= {}).hostname = hostname
      }

      const webHostname = (form["web.hostname"] ?? "").toString().trim()
      const currentWebHostname = getValue(config as ConfigData, "web", "hostname")
      if (webHostname !== (typeof currentWebHostname === "string" ? currentWebHostname : "")) {
        ;(patch.web ||= {}).hostname = webHostname
      }

      const tokenChanged = adminTokenInput.trim().length > 0
      if (tokenChanged) {
        ;(patch.admin ||= {}).token = adminTokenInput.trim()
      }

      const origins = corsOrigins
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean)
      const currentOrigins = (config?.cors?.allow_origins || []).join("\n")
      if (origins.join("\n") !== currentOrigins) {
        ;(patch.cors ||= {}).allow_origins = origins
      }

      const methods = corsMethods
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean)
      if (methods.join("\n") !== (config?.cors?.allow_methods || []).join("\n")) {
        ;(patch.cors ||= {}).allow_methods = methods
      }

      const headers = corsHeaders
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean)
      if (headers.join("\n") !== (config?.cors?.allow_headers || []).join("\n")) {
        ;(patch.cors ||= {}).allow_headers = headers
      }

      const reserved = reservedUsernames
        .split("\n")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
      const currentReserved = (config?.tempmail?.reserved_usernames || []).map((s) => s.toLowerCase())
      if (JSON.stringify(reserved) !== JSON.stringify(currentReserved)) {
        ;(patch.tempmail ||= {}).reserved_usernames = reserved
      }

      if (Object.keys(patch).length === 0) {
        setNotice(t("admin.nothingToSave"))
        setLoading(false)
        return
      }

      const saved = await adminApi.updateConfig(patch)

      if (tokenChanged) {
        clearAdminToken()
        toast.success(t("admin.tokenUpdated"))
        router.replace("/admin")
        return
      }

      if (saved.restart_required) {
        // CORS / DB pool size / max message size are read once at startup.
        setNotice(t("admin.restartRequired"))
      } else if (patch.web?.hostname !== undefined) {
        setNotice(t("admin.webHostnameUpdated"))
      } else {
        setNotice(t("admin.savedReloaded"))
      }
      await fetchConfig()
    } catch (e) {
      if (e instanceof ApiError) setError(e.message)
      else setError(t("admin.saveFailed"))
    } finally {
      setLoading(false)
    }
  }

  const setField = (name: string, value: string | boolean) => {
    setForm((prev) => ({ ...prev, [name]: value }))
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title={t("admin.configTitle")}
        description={t("admin.configHotReloadNote")}
        actions={
          <>
            <Button variant="outline" size="icon" aria-label={t("admin.refresh")} onClick={refresh} disabled={loading}>
              <RefreshCw className={cn("h-4 w-4", loading && "animate-spin")} aria-hidden />
            </Button>
            <Button onClick={handleSave} disabled={loading || !config}>
              {loading ? <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden /> : <Save className="me-2 h-4 w-4" aria-hidden />}
              {loading ? t("admin.saving") : t("admin.saveReload")}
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

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
        <Card className="lg:col-span-2 border-warning/50">
          <CardHeader className="pb-3">
            <CardTitle className="text-base">{t("admin.maintenanceSection")}</CardTitle>
            <CardDescription>{t("admin.maintenanceSectionDesc")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <ToggleSetting
              label={t("admin.maintenanceMode")}
              hint={t("admin.maintenanceModeHint")}
              checked={form["maintenance.enabled"] === true}
              onChange={(v) => setField("maintenance.enabled", v)}
            />
            {config?.maintenance?.enabled === true && (
              <p role="status" className="rounded-md border border-warning/40 bg-warning/10 p-3 text-sm leading-6 text-warning">
                {t("admin.maintenanceOn")}
              </p>
            )}
          </CardContent>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader className="pb-3">
            <CardTitle className="text-base">{t("admin.mailSection")}</CardTitle>
            <CardDescription>{t("admin.mailSectionDesc")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-1">
              <label htmlFor="config-field-1" className="text-sm text-muted-foreground">{t("admin.mailHostname")}</label>
              <Input
                id="config-field-1"
                value={String(form["server.hostname"] ?? "")}
                onChange={(e) => setField("server.hostname", e.target.value)}
                className="font-mono"
              />
              <p className="text-xs text-muted-foreground">{t("admin.hostnameHint")}</p>
              <p className="text-xs text-warning">{t("admin.mxHostnameNote")}</p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 border-t pt-4">
              {INT_FIELDS.filter((f) => f.section === "server").map((f) => (
                <NumberSetting
                  key={`${f.section}.${f.key}`}
                  label={t(f.labelKey)}
                  hint={f.hintKey ? t(f.hintKey) : undefined}
                  value={String(form[`${f.section}.${f.key}`] ?? "")}
                  min={f.allowZero ? 0 : (f.min ?? 1)}
                  onChange={(v) => setField(`${f.section}.${f.key}`, v)}
                />
              ))}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4 border-t pt-4">
              {INT_FIELDS.filter((f) => f.section === "tempmail" && f.key !== "min_username_length" && f.key !== "max_username_length").map((f) => (
                <NumberSetting
                  key={`${f.section}.${f.key}`}
                  label={t(f.labelKey)}
                  hint={f.hintKey ? t(f.hintKey) : undefined}
                  value={String(form[`${f.section}.${f.key}`] ?? "")}
                  min={f.allowZero ? 0 : (f.min ?? 1)}
                  onChange={(v) => setField(`${f.section}.${f.key}`, v)}
                />
              ))}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">{t("admin.usernameRulesSection")}</CardTitle>
            <CardDescription>{t("admin.usernameRulesDesc")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <ToggleSetting
              label={t("admin.allowCustomUsernames")}
              checked={form["tempmail.allow_custom_usernames"] === true}
              onChange={(v) => setField("tempmail.allow_custom_usernames", v)}
            />
            <div className="grid grid-cols-2 gap-4">
              {INT_FIELDS.filter((f) => f.key === "min_username_length" || f.key === "max_username_length").map((f) => (
                <NumberSetting
                  key={`${f.section}.${f.key}`}
                  label={t(f.labelKey)}
                  value={String(form[`${f.section}.${f.key}`] ?? "")}
                  min={f.min ?? 1}
                  onChange={(v) => setField(`${f.section}.${f.key}`, v)}
                />
              ))}
            </div>
            <div className="space-y-1">
              <label htmlFor="config-field-2" className="text-sm text-muted-foreground">{t("admin.reservedUsernames")}</label>
              <textarea
                id="config-field-2"
                value={reservedUsernames}
                onChange={(e) => setReservedUsernames(e.target.value)}
                rows={5}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm font-mono focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
              <p className="text-xs text-muted-foreground">{t("admin.reservedUsernamesHint")}</p>
            </div>
            <div className="space-y-1">
              <label htmlFor="config-field-3" className="text-sm text-muted-foreground">{t("admin.addressFormat")}</label>
              <Input id="config-field-3" value={String(config?.tempmail?.address_format || "random")} readOnly disabled />
              <p className="text-xs text-muted-foreground">{t("admin.addressFormatHint")}</p>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">{t("admin.validationSection")}</CardTitle>
            <CardDescription>{t("admin.validationSectionDesc")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {BOOL_FIELDS.filter((f) => f.section === "validation").map((f) => (
              <ToggleSetting
                key={`${f.section}.${f.key}`}
                label={t(f.labelKey)}
                hint={f.hintKey ? t(f.hintKey) : undefined}
                checked={form[`${f.section}.${f.key}`] === true}
                onChange={(v) => setField(`${f.section}.${f.key}`, v)}
              />
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">{t("admin.panelSection")}</CardTitle>
            <CardDescription>{t("admin.panelSectionDesc")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-1">
              <label htmlFor="config-field-4" className="text-sm text-muted-foreground">{t("admin.webHostnameLabel")}</label>
              <Input
                id="config-field-4"
                value={String(form["web.hostname"] ?? "")}
                onChange={(e) => setField("web.hostname", e.target.value)}
                placeholder="mail.example.com"
                className="font-mono"
              />
              <p className="text-xs text-muted-foreground">{t("admin.webHostnameHint")}</p>
            </div>
            {BOOL_FIELDS.filter((f) => f.section === "server" || f.section === "web" || f.section === "tls").map((f) => (
              <ToggleSetting
                key={`${f.section}.${f.key}`}
                label={t(f.labelKey)}
                hint={f.hintKey ? t(f.hintKey) : undefined}
                checked={form[`${f.section}.${f.key}`] === true}
                onChange={(v) => setField(`${f.section}.${f.key}`, v)}
              />
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">{t("admin.databaseSection")}</CardTitle>
            <CardDescription>{t("admin.poolHint")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {INT_FIELDS.filter((f) => f.section === "database").map((f) => (
              <NumberSetting
                key={`${f.section}.${f.key}`}
                label={t(f.labelKey)}
                value={String(form[`${f.section}.${f.key}`] ?? "")}
                min={f.min ?? 1}
                onChange={(v) => setField(`${f.section}.${f.key}`, v)}
              />
            ))}
          </CardContent>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader className="pb-3">
            <CardTitle className="text-base">{t("admin.corsSection")}</CardTitle>
            <CardDescription>{t("admin.corsDesc")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="space-y-1">
                <label htmlFor="config-field-5" className="text-sm text-muted-foreground">{t("admin.corsOrigins")}</label>
                <textarea
                  id="config-field-5"
                  value={corsOrigins}
                  onChange={(e) => setCorsOrigins(e.target.value)}
                  rows={4}
                  className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm font-mono focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="config-field-6" className="text-sm text-muted-foreground">{t("admin.corsMethods")}</label>
                <textarea
                  id="config-field-6"
                  value={corsMethods}
                  onChange={(e) => setCorsMethods(e.target.value)}
                  rows={4}
                  className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm font-mono focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="config-field-7" className="text-sm text-muted-foreground">{t("admin.corsHeaders")}</label>
                <textarea
                  id="config-field-7"
                  value={corsHeaders}
                  onChange={(e) => setCorsHeaders(e.target.value)}
                  rows={4}
                  className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm font-mono focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
              </div>
            </div>
            <ToggleSetting
              label={t("admin.corsAllowCredentials")}
              hint={t("admin.corsAllowCredentialsHint")}
              checked={form["cors.allow_credentials"] === true}
              onChange={(v) => setField("cors.allow_credentials", v)}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2">
              <ShieldCheck className="h-4 w-4" />
              {t("admin.tlsTitle")}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="text-sm space-y-1">
              {tlsStatus ? (
                <>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-muted-foreground">{t("admin.tlsStatusLabel")}:</span>
                    {tlsStatus.cert_exists ? (
                      <Badge variant="success">{t("admin.tlsCertIssued")}</Badge>
                    ) : (
                      <Badge variant="outline">{t("admin.tlsCertNotIssued")}</Badge>
                    )}
                    {tlsStatus.enabled && <Badge variant="default">{t("admin.tlsEnabledLabel")}</Badge>}
                    {tlsStatus.job_pending && (
                      <Badge variant="secondary">{t("admin.tlsJobRunning")}</Badge>
                    )}
                  </div>
                  {tlsStatus.cert_exists && tlsStatus.not_after && (
                    <p className="text-xs text-muted-foreground">
                      {t("admin.tlsExpires", { date: tlsStatus.not_after })}
                    </p>
                  )}
                  {tlsStatus.cert_exists && tlsStatus.issuer && (
                    <p className="text-xs text-muted-foreground">
                      {t("admin.tlsIssuer", { issuer: tlsStatus.issuer })}
                    </p>
                  )}
                  {tlsStatus.web_hostname && (
                    <p className="text-xs text-primary">
                      {t("admin.httpsUrl", { host: tlsStatus.web_hostname })}
                    </p>
                  )}
                  {!tlsStatus.web_hostname && (
                    <p className="text-xs text-warning">
                      {t("admin.webHostnameEmptyNote")}
                    </p>
                  )}
                  <p className="text-xs text-muted-foreground">
                    {t("admin.certCovers", {
                      domains: [tlsStatus.hostname, tlsStatus.web_hostname].filter(Boolean).join(", ") || "-",
                    })}
                  </p>
                  {tlsStatus.last_renew?.lastRenew && (
                    <p className="text-xs text-muted-foreground">
                      {t("admin.tlsLastRenew", { date: tlsStatus.last_renew.lastRenew })}
                    </p>
                  )}
                </>
              ) : (
                // On its way (or not to be had: the error below says so).
                // "No certificate issued yet" was shown while it was.
                <p className="text-xs text-muted-foreground">{t("admin.loading")}</p>
              )}
            </div>
            <div className="space-y-1">
              <label htmlFor="config-field-8" className="text-sm text-muted-foreground">{t("admin.tlsEmailLabel")}</label>
              <Input
                id="config-field-8"
                type="email"
                placeholder={t("admin.tlsEmailPlaceholder")}
                value={tlsEmail}
                onChange={(e) => setTlsEmail(e.target.value)}
              />
            </div>
            <Button
              onClick={handleIssueCert}
              disabled={tlsBusy || tlsStatus?.job_pending}
              variant="outline"
              className="w-full"
            >
              <ShieldCheck className="h-4 w-4 mr-2" />
              {tlsBusy || tlsStatus?.job_pending ? t("admin.tlsIssuing") : t("admin.tlsIssueBtn")}
            </Button>
            {tlsNotice && (
              <p role="status" className="text-sm text-primary">
                {tlsNotice}
              </p>
            )}
            {tlsError && (
              <p role="alert" className="text-sm text-destructive">
                {tlsError}
              </p>
            )}
            <p className="text-xs text-muted-foreground">{t("admin.tlsAutoRenewNote")}</p>
            <p className="text-xs text-muted-foreground">
              {t("admin.tlsHostnameNote", { hostname: tlsStatus?.hostname || "-" })}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2">
              <KeyRound className="h-4 w-4" />
              {t("admin.tokenSection")}
            </CardTitle>
            <CardDescription>{t("admin.tokenSectionDesc")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            <Input
              type="password"
              placeholder={t("admin.tokenPlaceholder")}
              aria-label={t("admin.tokenSection")}
              value={adminTokenInput}
              onChange={(e) => setAdminTokenInput(e.target.value)}
              className="font-mono"
            />
            <p className="text-xs text-muted-foreground">{t("admin.tokenHint")}</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2">
              <KeyRound className="h-4 w-4" />
              {t("admin.apiKeyTitle")}
            </CardTitle>
            <CardDescription>{t("admin.apiKeyDesc")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            <ToggleSetting
              label={t("admin.allowApiCreation")}
              hint={t("admin.allowApiCreationHint")}
              checked={form["integration.allow_creation"] === true}
              onChange={(v) => setField("integration.allow_creation", v)}
            />
            <div className="border-t pt-3 text-sm">
              {apiKeyStatus === null ? (
                <p className="text-muted-foreground">{t("admin.loading")}</p>
              ) : apiKey?.configured ? (
                <p className="text-muted-foreground">
                  {t("admin.apiKeyStatusConfigured")}:{" "}
                  <code className="font-mono">{apiKey.masked}</code>
                </p>
              ) : apiKeyStatus === "unavailable" ? null : (
                <p className="text-warning">{t("admin.apiKeyNotSet")}</p>
              )}
            </div>
            <Button
              onClick={handleRegenerateApiKey}
              disabled={apiKeyBusy}
              variant="outline"
              className="w-full"
            >
              <KeyRound className="h-4 w-4 mr-2" />
              {t("admin.apiKeyRegenerate")}
            </Button>
            <Link href="/admin/tokens" className="block text-xs text-primary hover:underline">
              {t("admin.apiTokensManageLink")}
            </Link>
            {apiKeyNew && (
              <div className="border rounded-md p-3 space-y-2 bg-primary/5">
                <p className="text-xs text-destructive">{t("admin.apiKeyNew")}</p>
                <Input value={apiKeyNew} readOnly aria-label={t("admin.apiKeyNew")} className="font-mono text-xs" />
                <CopyButton value={apiKeyNew} label={t("admin.apiKeyCopy")} size="sm" className="w-full" />
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2">
              <Gauge className="h-4 w-4" />
              {t("admin.rateLimitsTitle")}
            </CardTitle>
            <CardDescription>{t("admin.rateLimitsMoved")}</CardDescription>
          </CardHeader>
          <CardContent>
            {/* The link is the button: a button inside a link is neither. */}
            <Link href="/admin/rate-limits" className={buttonVariants({ variant: "outline", className: "w-full" })}>
              <Gauge className="h-4 w-4 mr-2" />
              {t("admin.rateLimitsOpen")}
            </Link>
          </CardContent>
        </Card>
      </div>

      <div className="flex justify-end">
        <Button onClick={handleSave} disabled={loading || !config} className="min-w-40">
          <Save className="h-4 w-4 mr-2" />
          {loading ? t("admin.saving") : t("admin.saveReload")}
        </Button>
      </div>
    </div>
  )
}

function NumberSetting({
  label,
  hint,
  value,
  min = 1,
  onChange,
}: {
  label: string
  hint?: string
  value: string
  min?: number
  onChange: (value: string) => void
}) {
  // This field is on the page more than once: each gets its own id.
  const id = useId()
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="text-sm text-muted-foreground">{label}</label>
      <Input
        id={id}
        type="number"
        min={min}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  )
}

function ToggleSetting({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string
  hint?: string
  checked: boolean
  onChange: (value: boolean) => void
}) {
  return (
    <div className="space-y-1">
      <label className="flex items-center gap-2 text-sm cursor-pointer">
        <Checkbox
          checked={checked}
          onCheckedChange={(value) => onChange(value === true)}
          className="mt-0.5"
        />
        {label}
      </label>
      {hint && <p className="text-xs text-muted-foreground pl-6">{hint}</p>}
    </div>
  )
}
