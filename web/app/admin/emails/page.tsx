"use client"

import { useEffect, useRef, useState } from "react"
import { Search, Trash2, Eye, RefreshCw, LoaderCircle } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Card, CardContent } from "@/components/ui/card"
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
import { formatBytes } from "@/lib/utils"

const PER_PAGE = 20

export default function AdminEmails() {
  const { t } = useI18n()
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
    if (!confirm(t("admin.deleteEmailConfirm"))) return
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
      <h1 className="text-xl sm:text-2xl font-bold">{t("admin.emailsTitle")}</h1>

      <div className="flex gap-2">
        <div className="relative flex-1 max-w-md">
          <Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder={t("admin.searchEmailsPlaceholder")}
            aria-label={t("admin.searchEmailsPlaceholder")}
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            // Not the Enter that ends an IME composition (Safari sends it as
            // a plain one).
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) handleSearch()
            }}
            className="pl-8"
          />
        </div>
        <Button onClick={handleSearch} variant="outline">
          {t("admin.search")}
        </Button>
        <Button onClick={() => fetchEmails()} variant="ghost" size="icon"
              aria-label={t("admin.refresh")}
              title={t("admin.refresh")} disabled={loading}>
          <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
        </Button>
      </div>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      <Card>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
          <table className="w-full text-sm min-w-[640px]">
            <thead>
              <tr className="border-b text-left text-muted-foreground">
                <th scope="col" className="p-3 font-medium">{t("admin.subject")}</th>
                <th scope="col" className="p-3 font-medium">{t("admin.fromCol")}</th>
                <th scope="col" className="p-3 font-medium">{t("admin.toCol")}</th>
                <th scope="col" className="p-3 font-medium">{t("admin.timeCol")}</th>
                <th scope="col" className="p-3 font-medium">{t("admin.sizeCol")}</th>
                <th scope="col" className="p-3 font-medium text-right">{t("admin.actionsCol")}</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {data?.items.length === 0 && (
                <tr>
                  <td colSpan={6} className="p-6 text-center text-muted-foreground">
                    {search ? t("ui.noMatches") : t("admin.noEmails")}
                  </td>
                </tr>
              )}
              {data?.items.map((e) => (
                <tr key={e.id} className="hover:bg-accent/50">
                  <td className="p-3 max-w-[260px]">
                    <div className="flex items-center gap-2">
                      {!e.is_read && <Badge variant="default">{t("admin.new")}</Badge>}
                      <span className="truncate">{e.subject || t("admin.noSubject")}</span>
                    </div>
                  </td>
                  <td className="p-3 max-w-[18rem] truncate">{e.from_address}</td>
                  <td className="p-3 max-w-[18rem] truncate text-muted-foreground">
                    {e.addresses.join(", ")}
                  </td>
                  <td className="p-3 whitespace-nowrap text-muted-foreground">
                    {formatDateTime(e.received_at)}
                  </td>
                  <td className="p-3 whitespace-nowrap text-muted-foreground">
                    {formatBytes(e.size_bytes)}
                  </td>
                  <td className="p-3 text-right whitespace-nowrap">
                    <Button size="sm" variant="ghost" onClick={() => handleView(e.id)}>
                      <Eye className="h-4 w-4 mr-1" />
                      {t("admin.view")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => handleDelete(e.id)}
                      aria-label={t("admin.deleteThisEmail")}
                      title={t("admin.deleteThisEmail")}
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

      {/* 分页 */}
      {data && data.total > 0 && (
        <div className="flex items-center justify-between text-sm text-muted-foreground">
          <span>
            {t("admin.totalItems", { n: data.total })} · {t("admin.pageOf", { p: data.page, n: Math.max(1, Math.ceil(data.total / PER_PAGE)) })}
          </span>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={page <= 1}
              onClick={() => {
                const p = page - 1
                setPage(p)
                fetchEmails(p)
              }}
            >
              {t("admin.prev")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={!data.has_next}
              onClick={() => {
                const p = page + 1
                setPage(p)
                fetchEmails(p)
              }}
            >
              {t("admin.next")}
            </Button>
          </div>
        </div>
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
                    <h4 className="font-semibold mb-2">{t("admin.attachments")}</h4>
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
                  <Trash2 className="h-4 w-4 mr-2" />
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
