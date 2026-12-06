"use client"

import { useEffect, useRef, useState, type ReactNode } from "react"
import { useRouter } from "next/navigation"
import { Inbox as InboxIcon, KeyRound, LogOut, ShieldCheck } from "lucide-react"
import { AddressBar } from "@/components/inbox/address-bar"
import { AddressField } from "@/components/inbox/address-field"
import { InboxPanel } from "@/components/inbox/inbox-panel"
import { MailboxPageShell } from "@/components/inbox/page-shell"
import { KIND_TILE, toneOf } from "@/components/tones"
import { Alert } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { CopyButton } from "@/components/ui/copy-button"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import { FormField } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { api } from "@/lib/api"
import { useInbox } from "@/hooks/use-inbox"
import { useI18n } from "@/lib/i18n"
import { cn } from "@/lib/utils"

const STORAGE_KEY = "wgtempemail_permanent"

// One of the two things to know about a permanent mailbox. The tile is in
// the tint of what it says (tones.ts).
function Point({ icon: Icon, tone, children }: { icon: typeof InboxIcon; tone: number; children: ReactNode }) {
  return (
    <li className="flex gap-3 text-sm">
      <span className={cn("grid h-8 w-8 shrink-0 place-items-center rounded-lg", toneOf(tone))}>
        <Icon className="h-4 w-4" aria-hidden />
      </span>
      <span className="pt-[5px] leading-relaxed text-muted-foreground">{children}</span>
    </li>
  )
}

