"use client"

import { useEffect, useRef, useState, type ReactNode } from "react"
import { useRouter } from "next/navigation"
import { Globe, KeyRound, Plus, Timer, Trash2, TriangleAlert } from "lucide-react"
import { AddressBar } from "@/components/inbox/address-bar"
import { InboxPanel } from "@/components/inbox/inbox-panel"
import { MailboxPageShell } from "@/components/inbox/page-shell"
import { KIND_TILE, toneOf } from "@/components/tones"
import { Alert } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import { FormField } from "@/components/ui/field"
import { IconButton } from "@/components/ui/icon-button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Picker, type PickerOption } from "@/components/ui/picker"
import {
  api,
  getShortAddressInfo,
  shortApi,
  type ShortAddressResponse,
  type ShortChoice,
  type ShortPublicCategory,
} from "@/lib/api"
import { formatDuration } from "@/lib/format"
import { useCountdown } from "@/hooks/use-countdown"
import { useInbox } from "@/hooks/use-inbox"
import { useReturnFocus } from "@/hooks/use-return-focus"
import { useI18n } from "@/lib/i18n"
import { cn } from "@/lib/utils"

// This page's own session slot: it never reads or writes the ones the
// temp/permanent mailbox pages use.
const STORAGE_KEY = "wgtempemail_short"

interface Session {
  email: string
  token: string
  domain: string
  expires_at: string
}

// The queue decides which domain; a visitor may narrow it to a category or a
// suffix, never name one. Shown when there is something to choose: the
// categories /status lists, each with its suffixes, then the domains in no
// category. The value is the request's choice: "" for the whole pool,
// "c:<category>", "s:<suffix>" or "u:" for the domains in no category.
function PickSelect({
  id,
  value,
  onValueChange,
  choices,
  outside,
  disabled,
}: {
  id?: string
  value: string
  onValueChange: (value: string) => void
  choices: ShortPublicCategory[]
  outside: boolean
  disabled?: boolean
}) {
  const { t } = useI18n()
  const options: PickerOption[] = [
    { value: "any", label: t("short.pickAny") },
    ...choices.flatMap((item): PickerOption[] => [
      { value: `c:${item.name}`, label: t("short.pickCategory", { name: item.name }), group: item.name },
      ...item.suffixes.map((suffix): PickerOption => ({ value: `s:${suffix}`, label: suffix, group: item.name })),
    ]),
    ...(outside ? [{ value: "u:", label: t("short.pickUncategorized") }] : []),
  ]
  return (
    <Picker
      id={id}
      label={t("short.pickLabel")}
      value={value || "any"}
      onValueChange={(next) => onValueChange(next === "any" ? "" : next)}
      options={options}
      disabled={disabled}
      className="h-9 w-full sm:w-80"
    />
  )
}

