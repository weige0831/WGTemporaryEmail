"use client"

import { useEffect, useMemo, useRef, type ComponentType } from "react"
import {
  ArrowLeft,
  CircleCheck,
  CircleX,
  Download,
  File,
  FileArchive,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Mail,
  Paperclip,
  Trash2,
} from "lucide-react"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { Badge } from "@/components/ui/badge"
import { IconButton } from "@/components/ui/icon-button"
import { buttonVariants } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { EmailHtmlFrame } from "@/components/email-html"
import type { AttachmentInfo, EmailDetail, InboxApi } from "@/lib/api"
import { senderOf } from "@/lib/format"
import { KIND_TILE, TONES } from "@/components/tones"
import { currentLang, useI18n } from "@/lib/i18n"
import { cn, formatBytes } from "@/lib/utils"

// A mail is read in a column of at most this width, in the middle of the
// reading pane. On a wide screen a line that spanned the whole pane would be
// too long to read; the lines under the parts of the mail still span the pane.
const COLUMN = "mx-auto w-full max-w-[72rem]"

// The icon of an attachment by what it is, and the tint of the tile it is
// in: a PDF is red the world over, a sheet is green, a picture violet, an
// archive orange; what is none of these stays grey.
const ATTACHMENT_KINDS: [RegExp, ComponentType<{ className?: string }>, number][] = [
  [/\.(pdf)$/i, FileText, 3],
  [/\.(png|jpe?g|gif|webp|svg|bmp|avif|ico)$/i, ImageIcon, 1],
  [/\.(zip|rar|7z|tar|gz|bz2|xz)$/i, FileArchive, 4],
  [/\.(xls|xlsx|csv|ods|numbers)$/i, FileSpreadsheet, 6],
  [/\.(docx?|odt|rtf|txt|md|pptx?|pages)$/i, FileText, 0],
]
function attachmentKind(name: string): { Icon: ComponentType<{ className?: string }>; tile: string } {
  const found = ATTACHMENT_KINDS.find(([pattern]) => pattern.test(name))
  if (!found) return { Icon: File, tile: "bg-secondary text-muted-foreground" }
  const [, Icon, tone] = found
  return { Icon, tile: TONES[tone] }
}

function AttachmentCard({ attachment, href }: { attachment: AttachmentInfo; href: string }) {
  const { Icon, tile } = attachmentKind(attachment.filename)
  return (
    // A download, with the name of the file (it opened a tab with the
    // picture or the sheet in it, under the browser's own name for it).
    <a
      href={href}
      download={attachment.filename}
      target="_blank"
      rel="noopener noreferrer"
      className="group flex min-h-11 items-center gap-3 rounded-lg border bg-background px-3 py-2 text-sm transition-[border-color,box-shadow,transform] duration-fast hover:-translate-y-px hover:border-ring hover:shadow-xs active:translate-y-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span
        className={cn(
          "grid h-9 w-9 shrink-0 place-items-center rounded-md transition-transform duration-fast group-hover:scale-105",
          tile,
        )}
      >
        <Icon className="h-4 w-4" aria-hidden />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{attachment.filename}</span>
        <span className="block text-xs text-muted-foreground">{formatBytes(attachment.size_bytes)}</span>
      </span>
      <Download className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
    </a>
  )
}

function SenderHead({ email }: { email: EmailDetail }) {
  const { t } = useI18n()
  const sender = useMemo(() => senderOf(email.from_address), [email.from_address])
  return (
    <div className="flex min-w-0 flex-1 items-start gap-3">
      <Avatar className={cn("mt-0.5 h-10 w-10", sender.tone)}>
        <AvatarFallback>{sender.initials}</AvatarFallback>
      </Avatar>
      <div className="min-w-0">
        <h2 className="line-clamp-2 text-lg font-semibold leading-snug tracking-tight sm:text-xl">
          {email.subject || t("home.noSubject")}
        </h2>
        {/* One line, cut at its end. In a language that reads from the right
            that cut the beginning of the name - Latin text, in a line that
            overflows to the left - so there the name and the address are two
            pieces, the address giving way first. */}
        <p className="mt-0.5 max-w-full truncate text-sm rtl:flex rtl:items-baseline">
          <span className="min-w-0 font-medium rtl:truncate" dir="ltr">
            {sender.name}
          </span>
          <span className="min-w-0 text-muted-foreground rtl:shrink-[9999] rtl:truncate" dir="ltr">
            {sender.domain || ` · ${sender.address}`}
          </span>
        </p>
        {/* Two pieces, so that on a phone a long address does not cut the
            date off: the date goes on to the next line. The date is in the
            language of the page, not wherever the browser was made. */}
        <p className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-muted-foreground">
          <span className="min-w-0 break-all">
            {t("home.to")} {email.to_address}
          </span>
          <span className="tabular-nums">
            {t("home.date")} {new Date(email.received_at).toLocaleString(currentLang())}
          </span>
        </p>
      </div>
    </div>
  )
}