export default function MailboxPage() {
  const router = useRouter()
  const { t } = useI18n()
  const [email, setEmail] = useState("")
  const [token, setToken] = useState("")
  const [domains, setDomains] = useState<string[]>([])
  const [selectedDomain, setSelectedDomain] = useState("")
  const [username, setUsername] = useState("")
  const [loginToken, setLoginToken] = useState("")
  // The mailbox made in this visit: its token is shown until the visitor
  // signs out, since it is shown only once.
  const [created, setCreated] = useState<{ email: string; token: string } | null>(null)
  const [showToken, setShowToken] = useState(false)
  // "Leave this mailbox?" is being asked: the token goes with the answer yes,
  // and without it there is no way back in.
  const [leaving, setLeaving] = useState(false)
  const [busy, setBusy] = useState(false)
  // The same, for two calls in the same instant (Enter twice, before the
  // page had drawn the busy button).
  const working = useRef(false)
  const [error, setError] = useState("")
  // What one of the two forms has to say, shown in that form: on a phone
  // they are a screen below the top of the page, where it used to appear.
  const [formError, setFormError] = useState<{ form: "create" | "login"; text: string } | null>(null)
  // Operator-configured retention and official hostname (never hardcode 30).
  const [retentionDays, setRetentionDays] = useState(30)
  const [webHostname, setWebHostname] = useState("")

  const saveSession = (addr: string, tok: string) => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ email: addr, token: tok }))
    setEmail(addr)
    setToken(tok)
  }

  const logout = () => {
    localStorage.removeItem(STORAGE_KEY)
    setEmail("")
    setToken("")
    setCreated(null)
    setFormError(null)
  }

  // The server no longer knows the mailbox (404 on its /info as well): the
  // saved credential is of no use any more.
  const handleGone = () => {
    setError(t("mailbox.failedLogin"))
    logout()
  }

  // 初始化：恢复会话 + 拉域名
  useEffect(() => {
    ;(async () => {
      try {
        const status = await api.getSetupStatus()
        if (!status.initialized) {
          router.replace("/setup")
          return
        }
        setWebHostname(status.web_hostname || "")
        if (status.permanent_email_retention_days) {
          setRetentionDays(status.permanent_email_retention_days)
        }
      } catch {
        // 忽略，继续渲染
      }
      const saved = localStorage.getItem(STORAGE_KEY)
      if (saved) {
        try {
          const parsed = JSON.parse(saved)
          setEmail(parsed.email)
          setToken(parsed.token)
        } catch {
          // 解析失败则回到未登录状态
        }
      }
      try {
        const data = await api.getDomains()
        // A wildcard ("*.example.com") is not a domain a permanent mailbox
        // can be created on: the sub-domain has to be chosen, which the
        // picker here does not do, and the server refuses the literal.
        const names = data.domains.filter((d) => !d.startsWith("*."))
        setDomains(names)
        if (names.length > 0) setSelectedDomain(names[0])
      } catch {
        // 忽略域名加载失败
      }
    })()
  }, [router])

  // The list, the polling and the reading of the mail (useInbox.ts). A new
  // token - signing in, or out - starts the list and the selection clean.
  const inbox = useInbox({ mailApi: api, token: token || null, onGone: handleGone })

  const handleCreate = async () => {
    if (working.current) return
    working.current = true
    setError("")
    setFormError(null)
    if (!username.trim()) {
      setFormError({ form: "create", text: t("mailbox.needUsername") })
      working.current = false
      return
    }
    setBusy(true)
    try {
      const data = await api.createPermanentAddress({
        username: username.trim(),
        domain: selectedDomain || undefined,
      })
      setCreated({ email: data.email, token: data.token })
      saveSession(data.email, data.token)
    } catch (e: any) {
      const text =
        e.status === 409
          ? t("mailbox.usernameTaken")
          : e.status === 429
            ? t("home.rateLimited")
            // The server refused the name itself: not 3-64 of letters, digits,
            // dots, hyphens and underscores (422 - its detail is a list of
            // errors, which was printed as "[object Object]"), or a name it
            // keeps for itself, or a length it is set to allow (400).
            : e.status === 422 || e.status === 400
              ? t("mailbox.usernameInvalid")
              // What else it says is a sentence for the operator (a limit that
              // was reached, custom names turned off).
              : typeof e.detail === "string"
                ? e.detail
                : t("mailbox.failedCreate")
      setFormError({ form: "create", text })
    } finally {
      setBusy(false)
      working.current = false
    }
  }

  const handleLogin = async () => {
    if (working.current) return
    working.current = true
    setError("")
    setFormError(null)
    const tok = loginToken.trim()
    if (!tok) {
      working.current = false
      return
    }
    setBusy(true)
    try {
      // 用一次真实请求验证令牌并取得邮箱地址
      const info = await api.getAddressInfo(tok)
      setLoginToken("")
      saveSession(info.email, tok)
    } catch {
      setFormError({ form: "login", text: t("mailbox.failedLogin") })
    } finally {
      setBusy(false)
      working.current = false
    }
  }

  return (
    <MailboxPageShell
      webHostname={webHostname}
      title={t("nav.permanentMailbox")}
      badge={inbox.unseen}
      error={error || undefined}
      fill={Boolean(token)}
      kind="permanent"
    >
      {token ? (
        /* 已登录：邮箱信息 + 收件箱 + 阅读区 */
        <>
          <AddressBar
            email={email}
            label={t("mailbox.title")}
            description={t("mailbox.retentionNote", { days: retentionDays })}
            expiryText={t("admin.neverExpires")}
            remainingMs={null}
            totalMs={null}
            autoRefresh={inbox.autoRefresh}
            onAutoRefreshChange={inbox.setAutoRefresh}
            polling={inbox.polling}
            footer={
              created ? (
                <Alert variant="warning" title={t("mailbox.createdNote")} className="w-full">
                  <div className="flex flex-wrap items-center gap-2">
                    {/* As high as the button beside it (36px): the box was
                        34, and the two stood 1px apart at the top and at the
                        bottom. The same where the token is shown below. */}
                    <code className="flex min-h-9 min-w-0 flex-1 items-center break-all rounded-md border bg-background px-3 py-1.5 font-mono text-xs">
                      {created.token}
                    </code>
                    <CopyButton variant="outline" size="sm" label={t("mailbox.copyToken")} value={created.token} />
                  </div>
                </Alert>
              ) : showToken ? (
                <div className="flex w-full flex-wrap items-center gap-2">
                  <code className="flex min-h-9 min-w-0 flex-1 items-center break-all rounded-md border bg-background px-3 py-1.5 font-mono text-xs">
                    {token}
                  </code>
                  <CopyButton variant="outline" size="sm" label={t("mailbox.copyToken")} value={token} />
                </div>
              ) : undefined
            }
          >
            <Button variant="outline" size="sm" className="rounded-full" onClick={() => setShowToken((v) => !v)}>
              <KeyRound className="h-4 w-4" aria-hidden />
              {showToken ? t("mailbox.hideToken") : t("mailbox.showToken")}
            </Button>
            <CopyButton value={email} label={t("home.copy")} size="sm" className="rounded-full" />
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setLeaving(true)}
              onPointerEnter={ConfirmDialog.preload}
              onFocus={ConfirmDialog.preload}
              className="rounded-full text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
            >
              <LogOut className="h-4 w-4" aria-hidden />
              {t("mailbox.logout")}
            </Button>
          </AddressBar>

          <InboxPanel label={t("home.inbox")} inbox={inbox} mailApi={api} token={token} />
          <ConfirmDialog
            open={leaving}
            onOpenChange={setLeaving}
            title={t("mailbox.logout")}
            description={t("mailbox.logoutConfirm")}
            confirmLabel={t("mailbox.logout")}
            cancelLabel={t("common.cancel")}
            onConfirm={logout}
          />
        </>
      ) : (
        /* 未登录：创建 / 登录 */
        <div className="mx-auto grid w-full max-w-4xl gap-6 pt-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,23rem)] lg:gap-10 lg:pt-6">
          <header className="animate-fade-up">
            <div className={cn("grid h-12 w-12 place-items-center rounded-xl", KIND_TILE)}>
              <InboxIcon className="h-6 w-6" aria-hidden />
            </div>
            <h1 className="mt-4 text-2xl font-semibold tracking-tight sm:text-3xl">{t("mailbox.title")}</h1>
            <p className="mt-2 max-w-xl leading-relaxed text-muted-foreground">{t("mailbox.desc")}</p>
            <ul className="mt-6 space-y-3">
              <Point icon={ShieldCheck} tone={6}>{t("mailbox.retentionNote", { days: retentionDays })}</Point>
              <Point icon={KeyRound} tone={1}>{t("mailbox.createdNote")}</Point>
            </ul>
          </header>

          <div className="space-y-4">
            <Card className="animate-fade-up [animation-delay:80ms]">
              <CardHeader>
                <CardTitle>{t("mailbox.createTitle")}</CardTitle>
                <CardDescription>{t("mailbox.retentionNote", { days: retentionDays })}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {formError?.form === "create" && (
                  <Alert variant="destructive" className="animate-fade-down">
                    {formError.text}
                  </Alert>
                )}
                <FormField label={t("mailbox.usernamePlaceholder")} htmlFor="permanent-username">
                  <AddressField
                    id="permanent-username"
                    placeholder={t("mailbox.usernamePlaceholder")}
                    value={username}
                    onChange={setUsername}
                    onSubmit={handleCreate}
                    domains={domains}
                    domain={selectedDomain}
                    onDomainChange={setSelectedDomain}
                    domainLabel={t("home.domainLabel")}
                    disabled={busy}
                  />
                </FormField>
                <Button onClick={handleCreate} className="w-full" loading={busy}>
                  {busy ? t("mailbox.creating") : t("mailbox.createBtn")}
                </Button>
              </CardContent>
            </Card>

            <Card className="animate-fade-up [animation-delay:160ms]">
              <CardHeader>
                <CardTitle>{t("mailbox.loginTitle")}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {formError?.form === "login" && (
                  <Alert variant="destructive" className="animate-fade-down">
                    {formError.text}
                  </Alert>
                )}
                <Input
                  placeholder={t("mailbox.tokenPlaceholder")}
                  aria-label={t("mailbox.tokenPlaceholder")}
                  value={loginToken}
                  onChange={(e) => setLoginToken(e.target.value)}
                  className="font-mono"
                  onKeyDown={(e) => {
                    // Not the Enter that ends an IME composition (Safari sends
                    // it as a plain one).
                    if (e.key !== "Enter" || e.nativeEvent.isComposing) return
                    e.preventDefault()
                    void handleLogin()
                  }}
                />
                <Button
                  onClick={handleLogin}
                  disabled={busy || !loginToken.trim()}
                  variant="outline"
                  className="w-full"
                  loading={busy}
                >
                  {t("mailbox.loginBtn")}
                </Button>
              </CardContent>
            </Card>
          </div>
        </div>
      )}
    </MailboxPageShell>
  )
}
