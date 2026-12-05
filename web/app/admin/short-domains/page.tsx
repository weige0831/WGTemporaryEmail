"use client"

import { useEffect, useRef, useState } from "react"
import {
  TriangleAlert,
  ArrowDown,
  ArrowUp,
  Globe,
  Layers,
  ListPlus,
  Plus,
  RefreshCw,
  Search,
  Tags,
  Trash2,
  X,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import {
  adminApi,
  ApiError,
  formatDateTime,
  SHORT_DEFAULT_CATEGORIES,
  SHORT_SETTINGS_DEFAULTS,
  shortAdminApi,
  type AdminShortMailboxDetail,
  type ShortAddResult,
  type ShortCategory,
  type ShortDomain,
  type ShortDomainList,
  type ShortDomainStatus,
  type ShortMailboxList,
  type ShortStats,
} from "@/lib/admin-api"
import { useI18n } from "@/lib/i18n"

const PER_PAGE = 50
// The server takes this many names in one request, so thousands of domains
// are imported in a single call rather than one per line.
const MAX_BULK = 5000
const STATUSES: ShortDomainStatus[] = ["ready", "pending", "mx_failed", "disabled"]
const STATUS_LABEL: Record<ShortDomainStatus, string> = {
  ready: "admin.shortStatusReady",
  pending: "admin.shortStatusPending",
  mx_failed: "admin.shortStatusMxFailed",
  disabled: "admin.shortStatusDisabled",
}
const STATS_REFRESH_MS = 15000
// The list is searched after a pause in typing; Enter and the button do not wait.
const SEARCH_DELAY_MS = 350
// fetch has no timeout of its own: without one, a request that is never
// answered leaves the list waiting for good.
const REQUEST_TIMEOUT_MS = 30000
// Value of the category select for the domains that belong to no category.
const NO_CATEGORY = "other"

type SettingKey = keyof typeof SHORT_SETTINGS_DEFAULTS
type SettingValue = string | boolean

// What the list shows. One object, so that a change is fetched together with
// the values it was made for.
type Filters = {
  page: number
  status: "" | ShortDomainStatus
  // Text the domain name has to contain.
  search: string
  // The search text is the whole domain name ("only this domain" of a row).
  exact: boolean
  // A category name, NO_CATEGORY, or "" for every domain.
  category: string
  // A suffix the domain name has to end with.
  suffix: string
}
const NO_FILTERS: Filters = { page: 1, status: "", search: "", exact: false, category: "", suffix: "" }

// A category while it is edited: the suffixes as typed.
type CategoryRow = { name: string; suffixes: string }

// What a suffix of a category may look like (the server checks the same).
const SUFFIX_RE = /^(?=.*[a-z0-9])[a-z0-9.-]{1,63}$/

const INT_SETTINGS: { key: SettingKey; labelKey: string; min: number; max: number }[] = [
  { key: "address_lifetime_hours", labelKey: "admin.shortSettingLifetime", min: 1, max: 720 },
  { key: "mx_check_minutes", labelKey: "admin.shortSettingMxCheck", min: 5, max: 1440 },
  { key: "takes_per_domain_per_minute", labelKey: "admin.shortSettingTakes", min: 1, max: 20 },
  { key: "create_per_minute", labelKey: "admin.shortSettingCreateLimit", min: 0, max: 100000 },
  { key: "read_per_minute", labelKey: "admin.shortSettingReadLimit", min: 0, max: 100000 },
  { key: "max_storage_mb", labelKey: "admin.shortSettingStorage", min: 0, max: 10000000 },
]

// Names and suffixes may arrive one per line, or comma/semicolon/space separated.
function splitNames(text: string): string[] {
  return text.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean)
}

// The edited rows as they are saved, or null when one of them is not a
// category: a unique name without whitespace, and at least one suffix.
function parseCategories(rows: CategoryRow[]): ShortCategory[] | null {
  const names = new Set<string>()
  const out: ShortCategory[] = []
  for (const row of rows) {
    const name = row.name.trim()
    const suffixes = [...new Set(splitNames(row.suffixes).map((s) => s.trim().toLowerCase()))]
    if (!name || name.split(/\s+/).length > 1 || names.has(name)) return null
    if (suffixes.length === 0 || suffixes.some((s) => !SUFFIX_RE.test(s))) return null
    names.add(name)
    out.push({ name, suffixes })
  }
  return out
}

// Rejects with `message` when `work` has not answered after `ms`.
function withTimeout<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new ApiError(0, message)), ms)
    work.then(
      (value) => { window.clearTimeout(timer); resolve(value) },
      (error) => { window.clearTimeout(timer); reject(error) },
    )
  })
}