function ReaderSkeleton() {
  return (
    <div aria-busy className="w-full max-w-md animate-fade-in space-y-3">
      <div className="flex items-center gap-3">
        <Skeleton className="h-10 w-10 rounded-lg" />
        <div className="flex-1 space-y-2">
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="h-3 w-1/3" />
        </div>
      </div>
      <Skeleton className="h-40 w-full" />
    </div>
  )
}

// Where a mail is read: who sent it and when, what vouched for it, its
// attachments, then the mail itself in its sandboxed frame, which takes what
// is left of the height (the frame scrolls on its own). A mail is shown with
// images from other servers left out until the reader asks for them
// (EmailHtmlFrame).
export function EmailReader({
  email,
  token,
  mailApi,
  opening,
  viewMode,
  onViewMode,
  onDelete,
  onDeleteIntent,
  onBack,
}: {
  email: EmailDetail | null
  token: string | null
  mailApi: InboxApi
  // The mail of the row that was clicked is on its way.
  opening: boolean
  viewMode: "plain" | "html"
  onViewMode: (mode: "plain" | "html") => void
  onDelete: (email: EmailDetail) => void
  // The delete button is pointed at: what it opens may be fetched by now.
  onDeleteIntent?: () => void
  // Phones: back to the list (the reading pane covers the screen there).
  onBack: () => void
}) {
  const { t } = useI18n()
  const pane = useRef<HTMLDivElement>(null)

  // On a phone the reading pane covers the screen, so the focus goes into it
  // - to the way back, which is the first button of it. ("lg" and up is the
  // window of list and pane side by side, where the focus stays in the list.)
  // Two frames later: the pane becomes visible through a transition, and
  // nothing inside it can take the focus before that has started.
  useEffect(() => {
    if (!email) return
    if (!window.matchMedia("(max-width: 1023px)").matches) return
    let second = 0
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => {
        pane.current?.querySelector<HTMLElement>("button")?.focus()
      })
    })
    return () => {
      cancelAnimationFrame(first)
      cancelAnimationFrame(second)
    }
  }, [email])

  return (
    <div
      ref={pane}
      className="flex h-full min-h-0 flex-col"
      // Escape goes back to the list, as the arrow does.
      onKeyDown={(event) => {
        if (event.key === "Escape" && email && !event.defaultPrevented) onBack()
      }}
    >
      {email ? (
        // key: another mail is another element, which rises into place
        <div key={email.id} className="flex h-full min-h-0 flex-col animate-fade-up [animation-duration:240ms]">
          <header className="shrink-0 border-b border-border/60 p-3 sm:p-5">
            <div className={`${COLUMN} flex flex-wrap items-start gap-3`}>
              <IconButton label={t("common.back")} onClick={onBack} className="-ms-2 lg:hidden">
                <ArrowLeft className="h-4 w-4 rtl:rotate-180" />
              </IconButton>
              <SenderHead email={email} />
              {/* A whole row on a phone (w-full makes it wrap), so that the
                  sender and the subject keep the width of the screen. */}
              <div className="ms-auto flex w-full shrink-0 items-center justify-end gap-1 sm:w-auto">
                {email.body_html && email.body_plain && (
                  <ToggleGroup
                    type="single"
                    aria-label={t("ui.viewMode")}
                    value={viewMode}
                    onValueChange={(value) => {
                      if (value) onViewMode(value as "plain" | "html")
                    }}
                  >
                    <ToggleGroupItem value="html">{t("home.html")}</ToggleGroupItem>
                    <ToggleGroupItem value="plain">{t("home.plain")}</ToggleGroupItem>
                  </ToggleGroup>
                )}
                {/* A link that downloads, not a window opened by script (which
                    the blocker of pop-ups stops unless it is a plain click). */}
                {token && (
                  <a
                    href={mailApi.getRawEmailUrl(token, email.id)}
                    download={`mail-${email.received_at.slice(0, 10)}.eml`}
                    aria-label={t("ui.downloadRaw")}
                    data-tip={t("ui.downloadRaw")}
                    data-tip-side="bottom"
                    className={cn(buttonVariants({ variant: "ghost", size: "icon" }), "tip text-muted-foreground hover:text-foreground")}
                  >
                    <Download className="h-4 w-4" aria-hidden />
                  </a>
                )}
                <IconButton
                  label={t("common.delete")}
                  tipSide="bottom"
                  onClick={() => onDelete(email)}
                  onPointerEnter={onDeleteIntent}
                  onFocus={onDeleteIntent}
                  className="hover:bg-destructive/10 hover:text-destructive"
                >
                  <Trash2 className="h-4 w-4" />
                </IconButton>
              </div>
            </div>
          </header>

          <div className="shrink-0 border-b border-border/60 px-3 py-2 sm:px-5">
            <div className={`${COLUMN} flex flex-wrap items-center gap-1.5`}>
              {email.dkim_valid !== null && (
                <Badge variant={email.dkim_valid ? "success" : "destructive"} className="gap-1">
                  {email.dkim_valid ? (
                    <CircleCheck className="h-3 w-3" aria-hidden />
                  ) : (
                    <CircleX className="h-3 w-3" aria-hidden />
                  )}
                  {email.dkim_valid ? t("home.dkimValid") : t("home.dkimInvalid")}
                </Badge>
              )}
              {/* Green for pass, red for a fail, grey for what says nothing
                  (none, neutral, an error of the check). */}
              {email.spf_result && (
                <Badge variant={email.spf_result === "pass" ? "success" : email.spf_result === "fail" ? "destructive" : "outline"}>
                  {t("home.spf", { v: email.spf_result })}
                </Badge>
              )}
              {email.dmarc_result && (
                <Badge variant={email.dmarc_result === "pass" ? "success" : email.dmarc_result === "fail" ? "destructive" : "outline"}>
                  {t("home.dmarc", { v: email.dmarc_result })}
                </Badge>
              )}
              {email.has_attachments && (
                <Badge variant="secondary" className="gap-1">
                  <Paperclip className="h-3 w-3" aria-hidden />
                  {t("home.attachmentsCount", { n: email.attachments.length })}
                </Badge>
              )}
            </div>
          </div>

          {email.attachments.length > 0 && (
            <section
              aria-label={t("home.attachments")}
              className="max-h-[30%] shrink-0 overflow-y-auto border-b border-border/60 p-3 sm:p-5"
            >
              <div className={`${COLUMN} grid gap-2 sm:grid-cols-2`}>
                {email.attachments.map((attachment) => (
                  <AttachmentCard
                    key={attachment.id}
                    attachment={attachment}
                    href={token ? mailApi.getAttachmentUrl(token, email.id, attachment.id) : "#"}
                  />
                ))}
              </div>
            </section>
          )}

          <div className={`${COLUMN} flex min-h-0 flex-1 flex-col p-3 sm:p-5`}>
            {viewMode === "html" && email.body_html ? (
              // A mail is a document written on white; in the dark theme
              // that white is taken down a little, so that it does not glare.
              <EmailHtmlFrame
                html={email.body_html}
                className="min-h-0 flex-1 rounded-lg border bg-white shadow-xs dark:brightness-90"
              />
            ) : email.body_plain ? (
              <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words rounded-lg border bg-background p-4 font-mono text-xs leading-relaxed shadow-xs sm:text-sm">
                {email.body_plain}
              </pre>
            ) : (
              <p className="py-10 text-center text-sm italic text-muted-foreground">{t("home.noContent")}</p>
            )}
          </div>
        </div>
      ) : (
        <div
          key="empty"
          className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-16 text-center animate-fade-up [animation-duration:200ms]"
        >
          {opening ? (
            <ReaderSkeleton />
          ) : (
            <>
              <div className={cn("grid h-16 w-16 animate-scale-in place-items-center rounded-2xl", KIND_TILE)}>
                <Mail className="h-8 w-8" aria-hidden />
              </div>
              <p className="max-w-xs text-sm text-muted-foreground">{t("home.viewContents")}</p>
            </>
          )}
        </div>
      )}
    </div>
  )
}