// One of the three things that are different about these mailboxes. The tile
// is in the tint of what it says (tones.ts).
function Point({ icon: Icon, tone, children }: { icon: typeof Globe; tone: number; children: ReactNode }) {
  return (
    <li className="flex gap-3 text-sm">
      <span className={cn("grid h-8 w-8 shrink-0 place-items-center rounded-lg", toneOf(tone))}>
        <Icon className="h-4 w-4" aria-hidden />
      </span>
      <span className="pt-[5px] leading-relaxed text-muted-foreground">{children}</span>
    </li>
  )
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
  const [pick, setPick] = useState("")
  const [webHostname, setWebHostname] = useState("")
  const [busy, setBusy] = useState(false)
  // The same, for two calls in the same instant (Enter twice, before the
  // page had drawn the busy button).
  const working = useRef(false)
  const [error, setError] = useState("")
  // What one of the two forms has to say, shown in that form: on a phone
  // they are a screen below the top of the page.
  const [formError, setFormError] = useState<{ form: "create" | "login"; text: string } | null>(null)
  const [loginToken, setLoginToken] = useState("")
  // "Delete this mailbox and all its mail?" is being asked.
  const [confirmDelete, setConfirmDelete] = useState(false)
  // "Take a new mailbox?" is being asked while one is open: the token of the
  // open one goes, and with it the way back in.
  const [confirmNew, setConfirmNew] = useState(false)

  const forget = () => {
    try {
      localStorage.removeItem(STORAGE_KEY)
    } catch (e) {
      console.error("Failed to remove the saved mailbox", e)
    }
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

  // What was saved is read first, before anything is asked for: a visitor
  // whose network is slow saw the page of one who has no mailbox until two
  // answers had come.
  const restore = () => {
    let saved: string | null = null
    try {
      saved = localStorage.getItem(STORAGE_KEY)
    } catch (e) {
      console.error("Failed to read the saved mailbox", e)
      return
    }
    if (!saved) return
    try {
      const parsed = JSON.parse(saved) as Session
      if (parsed?.token && new Date(parsed.expires_at).getTime() > Date.now()) {
        setSession(parsed)
      } else {
        forget()
      }
    } catch {
      forget()
    }
  }

  useEffect(() => {
    ;(async () => {
      restore()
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
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router])

  // A mailbox that expired while the page was open is dropped right away.
  useEffect(() => {
    if (!session) return
    const dropIfExpired = () => {
      if (new Date(session.expires_at).getTime() <= Date.now()) forget()
    }
    dropIfExpired()
    const timer = setInterval(dropIfExpired, 30000)
    return () => clearInterval(timer)
    // forget only clears the slot and the state; it is not a dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
  const hasChoices = choices.length > 0 || outside

  const handleCreate = async () => {
    if (working.current) return
    working.current = true
    setError("")
    setFormError(null)
    // Said in the form it is about.
    const fail = (text: string) => setFormError({ form: "create", text })
    setBusy(true)
    try {
      const data: ShortAddressResponse = await shortApi.createAddress(choiceOf(currentPick))
      const next: Session = {
        email: data.email,
        token: data.token,
        domain: data.domain,
        expires_at: data.expires_at,
      }
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
      } catch (e) {
        // Kept for this visit only.
        console.error("Failed to save the mailbox", e)
      }
      setSession(next)
    } catch (e: any) {
      // The queue explains itself: how long to wait, or that no domain is
      // ready; of a choice it also says which category or suffix.
      const refusal = e.refusal
      const target = refusal?.category
        ? t("short.pickCategoryTarget", { name: refusal.category })
        : refusal?.suffix
      if (refusal?.code === "quota_exhausted") {
        fail(
          refusal.uncategorized
            ? t("short.pickUncategorizedQuotaExhausted", { sec: refusal.retry_after })
            : target
              ? t("short.pickQuotaExhausted", { target, sec: refusal.retry_after })
              : t("short.quotaExhausted", { sec: refusal.retry_after }),
        )
      } else if (refusal?.code === "pool_empty") {
        fail(
          refusal.uncategorized
            ? t("short.pickUncategorizedPoolEmpty")
            : target
              ? t("short.pickPoolEmpty", { target })
              : t("short.poolEmpty"),
        )
        // What was chosen may be gone: offer what there is now.
        if (target || refusal.uncategorized) void loadStatus()
      } else if (e.status === 403) {
        fail(t("short.creationDisabled"))
      } else if (e.status === 429) {
        fail(t("home.rateLimited"))
      } else {
        fail(t("short.createFailed"))
      }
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
    const token = loginToken.trim()
    if (!token) {
      working.current = false
      return
    }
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
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
      } catch (e) {
        // Kept for this visit only.
        console.error("Failed to save the mailbox", e)
      }
      setSession(next)
    } catch {
      setFormError({ form: "login", text: t("short.loginFailed") })
    } finally {
      setBusy(false)
      working.current = false
    }
  }

  const handleDeleteMailbox = async () => {
    setConfirmDelete(false)
    if (!session) return
    setError("")
    try {
      await shortApi.deleteMailbox(session.token)
      forget()
    } catch (e: any) {
      if (e.status === 404) forget()
      else setError(t("short.deleteFailed"))
    }
  }

  // The list, the polling and the reading of the mail (useInbox.ts).
  const inbox = useInbox({ mailApi: shortApi, token: session?.token, onGone: forget })

  // Answered with "delete" when asked about the mailbox itself: it is gone,
  // and with it the address bar and its buttons, so the focus goes to the
  // create button of the page a visitor without a mailbox sees.
  const mailboxDeleted = useRef(false)
  const afterDelete = useReturnFocus(confirmDelete, () => {
    if (!mailboxDeleted.current) return null
    mailboxDeleted.current = false
    return document.querySelector<HTMLElement>('main button:not([role="combobox"])')
  })

  // How much of the mailbox's time is left; nothing until the page has
  // started, so that the prerendered HTML carries no clock value.
  const remaining = useCountdown(session?.expires_at)
  const remainingMs = remaining === null ? null : Math.max(0, remaining)

  return (
    <MailboxPageShell
      webHostname={webHostname}
      title={t("nav.shortMailbox")}
      badge={inbox.unseen}
      error={error || undefined}
      fill={Boolean(session)}
      kind="short"
    >
      {session ? (
        <>
          <AddressBar
            email={session.email}
            label={t("short.title")}
            description={`${t("short.domain")}: ${session.domain}`}
            expiryText={
              remainingMs === null ? null : t("short.expiresIn", { time: formatDuration(remainingMs) })
            }
            remainingMs={remainingMs}
            totalMs={lifetimeHours * 3600000}
            autoRefresh={inbox.autoRefresh}
            onAutoRefreshChange={inbox.setAutoRefresh}
            polling={inbox.polling}
            footer={
              hasChoices ? (
                <>
                  {/* What the domain of the next mailbox is picked from: the
                      name of the picker beside it, on its line (above it on a
                      phone, where the picker takes the whole width). Above
                      it, with the rest of the row empty, it was a form that
                      looked cut off. */}
                  <Label htmlFor="short-pick" className="w-full sm:w-auto">
                    {t("short.pickLabel")}
                  </Label>
                  <PickSelect
                    id="short-pick"
                    value={currentPick}
                    onValueChange={setPick}
                    choices={choices}
                    outside={outside}
                    disabled={busy}
                  />
                </>
              ) : undefined
            }
          >
            <Button
              variant="outline"
              size="sm"
              className="rounded-full"
              onClick={() => setConfirmNew(true)}
              loading={busy}
              onPointerEnter={ConfirmDialog.preload}
              onFocus={ConfirmDialog.preload}
            >
              {!busy && <Plus className="h-4 w-4" aria-hidden />}
              {t("short.newMailbox")}
            </Button>
            <IconButton
              label={t("short.deleteMailbox")}
              tipSide="bottom"
              onClick={() => setConfirmDelete(true)}
              onPointerEnter={ConfirmDialog.preload}
              onFocus={ConfirmDialog.preload}
              className="rounded-full hover:bg-destructive/10 hover:text-destructive"
            >
              <Trash2 className="h-4 w-4" />
            </IconButton>
          </AddressBar>

          <InboxPanel label={t("home.inbox")} inbox={inbox} mailApi={shortApi} token={session.token} />
        </>
      ) : (
        <div className="mx-auto grid w-full max-w-4xl gap-6 pt-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,23rem)] lg:gap-10 lg:pt-6">
          {/* What is different about these mailboxes: each is an address on
              a domain of its own. */}
          <header className="animate-fade-up">
            <div className={cn("grid h-12 w-12 place-items-center rounded-xl", KIND_TILE)}>
              <Globe className="h-6 w-6" aria-hidden />
            </div>
            <h1 className="mt-4 text-2xl font-semibold tracking-tight sm:text-3xl">{t("short.title")}</h1>
            <p className="mt-2 max-w-xl leading-relaxed text-muted-foreground">{t("short.desc")}</p>
            <ul className="mt-6 space-y-3">
              <Point icon={Timer} tone={5}>{t("short.lifetimeNote", { hours: lifetimeHours })}</Point>
              <Point icon={Globe} tone={7}>{t("short.introQueue")}</Point>
              <Point icon={KeyRound} tone={1}>{t("short.tokenNote")}</Point>
            </ul>
          </header>

          <div className="space-y-4">
            <Card className="animate-fade-up [animation-delay:80ms]">
              <CardHeader>
                <CardTitle>{t("short.createTitle")}</CardTitle>
                <CardDescription>{t("short.lifetimeNote", { hours: lifetimeHours })}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                {formError?.form === "create" && (
                  <Alert variant="destructive" className="animate-fade-down">
                    {formError.text}
                  </Alert>
                )}
                {hasChoices && (
                  <FormField label={t("short.pickLabel")} htmlFor="short-pick" description={t("short.pickHint")}>
                    <PickSelect
                      id="short-pick"
                      value={currentPick}
                      onValueChange={setPick}
                      choices={choices}
                      outside={outside}
                      disabled={busy}
                    />
                  </FormField>
                )}
                <Button className="w-full" onClick={handleCreate} loading={busy}>
                  {!busy && <Plus className="h-4 w-4" aria-hidden />}
                  {busy ? t("short.creating") : t("short.createBtn")}
                </Button>
                <p className="flex gap-1.5 text-xs leading-relaxed text-muted-foreground">
                  <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" aria-hidden />
                  {t("short.tokenNote")}
                </p>
              </CardContent>
            </Card>

            <Card className="animate-fade-up [animation-delay:160ms]">
              <CardHeader>
                <CardTitle>{t("short.loginTitle")}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {formError?.form === "login" && (
                  <Alert variant="destructive" className="animate-fade-down">
                    {formError.text}
                  </Alert>
                )}
                <Input
                  placeholder={t("short.tokenPlaceholder")}
                  aria-label={t("short.tokenPlaceholder")}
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
                  {t("short.loginBtn")}
                </Button>
              </CardContent>
            </Card>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirmNew}
        onOpenChange={setConfirmNew}
        title={t("short.newMailbox")}
        description={t("short.newMailboxConfirm")}
        confirmLabel={t("short.newMailbox")}
        cancelLabel={t("common.cancel")}
        onConfirm={() => {
          setConfirmNew(false)
          void handleCreate()
        }}
      />
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={t("short.deleteMailbox")}
        description={t("short.deleteConfirm")}
        confirmLabel={t("short.deleteMailbox")}
        cancelLabel={t("common.cancel")}
        onConfirm={() => {
          mailboxDeleted.current = true
          void handleDeleteMailbox()
        }}
        onCloseAutoFocus={afterDelete}
      />
    </MailboxPageShell>
  )
}
