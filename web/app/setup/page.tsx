"use client"

import { useEffect, useRef, useState, type ComponentType, type ReactNode } from "react"
import { useRouter } from "next/navigation"
import Link from "next/link"
import { Check, Globe, KeyRound, LoaderCircle, Plus, Rocket, Server, Settings2, ShieldCheck, Trash2 } from "lucide-react"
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

// What the server says when it refuses the whole request as badly formed (a
// list of what was wrong with what was given), as one sentence to read.
function refusalOf(data: unknown, fallback: string): string {
  const detail = (data as { detail?: unknown } | null)?.detail
  if (typeof detail === "string" && detail.trim()) return detail
  if (Array.isArray(detail)) {
    const parts = detail.map((item) => {
      const where = Array.isArray(item?.loc) ? item.loc.filter((part: unknown) => part !== "body").join(".") : ""
      return [where, typeof item?.msg === "string" ? item.msg : ""].filter(Boolean).join(": ")
    })
    if (parts.some(Boolean)) return parts.filter(Boolean).join("; ")
  }
  return fallback
}

// One step of the first-run page: its number in the tint of the step, what
// it is about, and what is filled in there.
function Step({
  id,
  n,
  tone,
  title,
  description,
  children,
}: {
  id: string
  n: number
  tone: number
  title: string
  description: string
  children: ReactNode
}) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="scroll-mt-28 space-y-5">
      <div className="flex items-start gap-3">
        <span className={cn("grid h-10 w-10 shrink-0 place-items-center rounded-xl text-base font-semibold tabular-nums", toneOf(tone))}>
          {n}
        </span>
        <div className="min-w-0">
          {/* As high as the tile of the number beside it: centred on each other. */}
          <h2 id={`${id}-title`} className="text-lg font-semibold leading-10">
            {title}
          </h2>
          <p className="mt-0.5 text-sm leading-relaxed text-muted-foreground">{description}</p>
        </div>
      </div>
      <div className="space-y-5 sm:ps-[3.25rem]">{children}</div>
    </section>
  )
}

// One thing to fill in inside a step: what it is, and the field.
function Field({
  title,
  description,
  children,
}: {
  title: string
  description?: string
  children: ReactNode
}) {
  return (
    <div className="space-y-2">
      <h3 className="text-sm font-medium leading-5">{title}</h3>
      {description && <p className="-mt-1 text-xs leading-relaxed text-muted-foreground">{description}</p>}
      {children}
    </div>
  )
}

