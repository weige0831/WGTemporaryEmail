"use client"

import { useEffect, useRef, useState } from "react"
import { Globe, Plus, Trash2, RefreshCw, ShieldCheck, TriangleAlert, ListPlus, LoaderCircle } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Checkbox } from "@/components/ui/checkbox"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Alert } from "@/components/ui/alert"
import { IconButton } from "@/components/ui/icon-button"
import { DataTable, Td, Th } from "@/components/admin/data-table"
import { PageHeader } from "@/components/admin/page-header"
import { useConfirm } from "@/components/admin/confirm-provider"
import {
  adminApi,
  ApiError,
  type DomainBatchResult,
  type DomainCheck,
  type DomainStats,
} from "@/lib/admin-api"
import { useI18n } from "@/lib/i18n"
import { toast } from "@/lib/notify"
import { cn } from "@/lib/utils"

type Say = (key: string, vars?: Record<string, string | number>) => string

export default function AdminDomains() {
  const { t } = useI18n()
  const confirm = useConfirm()
  const [domains, setDomains] = useState<DomainStats[]>([])
  const [newDomain, setNewDomain] = useState("")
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
  const [bulkResult, setBulkResult] = useState<DomainBatchResult | null>(null)
  // Counts are loaded separately: a wildcard entry can take seconds to count
  // on a large mailbox, and it must not block rendering the domain list.
  // null while on their way, "failed" when they could not be had (a dash
  // then: the "…" stayed for good).
  const [counts, setCounts] = useState<Record<string, { address_count: number; email_count: number }> | null | "failed">(null)
  // What is on its way, by what was asked for. A change that was asked for
  // is not asked for again until its answer is in: two clicks on "add" added
  // twice, and the switches of a domain could be sent off in both directions
  // at once.
  const pendingRef = useRef(new Set<string>())
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set())

  // Runs one change under its name; a second one of the same name, while the
  // first is on its way, is left out.
  const change = async (name: string, run: () => Promise<void>) => {
    if (pendingRef.current.has(name)) return
    pendingRef.current.add(name)
    setPending(new Set(pendingRef.current))
    try {
      await run()
    } finally {
      pendingRef.current.delete(name)
      setPending(new Set(pendingRef.current))
    }
  }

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

  const handleAdd = () =>
    change("add", async () => {
      const domain = newDomain.trim().toLowerCase()
      if (!domain) return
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
      }
    })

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

  const handleBulkImport = () =>
    change("bulk", async () => {
      const text = bulkText.trim()
      if (!text) return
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
      }
    })

  const handleToggle = (domain: string, enabled: boolean) =>
    change(`enabled:${domain}`, async () => {
      // Turning a domain off is asked about; turning it on is not.
      if (!enabled) {
        const yes = await confirm({ title: t("admin.domainDisable"), description: t("admin.disableDomainConfirm", { domain }) })
        if (!yes) return
      }
      setError("")
      setNotice("")
      try {
        await adminApi.setDomainEnabled(domain, enabled)
        setNotice(enabled ? t("admin.domainEnabledNotice", { domain }) : t("admin.domainDisabledNotice", { domain }))
        await fetchDomains()
      } catch (e) {
        if (e instanceof ApiError) setError(e.message)
        else setError(t("admin.toggleFailed"))
      }
    })

  const handleRemove = (domain: string) =>
    change(`remove:${domain}`, async () => {
      const yes = await confirm({
        title: t("admin.removeDomain"),
        description: t("admin.removeDomainConfirm", { domain }),
        confirmLabel: t("common.delete"),
      })
      if (!yes) return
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
    })

  const handleTogglePrivate = (domain: string, isPrivate: boolean) =>
    change(`private:${domain}`, async () => {
      // Making a domain private is asked about (addresses on it then need an
      // API token); making it public is not.
      if (isPrivate) {
        const yes = await confirm({ title: t("admin.domainMakePrivate"), description: t("admin.privateDomainConfirm", { domain }) })
        if (!yes) return
      }
      setError("")
      setNotice("")
      try {
        await adminApi.setDomainPrivate(domain, isPrivate)
        setNotice(isPrivate ? t("admin.privateDomainEnabledNotice", { domain }) : t("admin.privateDomainDisabledNotice", { domain }))
        await fetchDomains()
      } catch (e) {
        if (e instanceof ApiError) setError(e.message)
        else setError(t("admin.toggleFailed"))
      }
    })

  const adding = pending.has("add")
  const importing = pending.has("bulk")
  const count = (domain: string, what: "address_count" | "email_count") =>
    counts === "failed" ? "-" : (counts?.[domain]?.[what] ?? "…")

  return (
    <div className="space-y-4">
      <PageHeader
        title={t("admin.domainsTitle")}
        actions={
          <IconButton label={t("admin.refresh")} onClick={fetchDomains}>
            <RefreshCw className="h-4 w-4" aria-hidden />
          </IconButton>
        }
      />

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

      <div className="grid gap-4 xl:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
        <div className="space-y-4 xl:sticky xl:top-[4.5rem] xl:self-start">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">{t("admin.addDomain")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              <div className="flex gap-2">
                <Input
                  placeholder={t("admin.addDomainPlaceholder")}
                  aria-label={t("admin.addDomain")}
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
                  {adding ? <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden /> : <Plus className="me-2 h-4 w-4" aria-hidden />}
                  {t("admin.add")}
                </Button>
              </div>
              <p className="mt-2 text-xs text-muted-foreground">{t("admin.domainDnsHint")}</p>
              <p className="text-xs text-muted-foreground">{t("admin.wildcardHint")}</p>
              <p className="text-xs text-muted-foreground">{t("admin.privateDomainHint")}</p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <ListPlus className="h-4 w-4" aria-hidden />
                {t("admin.bulkImportTitle")}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <Textarea
                value={bulkText}
                onChange={(e) => setBulkText(e.target.value)}
                aria-label={t("admin.bulkImportTitle")}
                placeholder={t("admin.bulkImportPlaceholder")}
                spellCheck={false}
                rows={6}
                className="font-mono text-xs"
              />
              <div className="flex flex-wrap items-center gap-3">
                <Button onClick={handleBulkImport} disabled={importing || !bulkText.trim()}>
                  {importing ? <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden /> : <ListPlus className="me-2 h-4 w-4" aria-hidden />}
                  {importing ? t("admin.bulkImporting") : t("admin.bulkImportBtn")}
                </Button>
                <label className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Checkbox checked={bulkCheck} onCheckedChange={(value) => setBulkCheck(value === true)} aria-label={t("admin.bulkImportCheckMx")} />
                  {t("admin.bulkImportCheckMx")}
                </label>
              </div>
              <p className="text-xs text-muted-foreground">{t("admin.bulkImportHint")}</p>

              {bulkResult && <BulkResult result={bulkResult} t={t} />}
            </CardContent>
          </Card>
        </div>

        <section className="min-w-0 space-y-3">
          <h2 className="flex items-center gap-2 text-base font-semibold">
            <Globe className="h-4 w-4" aria-hidden />
            {t("admin.configuredDomainsTitle", { n: domains.length })}
          </h2>
          <DataTable loading={!loaded} columns={7} minWidth={720} empty={loaded && domains.length === 0 ? t("admin.noDomainsConfigured") : null}>
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b bg-muted/40 text-muted-foreground">
                  <Th>{t("admin.domainCol")}</Th>
                  <Th>{t("admin.enabledCol")}</Th>
                  <Th>{t("admin.privateCol")}</Th>
                  <Th>{t("admin.addressCountCol")}</Th>
                  <Th>{t("admin.emailCountCol")}</Th>
                  <Th>{t("admin.dnsCol")}</Th>
                  <Th className="text-end">{t("admin.actionsCol")}</Th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {domains.map((d) => {
                  const busy = pending.has(`enabled:${d.domain}`) || pending.has(`private:${d.domain}`) || pending.has(`remove:${d.domain}`)
                  return (
                    <tr key={d.domain} className="transition-colors duration-fast hover:bg-accent/50">
                      <Td className="max-w-[16rem] truncate font-mono text-xs">{d.domain}</Td>
                      <Td>
                        <DomainState
                          enabled={d.enabled}
                          disabled={busy}
                          onToggle={(next) => handleToggle(d.domain, next)}
                          t={t}
                        />
                      </Td>
                      <Td>
                        <DomainPrivacy
                          isPrivate={d.private}
                          disabled={busy}
                          onToggle={(next) => handleTogglePrivate(d.domain, next)}
                          t={t}
                        />
                      </Td>
                      <Td className="tabular-nums">{count(d.domain, "address_count")}</Td>
                      <Td className="tabular-nums">{count(d.domain, "email_count")}</Td>
                      <Td>
                        <DnsStatus
                          check={checks[d.domain]}
                          checking={checking.has(d.domain)}
                          onCheck={() => runCheck(d.domain)}
                          t={t}
                        />
                      </Td>
                      <Td className="text-end">
                        <IconButton
                          size="icon-sm"
                          label={domains.length <= 1 ? t("admin.cannotRemoveLast") : t("admin.removeDomain")}
                          disabled={domains.length <= 1 || busy}
                          onClick={() => handleRemove(d.domain)}
                          className="text-destructive hover:text-destructive"
                        >
                          <Trash2 className="h-4 w-4" aria-hidden />
                        </IconButton>
                      </Td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </DataTable>
        </section>
      </div>
    </div>
  )
}

// What a bulk import came to: the counts, and the domains that were left out
// and why.
function BulkResult({ result, t }: { result: DomainBatchResult; t: Say }) {
  const unchecked = result.checks.filter((c) => !c.matches).length
  return (
    <Alert variant="info" className="space-y-1 [&_p]:text-sm">
      <p className="font-medium">{t("admin.bulkImportAdded", { n: result.added.length })}</p>
      {result.skipped.length > 0 && (
        <p className="text-muted-foreground">
          {t("admin.bulkImportSkipped", { n: result.skipped.length })}: <span className="break-all font-mono text-xs">{result.skipped.join(", ")}</span>
        </p>
      )}
      {result.invalid.length > 0 && (
        <p className="text-destructive">
          {t("admin.bulkImportInvalid", { n: result.invalid.length })}: <span className="break-all font-mono text-xs">{result.invalid.join(", ")}</span>
        </p>
      )}
      {result.limited.length > 0 && (
        <p className="text-warning">
          {t("admin.bulkImportLimited", { n: result.limited.length })}: <span className="break-all font-mono text-xs">{result.limited.join(", ")}</span>
        </p>
      )}
      {result.added.length > 0 && result.checks.length < result.added.length && (
        <p className="text-xs text-muted-foreground">
          {t("admin.bulkImportPartialCheck", { checked: result.checks.length, total: result.added.length })}
        </p>
      )}
      {unchecked > 0 && <p className="text-warning">{t("admin.bulkImportDnsPending", { n: unchecked })}</p>}
    </Alert>
  )
}

// 域名的启用状态：停用后不能创建新地址，已有地址（未过期）照常收信与查看。
function DomainState({ enabled, disabled, onToggle, t }: { enabled: boolean; disabled: boolean; onToggle: (next: boolean) => void; t: Say }) {
  return (
    <div className="flex items-center gap-2">
      {enabled ? <Badge variant="success">{t("admin.domainEnabled")}</Badge> : <Badge variant="outline">{t("admin.domainDisabled")}</Badge>}
      <Button size="sm" variant="ghost" className="h-7 text-xs" disabled={disabled} onClick={() => onToggle(!enabled)}>
        {enabled ? t("admin.domainDisable") : t("admin.domainEnable")}
      </Button>
    </div>
  )
}

// 私密域名：不出现在公开域名列表，短效/长效邮箱都必须带 API Token 才能创建。
function DomainPrivacy({ isPrivate, disabled, onToggle, t }: { isPrivate: boolean; disabled: boolean; onToggle: (next: boolean) => void; t: Say }) {
  return (
    <div className="flex items-center gap-2">
      {isPrivate ? <Badge variant="secondary">{t("admin.domainPrivate")}</Badge> : <Badge variant="outline">{t("admin.domainPublic")}</Badge>}
      <Button size="sm" variant="ghost" className="h-7 text-xs" disabled={disabled} onClick={() => onToggle(!isPrivate)}>
        {isPrivate ? t("admin.domainMakePublic") : t("admin.domainMakePrivate")}
      </Button>
    </div>
  )
}

// 每个域名的 MX 记录状态：正确 / 未指向本机 / 无记录 / 查询失败，均可手动复查。
function DnsStatus({ check, checking, onCheck, t }: { check?: DomainCheck; checking: boolean; onCheck: () => void; t: Say }) {
  if (checking) {
    return (
      <span className="inline-flex items-center gap-1 text-xs text-muted-foreground" role="status">
        <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden />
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
  // The result, and the way to ask again: said again by a press on it.
  const again = t("admin.dnsCheck")
  const look = "inline-flex max-w-[18rem] items-start gap-1 text-start text-xs hover:underline"
  if (check.error) {
    return (
      <button type="button" onClick={onCheck} className={cn(look, "text-destructive")} aria-label={`${t("admin.dnsError", { err: check.error })} (${again})`}>
        <TriangleAlert className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden />
        <span className="break-words">{t("admin.dnsError", { err: check.error })}</span>
      </button>
    )
  }
  if (check.matches) {
    return (
      <button type="button" onClick={onCheck} className={cn(look, "text-success")} aria-label={`${t("admin.dnsOk", { host: check.expected })} (${again})`}>
        <ShieldCheck className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden />
        <span className="break-words">{t("admin.dnsOk", { host: check.expected })}</span>
      </button>
    )
  }
  const found = check.records.length ? check.records.join(", ") : t("admin.dnsNone")
  return (
    <button type="button" onClick={onCheck} className={cn(look, "text-warning")} aria-label={`${t("admin.dnsMismatch", { found, expected: check.expected })} (${again})`}>
      <TriangleAlert className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden />
      <span className="break-words">{t("admin.dnsMismatch", { found, expected: check.expected })}</span>
    </button>
  )
}
