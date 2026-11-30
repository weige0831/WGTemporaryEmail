"use client"

import { useEffect, useRef, useState } from "react"
import { Mail, RefreshCw, Search, Trash2, Download, CheckCircle2, XCircle, Paperclip } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import type { InboxApi, EmailSummary, EmailDetail } from "@/lib/api"
import { formatRelativeTime, formatBytes, sanitizeHtml } from "@/lib/utils"
import { useI18n } from "@/lib/i18n"

const AUTO_REFRESH_INTERVAL = 15000 // 15 seconds

// Merge a poll's new messages into the existing list by id, so local
// read/delete state survives a refresh.
function mergeEmailLists(prev: EmailSummary[], incoming: EmailSummary[]): EmailSummary[] {
  const byId = new Map(prev.map((e) => [e.id, e]))
  for (const e of incoming) byId.set(e.id, e)
  return [...byId.values()]
    .sort((a, b) => new Date(b.received_at).getTime() - new Date(a.received_at).getTime())
    .slice(0, 50)
}

interface InboxViewProps {
  // The mailbox API to read through; its token decides whose mail this is.
  mailApi: InboxApi
  token: string
  // The server no longer knows this mailbox (404 on its /info as well).
  onGone: () => void
  onError: (message: string) => void
}

/**
 * Mail list + reading pane for one mailbox.
 *
 * It only talks to the mailbox through `mailApi`, so a page decides which
 * kind of mailbox it shows by what it passes in. Give it a `key` tied to the
 * token so the list and the selection start clean for a new mailbox.
 */