// The first-run page, in three steps: who may set this up, what it receives
// mail for, and what can be left as it is. A list of the steps stands beside
// them (over them on a phone): each says whether what it needs is there, and
// goes to its step.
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
  // The step that is being looked at (or was gone to last).
  const [current, setCurrent] = useState(0)

  useDocumentTitle(t("setup.setupTitle"))

  // The message of an unreachable backend is in the language of the moment
  // it is shown in; the status is asked for once, however often that changes.
  const tRef = useRef(t)
  tRef.current = t

  useEffect(() => {
    let live = true
    ;(async () => {
      try {
        const res = await fetch(`${API_URL}/api/v1/setup/status`)
        if (!live) return
        if (!res.ok) {
          throw new Error(`setup status ${res.status}`)
        }
        const data = await res.json()
        if (!live) return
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
        if (!live) return
        setError(tRef.current("setup.backendUnreachable"))
        setLoading(false)
      }
    })()
    return () => {
      live = false
    }
  }, [router])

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
        // A sentence, whoever says it: the server's own word, or what it
        // found wrong with what was given (which came as raw JSON).
        setError(refusalOf(data, `Setup failed (${res.status})`))
        return
      }
      setResult(data)
    } catch {
      setError(t("setup.networkError"))
    } finally {
      setSaving(false)
    }
  }

  const steps = [
    {
      id: "setup-access",
      n: 1,
      tone: 1,
      icon: KeyRound,
      title: t("setup.stepAccess"),
      // A token to give, or one made here.
      done: adminToken.trim() !== "",
    },
    {
      id: "setup-mail",
      n: 2,
      tone: 7,
      icon: Globe,
      title: t("setup.stepMail"),
      done: domains.some((d) => d.trim()) && Boolean(hostname.trim()),
    },
    {
      id: "setup-options",
      n: 3,
      tone: 4,
      icon: Settings2,
      title: t("setup.optionalSection"),
      done: null,
    },
  ]

  // The step in view is the current one.
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) setCurrent(steps.findIndex((step) => step.id === entry.target.id))
        }
      },
      { rootMargin: "-25% 0px -60% 0px" },
    )
    for (const step of steps) {
      const el = document.getElementById(step.id)
      if (el) observer.observe(el)
    }
    return () => observer.disconnect()
    // The steps are the same three; their "done" is not what is watched.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, result])

  const stepList = (
    <nav aria-label={t("setup.stepsLabel")}>
      <ol className="flex gap-1.5 overflow-x-auto lg:flex-col lg:gap-1">
        {steps.map((step, index) => {
          const Icon = step.icon
          const on = index === current
          return (
            <li key={step.id} className="shrink-0 lg:shrink">
              <a
                href={`#${step.id}`}
                aria-current={on ? "step" : undefined}
                onClick={() => setCurrent(index)}
                className={cn(
                  "flex items-center gap-2.5 rounded-lg border px-3 py-2 text-sm transition-colors duration-fast lg:w-full",
                  on ? "border-transparent bg-accent font-medium text-accent-foreground" : "border-transparent text-muted-foreground hover:bg-accent/60 hover:text-accent-foreground",
                )}
              >
                <span className={cn("grid h-7 w-7 shrink-0 place-items-center rounded-md", toneOf(step.tone))}>
                  {step.done ? <Check className="h-4 w-4" aria-hidden /> : <Icon className="h-4 w-4" aria-hidden />}
                </span>
                <span className="whitespace-nowrap">{step.title}</span>
              </a>
            </li>
          )
        })}
      </ol>
    </nav>
  )

  const frame = (children: ReactNode) => (
    <div className="relative flex min-h-screen flex-col items-center px-4 py-6 sm:py-10">
      {/* A soft tint of the accent at the very top of the page. */}
      <div aria-hidden className="pointer-events-none fixed inset-x-0 top-0 -z-10 h-80 bg-glow" />
      <header className="flex w-full max-w-4xl items-center justify-between">
        <Brand />
        <div className="flex items-center gap-0.5">
          <LanguageSwitcher />
          <ThemeToggle />
        </div>
      </header>
      <main className="flex w-full max-w-4xl flex-1 flex-col justify-center py-8">{children}</main>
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
      <Card className="mx-auto w-full max-w-2xl animate-fade-up">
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
                <span className="text-muted-foreground">{t("setup.aRecord")}</span> {result.hostname}. → {serverIp || t("setup.yourServerIp")}
              </div>
              {result.domains.map((d) => (
                <div key={d}>
                  <span className="text-muted-foreground">{t("setup.mxRecord", { domain: d })}</span> {d}. → MX 10 {result.hostname}.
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
    <div className="grid w-full gap-5 lg:grid-cols-[13rem_minmax(0,1fr)] lg:items-start">
      {/* The steps: over the card on a phone, beside it from lg on, where
          they stay in view while the card is scrolled. */}
      <aside className="lg:sticky lg:top-10">{stepList}</aside>
      <Card className="min-w-0 animate-fade-up">
        <CardHeader className="border-b border-border/60 sm:p-6">
          <div className="flex items-center gap-3">
            <span className={cn("grid h-11 w-11 shrink-0 place-items-center rounded-xl", toneOf(5))}>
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
        <CardContent className="space-y-10 p-6">
          <Step id="setup-access" n={1} tone={1} title={t("setup.stepAccess")} description={t("setup.stepAccessDesc")}>
            <Field title={t("setup.setupKeySection")} description={t("setup.setupKeyDesc")}>
              <Input
                value={setupKey}
                aria-label={t("setup.setupKeySection")}
                placeholder={t("setup.setupKeyPlaceholder")}
                onChange={(e) => setSetupKey(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                className="font-mono"
              />
            </Field>
            <Field title={t("setup.tokenSection")} description={t("setup.tokenDesc")}>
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
            </Field>
          </Step>

          <Step id="setup-mail" n={2} tone={7} title={t("setup.stepMail")} description={t("setup.stepMailDesc")}>
            <Field title={t("setup.domainsSection")} description={t("setup.domainsDesc")}>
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
            </Field>
            <Field title={t("setup.hostnameSection")} description={t("setup.hostnameDesc")}>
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
            </Field>
          </Step>

          <Step id="setup-options" n={3} tone={4} title={t("setup.optionalSection")} description={t("setup.optionalDesc")}>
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
            <FormField label={t("setup.webHostnameLabel")} htmlFor="setup-web-hostname" description={t("setup.webHostnameHint")}>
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
          </Step>

          <Button onClick={handleSave} loading={saving} className="h-11 w-full text-base">
            {saving ? t("setup.saving") : t("setup.saveBtn")}
          </Button>
        </CardContent>
      </Card>
    </div>
  )
}
