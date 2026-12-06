"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import type { EmailDetail, EmailSummary, InboxApi } from "@/lib/api"
import { useI18n } from "@/lib/i18n"
import { toast } from "@/lib/notify"

export const AUTO_REFRESH_INTERVAL = 15000 // 15 seconds
export const AUTO_REFRESH_SECONDS = AUTO_REFRESH_INTERVAL / 1000

// Newest first: the order of the list, wherever it is put together.
export const newestFirst = (a: EmailSummary, b: EmailSummary) =>
  new Date(b.received_at).getTime() - new Date(a.received_at).getTime()

// The same mail, field for field, its being read left out (that is looked
// at on its own).
function sameMail(a: EmailSummary, b: EmailSummary): boolean {
  return (
    a.subject === b.subject &&
    a.from_address === b.from_address &&
    a.to_address === b.to_address &&
    a.received_at === b.received_at &&
    a.has_attachments === b.has_attachments &&
    a.size_bytes === b.size_bytes
  )
}

// How many mails a page of the list holds (the first page is the newest 50,
// as it always was; "load more" takes the page after it).
export const PAGE_SIZE = 50

// Merge a poll's new messages into the existing list by id, keeping what is
// there for the mails that did not change: the old array itself when nothing
// did, so that the rows are not all rendered again on every 15s tick. (A
// poll asks "at or after the newest", so the newest mail came back every
// time as a new object, and with it a new array.) The list keeps at most
// `limit` mails: what is on screen, and the pages asked for.
export function mergeEmailLists(prev: EmailSummary[], incoming: EmailSummary[], limit = PAGE_SIZE): EmailSummary[] {
  let changed = false
  const byId = new Map(prev.map((e) => [e.id, e]))
  for (const e of incoming) {
    const known = byId.get(e.id)
    if (known && sameMail(known, e)) {
      // Read here, not (yet) on the server: it stays read.
      if (known.is_read && !e.is_read) continue
      if (known.is_read === e.is_read) continue
    }
    byId.set(e.id, e)
    changed = true
  }
  if (!changed) return prev
  return [...byId.values()].sort(newestFirst).slice(0, limit)
}

export interface UseInboxOptions {
  // The mailbox API to read through; its token decides whose mail this is.
  mailApi: InboxApi
  // Null until there is a mailbox. A new token starts the list and the
  // selection clean.
  token: string | null | undefined
  // The server no longer knows this mailbox (404 on its /info as well).
  onGone: () => void
  // While a mailbox lasts: the tick that finds its time up calls onExpired
  // right then, instead of waiting for the next refused request.
  expiresAt?: string | null
  onExpired?: () => void
}

