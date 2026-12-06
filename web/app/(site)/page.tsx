"use client"

import { useEffect, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { Plus } from "lucide-react"
import { AddressBar } from "@/components/inbox/address-bar"
import { InboxPanel } from "@/components/inbox/inbox-panel"
import { NewAddressDialog } from "@/components/inbox/new-address-dialog"
import { MailboxPageShell } from "@/components/inbox/page-shell"
import { Alert } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { CopyButton } from "@/components/ui/copy-button"
import { Skeleton } from "@/components/ui/skeleton"
import { api, type AddressResponse } from "@/lib/api"
import { formatDuration } from "@/lib/format"
import { useCountdown } from "@/hooks/use-countdown"
import { useInbox } from "@/hooks/use-inbox"
import { useI18n } from "@/lib/i18n"
import { toast } from "@/lib/notify"
import { setSiteHostname } from "@/lib/site-hostname"

const STORAGE_KEY = "mailbucket_address"

const SUBDOMAIN_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/

// Where storage is refused (a private mode that allows none) there is
// nothing to take out.
function forget(key: string) {
  try {
    localStorage.removeItem(key)
  } catch (e) {
    console.error("Failed to remove the saved address", e)
  }
}

function randomSubdomain() {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789"
  const buf = new Uint32Array(6)
  crypto.getRandomValues(buf)
  return Array.from(buf, (n) => chars[n % chars.length]).join("")
}

// While the first address is being made: a placeholder, or - if that failed -
// what happened and a way to try again.
function PendingAddress({ failed, onRetry }: { failed: boolean; onRetry: () => void }) {
  const { t } = useI18n()
  if (failed) {
    return (
      <Alert variant="destructive" title={t("home.failedToCreate")} className="animate-fade-in">
        <Button variant="outline" size="sm" onClick={onRetry}>
          {t("home.retry")}
        </Button>
      </Alert>
    )
  }
  return (
    <section aria-busy className="rounded-xl border bg-card p-5 shadow-card">
      <Skeleton className="h-3 w-32" />
      <Skeleton className="mt-3 h-7 w-2/3 max-w-sm" />
    </section>
  )
}

export default function Home() {
  const router = useRouter()
  const { t } = useI18n()
  const [address, setAddress] = useState<AddressResponse | null>(null)
  const [customUsername, setCustomUsername] = useState("")
  const [selectedDomain, setSelectedDomain] = useState<string>("")
  // Wildcard domains ("*.jsip.us") accept any sub-domain: the picker adds an
  // input for it and the address is created on "<sub>.<base>".
  const [subdomain, setSubdomain] = useState<string>("")
  const [domains, setDomains] = useState<string[]>([])
  const [creating, setCreating] = useState(false)
  const [createFailed, setCreateFailed] = useState(false)
  const [showNewEmailDialog, setShowNewEmailDialog] = useState(false)

  const selectedIsWildcard = selectedDomain.startsWith("*.")
  const selectedBase = selectedIsWildcard ? selectedDomain.slice(2) : selectedDomain
  const subdomainValid = !selectedIsWildcard || SUBDOMAIN_RE.test(subdomain)
  const effectiveDomain = selectedIsWildcard
    ? subdomain
      ? `${subdomain}.${selectedBase}`
      : ""
    : selectedDomain

  // 首次访问：未完成初始化向导时跳转到 /setup
  useEffect(() => {
    ;(async () => {
      try {
        const status = await api.getSetupStatus()
        if (!status.initialized) {
          router.replace("/setup")
          return
        }
        setSiteHostname(status.web_hostname || "")
      } catch (e) {
        console.error("Failed to check setup status", e)
      }
      initInbox()
    })()
  }, [])

  const initInbox = () => {
    // Read before anything else is asked for: where it throws the page stood
    // on its skeleton for good.
    let saved: string | null = null
    try {
      saved = localStorage.getItem(STORAGE_KEY)
    } catch (e) {
      console.error("Failed to read the saved address", e)
    }
    if (saved) {
      try {
        const parsed = JSON.parse(saved)
        // 本地先判过期：已过期就直接清理并换新地址，避免出现负倒计时
        if (new Date(parsed.expires_at).getTime() <= Date.now()) {
          forget(STORAGE_KEY)
          createNewAddress(parsed.email)
          fetchDomains()
          return
        }
        setAddress(parsed)
      } catch (e) {
        console.error("Failed to parse saved address", e)
        // If parsing fails, create a new address
        createNewAddress()
      }
    } else {
      // No saved address, create a new random one
      createNewAddress()
    }
    fetchDomains()
  }

  const fetchDomains = async () => {
    try {
      const data = await api.getDomains()
      setDomains(data.domains)
      if (data.domains.length > 0) {
        setSelectedDomain(data.domains[0])
        if (data.domains[0].startsWith("*.")) setSubdomain(randomSubdomain())
      }
    } catch (error) {
      console.error("Failed to fetch domains", error)
    }
  }

  // Makes the next address. True when there is one: with oldEmail it is the
  // rotation of a mailbox whose time is up (which the message then says).
  const createNewAddress = async (oldEmail?: string): Promise<boolean> => {
    setCreating(true)
    setCreateFailed(false)
    try {
      const payload: { username?: string; domain?: string } = {}

      // Always include domain if one is selected (wildcards are resolved to
      // the concrete sub-domain the user typed / the generated one).
      const subdomainUsable = !selectedIsWildcard || subdomainValid
      if (!subdomainUsable && !oldEmail) {
        toast.error(t("home.subdomainInvalid"))
        return false
      }
      if (subdomainUsable && effectiveDomain) {
        payload.domain = effectiveDomain
      }

      // Include username if provided. A rotation is a random address: what
      // stands in the dialog for the next one (a name half typed) is not
      // taken along, and a taken name kept the rotation failing.
      if (customUsername && !oldEmail) {
        payload.username = customUsername
      }

      const data = await api.createAddress(payload)
      setAddress(data)
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(data))
      } catch (e) {
        // Kept for this visit only.
        console.error("Failed to save the address", e)
      }
      setCustomUsername("")
      setShowNewEmailDialog(false)

      // Show expiry message if this is an auto-rotation
      if (oldEmail) {
        toast(t("home.expiredNewAddress", { old: oldEmail, new: data.email }), { duration: 12000 })
      }
      return true
    } catch (error: any) {
      console.error("Failed to create address", error)
      setCreateFailed(true)
      if (error.status === 409) {
        toast.error(t("home.usernameTaken"))
      } else if (error.status === 429) {
        // 限流是按 IP 计的：共享出口 IP（公司/移动网络）或短时间多次刷新都可能触发
        toast.error(t("home.rateLimited"))
      } else {
        toast.error(t("home.failedToCreate"))
      }
      return false
    } finally {
      setCreating(false)
    }
  }

  // A mailbox whose time is up (or that the server no longer knows) gives way
  // to a new one.
  //
  // One rotation at a time: the tick that finds the time up and the list
  // that gets a 404 both ask for one. And after one that failed there is no
  // other by itself for a while, twice as long each time (a minute, then two,
  // up to fifteen): there was a request and an error message at every tick,
  // for as long as the tab stayed open.
  const rotating = useRef(false)
  const failures = useRef(0)
  const retryAt = useRef(0)

  const handleExpiredAddress = async () => {
    const oldEmail = address?.email
    if (!oldEmail || rotating.current || Date.now() < retryAt.current) return
    rotating.current = true
    try {
      if (await createNewAddress(oldEmail)) failures.current = 0
      else retryAt.current = Date.now() + Math.min(60000 * 2 ** failures.current++, 15 * 60000)
    } finally {
      rotating.current = false
    }
  }

  // The list, the polling and the reading of the mail. Everything that was
  // decided about them over time lives in the hook.
  const inbox = useInbox({
    mailApi: api,
    token: address?.token,
    expiresAt: address?.expires_at,
    onGone: handleExpiredAddress,
    onExpired: handleExpiredAddress,
  })

  const remaining = useCountdown(address?.expires_at)
  const remainingMs = remaining === null ? null : Math.max(0, remaining)
  const expiryText =
    !address || remainingMs === null
      ? null
      : remainingMs <= 0
        ? t("home.expiredNow")
        : t("home.expiresIn", { time: formatDuration(remainingMs) })
  const lifetimeMs = address
    ? new Date(address.expires_at).getTime() - new Date(address.created_at).getTime()
    : null

  return (
    <MailboxPageShell title={t("nav.tempMailbox")} badge={inbox.unseen} fill>
      {address ? (
        <AddressBar
          email={address.email}
          label={t("home.yourTempEmail")}
          // One line on what this mailbox is, as the other two have: the
          // card is then as high on each of the three pages.
          description={t("home.addressDesc")}
          expiryText={expiryText}
          remainingMs={remainingMs}
          totalMs={lifetimeMs}
          autoRefresh={inbox.autoRefresh}
          onAutoRefreshChange={inbox.setAutoRefresh}
          polling={inbox.polling}
        >
          <CopyButton value={address.email} label={t("home.copy")} size="sm" className="rounded-full" />
          <Button
            size="sm"
            className="rounded-full"
            onClick={() => setShowNewEmailDialog(true)}
            onPointerEnter={NewAddressDialog.preload}
            onFocus={NewAddressDialog.preload}
          >
            <Plus className="h-4 w-4" aria-hidden />
            {t("home.newEmail")}
          </Button>
        </AddressBar>
      ) : (
        <PendingAddress failed={createFailed} onRetry={() => createNewAddress()} />
      )}

      <InboxPanel
        label={t("home.inbox")}
        inbox={inbox}
        mailApi={api}
        token={address?.token ?? null}
        address={address?.email}
        pending={!address}
      />

      <NewAddressDialog
        open={showNewEmailDialog}
        onOpenChange={setShowNewEmailDialog}
        domains={domains}
        selectedDomain={selectedDomain}
        onSelectDomain={(domain) => {
          setSelectedDomain(domain)
          if (domain.startsWith("*.") && !subdomain) {
            setSubdomain(randomSubdomain())
          }
        }}
        username={customUsername}
        onUsernameChange={setCustomUsername}
        subdomain={subdomain}
        onSubdomainChange={setSubdomain}
        subdomainInvalid={selectedIsWildcard && !subdomainValid}
        creating={creating}
        onCreate={() => createNewAddress()}
      />
    </MailboxPageShell>
  )
}