export default function AdminShortDomains() {
  const { t } = useI18n()
  const [stats, setStats] = useState<ShortStats | null>(null)
  const [data, setData] = useState<ShortDomainList | null>(null)
  // The filters of the list on screen.
  const [filters, setFilters] = useState<Filters>(NO_FILTERS)
  // What is in the search box; it becomes a filter once submitted.
  const [searchInput, setSearchInput] = useState("")
  // True from the start: with false, "No domains yet" was in the HTML the
  // page starts with, before anything had been asked for.
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  // The module's tables come from a migration; when the server says that
  // they are missing, that deserves the fix rather than "server error".
  const [needsMigration, setNeedsMigration] = useState(false)

  const [newDomain, setNewDomain] = useState("")
  const [adding, setAdding] = useState(false)
  const [bulkText, setBulkText] = useState("")
  const [bulkBusy, setBulkBusy] = useState(false)
  const [addResult, setAddResult] = useState<ShortAddResult | null>(null)
  const [busyId, setBusyId] = useState<number | null>(null)
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [batchBusy, setBatchBusy] = useState(false)

  const [settings, setSettings] = useState<Partial<Record<SettingKey, SettingValue>>>({})
  // The resolvers the MX check asks, as typed: IP addresses, separated by
  // spaces or commas. Saved as a list (shortmail.mx_nameservers).
  const [resolvers, setResolvers] = useState("")
  const [saving, setSaving] = useState(false)
  // Whether the settings were had: without them the card is empty, and
  // saving would send the defaults as if they were the operator's.
  const [settingsLoaded, setSettingsLoaded] = useState(false)
  const [settingsError, setSettingsError] = useState("")

  const [categoryRows, setCategoryRows] = useState<CategoryRow[]>([])
  const [savingCategories, setSavingCategories] = useState(false)
  // The rows as they were loaded or last saved: what differs from this is an
  // edit, and only an edit is sent.
  const rowsSaved = useRef("")

  const [mailboxQuery, setMailboxQuery] = useState("")
  const [mailboxes, setMailboxes] = useState<ShortMailboxList | null>(null)
  const [mailboxSearching, setMailboxSearching] = useState(false)
  const [mailboxDetail, setMailboxDetail] = useState<AdminShortMailboxDetail | null>(null)

  const describe = (e: unknown): string => {
    if (e instanceof ApiError) {
      // Only the module's own word that its tables are missing (the first
      // words of what it says) is the migration. Any 503 was taken as it: a
      // transient one - the proxy during a deploy - left the notice for good.
      if (e.status === 503 && e.said?.startsWith("Short-domain module is not installed")) {
        setNeedsMigration(true)
        return t("admin.shortNeedsMigration")
      }
      return e.message
    }
    return t("admin.loadFailed")
  }

  const fetchStats = async () => {
    try {
      setStats(await shortAdminApi.stats())
    } catch {
      // Counts are informational; the rest of the page stays usable.
    }
  }

  // Only the newest request may put its result on screen, so a slow answer to
  // an earlier search cannot overwrite the one asked for after it.
  const newest = useRef(0)

  // A change is fetched for the filters it results in, in the same handler,
  // before the new state has re-rendered. The page takes those filters at
  // once, so the selects show what was asked for while it loads.
  const fetchDomains = async (next: Filters) => {
    const mine = ++newest.current
    setFilters(next)
    setLoading(true)
    try {
      const res = await withTimeout(
        shortAdminApi.listDomains({
          page: next.page, per_page: PER_PAGE, search: next.search || undefined, exact: next.exact || undefined,
          status: next.status || undefined,
          category: next.category && next.category !== NO_CATEGORY ? next.category : undefined,
          uncategorized: next.category === NO_CATEGORY || undefined,
          suffix: next.suffix || undefined,
        }),
        REQUEST_TIMEOUT_MS, t("admin.requestTimeout", { s: REQUEST_TIMEOUT_MS / 1000 }),
      )
      if (mine !== newest.current) return
      // The last row of the last page deleted: the page is empty now. The
      // one before is shown.
      if (res.items.length === 0 && res.page > 1) {
        await fetchDomains({ ...next, page: res.page - 1 })
        return
      }
      // The module answered: its tables are there, whatever was said before.
      setNeedsMigration(false)
      setData(res)
      setSelected(new Set())
      setError("")
    } catch (e) {
      if (mine === newest.current) setError(describe(e))
    } finally {
      if (mine === newest.current) setLoading(false)
    }
  }

  useEffect(() => {
    // Do not await: the page renders first and the counts fill in.
    fetchStats()
    fetchDomains(NO_FILTERS)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // The filters of the list on screen, readable from handlers that a render
  // has not caught up with yet.
  const latest = useRef(filters)
  latest.current = filters

  // Enter, the button and a pause in typing all search the text in the box.
  // `submitted` is the text last asked for, so the pause does not ask again
  // for what one of the others just did.
  const submitted = useRef("")
  const submitSearch = (text: string) => {
    submitted.current = text
    fetchDomains({ ...latest.current, page: 1, search: text, exact: false })
  }
  useEffect(() => {
    const text = searchInput.trim()
    if (text === submitted.current) return
    const id = window.setTimeout(() => {
      // Enter, the button or a clear may have asked for this text meanwhile.
      if (text !== submitted.current) submitSearch(text)
    }, SEARCH_DELAY_MS)
    return () => window.clearTimeout(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchInput])

  // A row offers to show its domain alone: the whole name, not a part of it.
  const showOnly = (domain: string) => {
    submitted.current = domain
    setSearchInput(domain)
    fetchDomains({ ...latest.current, page: 1, search: domain, exact: true })
  }

  // The suffix select is a filter of its own: the ending of the name, not a
  // text to look for.
  const pickSuffix = (suffix: string) => {
    fetchDomains({ ...latest.current, page: 1, suffix })
  }

  const pickCategory = (value: string) => {
    const now = latest.current
    // The suffixes belong to the category just left, and so does a single
    // domain the list was narrowed to.
    if (now.exact) {
      submitted.current = ""
      setSearchInput("")
    }
    fetchDomains({
      ...now, page: 1, category: value, suffix: "", search: now.exact ? "" : now.search, exact: false,
    })
  }

  // The quota counter changes every minute; keep it current while the page
  // is in view.
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === "visible") fetchStats()
    }
    const interval = setInterval(tick, STATS_REFRESH_MS)
    document.addEventListener("visibilitychange", tick)
    return () => {
      clearInterval(interval)
      document.removeEventListener("visibilitychange", tick)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const load = async () => {
      try {
        const res = await adminApi.getConfig()
        const section = (res.config.shortmail || {}) as Record<string, unknown>
        const next: Partial<Record<SettingKey, SettingValue>> = {}
        for (const field of INT_SETTINGS) {
          const value = section[field.key]
          next[field.key] = String(typeof value === "number" ? value : SHORT_SETTINGS_DEFAULTS[field.key])
        }
        next.allow_api_creation = section.allow_api_creation !== false
        setSettings(next)
        setResolvers(Array.isArray(section.mx_nameservers) ? section.mx_nameservers.join(", ") : "")
        // A config without the list runs on the default categories.
        const saved = section.categories === undefined ? SHORT_DEFAULT_CATEGORIES : section.categories
        const rows: CategoryRow[] = (Array.isArray(saved) ? saved : []).map((item) => {
          // A list saved by 1.6.20 calls the suffixes "keywords".
          const list = Array.isArray(item?.suffixes) ? item.suffixes : item?.keywords
          return {
            name: String(item?.name ?? ""),
            suffixes: Array.isArray(list) ? list.join(", ") : String(list ?? ""),
          }
        })
        rowsSaved.current = JSON.stringify(rows)
        setCategoryRows(rows)
        setSettingsLoaded(true)
      } catch (e) {
        // The settings card stays empty; the domain tools still work. It is
        // said, and nothing can be saved from it (it was, with the defaults
        // in place of the operator's values).
        setSettingsError(describe(e))
      }
    }
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const refreshAll = async () => {
    await Promise.all([fetchStats(), fetchDomains(latest.current)])
  }

  // A fresh import is checked about a second later. Refresh a few times so
  // the result shows up without the operator having to click again.
  const followUps = useRef<number[]>([])
  useEffect(() => () => { followUps.current.forEach((id) => window.clearTimeout(id)) }, [])
  const refreshSoon = () => {
    followUps.current.forEach((id) => window.clearTimeout(id))
    followUps.current = [2000, 5000, 9000].map((delay) => {
      const id = window.setTimeout(() => { void refreshAll() }, delay)
      return id
    })
  }

  // The result box under the import area carries the counts; no second
  // copy of them at the top of the page.
  const reportAdd = (res: ShortAddResult) => {
    setAddResult(res)
  }

  const handleAdd = async () => {
    const domain = newDomain.trim()
    if (!domain) return
    setAdding(true)
    setError("")
    setNotice("")
    setAddResult(null)
    try {
      const res = await shortAdminApi.addDomains([domain])
      reportAdd(res)
      if (res.added > 0) setNewDomain("")
      await refreshAll()
      if (res.added > 0) refreshSoon()
    } catch (e) {
      setError(describe(e))
    } finally {
      setAdding(false)
    }
  }

  const handleBulk = async () => {
    const names = splitNames(bulkText)
    if (names.length === 0) return
    if (names.length > MAX_BULK) {
      setError(t("admin.shortBulkTooMany", { max: MAX_BULK, n: names.length }))
      return
    }
    setBulkBusy(true)
    setError("")
    setNotice("")
    setAddResult(null)
    try {
      const res = await shortAdminApi.addDomains(names)
      reportAdd(res)
      if (res.added > 0) setBulkText("")
      await refreshAll()
      if (res.added > 0) refreshSoon()
    } catch (e) {
      setError(describe(e))
    } finally {
      setBulkBusy(false)
    }
  }

  const handleToggle = async (row: ShortDomain) => {
    const enable = !row.enabled
    if (!enable && !confirm(t("admin.shortDisableConfirm", { domain: row.domain }))) return
    setBusyId(row.id)
    setError("")
    setNotice("")
    try {
      await shortAdminApi.setDomainEnabled(row.id, enable)
      setNotice(enable ? t("admin.shortEnableNotice", { domain: row.domain }) : "")
      await refreshAll()
      if (enable) refreshSoon()
    } catch (e) {
      setError(describe(e))
    } finally {
      setBusyId(null)
    }
  }

  const handleCheck = async (ids?: number[]) => {
    setError("")
    setNotice("")
    try {
      const res = await shortAdminApi.checkDomains(ids)
      setNotice(t("admin.shortCheckScheduled", { n: res.scheduled }))
      refreshSoon()
    } catch (e) {
      setError(describe(e))
    }
  }

  const handleDelete = async (row: ShortDomain) => {
    if (!confirm(t("admin.shortDeleteConfirm", { domain: row.domain }))) return
    setBusyId(row.id)
    setError("")
    setNotice("")
    try {
      const res = await shortAdminApi.deleteDomain(row.id)
      setNotice(t("admin.shortDeletedNotice", { domain: row.domain, n: res.affected_mailboxes }))
      await refreshAll()
    } catch (e) {
      setError(describe(e))
    } finally {
      setBusyId(null)
    }
  }

  const handleBatch = async (action: "enable" | "disable" | "check" | "delete") => {
    const ids = [...selected]
    if (ids.length === 0) return
    if (action === "delete" && !confirm(t("admin.shortBatchDeleteConfirm", { n: ids.length }))) return
    // Stopping the selected domains is a change the queue acts on at once:
    // nothing is handed out from them until they are switched on again.
    if (action === "disable" && !confirm(t("admin.shortBatchDisableConfirm", { n: ids.length }))) return
    setBatchBusy(true)
    setError("")
    setNotice("")
    try {
      if (action === "check") {
        const res = await shortAdminApi.checkDomains(ids)
        setNotice(t("admin.shortCheckScheduled", { n: res.scheduled }))
      } else {
        const res = await shortAdminApi.batch(ids, action)
        setNotice(t("admin.shortBatchDone", { n: res.affected }))
        await refreshAll()
        if (action === "enable") refreshSoon()
      }
    } catch (e) {
      setError(describe(e))
    } finally {
      setBatchBusy(false)
    }
  }

  const handleCleanup = async () => {
    if (!confirm(t("admin.shortCleanupConfirm"))) return
    setError("")
    setNotice("")
    try {
      const res = await shortAdminApi.cleanup()
      setNotice(t("admin.shortCleanupNotice", { n: res.mailboxes_deleted, m: res.emails_deleted_over_storage }))
      await refreshAll()
    } catch (e) {
      setError(describe(e))
    }
  }

  const handleSaveSettings = async () => {
    setError("")
    setNotice("")
    // The server validates ranges too; checking here keeps a typo from
    // reaching it in the first place.
    const patch: Record<string, number | boolean | string[]> = {}
    for (const field of INT_SETTINGS) {
      const value = Number(settings[field.key])
      if (!Number.isInteger(value) || value < field.min || value > field.max) {
        setError(t("admin.shortSettingRange", { min: field.min, max: field.max }))
        return
      }
      patch[field.key] = value
    }
    patch.allow_api_creation = settings.allow_api_creation !== false
    const nameservers = splitNames(resolvers)
    if (nameservers.length > 3 || nameservers.some((address) => !/^[0-9a-fA-F.:]+$/.test(address))) {
      setError(t("admin.shortSettingResolversInvalid"))
      return
    }
    patch.mx_nameservers = nameservers
    setSaving(true)
    try {
      await adminApi.updateConfig({ shortmail: patch })
      setNotice(t("admin.shortSettingsSaved"))
      fetchStats()
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t("admin.saveFailed"))
    } finally {
      setSaving(false)
    }
  }

  // The category list has its own save: the order is part of it (the first
  // category a domain matches is the one it belongs to).
  const handleSaveCategories = async () => {
    const edited = parseCategories(categoryRows)
    if (edited === null) {
      setNotice("")
      setError(t("admin.shortCategoryInvalid"))
      return
    }
    setSavingCategories(true)
    setError("")
    setNotice("")
    try {
      await adminApi.updateConfig({ shortmail: { categories: edited } })
      rowsSaved.current = JSON.stringify(categoryRows)
      setNotice(t("admin.shortCategorySaved"))
      // Domains may have moved between categories, and the one the list is
      // narrowed to may be gone.
      fetchStats()
      fetchDomains({
        ...latest.current, page: 1, category: edited.some((item) => item.name === latest.current.category)
          ? latest.current.category : "",
      })
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t("admin.saveFailed"))
    } finally {
      setSavingCategories(false)
    }
  }

  const moveCategory = (index: number, step: -1 | 1) => {
    setCategoryRows((rows) => {
      const other = index + step
      if (other < 0 || other >= rows.length) return rows
      const next = [...rows]
      ;[next[index], next[other]] = [next[other], next[index]]
      return next
    })
  }

  const searchMailboxes = async (q = mailboxQuery) => {
    const term = q.trim()
    if (!term) return
    setMailboxSearching(true)
    setError("")
    try {
      setMailboxes(await withTimeout(
        shortAdminApi.listMailboxes({ search: term, per_page: 20 }),
        REQUEST_TIMEOUT_MS, t("admin.requestTimeout", { s: REQUEST_TIMEOUT_MS / 1000 }),
      ))
    } catch (e) {
      setError(describe(e))
    } finally {
      setMailboxSearching(false)
    }
  }

  const openMailbox = async (id: string) => {
    setError("")
    try {
      setMailboxDetail(await shortAdminApi.getMailbox(id))
    } catch (e) {
      setError(describe(e))
    }
  }

  const deleteMailbox = async (id: string, email: string) => {
    if (!confirm(t("admin.shortDeleteMailboxConfirm", { email }))) return
    setError("")
    setNotice("")
    try {
      await shortAdminApi.deleteMailbox(id)
      setMailboxDetail(null)
      setNotice(t("admin.shortMailboxDeleted"))
      if (mailboxes) searchMailboxes()
      fetchStats()
    } catch (e) {
      setError(describe(e))
    }
  }

  const toggleSelected = (id: number) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const togglePage = () => {
    const ids = (data?.items || []).map((row) => row.id)
    const all = ids.length > 0 && ids.every((id) => selected.has(id))
    setSelected(all ? new Set() : new Set(ids))
  }

  const items = data?.items || []
  const allOnPageSelected = items.length > 0 && items.every((row) => selected.has(row.id))
  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.per_page)) : 1
  const filtered = !!(filters.search || filters.status || filters.category || filters.suffix)
  // The category the list is narrowed to, with its counts.
  const category = stats?.categories.find((item) => item.name === filters.category)
  const categoriesEdited = JSON.stringify(categoryRows) !== rowsSaved.current

  const statusBadge = (row: ShortDomain) => {
    switch (row.status) {
      case "ready":
        return <Badge variant="success">{t("admin.shortStatusReady")}</Badge>
      case "pending":
        return <Badge variant="secondary">{t("admin.shortStatusPending")}</Badge>
      case "mx_failed":
        return (
          <div className="space-y-1">
            <Badge variant="destructive">{t("admin.shortStatusMxFailed")}</Badge>
            {row.auto_disabled && (
              <span className="block text-xs leading-5 text-muted-foreground break-words">{t("admin.shortAutoOff")}</span>
            )}
          </div>
        )
      default:
        return <Badge variant="outline">{t("admin.shortStatusDisabled")}</Badge>
    }
  }

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl sm:text-2xl font-bold">{t("admin.shortTitle")}</h1>
        <p className="text-sm text-muted-foreground mt-1">{t("admin.shortDesc")}</p>
      </div>

      {needsMigration && (
        <div className="rounded-md border border-warning/40 bg-warning/10 p-3 text-sm flex gap-2">
          <TriangleAlert className="h-4 w-4 shrink-0 text-warning" />
          <span>{t("admin.shortNeedsMigration")}</span>
        </div>
      )}

      {/* Counts */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {[
          { label: t("admin.shortStatTotal"), value: stats?.domains_total ?? "…" },
          { label: t("admin.shortStatReady"), value: stats?.domains_ready ?? "…" },
          { label: t("admin.shortStatPending"), value: stats?.domains_pending ?? "…" },
          { label: t("admin.shortStatMxFailed"), value: stats?.domains_mx_failed ?? "…" },
          { label: t("admin.shortStatDisabled"), value: stats?.domains_disabled ?? "…" },
          {
            label: t("admin.shortStatQuota"),
            value: stats ? t("admin.shortStatQuotaValue", { used: stats.takes_used, capacity: stats.takes_capacity }) : "…",
          },
          { label: t("admin.shortStatMailboxes"), value: stats?.mailboxes_active ?? "…" },
          { label: t("admin.shortStatMailHour"), value: stats?.emails_last_hour ?? "…" },
        ].map((item) => (
          <Card key={item.label}>
            <CardContent className="p-3 sm:p-4">
              <p className="text-xs sm:text-sm text-muted-foreground">{item.label}</p>
              <p className="text-lg sm:text-2xl font-semibold break-words">{item.value}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Settings */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <Layers className="h-4 w-4" />
            {t("admin.shortSettingsTitle")}
          </CardTitle>
          <CardDescription>{t("admin.shortSettingsDesc")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {INT_SETTINGS.map((field) => (
              <div key={field.key} className="space-y-1">
                <label htmlFor={`short-setting-${field.key.replace(/[^a-zA-Z0-9]/g, "-")}`} className="text-xs sm:text-sm font-medium">{t(field.labelKey)}</label>
                <Input
                  id={`short-setting-${field.key.replace(/[^a-zA-Z0-9]/g, "-")}`}
                  type="number"
                  min={field.min}
                  max={field.max}
                  value={String(settings[field.key] ?? "")}
                  onChange={(e) => setSettings((cur) => ({ ...cur, [field.key]: e.target.value }))}
                  className="font-mono"
                />
              </div>
            ))}
          </div>
          <p className="text-xs leading-5 text-muted-foreground break-words">{t("admin.shortSettingMxCheckHint")}</p>
          <div className="space-y-1">
            <label htmlFor="short-mx-nameservers" className="text-xs sm:text-sm font-medium">
              {t("admin.shortSettingResolvers")}
            </label>
            <Input
              id="short-mx-nameservers"
              value={resolvers}
              onChange={(e) => setResolvers(e.target.value)}
              className="font-mono"
              spellCheck={false}
            />
            <p className="text-xs leading-5 text-muted-foreground break-words">{t("admin.shortSettingResolversHint")}</p>
          </div>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              checked={settings.allow_api_creation !== false}
              onChange={(e) => setSettings((cur) => ({ ...cur, allow_api_creation: e.target.checked }))}
              className="mt-0.5 h-4 w-4 rounded border-input"
            />
            <span>
              <span className="font-medium">{t("admin.shortSettingAllowApi")}</span>
              <span className="block text-xs text-muted-foreground">{t("admin.shortSettingAllowApiHint")}</span>
            </span>
          </label>
          <div className="flex flex-wrap gap-2">
            <Button onClick={handleSaveSettings} disabled={saving || !settingsLoaded}>
              {saving ? t("admin.saving") : t("admin.shortSave")}
            </Button>
            {settingsError && (
              <p role="alert" className="w-full text-sm text-destructive">
                {settingsError}
              </p>
            )}
            <Button variant="outline" onClick={handleCleanup}>{t("admin.shortCleanupBtn")}</Button>
          </div>
          <p className="text-xs text-muted-foreground">{t("admin.shortCleanupHint")}</p>
        </CardContent>
      </Card>

      {/* Categories */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <Tags className="h-4 w-4" />
            {t("admin.shortCategoriesTitle")}
          </CardTitle>
          <CardDescription>{t("admin.shortCategoriesDesc")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {categoryRows.map((row, index) => (
            <div key={index} className="flex flex-wrap items-center gap-2">
              <div className="flex gap-1">
                <Button
                  variant="ghost"
                  size="icon"
                  disabled={index === 0}
                  onClick={() => moveCategory(index, -1)}
                  title={t("admin.shortMoveUp")}
                  aria-label={t("admin.shortMoveUp")}
                >
                  <ArrowUp className="h-4 w-4" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  disabled={index === categoryRows.length - 1}
                  onClick={() => moveCategory(index, 1)}
                  title={t("admin.shortMoveDown")}
                  aria-label={t("admin.shortMoveDown")}
                >
                  <ArrowDown className="h-4 w-4" />
                </Button>
              </div>
              <Input
                aria-label={t("admin.shortCategoryName")}
                placeholder={t("admin.shortCategoryName")}
                value={row.name}
                onChange={(e) =>
                  setCategoryRows((rows) => rows.map((item, i) => (i === index ? { ...item, name: e.target.value } : item)))
                }
                className="w-36 font-mono"
                spellCheck={false}
              />
              <Input
                aria-label={t("admin.shortCategorySuffixes")}
                placeholder={t("admin.shortCategorySuffixes")}
                value={row.suffixes}
                onChange={(e) =>
                  setCategoryRows((rows) => rows.map((item, i) => (i === index ? { ...item, suffixes: e.target.value } : item)))
                }
                className="min-w-[240px] flex-1 font-mono"
                spellCheck={false}
              />
              <Button
                variant="ghost"
                size="icon"
                onClick={() => setCategoryRows((rows) => rows.filter((_, i) => i !== index))}
                title={t("admin.shortCategoryRemove")}
                aria-label={t("admin.shortCategoryRemove")}
              >
                <Trash2 className="h-4 w-4 text-destructive" />
              </Button>
            </div>
          ))}
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" onClick={() => setCategoryRows((rows) => [...rows, { name: "", suffixes: "" }])}>
              <Plus className="h-4 w-4 mr-2" />
              {t("admin.shortCategoryAdd")}
            </Button>
            <Button onClick={handleSaveCategories} disabled={savingCategories || !categoriesEdited}>
              {savingCategories ? t("admin.saving") : t("admin.shortCategorySave")}
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Add */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <Plus className="h-4 w-4" />
            {t("admin.shortAddTitle")}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex gap-2">
            <Input
              placeholder={t("admin.shortAddPlaceholder")}
              aria-label={t("admin.shortAddTitle")}
              value={newDomain}
              onChange={(e) => setNewDomain(e.target.value)}
              // Not the Enter that ends an IME composition (Safari sends it
              // as a plain one), and not while one is being added.
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing && !adding && newDomain.trim()) void handleAdd()
              }}
              className="max-w-md font-mono"
            />
            <Button onClick={handleAdd} disabled={adding || !newDomain.trim()}>
              {adding ? t("admin.shortAdding") : t("admin.add")}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">{t("admin.shortAddHint")}</p>

          <div className="space-y-2 pt-2 border-t">
            <label htmlFor="short-bulk-domains" className="text-sm font-medium flex items-center gap-2">
              <ListPlus className="h-4 w-4" />
              {t("admin.shortBulkTitle")}
            </label>
            <textarea
              id="short-bulk-domains"
              value={bulkText}
              onChange={(e) => setBulkText(e.target.value)}
              placeholder={t("admin.shortBulkPlaceholder")}
              spellCheck={false}
              rows={6}
              className="w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm font-mono shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            />
            <div className="flex flex-wrap items-center gap-3">
              <Button onClick={handleBulk} disabled={bulkBusy || bulkText.trim().length === 0}>
                <ListPlus className="h-4 w-4 mr-2" />
                {bulkBusy ? t("admin.shortImporting") : t("admin.shortBulkBtn")}
              </Button>
              <span className="text-xs text-muted-foreground">
                {t("admin.shortBulkCount", { n: splitNames(bulkText).length, max: MAX_BULK })}
              </span>
            </div>

            {addResult && (
              <div className="rounded-md border p-3 text-sm space-y-1">
                <p className="text-primary">{t("admin.shortResultAdded", { n: addResult.added })}</p>
                {addResult.duplicates > 0 && (
                  <p className="text-muted-foreground">{t("admin.shortResultDuplicates", { n: addResult.duplicates })}</p>
                )}
                {addResult.limited > 0 && (
                  <p className="text-warning">{t("admin.shortResultLimited", { n: addResult.limited })}</p>
                )}
                {addResult.invalid_count > 0 && (
                  <p className="text-destructive">
                    {t("admin.shortResultInvalid", { n: addResult.invalid_count })}:{" "}
                    <span className="font-mono break-all">{addResult.invalid.map((i) => i.domain).join(", ")}</span>
                  </p>
                )}
                {addResult.added > 0 && (
                  <p className="text-xs text-muted-foreground">{t("admin.shortResultPending")}</p>
                )}
              </div>
            )}
          </div>
        </CardContent>
      </Card>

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

      {/* Domain table */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-base flex items-center gap-2">
              <Globe className="h-4 w-4" />
              {t("admin.shortListTitle", { n: data?.total ?? 0 })}
            </CardTitle>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="outline" onClick={() => handleCheck()}>{t("admin.shortCheckAll")}</Button>
              <Button onClick={() => refreshAll()} variant="ghost" size="icon"
              aria-label={t("admin.refresh")} title={t("admin.refresh")}>
                <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
              </Button>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-2">
            <div className="relative flex-1 min-w-[200px] max-w-sm">
              <Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder={t("admin.shortSearchPlaceholder")}
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") submitSearch(searchInput.trim())
                }}
                className="pl-8 pr-8"
                spellCheck={false}
              />
              {searchInput && (
                <button
                  type="button"
                  onClick={() => {
                    submitted.current = ""
                    setSearchInput("")
                    fetchDomains({ ...latest.current, page: 1, search: "", exact: false })
                  }}
                  title={t("admin.shortClearSearch")}
                  aria-label={t("admin.shortClearSearch")}
                  className="absolute right-2 top-2.5 text-muted-foreground hover:text-foreground"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
            <select
              aria-label={t("admin.shortFilterCategory")}
              value={filters.category}
              onChange={(e) => pickCategory(e.target.value)}
              className="h-10 rounded-md border border-input bg-background px-3 text-sm"
            >
              <option value="">{t("admin.shortFilterCategory")}</option>
              {stats?.categories.map((item) => (
                <option key={item.name} value={item.name}>
                  {item.name} ({item.total})
                </option>
              ))}
              <option value={NO_CATEGORY}>
                {t("admin.shortCategoryNone")} ({stats?.uncategorized ?? 0})
              </option>
            </select>
            {category && (
              <select
                aria-label={t("admin.shortFilterSuffix")}
                value={filters.suffix}
                onChange={(e) => pickSuffix(e.target.value)}
                className="h-10 rounded-md border border-input bg-background px-3 text-sm font-mono"
              >
                <option value="">{t("admin.shortFilterSuffix")}</option>
                {category.suffix_counts.map((item) => (
                  <option key={item.suffix} value={item.suffix}>
                    {item.suffix} ({item.total})
                  </option>
                ))}
              </select>
            )}
            <select
              aria-label={t("admin.shortStatusAll")}
              value={filters.status}
              onChange={(e) => {
                const next = e.target.value as "" | ShortDomainStatus
                fetchDomains({ ...latest.current, page: 1, status: next })
              }}
              className="h-10 rounded-md border border-input bg-background px-3 text-sm"
            >
              <option value="">{t("admin.shortStatusAll")}</option>
              {STATUSES.map((value) => (
                <option key={value} value={value}>{t(STATUS_LABEL[value])}</option>
              ))}
            </select>
            <Button
              size="sm"
              variant="outline"
              disabled={loading}
              onClick={() => submitSearch(searchInput.trim())}
            >
              {loading ? t("admin.shortSearching") : t("admin.search")}
            </Button>
          </div>
        </CardHeader>

        <CardContent className="p-0">
          {selected.size > 0 && (
            <div className="flex flex-wrap items-center gap-2 p-3 border-b text-sm">
              <span className="text-muted-foreground">{t("admin.shortSelected", { n: selected.size })}</span>
              <Button size="sm" variant="outline" disabled={batchBusy} onClick={() => handleBatch("enable")}>
                {t("admin.shortEnable")}
              </Button>
              <Button size="sm" variant="outline" disabled={batchBusy} onClick={() => handleBatch("disable")}>
                {t("admin.shortDisable")}
              </Button>
              <Button size="sm" variant="outline" disabled={batchBusy} onClick={() => handleBatch("check")}>
                {t("admin.shortCheckNow")}
              </Button>
              <Button size="sm" variant="destructive" disabled={batchBusy} onClick={() => handleBatch("delete")}>
                {t("admin.shortBatchDelete")}
              </Button>
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-sm min-w-[960px]">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="p-3 w-8">
                    <input
                      type="checkbox"
                      checked={allOnPageSelected}
                      onChange={togglePage}
                      aria-label={t("admin.shortSelectAll")}
                      className="h-4 w-4"
                    />
                  </th>
                  <th className="p-3 font-medium">{t("admin.shortColDomain")}</th>
                  <th className="p-3 font-medium">{t("admin.shortColCategory")}</th>
                  <th className="p-3 font-medium">{t("admin.shortColStatus")}</th>
                  <th className="p-3 font-medium">{t("admin.shortColMx")}</th>
                  <th className="p-3 font-medium">{t("admin.shortColChecked")}</th>
                  <th className="p-3 font-medium text-right">{t("admin.shortColTakes")}</th>
                  <th className="p-3 font-medium text-right">{t("admin.shortColMailboxes")}</th>
                  <th className="p-3 font-medium text-right">{t("admin.actionsCol")}</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {items.length === 0 && !loading && (
                  <tr>
                    <td colSpan={9} className="p-6 text-center text-muted-foreground">
                      {filtered ? t("admin.shortNoMatch") : t("admin.shortNoDomains")}
                    </td>
                  </tr>
                )}
                {items.map((row) => (
                  <tr key={row.id} className="hover:bg-accent/50">
                    <td className="p-3">
                      <input
                        type="checkbox"
                        checked={selected.has(row.id)}
                        onChange={() => toggleSelected(row.id)}
                        className="h-4 w-4"
                      />
                    </td>
                    <td className="p-3 font-mono text-xs break-all">
                      <button
                        type="button"
                        className="text-left hover:underline"
                        title={t("admin.shortOnlyThisDomain")}
                        onClick={() => showOnly(row.domain)}
                      >
                        {row.domain}
                      </button>
                    </td>
                    <td className="p-3 text-xs whitespace-nowrap">
                      {row.category ? <Badge variant="secondary">{row.category}</Badge> : "—"}
                    </td>
                    <td className="p-3 whitespace-nowrap">{statusBadge(row)}</td>
                    <td className="p-3 text-xs max-w-[260px]">
                      <span className="break-all font-mono">{row.mx_records || "—"}</span>
                      {row.check_error && (
                        <span className="block text-destructive break-all">{row.check_error}</span>
                      )}
                    </td>
                    <td className="p-3 text-xs text-muted-foreground whitespace-nowrap">
                      {row.checked_at ? formatDateTime(row.checked_at) : t("admin.shortNeverChecked")}
                    </td>
                    <td className="p-3 text-xs text-right whitespace-nowrap">{row.take_count}</td>
                    <td className="p-3 text-xs text-right whitespace-nowrap">{row.taken_total}</td>
                    <td className="p-3 text-right whitespace-nowrap">
                      <Button size="sm" variant="ghost" disabled={busyId === row.id} onClick={() => handleToggle(row)}>
                        {row.enabled ? t("admin.shortDisable") : t("admin.shortEnable")}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        title={t("admin.shortCheckNow")}
                        disabled={busyId === row.id}
                        onClick={() => handleCheck([row.id])}
                      >
                        <RefreshCw className="h-4 w-4" />
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busyId === row.id}
                        onClick={() => handleDelete(row)}
                        title={t("admin.delete")}
                      >
                        <Trash2 className="h-4 w-4 text-destructive" />
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex items-center justify-between p-3 text-xs sm:text-sm text-muted-foreground">
            <span>
              {t("admin.totalItems", { n: data?.total ?? 0 })} ·{" "}
              {t("admin.pageOf", { p: filters.page, n: totalPages })}
            </span>
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={filters.page <= 1 || loading}
                onClick={() => fetchDomains({ ...latest.current, page: latest.current.page - 1 })}
              >
                {t("admin.prev")}
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={!data?.has_next || loading}
                onClick={() => fetchDomains({ ...latest.current, page: latest.current.page + 1 })}
              >
                {t("admin.next")}
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Mailbox lookup */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <Search className="h-4 w-4" />
            {t("admin.shortLookupTitle")}
          </CardTitle>
          <CardDescription>{t("admin.shortLookupDesc")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex gap-2">
            <Input
              placeholder={t("admin.shortLookupPlaceholder")}
              aria-label={t("admin.shortLookupPlaceholder")}
              value={mailboxQuery}
              onChange={(e) => setMailboxQuery(e.target.value)}
              onKeyDown={(e) => {
                // Not the Enter that ends an IME composition (Safari sends
                // it as a plain one).
                if (e.key === "Enter" && !e.nativeEvent.isComposing) void searchMailboxes()
              }}
              className="max-w-md font-mono"
            />
            <Button onClick={() => searchMailboxes()} disabled={mailboxSearching || !mailboxQuery.trim()}>
              {mailboxSearching ? t("admin.shortSearching") : t("admin.shortLookupBtn")}
            </Button>
          </div>

          {mailboxes && (
            <div className="overflow-x-auto">
              <table className="w-full text-sm min-w-[720px]">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="p-3 font-medium">{t("admin.shortColEmail")}</th>
                    <th className="p-3 font-medium">{t("admin.shortColDomain")}</th>
                    <th className="p-3 font-medium">{t("admin.shortColExpires")}</th>
                    <th className="p-3 font-medium text-right">{t("admin.shortColMails")}</th>
                    <th className="p-3 font-medium text-right">{t("admin.actionsCol")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {mailboxes.items.length === 0 && (
                    <tr>
                      <td colSpan={5} className="p-6 text-center text-muted-foreground">
                        {t("admin.shortLookupEmpty")}
                      </td>
                    </tr>
                  )}
                  {mailboxes.items.map((mb) => (
                    <tr key={mb.id} className="hover:bg-accent/50">
                      <td className="p-3 font-mono text-xs break-all">{mb.email}</td>
                      <td className="p-3 font-mono text-xs break-all">{mb.domain}</td>
                      <td className="p-3 text-xs text-muted-foreground whitespace-nowrap">
                        {formatDateTime(mb.expires_at)}
                      </td>
                      <td className="p-3 text-xs text-right">{mb.email_count}</td>
                      <td className="p-3 text-right whitespace-nowrap">
                        <Button size="sm" variant="ghost" onClick={() => openMailbox(mb.id)}>
                          {t("admin.view")}
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Recent mail of one mailbox */}
      <Dialog open={!!mailboxDetail} onOpenChange={(open) => !open && setMailboxDetail(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="text-base break-all">{mailboxDetail?.email}</DialogTitle>
            <DialogDescription className="text-xs">
              {mailboxDetail &&
                `${mailboxDetail.domain} · ${t("admin.shortColExpires")} ${formatDateTime(mailboxDetail.expires_at)}`}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1 max-h-[360px] overflow-y-auto">
            {mailboxDetail && mailboxDetail.emails.length === 0 && (
              <p className="text-sm text-muted-foreground">{t("admin.shortNoMail")}</p>
            )}
            {mailboxDetail?.emails.map((mail) => (
              <div key={mail.id} className="rounded-md border p-2.5 text-xs space-y-0.5">
                <p className="font-medium break-all">{mail.subject || t("admin.shortNoSubject")}</p>
                <p className="text-muted-foreground break-all font-mono">{mail.from_address}</p>
                <p className="text-muted-foreground">{formatDateTime(mail.received_at)}</p>
              </div>
            ))}
          </div>
          {mailboxDetail && (
            <div className="flex justify-end">
              <Button
                size="sm"
                variant="destructive"
                onClick={() => deleteMailbox(mailboxDetail.id, mailboxDetail.email)}
              >
                <Trash2 className="h-4 w-4 mr-1.5" />
                {t("admin.delete")}
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