// Everything one mailbox does: load the list, ask for new mail every 15
// seconds while the tab is in front, open and delete a mail, and tell a
// mailbox that is gone from the one that merely refused a request.
//
// The decisions here were made against a live service and are kept as they
// were; this file only collects them in one place for the three mailbox
// pages, which used to carry a copy each.
export function useInbox({ mailApi, token, onGone, expiresAt, onExpired }: UseInboxOptions) {
  const { t } = useI18n()
  const [emails, setEmails] = useState<EmailSummary[]>([])
  // Timestamp of the newest message already displayed; silent polls ask only
  // for messages at/after it instead of refetching the whole page.
  const latestReceivedRef = useRef("")
  // Every message the page has shown; one that is not in here arrived.
  const knownRef = useRef(new Set<string>())
  const tokenRef = useRef<string | null>(null)
  const [selectedEmail, setSelectedEmail] = useState<EmailDetail |null>(null)
  const [loading, setLoading] = useState(false)
  // Any request for the list is in flight, the quiet polls included: the
  // "live" switch breathes while it is.
  const [polling, setPolling] = useState(false)
  // A mail is being opened: the reading pane waits for it.
  const [opening, setOpening] = useState(false)
  // The last load of the list failed: said on the page, not only in the console.
  const [loadFailed, setLoadFailed] = useState(false)
  // What was searched for; the input may be ahead of it until Enter.
  const [searchQuery, setSearchQuery] = useState("")
  const [autoRefresh, setAutoRefresh] = useState(true)
  // Null until the first load, so the prerendered page carries no clock value.
  const [lastRefresh, setLastRefresh] = useState<Date | null>(null)
  const [viewMode, setViewMode] = useState<"plain" | "html">("html")
  // Messages that arrived while the page was open: shown as they come in.
  const [arrivedIds, setArrivedIds] = useState<ReadonlySet<string>>(() => new Set())
  // Arrived while nobody was looking and not opened yet: the number in the tab title.
  const [unseen, setUnseen] = useState(0)
  // The messages of the very first load, for their entrance (then cleared).
  const [staggerIds, setStaggerIds] = useState<ReadonlySet<string> | null>(null)
  // The number of the latest request for the list, and of the latest opening:
  // an answer that belongs to an earlier one is left alone (a slow search
  // arriving under text that was changed since, a poll landing in the middle
  // of a search, a second mail clicked before the first was shown).
  const listSeq = useRef(0)
  const openSeq = useRef(0)
  // A request for the list is on its way: the quiet polls wait for it.
  const inFlight = useRef(false)
  // "Load more": how many mails the list may hold (a page more for every
  // page asked for), whether the server has a next page, whether that one is
  // on its way, and how many mails are on screen (the page is counted from
  // it: the first 50 of the server's list, as far as this page knows).
  const limit = useRef(PAGE_SIZE)
  const count = useRef(0)
  count.current = emails.length
  const moreSeq = useRef(0)
  const moreInFlight = useRef(false)
  const [hasMore, setHasMore] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [moreFailed, setMoreFailed] = useState(false)

  // The current values for functions that outlive a render (timers, toasts).
  const live = useRef({ t, onGone, onExpired, search: "", open: (_email: EmailSummary) => {} })
  live.current.t = t
  live.current.search = searchQuery
  live.current.onGone = onGone
  live.current.onExpired = onExpired

  // A 404 can mean "this email is gone" as well as "the mailbox is gone".
  // Only a 404 on /info too proves the mailbox itself was removed.
  const confirmGone = useCallback(
    async (tok: string): Promise<boolean> => {
      try {
        await mailApi.getAddressInfo(tok)
        return false
      } catch (e: any) {
        return e?.status === 404
      }
    },
    [mailApi],
  )

  const noteArrival = useCallback((fresh: EmailSummary[]) => {
    const ids = fresh.map((e) => e.id)
    const { t: tr, open } = live.current
    setArrivedIds((prev) => new Set([...prev, ...ids]))
    window.setTimeout(() => {
      setArrivedIds((prev) => new Set([...prev].filter((id) => !ids.includes(id))))
    }, 3000)
    if (document.hidden || !document.hasFocus()) {
      // Seen when the visitor comes back; until then the tab title says so.
      setUnseen((n) => n + ids.length)
      return
    }
    toast(tr("ui.newMailArrived", { n: ids.length }), {
      description: fresh[0].subject || undefined,
      action: { label: tr("ui.viewMail"), onClick: () => open(fresh[0]) },
    })
  }, [])

  // Takes one page of the list beyond the first (see loadMore): notes what
  // it brought, lets the list hold a page more, and says whether anything in
  // it was new.
  const takePage = async (tok: string, page: number, search: string) => {
    const data = await mailApi.listEmails(tok, { page, per_page: PAGE_SIZE, search: search || undefined })
    const fresh = data.emails.some((e) => !knownRef.current.has(e.id))
    limit.current = PAGE_SIZE * (page + 1)
    setEmails((prev) => mergeEmailLists(prev, data.emails, limit.current))
    for (const e of data.emails) knownRef.current.add(e.id)
    return { data, fresh }
  }

  const fetchEmails = useCallback(
    async (silent = false, since?: string, search = searchQuery) => {
      const tok = tokenRef.current
      if (!tok) return
      // The next tick does the asking.
      if (silent && inFlight.current) return
      const mine = ++listSeq.current
      inFlight.current = true
      if (!silent) setLoading(true)
      setPolling(true)
      try {
        const incremental = !search && Boolean(since)
        const data = await mailApi.listEmails(tok, {
          per_page: 50,
          search: search || undefined,
          since: incremental ? since : undefined,
        })
        // Asked for by a request that has been superseded.
        if (tokenRef.current !== tok || listSeq.current !== mine) return
        const first = knownRef.current.size === 0
        if (incremental) {
          const fresh = data.emails.filter((e) => !knownRef.current.has(e.id))
          setEmails((prev) => mergeEmailLists(prev, data.emails, limit.current))
          if (fresh.length > 0) noteArrival(fresh)
        } else {
          // The whole list again (a refresh, a search): what was asked for
          // before is asked for again - the pages beyond the first.
          const wanted = limit.current
          setEmails(data.emails)
          knownRef.current = new Set(data.emails.map((e) => e.id))
          limit.current = PAGE_SIZE
          let more = data.has_next
          for (let page = 2; more && page * PAGE_SIZE <= wanted; page++) {
            const got = await takePage(tok, page, search)
            if (tokenRef.current !== tok || listSeq.current !== mine) return
            more = got.data.has_next && (got.fresh || got.data.emails.length === PAGE_SIZE)
          }
          setHasMore(more)
        }
        for (const e of data.emails) knownRef.current.add(e.id)
        if (first && !incremental && data.emails.length > 0) {
          setStaggerIds(new Set(data.emails.map((e) => e.id)))
          window.setTimeout(() => setStaggerIds(null), 1500)
        }
        const newest = data.emails.reduce(
          (latest, e) => (e.received_at > latest ? e.received_at : latest),
          latestReceivedRef.current,
        )
        latestReceivedRef.current = newest
        setLastRefresh(new Date())
        setLoadFailed(false)
      } catch (error: any) {
        if (tokenRef.current !== tok || listSeq.current !== mine) return
        // Said on the page: an inbox that cannot be read must not look empty.
        setLoadFailed(true)
        // 404 既可能是地址真的没了，也可能是代理/后端瞬间异常。先用 /info
        // 确认一次：只有服务器明确表示这个令牌不存在时才轮换，否则保留当前
        // 地址（避免因为一次误报丢掉已收到的邮件）。
        if (error.status === 404 && (await confirmGone(tok))) {
          // Still the same mailbox, and nothing else asked for since.
          if (tokenRef.current === tok && listSeq.current === mine) live.current.onGone()
        }
      } finally {
        // A superseded request leaves the flags to the one that superseded it.
        if (tokenRef.current === tok && listSeq.current === mine) {
          inFlight.current = false
          if (!silent) setLoading(false)
          setPolling(false)
        }
      }
    },
    [mailApi, searchQuery, confirmGone, noteArrival],
  )

  // First load; a new mailbox starts clean.
  useEffect(() => {
    tokenRef.current = token ?? null
    knownRef.current = new Set()
    latestReceivedRef.current = ""
    setEmails([])
    setSelectedEmail(null)
    setOpening(false)
    limit.current = PAGE_SIZE
    setHasMore(false)
    setMoreFailed(false)
    setLoadFailed(false)
    setLastRefresh(null)
    setArrivedIds(new Set())
    setUnseen(0)
    // The new list is not filtered by what was searched for in the old one.
    setSearchQuery("")
    // The first load is always for the whole list; fetchEmails is left out on purpose.
    if (token) fetchEmails(false, undefined, "")
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token])

  // Auto-refresh
  useEffect(() => {
    if (!token || !autoRefresh) return

    const tick = () => {
      // Background tabs do not need to poll; resume on the next visible tick.
      if (document.hidden) return
      // 到期瞬间主动轮换，不等接口报错
      if (expiresAt && new Date(expiresAt).getTime() <= Date.now()) {
        live.current.onExpired?.()
        return
      }
      fetchEmails(true, latestReceivedRef.current || undefined)
    }

    const interval = setInterval(tick, AUTO_REFRESH_INTERVAL)
    // A hidden tab's timers are throttled; refresh immediately when it becomes
    // visible instead of waiting for the next 15s tick.
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        setUnseen(0)
        tick()
      }
    }
    // Seen as well when the window is looked at again without having been
    // hidden: the page in view beside the form that was being filled in
    // counted its mail as unseen, and the number in the tab title never went.
    const onFocus = () => setUnseen(0)
    document.addEventListener("visibilitychange", onVisible)
    window.addEventListener("focus", onFocus)

    return () => {
      clearInterval(interval)
      document.removeEventListener("visibilitychange", onVisible)
      window.removeEventListener("focus", onFocus)
    }
  }, [token, autoRefresh, searchQuery, expiresAt, fetchEmails])

  const openEmail = useCallback(
    async (email: EmailSummary) => {
      const tok = tokenRef.current
      if (!tok) return
      const mine = ++openSeq.current
      setOpening(true)
      try {
        const detail = await mailApi.getEmail(tok, email.id)
        // Another mail was clicked meanwhile: that one is the one shown.
        if (tokenRef.current !== tok || openSeq.current !== mine) return
        setSelectedEmail(detail)
        // Seen from here on, whatever arrived while the window was not looked at.
        setUnseen(0)
        // Update the email in the list to mark as read
        setEmails((prev) => prev.map((e) => (e.id === email.id ? { ...e, is_read: true } : e)))
      } catch (error: any) {
        if (tokenRef.current !== tok || openSeq.current !== mine) return
        if (error.status === 404 && (await confirmGone(tok))) {
          if (tokenRef.current === tok) live.current.onGone()
        } else if (error.status === 404) {
          // The mail is gone and the mailbox is not: said, and its row goes.
          toast.error(live.current.t("home.failedToLoad"))
          setEmails((prev) => prev.filter((e) => e.id !== email.id))
        } else {
          toast.error(live.current.t("home.failedToLoad"))
        }
      } finally {
        if (tokenRef.current === tok && openSeq.current === mine) setOpening(false)
      }
    },
    [mailApi, confirmGone],
  )
  live.current.open = openEmail

  // Deletes without asking: the page asks first (a confirmation dialog).
  // Resolves true once the row may go (deleted, or already gone from the
  // server), false when the server refused.
  const deleteEmail = useCallback(
    async (emailId: string): Promise<boolean> => {
      const tok = tokenRef.current
      if (!tok) return false
      try {
        await mailApi.deleteEmail(tok, emailId)
      } catch (error: any) {
        if (error.status === 404) {
          // Gone with its mailbox, or already gone: the first is the page's
          // to handle, the second only leaves a stale row to drop.
          if (await confirmGone(tok)) live.current.onGone()
        } else {
          toast.error(live.current.t("home.failedToDelete"))
          return false
        }
      }
      if (tokenRef.current !== tok) return true
      setEmails((prev) => prev.filter((e) => e.id !== emailId))
      setSelectedEmail((cur) => (cur?.id === emailId ? null : cur))
      return true
    },
    [mailApi, confirmGone],
  )

  // The page after what is on screen. It starts at or before the end of
  // what is on screen (counted from the mails there are), so it overlaps:
  // a mail that arrived or was deleted meanwhile may come twice - the merge
  // by id leaves one out - but none is left out. A page with nothing new
  // means the overlap was the whole page: the next one is taken then.
  const loadMore = useCallback(async () => {
    const tok = tokenRef.current
    if (!tok || moreInFlight.current) return
    const mine = ++moreSeq.current
    moreInFlight.current = true
    setLoadingMore(true)
    setMoreFailed(false)
    let page = Math.floor(count.current / PAGE_SIZE) + 1
    try {
      for (let taken = 0; taken < 5; taken++) {
        const got = await takePage(tok, page, live.current.search)
        if (tokenRef.current !== tok || moreSeq.current !== mine) return
        setHasMore(got.data.has_next)
        if (!got.data.has_next || got.fresh) break
        page += 1
      }
    } catch {
      if (tokenRef.current !== tok || moreSeq.current !== mine) return
      setMoreFailed(true)
    } finally {
      if (tokenRef.current === tok && moreSeq.current === mine) {
        moreInFlight.current = false
        setLoadingMore(false)
      }
    }
  }, [mailApi])

  // Search now, for this text: Enter, the button, or clearing the field (a
  // clear must not wait for the state update to re-render first).
  const runSearch = useCallback(
    (text: string) => {
      setSearchQuery(text)
      fetchEmails(false, undefined, text)
    },
    [fetchEmails],
  )

  const unreadCount = emails.reduce((n, e) => n + (e.is_read ? 0 : 1), 0)

  return {
    emails,
    selectedEmail,
    loading,
    polling,
    opening,
    loadFailed,
    searchQuery,
    autoRefresh,
    setAutoRefresh,
    lastRefresh,
    viewMode,
    setViewMode,
    arrivedIds,
    unseen,
    staggerIds,
    unreadCount,
    hasMore,
    loadingMore,
    moreFailed,
    loadMore,
    refresh: useCallback(() => fetchEmails(), [fetchEmails]),
    runSearch,
    openEmail,
    deleteEmail,
    closeEmail: useCallback(() => setSelectedEmail(null), []),
  }
}
