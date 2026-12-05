"use client"

import { useEffect, useRef, useState } from "react"
import { useRouter } from "next/navigation"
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
import {
  adminApi,
  ApiError,
  type AdminAddressList,
  type AdminAddressDetail,
  formatDateTime,
} from "@/lib/admin-api"
import { useI18n } from "@/lib/i18n"
import { toast } from "@/lib/notify"

const PER_PAGE = 20

export default function AdminAddresses() {
  const { t } = useI18n()
  const router = useRouter()
  const [data, setData] = useState<AdminAddressList | null>(null)
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState("")
  const [searchInput, setSearchInput] = useState("")
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState("")
  // The address being looked at: its id while it is on its way (the dialog
  // is open then), the address itself once it has come.
  const [viewing, setViewing] = useState<string | null>(null)
  const [detail, setDetail] = useState<AdminAddressDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  // The number of the latest request for the list, and of the latest address
  // asked for: an answer to an earlier one is left alone.
  const listSeq = useRef(0)
  const detailSeq = useRef(0)

  const fetchAddresses = async (p = page, q = search) => {
    const mine = ++listSeq.current
    setLoading(true)
    setError("")
    try {
      const res = await adminApi.listAddresses({ page: p, per_page: PER_PAGE, search: q || undefined })
      if (listSeq.current !== mine) return
      // The last address of the last page deleted: the page is empty now.
      // The one before is shown.
      if (res.items.length === 0 && p > 1) {
        setPage(p - 1)
        await fetchAddresses(p - 1, q)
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
    fetchAddresses(1, "")
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const handleSearch = () => {
    setPage(1)
    setSearch(searchInput)
    fetchAddresses(1, searchInput)
  }

  const closeDetail = () => {
    setViewing(null)
    setDetail(null)
  }

  const handleView = async (id: string) => {
    const mine = ++detailSeq.current
    setDetailLoading(true)
    // Open now, and say in it that the address is on its way.
    setDetail(null)
    setViewing(id)
    try {
      const got = await adminApi.getAddress(id)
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
    if (!confirm(t("admin.deleteAddressConfirm"))) return
    try {
      await adminApi.deleteAddress(id)
      if (viewing === id) closeDetail()
      fetchAddresses()
    } catch (e) {
      if (e instanceof ApiError) toast.error(e.message)
    }
  }

  const statusBadge = (a: Pick<AdminAddressDetail, "address_type" | "is_expired">) =>
    a.address_type === "permanent" ? (
      <Badge variant="default">{t("admin.permanent")}</Badge>
    ) : a.is_expired ? (
      <Badge variant="outline">{t("admin.expired")}</Badge>
    ) : (
      <Badge variant="success">{t("admin.active")}</Badge>
    )

  return (
    <div className="space-y-4">
      <h1 className="text-xl sm:text-2xl font-bold">{t("admin.addressesTitle")}</h1>

      <div className="flex gap-2">
        <div className="relative flex-1 max-w-md">
          <Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder={t("admin.searchAddressesPlaceholder")}
            aria-label={t("admin.searchAddressesPlaceholder")}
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
        <Button onClick={() => fetchAddresses()} variant="ghost" size="icon"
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
          <table className="w-full text-sm min-w-[720px]">
            <thead>
              <tr className="border-b text-left text-muted-foreground">
                <th scope="col" className="p-3 font-medium">{t("admin.emailCol")}</th>
                <th scope="col" className="p-3 font-medium">{t("admin.statusCol")}</th>
                <th scope="col" className="p-3 font-medium">{t("admin.emailCountCol")}</th>
                <th scope="col" className="p-3 font-medium">{t("admin.unreadCol")}</th>
                <th scope="col" className="p-3 font-medium">{t("admin.createdCol")}</th>
                <th scope="col" className="p-3 font-medium">{t("admin.expiresCol")}</th>
                <th scope="col" className="p-3 font-medium text-right">{t("admin.actionsCol")}</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {data?.items.length === 0 && (
                <tr>
                  <td colSpan={7} className="p-6 text-center text-muted-foreground">
                    {search ? t("ui.noMatches") : t("admin.noAddresses")}
                  </td>
                </tr>
              )}
              {data?.items.map((a) => (
                <tr key={a.id} className="hover:bg-accent/50">
                  <td className="p-3 font-mono max-w-[260px] truncate">{a.email}</td>
                  <td className="p-3">{statusBadge(a)}</td>
                  <td className="p-3">{a.email_count}</td>
                  <td className="p-3">
                    {a.unread_count > 0 ? (
                      <Badge variant="default">{a.unread_count}</Badge>
                    ) : (
                      "0"
                    )}
                  </td>
                  <td className="p-3 whitespace-nowrap text-muted-foreground">
                    {formatDateTime(a.created_at)}
                  </td>
                  <td className="p-3 whitespace-nowrap text-muted-foreground">
                    {a.address_type === "permanent" ? t("admin.neverExpires") : formatDateTime(a.expires_at)}
                  </td>
                  <td className="p-3 text-right whitespace-nowrap">
                    <Button size="sm" variant="ghost" onClick={() => handleView(a.id)}>
                      <Eye className="h-4 w-4 mr-1" />
                      {t("admin.view")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => handleDelete(a.id)}
                      aria-label={t("admin.deleteAddressBtn")}
                      title={t("admin.deleteAddressBtn")}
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
                fetchAddresses(p)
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
                fetchAddresses(p)
              }}
            >
              {t("admin.next")}
            </Button>
          </div>
        </div>
      )}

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
                <DialogTitle className="font-mono break-all">{detail.email}</DialogTitle>
                <DialogDescription>
                  {detail.address_type === "permanent"
                    ? t("admin.createdPermanentSub", { a: formatDateTime(detail.created_at) })
                    : t("admin.createdExpiresSub", { a: formatDateTime(detail.created_at), b: formatDateTime(detail.expires_at) })}
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-4 text-sm">
                <div className="flex items-center gap-2">
                  {statusBadge(detail)}
                  <span className="text-muted-foreground">{t("admin.emailsTotal", { n: detail.emails.length })}</span>
                </div>

                <div className="divide-y border rounded-md max-h-[320px] overflow-y-auto">
                  {detail.emails.length === 0 && (
                    <p className="p-4 text-center text-muted-foreground">{t("admin.noEmails")}</p>
                  )}
                  {detail.emails.map((e) => (
                    <div key={e.id} className="p-3 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate font-medium">{e.subject || t("admin.noSubject")}</div>
                        <div className="text-xs text-muted-foreground truncate">
                          {e.from_address} · {formatDateTime(e.received_at)}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {!e.is_read && <Badge variant="default">{t("admin.new")}</Badge>}
                        <Button
                          size="sm"
                          variant="ghost"
                          // The list of this address's mail, looked for by its
                          // address there (it was the whole list, unfiltered,
                          // after a reload of the page).
                          onClick={() => router.push(`/admin/emails?search=${encodeURIComponent(detail.email)}`)}
                        >
                          {t("admin.viewInEmails")}
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>

                <Button
                  variant="destructive"
                  size="sm"
                  onClick={() => handleDelete(detail.id)}
                  className="w-full"
                >
                  <Trash2 className="h-4 w-4 mr-2" />
                  {t("admin.deleteAddressBtn")}
                </Button>
              </div>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  )
}
