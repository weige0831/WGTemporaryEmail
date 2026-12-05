"use client"

import { useEffect, useState, type ComponentType, type ReactNode } from "react"
import { useRouter } from "next/navigation"
import Link from "next/link"
import { Globe, KeyRound, LoaderCircle, Plus, Rocket, Server, Settings2, ShieldCheck, Trash2 } from "lucide-react"
import { Brand } from "@/components/brand"
import { LanguageSwitcher } from "@/components/language-switcher"
import { ThemeToggle } from "@/components/theme-toggle"
import { toneOf } from "@/components/tones"
import { Alert } from "@/components/ui/alert"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { CopyButton } from "@/components/ui/copy-button"
import { FormField } from "@/components/ui/field"
import { IconButton } from "@/components/ui/icon-button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { useDocumentTitle } from "@/hooks/use-document-title"
import { useI18n } from "@/lib/i18n"
import { cn } from "@/lib/utils"

const API_URL = process.env.NEXT_PUBLIC_API_URL || ""

interface SetupResponse {
  initialized: boolean
  admin_token: string
  domains: string[]
  hostname: string
}

function looksLikeIP(value: string): boolean {
  return /^(\d{1,3}\.){3}\d{1,3}$/.test(value)
}

// One thing to fill in on the first-run page: what it is, and the fields. The
// colour of the tile is the step's (tone: which of the TONES), so that the
// five are told apart at a glance.
function Section({
  icon: Icon,
  tone,
  title,
  description,
  children,
}: {
  icon: ComponentType<{ className?: string }>
  tone: number
  title: string
  description: string
  children: ReactNode
}) {
  return (
    <section className="space-y-3">
      <div className="flex items-start gap-3">
        <span className={cn("grid h-9 w-9 shrink-0 place-items-center rounded-lg", toneOf(tone))}>
          <Icon className="h-4 w-4" aria-hidden />
        </span>
        <div>
          <h2 className="text-base font-semibold leading-6">{title}</h2>
          <p className="mt-0.5 text-sm leading-relaxed text-muted-foreground">{description}</p>
        </div>
      </div>
      <div className="sm:ps-12">{children}</div>
    </section>
  )
}

