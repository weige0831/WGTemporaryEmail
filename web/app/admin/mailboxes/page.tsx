"use client"

import { useEffect, useRef, useState } from "react"
import Link from "next/link"
import { RefreshCw, Trash2, UserPlus, Eraser, Clock, Users, Mail, Database } from "lucide-react"
import { CopyButton } from "@/components/ui/copy-button"
import { Alert } from "@/components/ui/alert"
import { FormField } from "@/components/ui/field"
import { IconButton } from "@/components/ui/icon-button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { DataTable, Td, Th } from "@/components/admin/data-table"
import { Pagination } from "@/components/admin/pagination"
import { SearchInput } from "@/components/admin/search-input"
import { PageHeader } from "@/components/admin/page-header"
import { StatCard } from "@/components/admin/stat-card"
import { useConfirm } from "@/components/admin/confirm-provider"
import { toneOf } from "@/components/tones"
import { Button, buttonVariants } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  adminApi,
  ApiError,
  type AdminPermanentAddressList,
  type AdminPermanentStats,
  type AdminPermanentCreated,
  formatDateTime,
} from "@/lib/admin-api"
import { cn, formatBytes } from "@/lib/utils"
import { useI18n } from "@/lib/i18n"

const PER_PAGE = 20

export default function AdminMailboxes() {
  const { t } = useI18n()
  const confirm = useConfirm()
  const [stats, setStats] = useState<AdminPermanentStats | null>(null)
  const [data, setData] = useState<AdminPermanentAddressList | null>(null)
  const [page, setPage] = useState(1)
  const [searchInput, setSearchInput] = useState("")
  const [search, setSearch] = useState("")
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [busy, setBusy] = useState(false)

  // 创建表单
  const [username, setUsername] = useState("")
  const [domain, setDomain] = useState("")
  const [domains, setDomains] = useState<string[]>([])
  const [created, setCreated] = useState<AdminPermanentCreated | null>(null)
  // The same request running twice in the same instant is refused here:
  // Enter twice in the name, before the page had drawn the busy button, made
  // two mailboxes.
  const working = useRef(false)
  // The number of the latest request for the list: an answer to an earlier
  // one is left alone (a slow search landing under text changed since).
  const listSeq = useRef(0)

  const fetchStats = async () => {
    try {
      setStats(await adminApi.getPermanentStats())
    } catch (e) {
      if (e instanceof ApiError) setError(e.message)
    }
  }

  const fetchList = async (p = page, q = search) => {
    const mine = ++listSeq.current
    setLoading(true)
    setError("")
    try {
      const res = await adminApi.listPermanentAddresses({ page: p, per_page: PER_PAGE, search: q || undefined })
      if (listSeq.current !== mine) return
      // The last mailbox of the last page deleted: the page is empty now.
      // The one before is shown.
      if (res.items.length === 0 && p > 1) {
        setPage(p - 1)
        await fetchList(p - 1, q)
        return
      }
      if (res.page !== p) setPage(res.page)
      setData(res)
    } catch (e) {
      if (listSeq.current !== mine) return
      if (e instanceof ApiError) setError(e.message)
    } finally {
      if (listSeq.current === mine) setLoading(false)
    }
  }

  useEffect(() => {
    fetchStats()
    fetchList()
    adminApi
      .listDomains(false)
      .then((d) => {
        // A wildcard ("*.example.com") is not an address a mailbox can be
        // created on: the sub-domain has to be chosen, which this form
        // does not do.
        const names = (d.domains || []).map((x) => x.domain).filter((name) => !name.startsWith("*."))
        setDomains(names)
        if (names.length) setDomain((prev) => prev || names[0])
      })
      .catch(() => {
        // 域名列表拿不到时保留手填输入框
      })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const doSearch = () => {
    setSearch(searchInput)
    setPage(1)
    fetchList(1, searchInput)
  }

  const handleCreate = async () => {
    if (working.current) return
    working.current = true
    setError("")
    setNotice("")
    if (!username.trim()) {
      setError(t("admin.mbNeedUsername"))
      working.current = false
      return
    }
    setBusy(true)
    try {
      const res = await adminApi.createPermanentAddress(username.trim(), domain || undefined)
      setCreated(res)
      setUsername("")
      fetchStats()
      // The list starts over at the first page; the buttons must say so.
      setPage(1)
      fetchList(1, search)
    } catch (e) {
      if (e instanceof ApiError) setError(e.message)
    } finally {
      setBusy(false)
      working.current = false
    }
  }

  const handlePurge = async (id: string, email: string) => {
    const yes = await confirm({ title: t("admin.mbPurgeEmails"), description: t("admin.mbPurgeConfirm", { email }), confirmLabel: t("common.delete") })
    if (!yes) return
    setError("")
    setNotice("")
    try {
      const res = await adminApi.purgePermanentEmails(id)
      setNotice(t("admin.mbPurged", { n: res.deleted_emails, email: res.email }))
      fetchStats()
      fetchList()
    } catch (e) {
      if (e instanceof ApiError) setError(e.message)
    }
  }

  const handleDelete = async (id: string, email: string) => {
    const yes = await confirm({ title: t("admin.mbDelete"), description: t("admin.mbDeleteConfirm", { email }), confirmLabel: t("common.delete") })
    if (!yes) return
    setError("")
    setNotice("")
    try {
      await adminApi.deleteAddress(id)
      setNotice(t("admin.mbDeleted", { email }))
      fetchStats()
      fetchList()
    } catch (e) {
      if (e instanceof ApiError) setError(e.message)
    }
  }

  const handleRunRetention = async () => {
    const yes = await confirm({ title: t("admin.mbRunRetention"), description: t("admin.mbRetentionConfirm"), confirmLabel: t("common.confirm") })
    if (!yes) return
    setError("")
    setNotice("")
    try {
      const res = await adminApi.runPermanentRetention()
      setNotice(t("admin.mbRetentionRan", { n: res.retention_deleted_emails }))
      fetchStats()
      fetchList()
    } catch (e) {
      if (e instanceof ApiError) setError(e.message)
    }
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title={t("admin.mbTitle")}
        description={t("admin.mbDesc")}
        actions={
          <IconButton
            label={t("admin.refresh")}
            onClick={() => {
              fetchStats()
              fetchList()
            }}
            disabled={loading}
          >
            <RefreshCw className={cn("h-4 w-4", loading && "animate-spin")} aria-hidden />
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

      {/* 概览 */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard
          label={t("admin.mbTotal")}
          value={stats ? stats.total : null}
          icon={<Users className="h-4 w-4" aria-hidden />}
          tone={toneOf(0)}
          hint={stats ? (stats.max_allowed > 0 ? t("admin.mbCap", { n: stats.max_allowed }) : t("admin.mbCapUnlimited")) : undefined}
        />
        <StatCard
          label={t("admin.mbEmails")}
          value={stats ? stats.total_emails : null}
          icon={<Mail className="h-4 w-4" aria-hidden />}
          tone={toneOf(2)}
          hint={stats ? t("admin.mbUnreadSub", { n: stats.unread_emails }) : undefined}
        />
        <StatCard
          label={t("admin.mbStorage")}
          value={stats ? stats.size_bytes : null}
          format={formatBytes}
          icon={<Database className="h-4 w-4" aria-hidden />}
          tone={toneOf(6)}
          hint={stats ? t("admin.mbWithEmails", { n: stats.with_emails }) : undefined}
        />
        <StatCard
          label={t("admin.mbRetentionTitle")}
          // 0 is a setting (keep everything), not a number of days.
          value={stats ? (stats.retention_days > 0 ? t("admin.mbRetentionDays", { n: stats.retention_days }) : t("admin.mbRetentionOff")) : null}
          icon={<Clock className="h-4 w-4" aria-hidden />}
          tone={toneOf(5)}
          footer={
            // Of more than one line where the card is narrow (on a phone,
            // in German): of one line it stood 70px out of the card.
            <Button size="sm" variant="outline" className="h-auto min-h-9 whitespace-normal py-1" onClick={handleRunRetention}>
              <Eraser className="me-1 h-3.5 w-3.5" aria-hidden />
              {t("admin.mbRunRetention")}
            </Button>
          }
        />
      </div>

      {/* 创建 */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <UserPlus className="h-4 w-4 text-primary" aria-hidden />
            {t("admin.mbCreateTitle")}
          </CardTitle>
          <CardDescription>{t("admin.mbCreateDesc")}</CardDescription>
        </CardHeader>
        <CardContent>
          <FormField label={t("admin.mbCreateBtn")} htmlFor="mb-username">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <Input
                id="mb-username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                // Not the Enter that ends an IME composition (Safari sends it
                // as a plain one).
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) void handleCreate()
                }}
                placeholder={t("admin.mbUsernamePlaceholder")}
                className="font-mono sm:max-w-[16rem]"
              />
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-muted-foreground" aria-hidden>
                  @
                </span>
                {domains.length > 0 ? (
                  <Select value={domain} onValueChange={setDomain}>
                    <SelectTrigger aria-label={t("admin.mbDomainPlaceholder")} className="w-auto min-w-[12rem] max-w-full font-mono">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {domains.map((d) => (
                        <SelectItem key={d} value={d} className="font-mono">
                          {d}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <Input
                    value={domain}
                    onChange={(e) => setDomain(e.target.value)}
                    placeholder={t("admin.mbDomainPlaceholder")}
                    aria-label={t("admin.mbDomainPlaceholder")}
                    className="w-full font-mono sm:w-56"
                  />
                )}
                <Button onClick={handleCreate} disabled={busy} className="shrink-0">
                  {busy ? t("admin.mbCreating") : t("admin.mbCreateBtn")}
                </Button>
              </div>
            </div>
          </FormField>
          {created && (
            <Alert variant="info" className="mt-4">
              <p className="break-all font-medium leading-snug">{t("admin.mbCreated", { email: created.email })}</p>
              <p className="mt-1 text-xs">{t("admin.mbCreatedNote")}</p>
              <div className="mt-2 flex gap-2">
                <Input value={created.token} readOnly aria-label={t("admin.mbCopyToken")} className="font-mono text-xs" />
                <CopyButton value={created.token} label={t("admin.mbCopyToken")} size="sm" className="shrink-0" />
              </div>
            </Alert>
          )}
        </CardContent>
      </Card>

      {/* 列表 */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold">{t("admin.mbListTitle", { n: data?.total ?? 0 })}</h2>
          <Link href="/admin/emails" className={buttonVariants({ variant: "ghost", size: "sm" })}>
            {t("admin.viewInEmails")}
          </Link>
        </div>
        <SearchInput value={searchInput} onChange={setSearchInput} onSearch={doSearch} placeholder={t("admin.mbSearchPlaceholder")} />
        <DataTable
          loading={loading && !data}
          columns={7}
          minWidth={860}
          empty={data && data.items.length === 0 ? (search ? t("ui.noMatches") : t("admin.mbNoMailboxes")) : null}
        >
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/40 text-muted-foreground">
                <Th>{t("admin.emailCol")}</Th>
                <Th>{t("admin.emailCountCol")}</Th>
                <Th>{t("admin.unreadCol")}</Th>
                <Th>{t("admin.mbSizeCol")}</Th>
                <Th className="whitespace-nowrap">{t("admin.createdCol")}</Th>
                <Th className="whitespace-nowrap">{t("admin.mbLastEmailCol")}</Th>
                <Th className="text-end">{t("admin.actionsCol")}</Th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {data?.items.map((m) => (
                <tr key={m.id} className="transition-colors duration-fast hover:bg-accent/50">
                  <Td>
                    <div className="flex items-center gap-2">
                      <span className="max-w-[240px] truncate font-mono text-xs">{m.email}</span>
                      <Badge variant="default" className="shrink-0 text-xs">
                        {t("admin.permanent")}
                      </Badge>
                    </div>
                  </Td>
                  <Td className="tabular-nums">{m.email_count}</Td>
                  <Td className="tabular-nums">{m.unread_count > 0 ? <Badge variant="default">{m.unread_count}</Badge> : "0"}</Td>
                  <Td className="whitespace-nowrap text-muted-foreground tabular-nums">{formatBytes(m.size_bytes)}</Td>
                  <Td className="whitespace-nowrap text-muted-foreground tabular-nums">{formatDateTime(m.created_at)}</Td>
                  <Td className="whitespace-nowrap text-muted-foreground tabular-nums">
                    {m.last_email_at ? formatDateTime(m.last_email_at) : t("admin.mbNever")}
                  </Td>
                  <Td className="whitespace-nowrap text-end">
                    <IconButton
                      size="icon-sm"
                      label={t("admin.mbPurgeEmails")}
                      onClick={() => handlePurge(m.id, m.email)}
                    >
                      <Eraser className="h-4 w-4" aria-hidden />
                    </IconButton>
                    <IconButton
                      size="icon-sm"
                      label={t("admin.mbDelete")}
                      onClick={() => handleDelete(m.id, m.email)}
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
        {data && (
          <Pagination
            page={page}
            perPage={PER_PAGE}
            total={data.total}
            hasNext={data.has_next}
            onPage={(p) => {
              setPage(p)
              fetchList(p)
            }}
          />
        )}
      </section>

      <Dialog open={!!created} onOpenChange={(open) => !open && setCreated(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t("admin.mbCreatedDialogTitle")}</DialogTitle>
            <DialogDescription>{t("admin.mbCreatedNote")}</DialogDescription>
          </DialogHeader>
          {created && (
            <div className="space-y-3 text-sm">
              <p className="font-mono break-all">{created.email}</p>
              <div className="flex gap-2">
                <Input value={created.token} readOnly aria-label={t("admin.mbCopyToken")} className="font-mono text-xs" />
                <CopyButton value={created.token} label={t("admin.mbCopyToken")} size="sm" className="shrink-0" />
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
