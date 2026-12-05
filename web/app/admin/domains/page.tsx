"use client"

import { useEffect, useRef, useState } from "react"
import { Globe, Plus, Trash2, RefreshCw, ShieldCheck, TriangleAlert, ListPlus } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import {
  adminApi,
  ApiError,
  type DomainBatchResult,
  type DomainCheck,
  type DomainStats,
} from "@/lib/admin-api"
import { useI18n } from "@/lib/i18n"
import { toast } from "@/lib/notify"

export default function AdminDomains() {
  const { t } = useI18n()
  const [domains, setDomains] = useState<DomainStats[]>([])
  const [newDomain, setNewDomain] = useState("")
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  // MX 记录检查结果：域名加了但 DNS 没指过来时，邮件会静默丢失，
  // 所以这里把检查结果直接摆在操作者面前。
  const [checks, setChecks] = useState<Record<string, DomainCheck>>({})
  // One check at a time per domain, each on its own (there was one slot
  // for all: a second check made the first look finished).
  const [checking, setChecking] = useState<ReadonlySet<string>>(() => new Set())
  const checkingRef = useRef(new Set<string>())
  // Whether the list has been asked for: until it has, the page said "No
  // domains configured" - it is in the HTML the page starts with.
  const [loaded, setLoaded] = useState(false)
  // 批量导入（每行一个域名）
  const [bulkText, setBulkText] = useState("")
  const [bulkCheck, setBulkCheck] = useState(true)
  const [bulkBusy, setBulkBusy] = useState(false)
  const [bulkResult, setBulkResult] = useState<DomainBatchResult | null>(null)
  // Counts are loaded separately: a wildcard entry can take seconds to count
  // on a large mailbox, and it must not block rendering the domain list.
  // null while on their way, "failed" when they could not be had (a dash
  // then: the "…" stayed for good).
  const [counts, setCounts] = useState<Record<string, { address_count: number; email_count: number }> | null | "failed">(null)

  const fetchCounts = async () => {
    try {
      const res = await adminApi.getDomainCounts()
      setCounts(res.counts)
    } catch {
      // Counts are informational; the rest of the page stays usable.
      setCounts("failed")
    }
  }

  const fetchDomains = async () => {
    setError("")
    try {
      const res = await adminApi.listDomains(false)
      setDomains(res.domains)
      // Do not await: the list renders immediately, counts fill in later.
      fetchCounts()
    } catch (e) {
      if (e instanceof ApiError) setError(e.message)
      else setError(t("admin.loadFailed"))
    } finally {
      setLoaded(true)
    }
  }

  useEffect(() => {
    fetchDomains()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const handleAdd = async () => {
    const domain = newDomain.trim().toLowerCase()
    if (!domain) return
    setLoading(true)
    setError("")
    setNotice("")
    try {
      const res = await adminApi.addDomain(domain)
      setNewDomain("")
      setNotice(t("admin.domainAdded", { domain }))
      if (res.check) {
        setChecks((prev) => ({ ...prev, [domain]: res.check as DomainCheck }))
      } else {
        runCheck(domain)
      }
      await fetchDomains()
    } catch (e) {
      if (e instanceof ApiError) setError(e.message)
      else setError(t("admin.addFailed"))
    } finally {
      setLoading(false)
    }
  }

  const runCheck = async (domain: string) => {
    if (checkingRef.current.has(domain)) return
    checkingRef.current.add(domain)
    setChecking(new Set(checkingRef.current))
    try {
      const result = await adminApi.checkDomain(domain)
      setChecks((prev) => ({ ...prev, [domain]: result }))
    } catch (e) {
      // The last result stays; the failure is said (it was not, and the
      // button looked as if nothing had been asked for).
      if (e instanceof ApiError) toast.error(e.message)
    } finally {
      checkingRef.current.delete(domain)
      setChecking(new Set(checkingRef.current))
    }
  }

  const handleBulkImport = async () => {
    const text = bulkText.trim()
    if (!text) return
    setBulkBusy(true)
    setError("")
    setNotice("")
    setBulkResult(null)
    try {
      const res = await adminApi.addDomainsBatch(text, bulkCheck)
      setBulkResult(res)
      // 把返回的 MX 检查结果并进表格，未检查的留给用户点单个域名复查
      if (res.checks?.length) {
        setChecks((prev) => {
          const next = { ...prev }
          res.checks.forEach((c) => {
            next[c.domain] = c
          })
          return next
        })
      }
      if (res.added.length) setBulkText("")
      await fetchDomains()
    } catch (e) {
      if (e instanceof ApiError) setError(e.message)
      else setError(t("admin.bulkImportFailed"))
    } finally {
      setBulkBusy(false)
    }
  }

  const handleToggle = async (domain: string, enabled: boolean) => {
    if (!enabled && !confirm(t("admin.disableDomainConfirm", { domain }))) return
    setError("")
    setNotice("")
    try {
      await adminApi.setDomainEnabled(domain, enabled)
      setNotice(
        enabled
          ? t("admin.domainEnabledNotice", { domain })
          : t("admin.domainDisabledNotice", { domain }),
      )
      await fetchDomains()
    } catch (e) {
      if (e instanceof ApiError) setError(e.message)
      else setError(t("admin.toggleFailed"))
    }
  }

  const handleRemove = async (domain: string) => {
    if (!confirm(t("admin.removeDomainConfirm", { domain }))) return
    setError("")
    setNotice("")
    try {
      const res = await adminApi.removeDomain(domain)
      setNotice(t("admin.domainRemoved", { domain: res.removed, n: res.affected_addresses }))
      await fetchDomains()
    } catch (e) {
      if (e instanceof ApiError) setError(e.message)
      else setError(t("admin.removeFailed"))
    }
  }

  const handleTogglePrivate = async (domain: string, isPrivate: boolean) => {
    if (isPrivate && !confirm(t("admin.privateDomainConfirm", { domain }))) return
    setError("")
    setNotice("")
    try {
      await adminApi.setDomainPrivate(domain, isPrivate)
      setNotice(
        isPrivate
          ? t("admin.privateDomainEnabledNotice", { domain })
          : t("admin.privateDomainDisabledNotice", { domain }),
      )
      await fetchDomains()
    } catch (e) {
      if (e instanceof ApiError) setError(e.message)
      else setError(t("admin.toggleFailed"))
    }
  }

  return (
    <div className="space-y-4">
      <h1 className="text-xl sm:text-2xl font-bold">{t("admin.domainsTitle")}</h1>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">{t("admin.addDomain")}</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex gap-2">
            <Input
              placeholder={t("admin.addDomainPlaceholder")}
              aria-label={t("admin.addDomain")}
              value={newDomain}
              onChange={(e) => setNewDomain(e.target.value)}
              // Not the Enter that ends an IME composition (Safari sends it
              // as a plain one), and not while one is being added.
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing && !loading && newDomain.trim()) void handleAdd()
              }}
              className="max-w-md font-mono"
            />
            <Button onClick={handleAdd} disabled={loading || !newDomain.trim()}>
              <Plus className="h-4 w-4 mr-2" />
              {t("admin.add")}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground mt-2">{t("admin.domainDnsHint")}</p>
          <p className="text-xs text-muted-foreground mt-1">{t("admin.wildcardHint")}</p>
          <p className="text-xs text-muted-foreground mt-1">{t("admin.privateDomainHint")}</p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <ListPlus className="h-4 w-4" />
            {t("admin.bulkImportTitle")}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <textarea
            value={bulkText}
            onChange={(e) => setBulkText(e.target.value)}
            aria-label={t("admin.bulkImportTitle")}
            placeholder={t("admin.bulkImportPlaceholder")}
            spellCheck={false}
            rows={6}
            className="w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm font-mono shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          />
          <div className="flex flex-wrap items-center gap-3">
            <Button onClick={handleBulkImport} disabled={bulkBusy || !bulkText.trim()}>
              <ListPlus className="h-4 w-4 mr-2" />
              {bulkBusy ? t("admin.bulkImporting") : t("admin.bulkImportBtn")}
            </Button>
            <label className="flex items-center gap-2 text-sm text-muted-foreground">
              <input
                type="checkbox"
                checked={bulkCheck}
                onChange={(e) => setBulkCheck(e.target.checked)}
                aria-label={t("admin.bulkImportCheckMx")}
                className="h-4 w-4 rounded border-input"
              />
              {t("admin.bulkImportCheckMx")}
            </label>
          </div>
          <p className="text-xs text-muted-foreground">{t("admin.bulkImportHint")}</p>

          {bulkResult && (
            <div className="rounded-md border p-3 text-sm space-y-1">
              <p className="text-primary">
                {t("admin.bulkImportAdded", { n: bulkResult.added.length })}
              </p>
              {bulkResult.skipped.length > 0 && (
                <p className="text-muted-foreground">
                  {t("admin.bulkImportSkipped", { n: bulkResult.skipped.length })}:{" "}
                  <span className="font-mono">{bulkResult.skipped.join(", ")}</span>
                </p>
              )}
              {bulkResult.invalid.length > 0 && (
                <p className="text-destructive">
                  {t("admin.bulkImportInvalid", { n: bulkResult.invalid.length })}:{" "}
                  <span className="font-mono">{bulkResult.invalid.join(", ")}</span>
                </p>
              )}
              {bulkResult.limited.length > 0 && (
                <p className="text-warning">
                  {t("admin.bulkImportLimited", { n: bulkResult.limited.length })}:{" "}
                  <span className="font-mono">{bulkResult.limited.join(", ")}</span>
                </p>
              )}
              {bulkResult.added.length > 0 && bulkResult.checks.length < bulkResult.added.length && (
                <p className="text-xs text-muted-foreground">
                  {t("admin.bulkImportPartialCheck", {
                    checked: bulkResult.checks.length,
                    total: bulkResult.added.length,
                  })}
                </p>
              )}
              {bulkResult.checks.filter((c) => !c.matches).length > 0 && (
                <p className="text-warning">
                  {t("admin.bulkImportDnsPending", {
                    n: bulkResult.checks.filter((c) => !c.matches).length,
                  })}
                </p>
              )}
            </div>
          )}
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

      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <CardTitle className="text-base flex items-center gap-2">
              <Globe className="h-4 w-4" />
              {t("admin.configuredDomainsTitle", { n: domains.length })}
            </CardTitle>
            <Button onClick={fetchDomains} variant="ghost" size="icon"
              aria-label={t("admin.refresh")}
              title={t("admin.refresh")}>
              <RefreshCw className="h-4 w-4" />
            </Button>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
          <table className="w-full text-sm min-w-[480px]">
            <thead>
              <tr className="border-b text-left text-muted-foreground">
                <th scope="col" className="p-3 font-medium">{t("admin.domainCol")}</th>
                <th scope="col" className="p-3 font-medium">{t("admin.enabledCol")}</th>
                <th scope="col" className="p-3 font-medium">{t("admin.privateCol")}</th>
                <th scope="col" className="p-3 font-medium">{t("admin.addressCountCol")}</th>
                <th scope="col" className="p-3 font-medium">{t("admin.emailCountCol")}</th>
                <th scope="col" className="p-3 font-medium">{t("admin.dnsCol")}</th>
                <th scope="col" className="p-3 font-medium text-right">{t("admin.actionsCol")}</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {!loaded && domains.length === 0 && (
                <tr>
                  <td colSpan={7} className="p-6 text-center text-muted-foreground">
                    {t("admin.loading")}
                  </td>
                </tr>
              )}
              {loaded && domains.length === 0 && (
                <tr>
                  <td colSpan={7} className="p-6 text-center text-muted-foreground">
                    {t("admin.noDomainsConfigured")}
                  </td>
                </tr>
              )}
              {domains.map((d) => (
                <tr key={d.domain} className="hover:bg-accent/50">
                  <td className="p-3 font-mono">{d.domain}</td>
                  <td className="p-3">
                    <DomainState
                      enabled={d.enabled}
                      onToggle={(next) => handleToggle(d.domain, next)}
                      t={t}
                    />
                  </td>
                  <td className="p-3">
                    <DomainPrivacy
                      isPrivate={d.private}
                      onToggle={(next) => handleTogglePrivate(d.domain, next)}
                      t={t}
                    />
                  </td>
                  <td className="p-3">{counts === "failed" ? "-" : counts?.[d.domain]?.address_count ?? "…"}</td>
                  <td className="p-3">{counts === "failed" ? "-" : counts?.[d.domain]?.email_count ?? "…"}</td>
                  <td className="p-3">
                    <DnsStatus
                      check={checks[d.domain]}
                      checking={checking.has(d.domain)}
                      onCheck={() => runCheck(d.domain)}
                      t={t}
                    />
                  </td>
                  <td className="p-3 text-right">
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={domains.length <= 1}
                      onClick={() => handleRemove(d.domain)}
                      aria-label={domains.length <= 1 ? t("admin.cannotRemoveLast") : t("admin.removeDomain")}
                      title={domains.length <= 1 ? t("admin.cannotRemoveLast") : t("admin.removeDomain")}
                    >
                      <Trash2 className="h-4 w-4 text-destructive" />
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </CardContent>
      </Card>
    </div>
  )
}

// 域名的启用状态：停用后不能创建新地址，已有地址（未过期）照常收信与查看。
function DomainState({  enabled,
  onToggle,
  t,
}: {
  enabled: boolean
  onToggle: (next: boolean) => void
  t: (key: string, vars?: Record<string, string | number>) => string
}) {
  return (
    <div className="flex items-center gap-2">
      {enabled ? (
        <Badge variant="success">{t("admin.domainEnabled")}</Badge>
      ) : (
        <Badge variant="outline">{t("admin.domainDisabled")}</Badge>
      )}
      <Button
        size="sm"
        variant="ghost"
        className="h-7 text-xs"
        onClick={() => onToggle(!enabled)}
      >
        {enabled ? t("admin.domainDisable") : t("admin.domainEnable")}
      </Button>
    </div>
  )
}

// 私密域名：不出现在公开域名列表，短效/长效邮箱都必须带 API Token 才能创建。
function DomainPrivacy({
  isPrivate,
  onToggle,
  t,
}: {
  isPrivate: boolean
  onToggle: (next: boolean) => void
  t: (key: string, vars?: Record<string, string | number>) => string
}) {
  return (
    <div className="flex items-center gap-2">
      {isPrivate ? (
        <Badge variant="secondary">{t("admin.domainPrivate")}</Badge>
      ) : (
        <Badge variant="outline">{t("admin.domainPublic")}</Badge>
      )}
      <Button
        size="sm"
        variant="ghost"
        className="h-7 text-xs"
        onClick={() => onToggle(!isPrivate)}
      >
        {isPrivate ? t("admin.domainMakePublic") : t("admin.domainMakePrivate")}
      </Button>
    </div>
  )
}

// 每个域名的 MX 记录状态：正确 / 未指向本机 / 无记录 / 查询失败，均可手动复查。
function DnsStatus({
  check,
  checking,
  onCheck,
  t,
}: {
  check?: DomainCheck
  checking: boolean
  onCheck: () => void
  t: (key: string, vars?: Record<string, string | number>) => string
}) {
  if (checking) {
    return (
      <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
        <RefreshCw className="h-3.5 w-3.5 animate-spin" />
        {t("admin.dnsChecking")}
      </span>
    )
  }
  if (!check) {
    return (
      <Button size="sm" variant="outline" className="h-7 text-xs" onClick={onCheck}>
        {t("admin.dnsCheck")}
      </Button>
    )
  }
  if (check.error) {
    return (
      <button onClick={onCheck} className="inline-flex items-center gap-1 text-xs text-destructive text-left">
        <TriangleAlert className="h-3.5 w-3.5 shrink-0" />
        {t("admin.dnsError", { err: check.error })}
      </button>
    )
  }
  if (check.matches) {
    return (
      <button onClick={onCheck} className="inline-flex items-center gap-1 text-xs text-success text-left">
        <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
        {t("admin.dnsOk", { host: check.expected })}
      </button>
    )
  }
  const found = check.records.length ? check.records.join(", ") : t("admin.dnsNone")
  return (
    <button onClick={onCheck} className="inline-flex items-center gap-1 text-xs text-warning text-left">
      <TriangleAlert className="h-3.5 w-3.5 shrink-0" />
      {t("admin.dnsMismatch", { found, expected: check.expected })}
    </button>
  )
}
