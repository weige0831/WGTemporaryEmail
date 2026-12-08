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
import { Alert } from "@/components/ui/alert"
import { Checkbox } from "@/components/ui/checkbox"
import { FormField } from "@/components/ui/field"
import { IconButton } from "@/components/ui/icon-button"
import { Textarea } from "@/components/ui/textarea"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { DataTable, Td, Th } from "@/components/admin/data-table"
import { Pagination } from "@/components/admin/pagination"
import { PageHeader } from "@/components/admin/page-header"
import { StatCard } from "@/components/admin/stat-card"
import { useConfirm } from "@/components/admin/confirm-provider"
import { toneOf } from "@/components/tones"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  adminApi,
  ApiError,
  formatDateTime,
  SHORT_BATCH_CHUNK,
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
import { cn } from "@/lib/utils"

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

// Whether two sets of filters select the same domains: only the page may
// differ (a selection stays while the pages turn; it may span them).
const sameList = (a: Filters, b: Filters) =>
  a.status === b.status && a.search === b.search && a.exact === b.exact && a.category === b.category && a.suffix === b.suffix

// A category while it is edited: the suffixes as typed.
type CategoryRow = { id: number; name: string; suffixes: string }

// Each row of the categories keeps a number of its own while it is on the
// page: the boxes are React's by it, so one that is moved takes what was
// typed in it along (they were told apart by their place, which moves).
let rowSeq = 0
const nextRowId = () => ++rowSeq
// What is compared and saved: the rows without those numbers.
const withoutIds = (rows: CategoryRow[]) => rows.map(({ name, suffixes }) => ({ name, suffixes }))
// The choice that is none of a list, for the panel's select (which has no
// empty value).
const ALL = "__all"

// What a suffix of a category may look like (the server checks the same).
const SUFFIX_RE = /^(?=.*[a-z0-9])[a-z0-9.-]{1,63}$/

