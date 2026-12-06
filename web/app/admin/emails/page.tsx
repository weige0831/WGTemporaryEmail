"use client"

import { useEffect, useRef, useState } from "react"
import { Trash2, Eye, RefreshCw, LoaderCircle } from "lucide-react"
import { Button } from "@/components/ui/button"
import { IconButton } from "@/components/ui/icon-button"
import { DataTable, Td, Th } from "@/components/admin/data-table"
import { Pagination } from "@/components/admin/pagination"
import { SearchInput } from "@/components/admin/search-input"
import { PageHeader } from "@/components/admin/page-header"
import { useConfirm } from "@/components/admin/confirm-provider"
import { Badge } from "@/components/ui/badge"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { EmailHtmlFrame } from "@/components/email-html"
import {
  adminApi,
  ApiError,
  type AdminEmailList,
  type AdminEmailDetail,
  formatDateTime,
} from "@/lib/admin-api"
import { useI18n } from "@/lib/i18n"
import { toast } from "@/lib/notify"
import { cn, formatBytes } from "@/lib/utils"

const PER_PAGE = 20

export default function AdminEmails() {
  const { t } = useI18n()
  const confirm = useConfirm()
  const [data, setData] = useState<AdminEmailList | null>(null)
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState("")
  const [searchInput, setSearchInput] = useState("")
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState("")
  // The mail being looked at: its id while it is on its way (the dialog is
  // open then), the mail itself once it has come.
  const [viewing, setViewing] = useState<string | null>(null)
  const [detail, setDetail] = useState<AdminEmailDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  // The number of the latest request for the list, and of the latest mail
  // asked for: an answer to an earlier one is left alone (a slow search
  // arriving under text changed since; "View" on a second mail before the
  // first was shown).
  const listSeq = useRef(0)
  const detailSeq = useRef(0)

  const fetchEmails = async (p = page, q = search) => {
    const mine = ++listSeq.current
    setLoading(true)
    setError("")
    try {
      const res = await adminApi.listEmails({ page: p, per_page: PER_PAGE, search: q || undefined })
      if (listSeq.current !== mine) return
      // The last mail of the last page deleted: that page is empty now. The
      // one before is shown, not "no emails" on "page 3 of 2".
      if (res.items.length === 0 && p > 1) {
        setPage(p - 1)
        await fetchEmails(p - 1, q)
        return
      }
      if (res.page !== p) setPage(res.page)
      setData(res)
    } catch (e) {
      if (listSeq.current !== mine) return
      if (e instanceof ApiError) setError(e.message)
      else setError(t("admin.loadFailed"))
    } finally {
      if (listSeq.current === mine) setLoading(false)
    }
  }

  useEffect(() => {
    // "View in email management" on the addresses page comes with the
    // address to look for.
    const wanted = new URLSearchParams(window.location.search).get("search")?.trim() || ""
    setSearchInput(wanted)
    setSearch(wanted)
    fetchEmails(1, wanted)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const handleSearch = () => {
    setPage(1)
    setSearch(searchInput)
    fetchEmails(1, searchInput)
  }

  const closeDetail = () => {
    setViewing(null)
    setDetail(null)
  }

  const handleView = async (id: string) => {
    const mine = ++detailSeq.current
    setDetailLoading(true)
    // Open now, and say in it that the mail is on its way: until it had come
    // there was nothing to be seen for the click.
    setDetail(null)
    setViewing(id)
    try {
      const got = await adminApi.getEmail(id)
      if (detailSeq.current !== mine) return
      setDetail(got)
    } catch (e) {
      if (detailSeq.current !== mine) return
      closeDetail()
      if (e instanceof ApiError) toast.error(e.message)
    } finally {
      if (detailSeq.current === mine) setDetailLoading(false)
    }
  }

  const handleDelete = async (id: string) => {
    const yes = await confirm({ title: t("common.delete"), description: t("admin.deleteEmailConfirm"), confirmLabel: t("common.delete") })
    if (!yes) return
    try {
      await adminApi.deleteEmail(id)
      if (viewing === id) closeDetail()
      fetchEmails()
    } catch (e) {
      if (e instanceof ApiError) toast.error(e.message)
    }
  }

  return (
    <div className="space-y-4">
      <PageHeader
        title={t("admin.emailsTitle")}
        actions={
          <>
            <SearchInput
              value={searchInput}
              onChange={setSearchInput}
              onSearch={handleSearch}
              placeholder={t("admin.searchEmailsPlaceholder")}
            />
            <IconButton label={t("admin.refresh")} onClick={() => fetchEmails()} disabled={loading}>
              <RefreshCw className={cn("h-4 w-4", loading && "animate-spin")} aria-hidden />
            </IconButton>
          </>
        }
      />

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      <DataTable
        loading={loading && !data}
        columns={6}
        minWidth={720}
        empty={data && data.items.length === 0 ? (search ? t("ui.noMatches") : t("admin.noEmails")) : null}
      >
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b bg-muted/40 text-muted-foreground">
              <Th>{t("admin.subject")}</Th>
              <Th>{t("admin.fromCol")}</Th>
              <Th>{t("admin.toCol")}</Th>
              <Th className="whitespace-nowrap">{t("admin.timeCol")}</Th>
              <Th className="whitespace-nowrap">{t("admin.sizeCol")}</Th>
              <Th className="text-end">{t("admin.actionsCol")}</Th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {data?.items.map((e) => (
              <tr key={e.id} className="transition-colors duration-fast hover:bg-accent/50">
                <Td className="max-w-[280px]">
                  <div className="flex items-center gap-2">
                    {!e.is_read && <Badge variant="default">{t("admin.new")}</Badge>}
                    <span className="truncate">{e.subject || t("admin.noSubject")}</span>
                  </div>
                </Td>
                <Td className="max-w-[18rem] truncate font-mono text-xs">{e.from_address}</Td>
                <Td className="max-w-[18rem] truncate text-muted-foreground">{e.addresses.join(", ")}</Td>
                <Td className="whitespace-nowrap text-muted-foreground tabular-nums">{formatDateTime(e.received_at)}</Td>
                <Td className="whitespace-nowrap text-muted-foreground tabular-nums">{formatBytes(e.size_bytes)}</Td>
                <Td className="whitespace-nowrap text-end">
                  <Button size="sm" variant="ghost" onClick={() => handleView(e.id)}>
                    <Eye className="h-4 w-4" aria-hidden />
                    {t("admin.view")}
                  </Button>
                  <IconButton
                    size="icon-sm"
                    label={t("admin.deleteThisEmail")}
                    onClick={() => handleDelete(e.id)}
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
            fetchEmails(p)
          }}
        />
      )}

      {/* 邮件详情 */}
      <Dialog open={viewing !== null} onOpenChange={(open) => !open && closeDetail()}>
        <DialogContent className="sm:max-w-2xl max-h-[85vh] overflow-y-auto">
          {detailLoading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
              <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden />
              {t("admin.loading")}
            </div>
          ) : detail ? (
            <>
              <DialogHeader>
                <DialogTitle>{detail.subject || t("admin.noSubject")}</DialogTitle>
                <DialogDescription>
                  <span className="font-mono">{detail.from_address}</span> →{" "}
                  <span className="font-mono">{detail.addresses.join(", ")}</span>
                  <br />
                  {formatDateTime(detail.received_at)}
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-4 text-sm">
                <div className="flex flex-wrap gap-2">
                  {detail.dkim_valid !== null && (
                    <Badge variant={detail.dkim_valid ? "success" : "destructive"}>
                      {detail.dkim_valid ? t("admin.dkimPass") : t("admin.dkimFail")}
                    </Badge>
                  )}
                  {detail.spf_result && <Badge variant="outline">SPF: {detail.spf_result}</Badge>}
                  {detail.dmarc_result && <Badge variant="outline">DMARC: {detail.dmarc_result}</Badge>}
                  {detail.has_attachments && (
                    <Badge variant="secondary">{t("admin.attachmentsN", { n: detail.attachments.length })}</Badge>
                  )}
                </div>

                {detail.attachments.length > 0 && (
                  <div>
                    <h3 className="mb-2 font-semibold">{t("admin.attachments")}</h3>
                    <ul className="space-y-1">
                      {detail.attachments.map((a) => (
                        <li key={a.id} className="text-muted-foreground">
                          {a.filename} ({formatBytes(a.size_bytes)})
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {detail.body_plain ? (
                  <pre className="whitespace-pre-wrap font-mono text-xs bg-muted p-3 rounded-md">
                    {detail.body_plain}
                  </pre>
                ) : detail.body_html ? (
                  <EmailHtmlFrame
                    html={detail.body_html}
                    className="w-full min-h-[300px] border bg-white dark:brightness-90 rounded-md"
                  />
                ) : (
                  <p className="text-muted-foreground italic">{t("admin.noContent")}</p>
                )}

                <details>
                  <summary className="cursor-pointer text-muted-foreground">{t("admin.viewRawHeaders")}</summary>
                  <pre className="whitespace-pre-wrap font-mono text-xs bg-muted p-3 rounded-md mt-2">
                    {detail.raw_headers}
                  </pre>
                </details>

                <Button
                  variant="destructive"
                  size="sm"
                  onClick={() => handleDelete(detail.id)}
                  className="w-full"
                >
                  <Trash2 className="h-4 w-4 me-2" aria-hidden />
                  {t("admin.deleteThisEmail")}
                </Button>
              </div>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  )
}