// The first-run page: the six things a new installation needs, then what to
// write down and what to tell DNS.
export default function SetupWizard() {
  const router = useRouter()
  const { t } = useI18n()
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  const [result, setResult] = useState<SetupResponse | null>(null)

  const [domains, setDomains] = useState<string[]>([""])
  const [hostname, setHostname] = useState("")
  const [hostnameTouched, setHostnameTouched] = useState(false)
  const [webHostname, setWebHostname] = useState("")
  const [adminToken, setAdminToken] = useState("")
  // One-time key the server prints at startup; without it anyone who reaches
  // an uninitialized instance could take it over.
  const [setupKey, setSetupKey] = useState("")
  const [serverIp, setServerIp] = useState("")
  const [lifetime, setLifetime] = useState("24")
  const [maxStorage, setMaxStorage] = useState("1024")
  const [allowCustom, setAllowCustom] = useState(true)

  useDocumentTitle(t("setup.setupTitle"))

  useEffect(() => {
    ;(async () => {
      try {
        const res = await fetch(`${API_URL}/api/v1/setup/status`)
        if (!res.ok) {
          throw new Error(`setup status ${res.status}`)
        }
        const data = await res.json()
        if (data.initialized === true) {
          router.replace("/")
          return
        }
        if (typeof data.initialized !== "boolean") {
          throw new Error("invalid setup status")
        }
        if (typeof window !== "undefined" && looksLikeIP(window.location.hostname)) {
          setServerIp(window.location.hostname)
        }
        setLoading(false)
      } catch {
        setError(t("setup.backendUnreachable"))
        setLoading(false)
      }
    })()
  }, [router, t])

  const updateDomain = (index: number, value: string) => {
    const next = [...domains]
    next[index] = value
    setDomains(next)
    if (index === 0 && !hostnameTouched) {
      const d = value.trim().toLowerCase()
      setHostname(d ? `mail.${d}` : "")
    }
  }

  const generateToken = () => {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789"
    let token = ""
    const arr = new Uint32Array(32)
    crypto.getRandomValues(arr)
    for (let i = 0; i < 32; i++) token += chars[arr[i] % chars.length]
    setAdminToken(token)
  }

  const handleSave = async () => {
    setError("")
    const cleaned = domains.map((d) => d.trim().toLowerCase()).filter(Boolean)
    if (cleaned.length === 0) {
      setError(t("setup.needDomain"))
      return
    }
    if (!hostname.trim()) {
      setError(t("setup.needHostname"))
      return
    }

    setSaving(true)
    try {
      const body: Record<string, unknown> = {
        domains: cleaned,
        hostname: hostname.trim().toLowerCase(),
        web_hostname: webHostname.trim().toLowerCase() || null,
        admin_token: adminToken.trim() || null,
        setup_key: setupKey.trim() || null,
        address_lifetime_hours: Number(lifetime) || 24,
        max_storage_mb: maxStorage.trim() === "" ? null : Number(maxStorage),
        allow_custom_usernames: allowCustom,
      }
      const res = await fetch(`${API_URL}/api/v1/setup/complete`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
      const data = await res.json()
      if (!res.ok) {
        const detail = typeof data.detail === "string" ? data.detail : JSON.stringify(data.detail || data)
        setError(detail || `Setup failed (${res.status})`)
        return
      }
      setResult(data)
    } catch {
      setError(t("setup.networkError"))
    } finally {
      setSaving(false)
    }
  }

  const frame = (children: ReactNode) => (
    <div className="relative flex min-h-screen flex-col items-center px-4 py-6 sm:py-10">
      {/* A soft tint of the accent at the very top of the page. */}
      <div aria-hidden className="pointer-events-none fixed inset-x-0 top-0 -z-10 h-80 bg-glow" />
      <header className="flex w-full max-w-2xl items-center justify-between">
        <Brand />
        <div className="flex items-center gap-0.5">
          <LanguageSwitcher />
          <ThemeToggle />
        </div>
      </header>
      <main className="flex w-full max-w-2xl flex-1 flex-col justify-center py-8">{children}</main>
    </div>
  )

  if (loading) {
    return frame(
      <p role="status" className="flex items-center justify-center gap-2 py-24 text-sm text-muted-foreground">
        <LoaderCircle className="h-5 w-5 animate-spin" aria-hidden />
        {t("home.loading")}
      </p>
    )
  }

  if (result) {
    return frame(
      <Card className="w-full animate-fade-up">
        <CardHeader className="items-center text-center sm:p-8">
          {/* The tick draws itself: the page's one moment of motion. */}
          <span className="mb-4 grid h-16 w-16 animate-scale-in place-items-center rounded-full bg-success/10 text-success">
            <svg
              viewBox="0 0 24 24"
              className="h-8 w-8"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden
            >
              <path d="M5 12.5l4.5 4.5L19 7" pathLength="48" className="animate-draw-check [stroke-dasharray:48]" />
            </svg>
          </span>
          <CardTitle className="text-2xl">{t("setup.doneTitle")}</CardTitle>
          <CardDescription className="max-w-md text-base">{t("setup.doneDesc")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-6 sm:p-8 sm:pt-0">
          <FormField label={t("setup.tokenLabel")}>
            <div className="flex gap-2">
              <Input value={result.admin_token} readOnly aria-label={t("setup.tokenLabel")} className="font-mono" />
              <CopyButton value={result.admin_token} label={t("setup.copy")} className="shrink-0" />
            </div>
          </FormField>

          <div>
            <h3 className="text-sm font-medium">{t("setup.dnsLabel")}</h3>
            <div className="mt-2 space-y-3 rounded-lg border bg-muted/40 p-4 font-mono text-xs leading-relaxed dark:bg-muted/20">
              <div>
                <span className="text-muted-foreground">{t("setup.aRecord")}</span> {result.hostname}. →{" "}
                {serverIp || t("setup.yourServerIp")}
              </div>
              {result.domains.map((d) => (
                <div key={d}>
                  <span className="text-muted-foreground">{t("setup.mxRecord", { domain: d })}</span> {d}. → MX 10{" "}
                  {result.hostname}.
                </div>
              ))}
            </div>
            <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
              {t("setup.ptrHint", { ip: serverIp || t("setup.yourServerIp"), hostname: result.hostname })}
            </p>
          </div>

          <div className="flex flex-col gap-2 sm:flex-row">
            <Link href="/" className={buttonVariants({ className: "flex-1" })}>
              <Rocket className="h-4 w-4" aria-hidden />
              {t("setup.openSite")}
            </Link>
            <Link href="/admin" className={buttonVariants({ variant: "outline", className: "flex-1" })}>
              <ShieldCheck className="h-4 w-4" aria-hidden />
              {t("setup.openAdmin")}
            </Link>
          </div>
        </CardContent>
      </Card>
    )
  }

  return frame(
    <Card className="animate-fade-up">
      <CardHeader className="border-b border-border/60 sm:p-6">
        <div className="flex items-center gap-3">
          <span className={`grid h-11 w-11 shrink-0 place-items-center rounded-xl ${toneOf(5)}`}>
            <Rocket className="h-5 w-5" aria-hidden />
          </span>
          <div>
            <CardTitle className="text-xl">{t("setup.setupTitle")}</CardTitle>
            <CardDescription>{t("setup.setupIntro")}</CardDescription>
          </div>
        </div>
      </CardHeader>
      {error && (
        <div className="px-6 pt-4">
          <Alert variant="destructive" className="animate-fade-down">
            {error}
          </Alert>
        </div>
      )}
      <CardContent className="space-y-8 p-6">
        <Section icon={KeyRound} tone={1} title={t("setup.setupKeySection")} description={t("setup.setupKeyDesc")}>
          <Input
            value={setupKey}
            aria-label={t("setup.setupKeySection")}
            placeholder={t("setup.setupKeyPlaceholder")}
            onChange={(e) => setSetupKey(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            className="font-mono"
          />
        </Section>

        <Section icon={Globe} tone={7} title={t("setup.domainsSection")} description={t("setup.domainsDesc")}>
          <div className="space-y-2">
            {domains.map((d, i) => (
              <div key={i} className="flex gap-2">
                <Input
                  value={d}
                  aria-label={`${t("setup.domainsSection")} ${i + 1}`}
                  placeholder={i === 0 ? "example.com" : "temp.example.com"}
                  onChange={(e) => updateDomain(i, e.target.value)}
                  spellCheck={false}
                  className="font-mono"
                />
                <IconButton
                  label={t("common.delete")}
                  size="icon"
                  variant="outline"
                  tipSide="bottom"
                  onClick={() => setDomains(domains.filter((_, j) => j !== i))}
                  disabled={domains.length <= 1}
                  className="shrink-0 hover:bg-destructive/10 hover:text-destructive"
                >
                  <Trash2 className="h-4 w-4" aria-hidden />
                </IconButton>
              </div>
            ))}
            <Button variant="outline" size="sm" onClick={() => setDomains([...domains, ""])}>
              <Plus className="h-4 w-4" aria-hidden />
              {t("setup.addDomain")}
            </Button>
          </div>
        </Section>

        <Section icon={Server} tone={0} title={t("setup.hostnameSection")} description={t("setup.hostnameDesc")}>
          <Input
            value={hostname}
            aria-label={t("setup.hostnameSection")}
            placeholder={t("setup.webHostnamePlaceholder")}
            onChange={(e) => {
              setHostname(e.target.value)
              setHostnameTouched(true)
            }}
            spellCheck={false}
            className="font-mono"
          />
        </Section>

        <Section icon={ShieldCheck} tone={6} title={t("setup.tokenSection")} description={t("setup.tokenDesc")}>
          <div className="flex gap-2">
            <Input
              value={adminToken}
              aria-label={t("setup.tokenSection")}
              placeholder={t("setup.tokenPlaceholder")}
              onChange={(e) => setAdminToken(e.target.value)}
              autoComplete="off"
              spellCheck={false}
              className="min-w-0 font-mono"
            />
            <Button variant="outline" onClick={generateToken} className="shrink-0">
              {t("setup.generate")}
            </Button>
          </div>
        </Section>

        <Section icon={Settings2} tone={4} title={t("setup.optionalSection")} description={t("setup.optionalDesc")}>
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <FormField label={t("setup.lifetimeLabel")} htmlFor="setup-lifetime">
                <Input id="setup-lifetime" type="number" min={1} value={lifetime} onChange={(e) => setLifetime(e.target.value)} />
              </FormField>
              <FormField label={t("setup.storageLabel")} htmlFor="setup-storage">
                <Input id="setup-storage" type="number" min={0} value={maxStorage} onChange={(e) => setMaxStorage(e.target.value)} />
              </FormField>
            </div>
            <div className="flex items-center justify-between gap-4 rounded-lg border bg-background px-3 py-2.5">
              <Label htmlFor="setup-allow-custom" className="cursor-pointer leading-snug">
                {t("setup.allowCustom")}
              </Label>
              <Switch id="setup-allow-custom" checked={allowCustom} onCheckedChange={setAllowCustom} />
            </div>
            <FormField
              label={t("setup.webHostnameLabel")}
              htmlFor="setup-web-hostname"
              description={t("setup.webHostnameHint")}
            >
              <Input
                id="setup-web-hostname"
                value={webHostname}
                placeholder={t("setup.webHostnamePlaceholder")}
                onChange={(e) => setWebHostname(e.target.value)}
                spellCheck={false}
                className="font-mono"
              />
            </FormField>
            <FormField label={t("setup.serverIpLabel")} htmlFor="setup-server-ip">
              <Input
                id="setup-server-ip"
                value={serverIp}
                placeholder={t("setup.serverIpPlaceholder")}
                onChange={(e) => setServerIp(e.target.value)}
                spellCheck={false}
                className="font-mono"
              />
            </FormField>
          </div>
        </Section>

        <Button onClick={handleSave} loading={saving} className="h-11 w-full text-base">
          {saving ? t("setup.saving") : t("setup.saveBtn")}
        </Button>
      </CardContent>
    </Card>
  )
}