const INT_SETTINGS: { key: SettingKey; labelKey: string; min: number; max: number }[] = [
  { key: "address_lifetime_hours", labelKey: "admin.shortSettingLifetime", min: 1, max: 720 },
  { key: "mx_check_minutes", labelKey: "admin.shortSettingMxCheck", min: 5, max: 1440 },
  { key: "takes_per_domain_per_minute", labelKey: "admin.shortSettingTakes", min: 1, max: 20 },
  { key: "create_per_minute", labelKey: "admin.shortSettingCreateLimit", min: 0, max: 100000 },
  { key: "read_per_minute", labelKey: "admin.shortSettingReadLimit", min: 0, max: 100000 },
  { key: "max_storage_mb", labelKey: "admin.shortSettingStorage", min: 0, max: 10000000 },
  // Last: the paragraph under the fields (shortSettingGoneHint) explains it.
  { key: "mx_gone_disable_after", labelKey: "admin.shortSettingGoneLimit", min: 0, max: 1000 },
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
  const confirm = useConfirm()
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
  // A batch that goes in several requests: how far it got.
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number } | null>(null)
  // While the ids of a selection that spans pages are fetched.
  const [selecting, setSelecting] = useState(false)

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
    // What the list showed until now: whether this is the same list on
    // another page, or another list (which starts unselected).
    const before = latest.current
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
      // A new search or filter is a new list, and it starts unselected. Only
      // the page turning is not: a selection may span the pages, and what
      // was selected on another page stays selected.
      if (!sameList(before, next)) setSelected(new Set())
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
            id: nextRowId(),
            name: String(item?.name ?? ""),
            suffixes: Array.isArray(list) ? list.join(", ") : String(list ?? ""),
          }
        })
        rowsSaved.current = JSON.stringify(withoutIds(rows))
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
    if (!enable) {
      const yes = await confirm({ title: t("admin.shortDisable"), description: t("admin.shortDisableConfirm", { domain: row.domain }) })
      if (!yes) return
    }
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
    const yes = await confirm({ title: t("common.delete"), description: t("admin.shortDeleteConfirm", { domain: row.domain }), confirmLabel: t("common.delete") })
    if (!yes) return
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
    if (action === "delete") {
      const yes = await confirm({ title: t("admin.shortBatchDelete"), description: t("admin.shortBatchDeleteConfirm", { n: ids.length }), confirmLabel: t("common.delete") })
      if (!yes) return
    }
    // Stopping the selected domains is a change the queue acts on at once:
    // nothing is handed out from them until they are switched on again.
    if (action === "disable") {
      const yes = await confirm({ title: t("admin.shortDisable"), description: t("admin.shortBatchDisableConfirm", { n: ids.length }) })
      if (!yes) return
    }
    setBatchBusy(true)
    setError("")
    setNotice("")
    // The server takes SHORT_BATCH_CHUNK ids per request: a selection that
    // spans pages goes in several, one after the other, and says how far it
    // got. When one fails, the ones before it are done and the rest are not:
    // both are said, and the selection becomes the rest, so that the same
    // action can be asked for again for exactly those.
    let done = 0
    let affected = 0
    try {
      for (let start = 0; start < ids.length; start += SHORT_BATCH_CHUNK) {
        setBatchProgress(ids.length > SHORT_BATCH_CHUNK ? { done: start, total: ids.length } : null)
        const part = ids.slice(start, start + SHORT_BATCH_CHUNK)
        if (action === "check") {
          affected += (await shortAdminApi.checkDomains(part)).scheduled
        } else {
          affected += (await shortAdminApi.batch(part, action)).affected
        }
        done += part.length
      }
      // Acted on: nothing is selected any more.
      setSelected(new Set())
      setNotice(t(action === "check" ? "admin.shortCheckScheduled" : "admin.shortBatchDone", { n: affected }))
      if (action !== "check") await refreshAll()
      if (action === "check" || action === "enable") refreshSoon()
    } catch (e) {
      // The list is read again first (what was done is on screen), and what
      // went wrong is said after: reading the list clears what was said.
      const said = describe(e)
      await refreshAll()
      if (done > 0) {
        setNotice(t("admin.shortBatchPartial", { n: done }))
        setSelected(new Set(ids.slice(done)))
      }
      setError(said)
    } finally {
      setBatchProgress(null)
      setBatchBusy(false)
    }
  }

  // A selection that spans pages: the ids of every domain the list's filters
  // select (or of the retired ones among them) come from the server, and are
  // selected as they are. The batch actions then work them in parts.
  const selectMatching = async (retiredOnly: boolean) => {
    const { search, exact, status, category, suffix } = latest.current
    setSelecting(true)
    setError("")
    try {
      const res = await withTimeout(
        shortAdminApi.domainIds({
          search: search || undefined, exact: exact || undefined, status: status || undefined,
          category: category && category !== NO_CATEGORY ? category : undefined,
          uncategorized: category === NO_CATEGORY || undefined,
          suffix: suffix || undefined, retired: retiredOnly || undefined,
        }),
        REQUEST_TIMEOUT_MS, t("admin.requestTimeout", { s: REQUEST_TIMEOUT_MS / 1000 }),
      )
      if (res.total > res.ids.length) {
        setError(t("admin.shortTooManyToSelect", { max: res.ids.length }))
        return
      }
      setSelected(new Set(res.ids))
    } catch (e) {
      setError(describe(e))
    } finally {
      setSelecting(false)
    }
  }

  const handleCleanup = async () => {
    const yes = await confirm({ title: t("admin.runNow"), description: t("admin.shortCleanupConfirm"), confirmLabel: t("admin.runNow") })
    if (!yes) return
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
      rowsSaved.current = JSON.stringify(withoutIds(categoryRows))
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
    const yes = await confirm({ title: t("common.delete"), description: t("admin.shortDeleteMailboxConfirm", { email }), confirmLabel: t("common.delete") })
    if (!yes) return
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
    // Only this page is switched: what is selected on other pages stays so.
    setSelected((prev) => {
      const next = new Set(prev)
      for (const id of ids) {
        if (all) next.delete(id)
        else next.add(id)
      }
      return next
    })
  }

  const items = data?.items || []
  const allOnPageSelected = items.length > 0 && items.every((row) => selected.has(row.id))
  // The selection reaches beyond the rows on screen. (Asked without walking
  // a selection of thousands when its size alone settles it.)
  const pageIds = new Set(items.map((row) => row.id))
  const selectionOffPage = selected.size > pageIds.size || [...selected].some((id) => !pageIds.has(id))
  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.per_page)) : 1
  const filtered = !!(filters.search || filters.status || filters.category || filters.suffix)
  // The category the list is narrowed to, with its counts.
  const category = stats?.categories.find((item) => item.name === filters.category)
  const categoriesEdited = JSON.stringify(withoutIds(categoryRows)) !== rowsSaved.current

  // After how many checks in a row without an MX record the check disables
  // a domain for good; what the server has unless it said otherwise.
  const goneLimit = stats?.mx_gone_disable_after ?? SHORT_SETTINGS_DEFAULTS.mx_gone_disable_after

  const statusBadge = (row: ShortDomain) => {
    switch (row.status) {
      case "ready":
        return <Badge variant="success">{t("admin.shortStatusReady")}</Badge>
      case "pending":
        return <Badge variant="secondary">{t("admin.shortStatusPending")}</Badge>
      case "mx_failed": {
        // Under the badge: how far a domain the check keeps finding gone is
        // on its way to being disabled for good (when the limit is on), or
        // that the check switched it off and switches it back on.
        const hint = row.auto_disabled && row.gone_streak > 0
          ? goneLimit > 0
            ? t("admin.shortGoneStreak", { n: row.gone_streak, limit: goneLimit })
            : t("admin.shortGoneStreakOpen", { n: row.gone_streak })
          : row.auto_disabled
            ? t("admin.shortAutoOff")
            : ""
        return (
          <div className="w-max max-w-[15rem] min-w-[8rem] space-y-1 whitespace-normal">
            <Badge variant="destructive">{t("admin.shortStatusMxFailed")}</Badge>
            {hint && <span className="block text-pretty text-xs leading-5 text-muted-foreground break-words">{hint}</span>}
          </div>
        )
      }
      default:
        return (
          <div className="w-max max-w-[15rem] min-w-[8rem] space-y-1 whitespace-normal">
            <Badge variant="outline">{t("admin.shortStatusDisabled")}</Badge>
            {/* Disabled for good by the check: said under the badge, with when. */}
            {row.retired_at && (
              <span className="block text-pretty text-xs leading-5 text-muted-foreground break-words">
                {t("admin.shortRetired", { n: row.gone_streak, time: formatDateTime(row.retired_at) })}
              </span>
            )}
          </div>
        )
    }
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title={t("admin.shortTitle")}
        description={t("admin.shortDesc")}
        actions={
          <IconButton label={t("admin.refresh")} onClick={() => refreshAll()}>
            <RefreshCw className={cn("h-4 w-4", loading && "animate-spin")} aria-hidden />
          </IconButton>
        }
      />

      {needsMigration && <Alert variant="warning">{t("admin.shortNeedsMigration")}</Alert>}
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

      {/* Counts */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          { label: t("admin.shortStatTotal"), value: stats?.domains_total, text: null, hint: null },
          { label: t("admin.shortStatReady"), value: stats?.domains_ready, text: null, hint: null },
          { label: t("admin.shortStatPending"), value: stats?.domains_pending, text: null, hint: null },
          { label: t("admin.shortStatMxFailed"), value: stats?.domains_mx_failed, text: null, hint: null },
          {
            label: t("admin.shortStatDisabled"),
            value: stats?.domains_disabled,
            text: null,
            // Of the disabled ones: those the check disabled for good.
            hint: stats && stats.domains_retired > 0 ? t("admin.shortStatRetiredOf", { n: stats.domains_retired }) : null,
          },
          {
            label: t("admin.shortStatQuota"),
            value: null,
            text: stats ? t("admin.shortStatQuotaValue", { used: stats.takes_used, capacity: stats.takes_capacity }) : null,
            hint: null,
          },
          { label: t("admin.shortStatMailboxes"), value: stats?.mailboxes_active, text: null, hint: null },
          { label: t("admin.shortStatMailHour"), value: stats?.emails_last_hour, text: null, hint: null },
        ].map((item, index) => (
          <StatCard
            key={item.label}
            label={item.label}
            value={item.text ?? item.value ?? null}
            hint={item.hint}
            tone={index === 5 ? "bg-secondary text-muted-foreground" : toneOf(index)}
            className="p-3 sm:p-4"
          />
        ))}
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <div className="space-y-5">
          {/* Settings */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <Layers className="h-4 w-4" aria-hidden />
                {t("admin.shortSettingsTitle")}
              </CardTitle>
              <CardDescription>{t("admin.shortSettingsDesc")}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {INT_SETTINGS.map((field) => (
                  // A label that takes two lines must not put its field lower
                  // than the others of its row: the fields stand on one line.
                  <FormField key={field.key} label={t(field.labelKey)} htmlFor={`short-setting-${field.key}`} className="flex flex-col justify-end">
                    <Input
                      type="number"
                      min={field.min}
                      max={field.max}
                      value={String(settings[field.key] ?? "")}
                      onChange={(e) => setSettings((cur) => ({ ...cur, [field.key]: e.target.value }))}
                      className="font-mono"
                    />
                  </FormField>
                ))}
              </div>
              <p className="text-xs leading-5 text-muted-foreground">{t("admin.shortSettingGoneHint")}</p>
              <FormField
                label={t("admin.shortSettingResolvers")}
                htmlFor="short-mx-nameservers"
                description={t("admin.shortSettingMxCheckHint")}
              >
                <Input value={resolvers} onChange={(e) => setResolvers(e.target.value)} className="font-mono" spellCheck={false} />
              </FormField>
              <p className="text-xs leading-5 text-muted-foreground">{t("admin.shortSettingResolversHint")}</p>
              <div className="space-y-1.5">
                <Label htmlFor="short-allow-api">{t("admin.shortSettingAllowApi")}</Label>
                {/* The box is an inline element: on its own line it would stand
                    glued to the end of the label. */}
                <div>
                  <Checkbox
                    id="short-allow-api"
                    aria-describedby="short-allow-api-hint"
                    checked={settings.allow_api_creation !== false}
                    onCheckedChange={(value) => setSettings((cur) => ({ ...cur, allow_api_creation: value === true }))}
                  />
                </div>
                <p id="short-allow-api-hint" className="text-pretty text-xs text-muted-foreground">
                  {t("admin.shortSettingAllowApiHint")}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button onClick={handleSaveSettings} disabled={saving || !settingsLoaded}>
                  {saving ? t("admin.saving") : t("admin.shortSave")}
                </Button>
                <Button variant="outline" onClick={handleCleanup}>
                  {t("admin.shortCleanupBtn")}
                </Button>
              </div>
              {settingsError && (
                <Alert variant="destructive" role="alert">
                  {settingsError}
                </Alert>
              )}
              <p className="text-xs text-muted-foreground">{t("admin.shortCleanupHint")}</p>
            </CardContent>
          </Card>

          {/* Categories */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <Tags className="h-4 w-4" aria-hidden />
                {t("admin.shortCategoriesTitle")}
              </CardTitle>
              <CardDescription>{t("admin.shortCategoriesDesc")}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {categoryRows.map((row, index) => (
                <div key={row.id} className="flex flex-wrap items-center gap-2">
                  <div className="flex gap-1">
                    <IconButton size="icon-sm" label={t("admin.shortMoveUp")} disabled={index === 0} onClick={() => moveCategory(index, -1)}>
                      <ArrowUp className="h-4 w-4" aria-hidden />
                    </IconButton>
                    <IconButton
                      size="icon-sm"
                      label={t("admin.shortMoveDown")}
                      disabled={index === categoryRows.length - 1}
                      onClick={() => moveCategory(index, 1)}
                    >
                      <ArrowDown className="h-4 w-4" aria-hidden />
                    </IconButton>
                  </div>
                  <Input
                    aria-label={t("admin.shortCategoryName")}
                    placeholder={t("admin.shortCategoryName")}
                    value={row.name}
                    onChange={(e) => setCategoryRows((rows) => rows.map((item) => (item.id === row.id ? { ...item, name: e.target.value } : item)))}
                    className="w-36 font-mono"
                    spellCheck={false}
                  />
                  <Input
                    aria-label={t("admin.shortCategorySuffixes")}
                    placeholder={t("admin.shortCategorySuffixes")}
                    value={row.suffixes}
                    onChange={(e) => setCategoryRows((rows) => rows.map((item) => (item.id === row.id ? { ...item, suffixes: e.target.value } : item)))}
                    className="min-w-[240px] flex-1 font-mono"
                    spellCheck={false}
                  />
                  <IconButton
                    size="icon-sm"
                    label={t("admin.shortCategoryRemove")}
                    onClick={() => setCategoryRows((rows) => rows.filter((item) => item.id !== row.id))}
                    className="text-destructive hover:text-destructive"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden />
                  </IconButton>
                </div>
              ))}
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="outline" onClick={() => setCategoryRows((rows) => [...rows, { id: nextRowId(), name: "", suffixes: "" }])}>
                  <Plus className="me-2 h-4 w-4" aria-hidden />
                  {t("admin.shortCategoryAdd")}
                </Button>
                <Button onClick={handleSaveCategories} disabled={savingCategories || !categoriesEdited}>
                  {savingCategories ? t("admin.saving") : t("admin.shortCategorySave")}
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>

        <div className="space-y-5">
          {/* Add */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <Plus className="h-4 w-4" aria-hidden />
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
                  className="min-w-0 font-mono"
                />
                <Button onClick={handleAdd} disabled={adding || !newDomain.trim()} className="shrink-0">
                  {adding ? t("admin.shortAdding") : t("admin.add")}
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">{t("admin.shortAddHint")}</p>

              <div className="space-y-2 border-t pt-3">
                <FormField
                  label={
                    <span className="flex items-center gap-2">
                      <ListPlus className="h-4 w-4" aria-hidden />
                      {t("admin.shortBulkTitle")}
                    </span>
                  }
                  htmlFor="short-bulk-domains"
                >
                  <Textarea
                    id="short-bulk-domains"
                    value={bulkText}
                    onChange={(e) => setBulkText(e.target.value)}
                    placeholder={t("admin.shortBulkPlaceholder")}
                    spellCheck={false}
                    rows={6}
                    className="font-mono text-xs"
                  />
                </FormField>
                <div className="flex flex-wrap items-center gap-3">
                  <Button onClick={handleBulk} disabled={bulkBusy || bulkText.trim().length === 0}>
                    <ListPlus className="me-2 h-4 w-4" aria-hidden />
                    {bulkBusy ? t("admin.shortImporting") : t("admin.shortBulkBtn")}
                  </Button>
                  <span className="text-xs text-muted-foreground">{t("admin.shortBulkCount", { n: splitNames(bulkText).length, max: MAX_BULK })}</span>
                </div>

                {addResult && (
                  <Alert variant="info" className="space-y-1 [&_p]:text-sm">
                    <p className="font-medium">{t("admin.shortResultAdded", { n: addResult.added })}</p>
                    {addResult.duplicates > 0 && <p className="text-muted-foreground">{t("admin.shortResultDuplicates", { n: addResult.duplicates })}</p>}
                    {addResult.limited > 0 && <p className="text-warning">{t("admin.shortResultLimited", { n: addResult.limited })}</p>}
                    {addResult.invalid_count > 0 && (
                      <p className="text-destructive">
                        {t("admin.shortResultInvalid", { n: addResult.invalid_count })}:{" "}
                        <span className="break-all font-mono text-xs">{addResult.invalid.map((i) => i.domain).join(", ")}</span>
                      </p>
                    )}
                    {addResult.added > 0 && <p className="text-xs text-muted-foreground">{t("admin.shortResultPending")}</p>}
                  </Alert>
                )}
              </div>
            </CardContent>
          </Card>

          {/* Mailbox lookup */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <Search className="h-4 w-4" aria-hidden />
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
                  className="min-w-0 font-mono"
                />
                <Button onClick={() => searchMailboxes()} disabled={mailboxSearching || !mailboxQuery.trim()} className="shrink-0">
                  {mailboxSearching ? t("admin.shortSearching") : t("admin.shortLookupBtn")}
                </Button>
              </div>

              {mailboxes && (
                <DataTable minWidth={720} columns={5} empty={mailboxes.items.length === 0 ? t("admin.shortLookupEmpty") : null}>
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b bg-muted/40 text-muted-foreground">
                        <Th>{t("admin.shortColEmail")}</Th>
                        <Th>{t("admin.shortColDomain")}</Th>
                        <Th className="whitespace-nowrap">{t("admin.shortColExpires")}</Th>
                        <Th className="text-end">{t("admin.shortColMails")}</Th>
                        <Th className="text-end">{t("admin.actionsCol")}</Th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {mailboxes.items.map((mb) => (
                        <tr key={mb.id} className="transition-colors duration-fast hover:bg-accent/50">
                          <Td className="break-all font-mono text-xs">{mb.email}</Td>
                          <Td className="break-all font-mono text-xs">{mb.domain}</Td>
                          <Td className="whitespace-nowrap text-xs text-muted-foreground tabular-nums">{formatDateTime(mb.expires_at)}</Td>
                          <Td className="text-end text-xs tabular-nums">{mb.email_count}</Td>
                          <Td className="whitespace-nowrap text-end">
                            <Button size="sm" variant="ghost" onClick={() => openMailbox(mb.id)}>
                              {t("admin.view")}
                            </Button>
                          </Td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </DataTable>
              )}
            </CardContent>
          </Card>
        </div>
      </div>

      {/* Domain table */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-base font-semibold">
            <Globe className="h-4 w-4" aria-hidden />
            {t("admin.shortListTitle", { n: data?.total ?? 0 })}
          </h2>
          <Button size="sm" variant="outline" onClick={() => handleCheck()}>
            {t("admin.shortCheckAll")}
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[200px] max-w-sm flex-1">
            <Search className="pointer-events-none absolute start-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input
              placeholder={t("admin.shortSearchPlaceholder")}
              aria-label={t("admin.shortSearchPlaceholder")}
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              onKeyDown={(e) => {
                // Not the Enter that ends an IME composition (Safari sends it
                // as a plain one).
                if (e.key === "Enter" && !e.nativeEvent.isComposing) submitSearch(searchInput.trim())
              }}
              className="ps-9 pe-9"
              spellCheck={false}
            />
            {searchInput && (
              <IconButton
                size="icon-sm"
                label={t("admin.shortClearSearch")}
                onClick={() => {
                  submitted.current = ""
                  setSearchInput("")
                  fetchDomains({ ...latest.current, page: 1, search: "", exact: false })
                }}
                className="absolute end-0.5 top-1/2 -translate-y-1/2"
              >
                <X className="h-4 w-4" aria-hidden />
              </IconButton>
            )}
          </div>
          <Select value={filters.category || ALL} onValueChange={(value) => pickCategory(value === ALL ? "" : value)}>
            <SelectTrigger aria-label={t("admin.shortFilterCategory")} className="w-auto min-w-[10rem] max-w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>{t("admin.shortFilterCategory")}</SelectItem>
              {stats?.categories.map((item) => (
                <SelectItem key={item.name} value={item.name}>
                  {item.name} ({item.total})
                </SelectItem>
              ))}
              <SelectItem value={NO_CATEGORY}>
                {t("admin.shortCategoryNone")} ({stats?.uncategorized ?? 0})
              </SelectItem>
            </SelectContent>
          </Select>
          {category && (
            <Select value={filters.suffix || ALL} onValueChange={(value) => pickSuffix(value === ALL ? "" : value)}>
              <SelectTrigger aria-label={t("admin.shortFilterSuffix")} className="w-auto min-w-[10rem] max-w-full font-mono">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>{t("admin.shortFilterSuffix")}</SelectItem>
                {category.suffix_counts.map((item) => (
                  <SelectItem key={item.suffix} value={item.suffix}>
                    {item.suffix} ({item.total})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <Select
            value={filters.status || ALL}
            onValueChange={(value) => {
              const next = (value === ALL ? "" : value) as "" | ShortDomainStatus
              fetchDomains({ ...latest.current, page: 1, status: next })
            }}
          >
            <SelectTrigger aria-label={t("admin.shortStatusAll")} className="w-auto min-w-[9rem] max-w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>{t("admin.shortStatusAll")}</SelectItem>
              {STATUSES.map((value) => (
                <SelectItem key={value} value={value}>
                  {t(STATUS_LABEL[value])}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button size="sm" variant="outline" disabled={loading} onClick={() => submitSearch(searchInput.trim())}>
            {loading ? t("admin.shortSearching") : t("admin.search")}
          </Button>
        </div>

        {/* More domains than one page holds: a selection can span them, which
            is what makes a batch out of thousands possible. */}
        {data && data.total > items.length && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span>{t("admin.shortMatched", { n: data.total, page: items.length })}</span>
            <Button size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={selecting || batchBusy} onClick={() => selectMatching(false)}>
              {selecting ? t("admin.shortSelecting") : t("admin.shortSelectAllMatched", { n: data.total })}
            </Button>
            {/* Of the disabled ones, those the check disabled for good: the
                ones to switch back on, or to delete, in one go. */}
            {stats && stats.domains_retired > 0 && (filters.status === "" || filters.status === "disabled") && (
              <Button size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={selecting || batchBusy} onClick={() => selectMatching(true)}>
                {t("admin.shortSelectRetired", { n: stats.domains_retired })}
              </Button>
            )}
          </div>
        )}

        {selected.size > 0 && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-card p-3 text-sm" role="region" aria-label={t("admin.shortSelected", { n: selected.size })}>
            <span className="text-muted-foreground">
              {selectionOffPage ? t("admin.shortSelectedBeyond", { n: selected.size }) : t("admin.shortSelected", { n: selected.size })}
            </span>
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
            <Button size="sm" variant="ghost" disabled={batchBusy} onClick={() => setSelected(new Set())}>
              {t("admin.shortClearSelection")}
            </Button>
            {/* A batch that goes in several requests: how far it got. */}
            {batchProgress && (
              <span role="status" className="text-muted-foreground">
                {t("admin.shortBatchProgress", { done: batchProgress.done, total: batchProgress.total })}
              </span>
            )}
          </div>
        )}

        <DataTable
          loading={loading && !data}
          columns={9}
          minWidth={960}
          empty={!loading && items.length === 0 ? (filtered ? t("admin.shortNoMatch") : t("admin.shortNoDomains")) : null}
        >
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/40 text-muted-foreground">
                <Th className="w-8">
                  <Checkbox checked={allOnPageSelected} onCheckedChange={() => togglePage()} aria-label={t("admin.shortSelectAll")} />
                </Th>
                <Th>{t("admin.shortColDomain")}</Th>
                <Th>{t("admin.shortColCategory")}</Th>
                <Th>{t("admin.shortColStatus")}</Th>
                <Th>{t("admin.shortColMx")}</Th>
                <Th className="whitespace-nowrap">{t("admin.shortColChecked")}</Th>
                <Th className="text-end">{t("admin.shortColTakes")}</Th>
                <Th className="text-end">{t("admin.shortColMailboxes")}</Th>
                <Th className="text-end">{t("admin.actionsCol")}</Th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {items.map((row) => (
                <tr key={row.id} className="transition-colors duration-fast hover:bg-accent/50">
                  <Td>
                    <Checkbox checked={selected.has(row.id)} onCheckedChange={() => toggleSelected(row.id)} aria-label={row.domain} />
                  </Td>
                  <Td className="min-w-[10rem] break-all font-mono text-xs">
                    <button
                      type="button"
                      className="min-h-6 text-start hover:underline"
                      title={t("admin.shortOnlyThisDomain")}
                      onClick={() => showOnly(row.domain)}
                    >
                      {row.domain}
                    </button>
                  </Td>
                  <Td className="whitespace-nowrap text-xs">{row.category ? <Badge variant="secondary">{row.category}</Badge> : "—"}</Td>
                  <Td className="whitespace-nowrap">{statusBadge(row)}</Td>
                  <Td className="max-w-[260px] text-xs">
                    <span className="break-all font-mono">{row.mx_records || "—"}</span>
                    {row.check_error && <span className="block break-all text-destructive">{row.check_error}</span>}
                  </Td>
                  <Td className="whitespace-nowrap text-xs text-muted-foreground tabular-nums">
                    {row.checked_at ? formatDateTime(row.checked_at) : t("admin.shortNeverChecked")}
                  </Td>
                  <Td className="whitespace-nowrap text-end text-xs tabular-nums">{row.take_count}</Td>
                  <Td className="whitespace-nowrap text-end text-xs tabular-nums">{row.taken_total}</Td>
                  <Td className="whitespace-nowrap text-end">
                    <Button size="sm" variant="ghost" disabled={busyId === row.id} onClick={() => handleToggle(row)}>
                      {row.enabled ? t("admin.shortDisable") : t("admin.shortEnable")}
                    </Button>
                    <IconButton size="icon-sm" label={t("admin.shortCheckNow")} disabled={busyId === row.id} onClick={() => handleCheck([row.id])}>
                      <RefreshCw className="h-4 w-4" aria-hidden />
                    </IconButton>
                    <IconButton
                      size="icon-sm"
                      label={t("admin.delete")}
                      disabled={busyId === row.id}
                      onClick={() => handleDelete(row)}
                      className="text-destructive hover:text-destructive"
                    >
                      <Trash2 className="h-4 w-4" aria-hidden />
                    </IconButton>
                  </Td>
                </tr>
              ))}
            </tbody>
          </table>
        </DataTable>

        <Pagination
          page={filters.page}
          perPage={PER_PAGE}
          total={data?.total ?? 0}
          hasNext={data?.has_next ?? false}
          busy={loading}
          onPage={(p) => fetchDomains({ ...latest.current, page: p })}
        />
      </section>

      {/* Recent mail of one mailbox */}
      <Dialog open={!!mailboxDetail} onOpenChange={(open) => !open && setMailboxDetail(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="break-all text-base">{mailboxDetail?.email}</DialogTitle>
            <DialogDescription className="text-xs">
              {mailboxDetail && `${mailboxDetail.domain} · ${t("admin.shortColExpires")} ${formatDateTime(mailboxDetail.expires_at)}`}
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-[360px] space-y-1 overflow-y-auto">
            {mailboxDetail && mailboxDetail.emails.length === 0 && <p className="text-sm text-muted-foreground">{t("admin.shortNoMail")}</p>}
            {mailboxDetail?.emails.map((mail) => (
              <div key={mail.id} className="space-y-0.5 rounded-md border p-2.5 text-xs">
                <p className="break-all font-medium">{mail.subject || t("admin.shortNoSubject")}</p>
                <p className="break-all font-mono text-muted-foreground">{mail.from_address}</p>
                <p className="text-muted-foreground">{formatDateTime(mail.received_at)}</p>
              </div>
            ))}
          </div>
          {mailboxDetail && (
            <div className="flex justify-end">
              <Button size="sm" variant="destructive" onClick={() => deleteMailbox(mailboxDetail.id, mailboxDetail.email)}>
                <Trash2 className="me-1.5 h-4 w-4" aria-hidden />
                {t("admin.delete")}
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