export default function InboxView({ mailApi, token, onGone, onError }: InboxViewProps) {
  const { t } = useI18n()
  const [emails, setEmails] = useState<EmailSummary[]>([])
  // Newest message already on screen; silent polls only ask for newer ones.
  const latestReceivedRef = useRef("")
  const [selectedEmail, setSelectedEmail] = useState<EmailDetail | null>(null)
  const [loading, setLoading] = useState(false)
  const [searchQuery, setSearchQuery] = useState("")
  const [autoRefresh, setAutoRefresh] = useState(true)
  // Null until the first load, so the prerendered page carries no clock value.
  const [lastRefresh, setLastRefresh] = useState<Date | null>(null)
  const [viewMode, setViewMode] = useState<"plain" | "html">("html")

  // A 404 can mean "this email is gone" as well as "the mailbox is gone".
  // Only a 404 on /info too proves the mailbox itself was removed.
  const confirmGone = async (): Promise<boolean> => {
    try {
      await mailApi.getAddressInfo(token)
      return false
    } catch (e: any) {
      return e?.status === 404
    }
  }

  // `search` is a parameter so "clear search" can refetch with an empty term
  // in the same click, before the state update has re-rendered.
  const fetchEmails = async (silent = false, since?: string, search = searchQuery) => {
    if (!silent) setLoading(true)
    try {
      const incremental = !search && Boolean(since)
      const data = await mailApi.listEmails(token, {
        per_page: 50,
        search: search || undefined,
        since: incremental ? since : undefined,
      })
      setEmails((prev) => (incremental ? mergeEmailLists(prev, data.emails) : data.emails))
      const newest = data.emails.reduce(
        (latest, e) => (e.received_at > latest ? e.received_at : latest),
        latestReceivedRef.current,
      )
      latestReceivedRef.current = newest
      setLastRefresh(new Date())
    } catch (e: any) {
      if (e.status === 404 && (await confirmGone())) onGone()
      else if (!silent) onError(t("home.failedToLoad"))
    } finally {
      if (!silent) setLoading(false)
    }
  }

  // First load
  useEffect(() => {
    fetchEmails()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Auto-refresh
  useEffect(() => {
    if (!autoRefresh) return
    // Background tabs do not need to poll; resume on the next visible tick.
    const tick = () => {
      if (document.hidden) return
      fetchEmails(true, latestReceivedRef.current || undefined)
    }
    const interval = setInterval(tick, AUTO_REFRESH_INTERVAL)
    // A hidden tab's timers are throttled; refresh at once when it is visible again.
    const onVisible = () => {
      if (document.visibilityState === "visible") tick()
    }
    document.addEventListener("visibilitychange", onVisible)
    return () => {
      clearInterval(interval)
      document.removeEventListener("visibilitychange", onVisible)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoRefresh, searchQuery])

  const handleEmailClick = async (email: EmailSummary) => {
    setLoading(true)
    try {
      const detail = await mailApi.getEmail(token, email.id)
      setSelectedEmail(detail)
      setEmails((prev) => prev.map((e) => (e.id === email.id ? { ...e, is_read: true } : e)))
    } catch (e: any) {
      if (e.status === 404 && (await confirmGone())) onGone()
      else if (e.status !== 404) onError(t("home.failedToLoad"))
    } finally {
      setLoading(false)
    }
  }

  const handleDeleteEmail = async (emailId: string) => {
    if (!confirm(t("home.deleteEmailConfirm"))) return
    try {
      await mailApi.deleteEmail(token, emailId)
      setEmails((prev) => prev.filter((e) => e.id !== emailId))
      setSelectedEmail((cur) => (cur?.id === emailId ? null : cur))
    } catch (e: any) {
      if (e.status === 404) {
        // Already gone: drop the stale row and move on.
        setEmails((prev) => prev.filter((e) => e.id !== emailId))
        setSelectedEmail((cur) => (cur?.id === emailId ? null : cur))
      } else {
        onError(t("home.failedToDelete"))
      }
    }
  }

  return (
    <>
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 sm:gap-6">
        {/* Email List */}
        <Card className="lg:col-span-1">
          <CardHeader className="pb-3 sm:pb-6">
            <div className="flex items-center justify-between">
              <CardTitle className="text-base sm:text-lg">{t("home.inbox")} ({emails.length})</CardTitle>
              <div className="flex items-center gap-1 sm:gap-2">
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => fetchEmails()}
                  disabled={loading}
                  className="h-9 w-9 sm:h-10 sm:w-10"
                >
                  <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
                </Button>
                <Button
                  variant={autoRefresh ? "default" : "outline"}
                  size="sm"
                  onClick={() => setAutoRefresh(!autoRefresh)}
                  className="text-xs sm:text-sm h-9 sm:h-10 px-2 sm:px-4"
                >
                  {t("home.auto")}
                </Button>
              </div>
            </div>
            <div className="space-y-2 pt-2">
              <div className="relative">
                <Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder={t("home.searchEmails")}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  // Enter searches at once instead of waiting for the next tick.
                  onKeyDown={(e) => e.key === "Enter" && fetchEmails()}
                  className="pl-8 text-sm sm:text-base min-h-[40px]"
                />
              </div>
              {searchQuery && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setSearchQuery("")
                    fetchEmails(false, undefined, "")
                  }}
                  className="text-xs sm:text-sm"
                >
                  {t("home.clearSearch")}
                </Button>
              )}
            </div>
          </CardHeader>
          <CardContent className="p-0">
            <div className="divide-y max-h-[400px] sm:max-h-[600px] overflow-y-auto">
              {emails.length === 0 ? (
                <div className="p-6 sm:p-8 text-center text-muted-foreground">
                  <Mail className="h-10 w-10 sm:h-12 sm:w-12 mx-auto mb-3 sm:mb-4 opacity-20" />
                  <p className="text-sm sm:text-base">{t("home.noEmailsYet")}</p>
                  <p className="text-xs sm:text-sm mt-2">
                    {autoRefresh && t("home.autoRefreshingEvery", { sec: AUTO_REFRESH_INTERVAL / 1000 })}
                  </p>
                </div>
              ) : (
                emails.map((email) => (
                  <div
                    key={email.id}
                    className={`p-3 sm:p-4 cursor-pointer hover:bg-accent transition-colors active:bg-accent ${
                      selectedEmail?.id === email.id ? "bg-accent" : ""
                    } ${!email.is_read ? "font-semibold" : ""}`}
                    onClick={() => handleEmailClick(email)}
                  >
                    <div className="flex items-start justify-between gap-2 mb-1">
                      <p className="text-sm sm:text-base truncate flex-1">
                        {email.subject || t("home.noSubject")}
                      </p>
                      {!email.is_read && (
                        <Badge variant="default" className="text-xs shrink-0">{t("home.newBadge")}</Badge>
                      )}
                    </div>
                    <p className="text-xs sm:text-sm text-muted-foreground truncate mb-1">
                      {email.from_address}
                    </p>
                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                      <span>{formatRelativeTime(email.received_at)}</span>
                      {email.has_attachments && <Paperclip className="h-3 w-3" />}
                      <span className="ml-auto">{formatBytes(email.size_bytes)}</span>
                    </div>
                  </div>
                ))
              )}
            </div>
          </CardContent>
        </Card>

        {/* Email Detail */}
        <Card className="lg:col-span-2">
          <CardHeader className="pb-3 sm:pb-6">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <CardTitle className="text-base sm:text-lg line-clamp-2">
                {selectedEmail ? selectedEmail.subject || t("home.noSubject") : t("home.selectAnEmail")}
              </CardTitle>
              {selectedEmail && (
                <div className="flex items-center gap-1 sm:gap-2 flex-shrink-0">
                  {selectedEmail.body_html && selectedEmail.body_plain && (
                    <div className="flex gap-1 border rounded-md p-1">
                      <Button
                        variant={viewMode === "html" ? "default" : "ghost"}
                        size="sm"
                        onClick={() => setViewMode("html")}
                        className="text-xs h-8 px-2 sm:px-3"
                      >
                        {t("home.html")}
                      </Button>
                      <Button
                        variant={viewMode === "plain" ? "default" : "ghost"}
                        size="sm"
                        onClick={() => setViewMode("plain")}
                        className="text-xs h-8 px-2 sm:px-3"
                      >
                        {t("home.plain")}
                      </Button>
                    </div>
                  )}
                  <Button
                    variant="outline"
                    size="icon"
                    onClick={() =>
                      window.open(mailApi.getRawEmailUrl(token, selectedEmail.id), "_blank", "noopener,noreferrer")
                    }
                    className="h-9 w-9 sm:h-10 sm:w-10"
                  >
                    <Download className="h-4 w-4" />
                  </Button>
                  <Button
                    variant="destructive"
                    size="icon"
                    onClick={() => handleDeleteEmail(selectedEmail.id)}
                    className="h-9 w-9 sm:h-10 sm:w-10"
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              )}
            </div>
          </CardHeader>
          <CardContent>
            {selectedEmail ? (
              <div className="space-y-3 sm:space-y-4">
                <div className="space-y-2 text-xs sm:text-sm">
                  <div className="break-all">
                    <span className="text-muted-foreground">{t("home.from")}</span>{" "}
                    <span className="font-mono">{selectedEmail.from_address}</span>
                  </div>
                  <div className="break-all">
                    <span className="text-muted-foreground">{t("home.to")}</span>{" "}
                    <span className="font-mono">{selectedEmail.to_address}</span>
                  </div>
                  <div>
                    <span className="text-muted-foreground">{t("home.date")}</span>{" "}
                    {new Date(selectedEmail.received_at).toLocaleString()}
                  </div>
                </div>

                <div className="flex gap-1.5 sm:gap-2 flex-wrap">
                  {selectedEmail.dkim_valid !== null && (
                    <Badge variant={selectedEmail.dkim_valid ? "success" : "destructive"} className="text-xs">
                      {selectedEmail.dkim_valid ? (
                        <><CheckCircle2 className="h-3 w-3 mr-1" /> {t("home.dkimValid")}</>
                      ) : (
                        <><XCircle className="h-3 w-3 mr-1" /> {t("home.dkimInvalid")}</>
                      )}
                    </Badge>
                  )}
                  {selectedEmail.spf_result && (
                    <Badge variant={selectedEmail.spf_result === "pass" ? "success" : "outline"} className="text-xs">
                      {t("home.spf", { v: selectedEmail.spf_result })}
                    </Badge>
                  )}
                  {selectedEmail.dmarc_result && (
                    <Badge variant={selectedEmail.dmarc_result === "pass" ? "success" : "outline"} className="text-xs">
                      {t("home.dmarc", { v: selectedEmail.dmarc_result })}
                    </Badge>
                  )}
                  {selectedEmail.has_attachments && (
                    <Badge variant="secondary" className="text-xs">
                      <Paperclip className="h-3 w-3 mr-1" />
                      {t("home.attachmentsCount", { n: selectedEmail.attachments.length })}
                    </Badge>
                  )}
                </div>

                {selectedEmail.attachments.length > 0 && (
                  <div className="space-y-2">
                    <h4 className="text-sm sm:text-base font-semibold">{t("home.attachments")}</h4>
                    <div className="space-y-1.5">
                      {selectedEmail.attachments.map((att) => (
                        <a
                          key={att.id}
                          href={mailApi.getAttachmentUrl(token, selectedEmail.id, att.id)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="flex items-center gap-2 p-2.5 sm:p-3 rounded-md border hover:bg-accent active:bg-accent text-sm min-h-[44px]"
                        >
                          <Download className="h-4 w-4 shrink-0" />
                          <span className="flex-1 truncate text-xs sm:text-sm">{att.filename}</span>
                          <span className="text-xs text-muted-foreground shrink-0">
                            {formatBytes(att.size_bytes)}
                          </span>
                        </a>
                      ))}
                    </div>
                  </div>
                )}

                <div className="border-t pt-3 sm:pt-4">
                  {viewMode === "html" && selectedEmail.body_html ? (
                    <iframe
                      srcDoc={sanitizeHtml(selectedEmail.body_html)}
                      className="w-full min-h-[400px] border-0 bg-white dark:bg-gray-900"
                      sandbox=""
                      referrerPolicy="no-referrer"
                      title="Email content"
                    />
                  ) : selectedEmail.body_plain ? (
                    <pre className="whitespace-pre-wrap text-xs sm:text-sm font-mono bg-muted p-3 sm:p-4 rounded-md overflow-x-auto">
                      {selectedEmail.body_plain}
                    </pre>
                  ) : (
                    <p className="text-muted-foreground italic text-sm">{t("home.noContent")}</p>
                  )}
                </div>
              </div>
            ) : (
              <div className="flex items-center justify-center h-48 sm:h-64 text-muted-foreground">
                <div className="text-center">
                  <Mail className="h-12 w-12 sm:h-16 sm:w-16 mx-auto mb-3 sm:mb-4 opacity-20" />
                  <p className="text-sm sm:text-base">{t("home.viewContents")}</p>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {autoRefresh && lastRefresh && (
        <div className="text-center text-xs sm:text-sm text-muted-foreground px-2">
          {t("home.lastRefreshed", { time: lastRefresh.toLocaleTimeString() })}
        </div>
      )}
    </>
  )
}
