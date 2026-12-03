"use client"

import { useEffect, useState } from "react"
import { useRouter } from "next/navigation"
import Link from "next/link"
import {
  Mail, Copy, CheckCircle2, KeyRound, Clock, Plus, Trash2, AlertTriangle, Globe,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { DomainBanner } from "@/components/domain-banner"
import InboxView from "@/components/inbox-view"
import {
  api,
  getShortAddressInfo,
  shortApi,
  type ShortAddressResponse,
  type ShortChoice,
  type ShortPublicCategory,
} from "@/lib/api"
import { copyToClipboard } from "@/lib/utils"
import { useI18n } from "@/lib/i18n"
import { SiteHeader } from "@/components/site-header"

// This page's own session slot: it never reads or writes the ones the
// temp/permanent mailbox pages use.
const STORAGE_KEY = "wgtempemail_short"

interface Session {
  email: string
  token: string
  domain: string
  expires_at: string
}

function timeUntil(iso: string): string {
  const diff = new Date(iso).getTime() - Date.now()
  const hours = Math.floor(diff / 3600000)
  const minutes = Math.max(0, Math.floor((diff % 3600000) / 60000))
  return `${hours}h ${minutes}m`
}

export default function ShortMailboxPage() {
  const router = useRouter()
  const { t } = useI18n()
  const [session, setSession] = useState<Session | null>(null)
  const [lifetimeHours, setLifetimeHours] = useState(12)
  // What /status offers for the next mailbox: only the categories, and the
  // suffixes in them, that have a ready domain; and whether the domains in
  // no category have one.
  const [choices, setChoices] = useState<ShortPublicCategory[]>([])
  const [outside, setOutside] = useState(false)
  // The select's value: "" for the whole pool, "c:<category>", "s:<suffix>"
  // or "u:" for the domains in no category.
  const [pick, setPick] = useState("")
  const [webHostname, setWebHostname] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [loginToken, setLoginToken] = useState("")
  const [copied, setCopied] = useState(false)
  // Time-dependent text must not be part of the prerendered HTML.
  const [mounted, setMounted] = useState(false)

  const forget = () => {
    localStorage.removeItem(STORAGE_KEY)
    setSession(null)
  }

  const loadStatus = async () => {
    try {
      const status = await shortApi.getStatus()
      setLifetimeHours(status.address_lifetime_hours)
      setChoices(status.categories || [])
      setOutside(Boolean(status.uncategorized))
    } catch {
      // 显示默认有效期；下拉框不出现
    }
  }

  useEffect(() => {
    setMounted(true)
    ;(async () => {
      try {
        const status = await api.getSetupStatus()
        if (!status.initialized) {
          router.replace("/setup")
          return
        }
        setWebHostname(status.web_hostname || "")
      } catch {
        // 后端不可达时照常渲染
      }
      await loadStatus()
      const saved = localStorage.getItem(STORAGE_KEY)
      if (!saved) return
      try {
        const parsed = JSON.parse(saved) as Session
        if (parsed?.token && new Date(parsed.expires_at).getTime() > Date.now()) {
          setSession(parsed)
        } else {
          localStorage.removeItem(STORAGE_KEY)
        }
      } catch {
        localStorage.removeItem(STORAGE_KEY)
      }
    })()
  }, [router])

  // A mailbox that expired while the page was open is dropped right away.
  useEffect(() => {
    if (!session) return
    const timer = setInterval(() => {
      setSession((current) => {
        if (current && new Date(current.expires_at).getTime() <= Date.now()) {
          localStorage.removeItem(STORAGE_KEY)
          return null
        }
        return current
      })
    }, 30000)
    return () => clearInterval(timer)
  }, [session])

  // The select's value is the request's choice: a category, a suffix, the
  // domains in no category, or none of them for the whole pool.
  const choiceOf = (value: string): ShortChoice =>
    value === "u:"
      ? { uncategorized: true }
      : value.startsWith("c:")
        ? { category: value.slice(2) }
        : value.startsWith("s:")
          ? { suffix: value.slice(2) }
          : {}
  // A choice that is not offered any more (its last ready domain went away)
  // falls back to the whole pool.
  const offered = (value: string) =>
    value === "u:"
      ? outside
      : choices.some((item) => `c:${item.name}` === value || item.suffixes.some((suffix) => `s:${suffix}` === value))
  const currentPick = pick && offered(pick) ? pick : ""

  const handleCreate = async () => {
    setError("")
    setBusy(true)
    try {
      const data: ShortAddressResponse = await shortApi.createAddress(choiceOf(currentPick))
      const next: Session = {
        email: data.email,
        token: data.token,
        domain: data.domain,
        expires_at: data.expires_at,
      }
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
      setSession(next)
    } catch (e: any) {
      // The queue explains itself: how long to wait, or that no domain is
      // ready; of a choice it also says which category or suffix.
      const refusal = e.refusal
      const target = refusal?.category
        ? t("short.pickCategoryTarget", { name: refusal.category })
        : refusal?.suffix
      if (refusal?.code === "quota_exhausted") {
        setError(
          refusal.uncategorized
            ? t("short.pickUncategorizedQuotaExhausted", { sec: refusal.retry_after })
            : target
              ? t("short.pickQuotaExhausted", { target, sec: refusal.retry_after })
              : t("short.quotaExhausted", { sec: refusal.retry_after }),
        )
      } else if (refusal?.code === "pool_empty") {
        setError(
          refusal.uncategorized
            ? t("short.pickUncategorizedPoolEmpty")
            : target
              ? t("short.pickPoolEmpty", { target })
              : t("short.poolEmpty"),
        )
        // What was chosen may be gone: offer what there is now.
        if (target || refusal.uncategorized) void loadStatus()
      } else if (e.status === 403) {
        setError(t("short.creationDisabled"))
      } else if (e.status === 429) {
        setError(t("home.rateLimited"))
      } else {
        setError(t("short.createFailed"))
      }
    } finally {
      setBusy(false)
    }
  }

  const handleLogin = async () => {
    setError("")
    const token = loginToken.trim()
    if (!token) return
    setBusy(true)
    try {
      const info = await getShortAddressInfo(token)
      setLoginToken("")
      const next: Session = {
        email: info.email,
        token,
        domain: info.domain,
        expires_at: info.expires_at,
      }
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
      setSession(next)
    } catch {
      setError(t("short.loginFailed"))
    } finally {
      setBusy(false)
    }
  }

  const handleDeleteMailbox = async () => {
    if (!session || !confirm(t("short.deleteConfirm"))) return
    setError("")
    try {
      await shortApi.deleteMailbox(session.token)
      forget()
    } catch (e: any) {
      if (e.status === 404) forget()
      else setError(t("short.deleteFailed"))
    }
  }

  // Shown when there is something to choose: the categories /status lists,
  // each with its suffixes, then the domains in no category. "New mailbox"
  // follows the same choice.
  const pickSelect = (choices.length > 0 || outside) && (
    <div className="space-y-1">
      <label className="text-sm font-medium">{t("short.pickLabel")}</label>
      <select
        aria-label={t("short.pickLabel")}
        value={currentPick}
        onChange={(e) => setPick(e.target.value)}
        disabled={busy}
        className="w-full min-h-[44px] rounded-md border border-input bg-background px-3 text-base text-foreground focus:outline-none focus:ring-2 focus:ring-ring [&>option]:text-foreground [&>option]:bg-background"
      >
        <option value="">{t("short.pickAny")}</option>
        {choices.map((item) => (
          <optgroup key={item.name} label={item.name}>
            <option value={`c:${item.name}`}>{t("short.pickCategory", { name: item.name })}</option>
            {item.suffixes.map((suffix) => (
              <option key={suffix} value={`s:${suffix}`}>
                {suffix}
              </option>
            ))}
          </optgroup>
        ))}
        {outside && <option value="u:">{t("short.pickUncategorized")}</option>}
      </select>
    </div>
  )

  const copyText = async (value: string) => {
    try {
      await copyToClipboard(value)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      // 剪贴板不可用时仍可手动复制
    }
  }

  return (
    <div className="min-h-screen bg-background">
      <DomainBanner webHostname={webHostname} />
      {/* Header */}
      <SiteHeader />

      <main className="container mx-auto px-3 sm:px-4 py-4 sm:py-8">
        <div className="max-w-7xl mx-auto space-y-4 sm:space-y-6">
          {error && (
            <p className="text-sm text-destructive bg-destructive/10 rounded-md p-3">{error}</p>
          )}

          {session ? (
            <>
              <Card>
                <CardHeader className="pb-3 sm:pb-6">
                  <CardTitle className="text-lg sm:text-xl">{t("short.title")}</CardTitle>
                  <CardDescription className="text-sm sm:text-base">
                    {t("short.desc")}
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3 sm:space-y-4">
                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                    <Input
                      value={session.email}
                      readOnly
                      className="font-mono text-base sm:text-lg min-h-[44px]"
                    />
                    <div className="flex gap-2">
                      <Button onClick={() => copyText(session.email)} variant="outline" className="flex-1 sm:flex-none min-h-[44px]">
                        {copied ? <CheckCircle2 className="h-4 w-4 sm:mr-2" /> : <Copy className="h-4 w-4 sm:mr-2" />}
                        <span>{copied ? t("home.copied") : t("home.copy")}</span>
                      </Button>
                      <Button onClick={handleCreate} disabled={busy} variant="outline" className="flex-1 sm:flex-none min-h-[44px]">
                        <Plus className="h-4 w-4 sm:mr-2" />
                        <span>{t("short.newMailbox")}</span>
                      </Button>
                      <Button onClick={handleDeleteMailbox} variant="outline" className="flex-1 sm:flex-none min-h-[44px]">
                        <Trash2 className="h-4 w-4 text-destructive sm:mr-2" />
                        <span>{t("short.deleteMailbox")}</span>
                      </Button>
                    </div>
                  </div>
                  <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-6 text-sm sm:text-base text-muted-foreground">
                    <span>
                      {t("short.domain")}: <span className="font-mono text-foreground">{session.domain}</span>
                    </span>
                    <span className="flex items-center gap-2">
                      <Clock className="h-4 w-4" />
                      {/* Only after mount: the countdown differs between the
                          prerendered HTML and the browser. */}
                      {mounted ? t("short.expiresIn", { time: timeUntil(session.expires_at) }) : ""}
                    </span>
                  </div>
                  {pickSelect}
                </CardContent>
              </Card>

              <InboxView
                key={session.token}
                mailApi={shortApi}
                token={session.token}
                onGone={forget}
                onError={setError}
              />
            </>
          ) : (
            <div className="max-w-3xl mx-auto space-y-4 sm:space-y-6">
              <div className="space-y-1">
                <h2 className="text-xl sm:text-2xl font-bold">{t("short.title")}</h2>
                <p className="text-sm text-muted-foreground">{t("short.desc")}</p>
              </div>

              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="text-base flex items-center gap-2">
                    <Mail className="h-4 w-4 text-primary" />
                    {t("short.createTitle")}
                  </CardTitle>
                  <CardDescription>
                    {t("short.lifetimeNote", { hours: lifetimeHours })}
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  {/* The queue decides which domain; a visitor may narrow it to a
                      category or a suffix, never name one. */}
                  {pickSelect}
                  <Button onClick={handleCreate} disabled={busy} className="w-full min-h-[44px] text-base">
                    {busy ? t("short.creating") : t("short.createBtn")}
                  </Button>
                  <p className="text-xs text-muted-foreground flex gap-1.5">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    {t("short.tokenNote")}
                  </p>
                  {(choices.length > 0 || outside) && (
                    <p className="text-xs text-muted-foreground">{t("short.pickHint")}</p>
                  )}
                </CardContent>
              </Card>

              {/* What is different about these mailboxes: each is an address on
                  a domain of its own. */}
              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="text-base flex items-center gap-2">
                    <Globe className="h-4 w-4 text-primary" />
                    {t("short.introTitle")}
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-3 text-sm">
                  <p>{t("short.introLead")}</p>
                  <ul className="list-disc pl-5 space-y-2 text-muted-foreground">
                    <li>{t("short.introQueue")}</li>
                    <li>{t("short.lifetimeNote", { hours: lifetimeHours })}</li>
                    <li>{t("short.tokenNote")}</li>
                  </ul>
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="text-base flex items-center gap-2">
                    <KeyRound className="h-4 w-4 text-primary" />
                    {t("short.loginTitle")}
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                  <Input
                    placeholder={t("short.tokenPlaceholder")}
                    value={loginToken}
                    onChange={(e) => setLoginToken(e.target.value)}
                    className="font-mono min-h-[44px]"
                    onKeyDown={(e) => e.key === "Enter" && handleLogin()}
                  />
                  <Button
                    onClick={handleLogin}
                    disabled={busy || !loginToken.trim()}
                    variant="outline"
                    className="w-full min-h-[44px] text-base"
                  >
                    {t("short.loginBtn")}
                  </Button>
                </CardContent>
              </Card>
            </div>
          )}
        </div>
      </main>

      {/* Footer */}
      <footer className="border-t mt-8 sm:mt-16">
        <div className="container mx-auto px-3 sm:px-4 py-4 sm:py-6 text-center text-xs sm:text-sm text-muted-foreground">
          <p>
            {t("home.footerText")} •{" "}
            <Link href="/about" className="hover:text-foreground">
              {t("nav.about")}
            </Link>{" "}
            •{" "}
            <Link href="/privacy" className="hover:text-foreground">
              {t("nav.privacy")}
            </Link>{" "}
            •{" "}
            <Link href="/api" className="hover:text-foreground">
              {t("nav.api")}
            </Link>{" "}
            •{" "}
            <Link href="/" className="hover:text-foreground">
              {t("nav.tempMailbox")}
            </Link>
          </p>
        </div>
      </footer>
    </div>
  )
}
