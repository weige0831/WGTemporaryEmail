"use client"

import { memo, useEffect, useState, type KeyboardEvent } from "react"
import { LoaderCircle, Mail, Paperclip, RefreshCw, Search, X } from "lucide-react"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import { IconButton } from "@/components/ui/icon-button"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import type { EmailSummary } from "@/lib/api"
import { senderOf } from "@/lib/format"
import { KIND_TILE } from "@/components/tones"
import { AUTO_REFRESH_SECONDS, newestFirst } from "@/hooks/use-inbox"
import { useI18n } from "@/lib/i18n"
import { cn, formatRelativeTime } from "@/lib/utils"

// How long a deleted row takes to fold up (the CSS transition of .row-fold).
const FOLD_MS = 240

// Enter and Space open; the arrow keys walk the list.
function rowKeys(event: KeyboardEvent<HTMLElement>, onOpen: (email: EmailSummary) => void, email: EmailSummary) {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault()
    onOpen(email)
    return
  }
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault()
    const options = Array.from(
      event.currentTarget.closest('[role="listbox"]')?.querySelectorAll<HTMLElement>('[role="option"]') ?? [],
    )
    const index = options.indexOf(event.currentTarget)
    options[index + (event.key === "ArrowDown" ? 1 : -1)]?.focus()
  }
}

// One line of the list: who sent it, what it is about, when it came. A
// message that is not read yet is heavier, with a dot; the one that is open
// has a bar at its edge. Both are in the colour of the mailbox the list is
// of (the temp one indigo, a short one teal, a permanent one amber).
//
// The row itself is a .row-fold (globals.css): one with data-enter has just
// arrived and opens from nothing, one with data-closing is being deleted and
// folds away - both whatever their height, with CSS alone.
//
// memo: a poll that brought nothing new leaves the array as it was
// (mergeEmailLists), and with it every row - which was all rendered again
// every 15 seconds, and at every letter typed in the search.
const EmailRow = memo(function EmailRow({
  email,
  index,
  selected,
  arrived,
  closing,
  stagger,
  onOpen,
}: {
  email: EmailSummary
  index: number
  selected: boolean
  arrived: boolean
  closing: boolean
  // Part of the very first load: it enters a little after the one above.
  stagger: boolean
  onOpen: (email: EmailSummary) => void
}) {
  const { t } = useI18n()
  const sender = senderOf(email.from_address)

  return (
    <li
      role="option"
      aria-selected={selected}
      aria-label={`${sender.name}: ${email.subject || t("home.noSubject")}`}
      tabIndex={0}
      data-enter={arrived && !closing ? "" : undefined}
      data-closing={closing ? "" : undefined}
      onClick={() => !closing && onOpen(email)}
      onKeyDown={(event) => rowKeys(event, onOpen, email)}
      className={cn(
        "row-fold cursor-pointer border-b border-border/60 outline-none last:border-b-0 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        // In the colour of the mailbox (the first is the one that is open,
        // the second one not read yet).
        selected
          ? "bg-[hsl(var(--kind)/0.10)] dark:bg-[hsl(var(--kind)/0.16)]"
          : !email.is_read
            ? "bg-[hsl(var(--kind)/0.04)] dark:bg-[hsl(var(--kind)/0.07)]"
            : undefined,
      )}
    >
      <div
        className={cn(
          "relative flex w-full gap-3 px-3 py-3 text-start transition-colors duration-fast sm:px-4",
          stagger && "animate-fade-up",
          !selected && email.is_read && "hover:bg-secondary/60",
        )}
        style={stagger ? { animationDelay: `${Math.min(index, 5) * 40}ms` } : undefined}
      >
        {/* A mail that has just arrived is washed with the colour of the
            mailbox for a moment (the "arrive" keyframes). */}
        {arrived && <span aria-hidden className="animate-arrive pointer-events-none absolute inset-0" />}
        {selected && <span aria-hidden className="absolute inset-y-0 start-0 w-0.5 bg-[hsl(var(--kind))]" />}
        <Avatar className={cn("mt-0.5", sender.tone)}>
          <AvatarFallback>{sender.initials}</AvatarFallback>
        </Avatar>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            {/* One line, cut at its end. In a language that reads from the
                right that cut the beginning of the name - Latin text, in a
                line that overflows to the left - so there the name and the
                address are two pieces, the address giving way first. */}
            <span
              className={cn(
                "truncate text-sm rtl:flex rtl:min-w-0 rtl:items-baseline",
                email.is_read ? "font-medium" : "font-semibold",
              )}
            >
              <span className="min-w-0 rtl:truncate" dir="ltr">
                {sender.name}
              </span>
              {sender.domain && (
                <span className="min-w-0 font-normal text-muted-foreground rtl:shrink-[9999] rtl:truncate" dir="ltr">
                  {sender.domain}
                </span>
              )}
            </span>
            <span className="inline-flex shrink-0 items-center gap-1 text-xs tabular-nums text-muted-foreground">
              {email.has_attachments && <Paperclip className="h-3 w-3" aria-hidden />}
              {formatRelativeTime(email.received_at)}
            </span>
          </div>
          {/* The subject is cut at the far end in whichever language it is
              written (the direction follows its first letter), and starts
              where the page reads from. */}
          <p
            dir="auto"
            className={cn("mt-0.5 truncate text-sm text-left rtl:text-right", email.is_read ? "text-muted-foreground" : "text-foreground")}
          >
            {email.subject || t("home.noSubject")}
          </p>
        </div>
        {!email.is_read && (
          <span className="mt-2 h-2 w-2 shrink-0 rounded-full bg-[hsl(var(--kind))]">
            <span className="sr-only">{t("home.newBadge")}</span>
          </span>
        )}
      </div>
    </li>
  )
})

// The waiting state: nothing has arrived, the list is listening. While
// automatic refresh is on, rings spread out from the envelope; they stop when
// it is off (and for a system set to "reduce motion").
export function EmptyInbox({ autoRefresh, searching }: { autoRefresh: boolean; searching: boolean }) {
  const { t } = useI18n()
  return (
    <div className="flex flex-col items-center px-6 py-12 text-center">
      <div className="relative mx-auto mb-5 h-24 w-24" aria-hidden>
        {autoRefresh && (
          <>
            <span className="animate-pulse-ring absolute inset-0 rounded-full border border-[hsl(var(--kind)/0.45)]" />
            <span className="animate-pulse-ring absolute inset-0 rounded-full border border-[hsl(var(--kind)/0.45)] [animation-delay:1.2s]" />
          </>
        )}
        <div className={cn("animate-scale-in absolute inset-3 grid place-items-center rounded-2xl", KIND_TILE)}>
          <Mail className="h-8 w-8" />
        </div>
      </div>
      <p className="text-sm font-medium">{searching ? t("ui.noMatches") : t("home.noEmailsYet")}</p>
      {!searching && autoRefresh && (
        <p className="mt-1.5 text-xs text-muted-foreground">
          {t("home.autoRefreshingEvery", { sec: AUTO_REFRESH_SECONDS })}
        </p>
      )}
    </div>
  )
}

function ListSkeleton() {
  return (
    <div aria-hidden className="divide-y divide-border/60">
      {[0, 1, 2, 3].map((row) => (
        <div key={row} className="flex gap-3 px-3 py-3.5 sm:px-4">
          <Skeleton className="h-9 w-9 rounded-lg" />
          <div className="flex-1 space-y-2 pt-1">
            <Skeleton className="h-3 w-1/3" />
            <Skeleton className="h-3 w-3/4" />
          </div>
        </div>
      ))}
    </div>
  )
}

// The list of one mailbox's mail, with its heading, count, search and refresh.
export function EmailList({
  emails,
  selectedId,
  arrivedIds,
  staggerIds,
  loading,
  loadFailed,
  autoRefresh,
  searchQuery,
  unreadCount,
  lastRefreshed,
  title,
  // The mail the visitor has said yes to deleting: its row folds away while
  // the request is made, and stays until both are done (onDeleted).
  deleting,
  onDelete,
  onDeleted,
  onSearch,
  onRefresh,
  onRetry,
  onOpen,
  hasMore,
  loadingMore,
  moreFailed,
  onLoadMore,
}: {
  emails: EmailSummary[]
  selectedId: string | null
  arrivedIds: ReadonlySet<string>
  staggerIds: ReadonlySet<string> | null
  loading: boolean
  loadFailed: boolean
  autoRefresh: boolean
  searchQuery: string
  unreadCount: number
  // "10:32:05" in the visitor's clock, or null before the first load.
  lastRefreshed: string | null
  title: string
  deleting: EmailSummary | null
  onDelete: (email: EmailSummary) => Promise<boolean>
  // The row is folded up and the request is over, for this mail.
  onDeleted: (email: EmailSummary) => void
  onSearch: (text: string) => void
  onRefresh: () => void
  onRetry: () => void
  onOpen: (email: EmailSummary) => void
  // The server has a page after the last one on screen ("load more"), that
  // page is on its way, or it did not come.
  hasMore: boolean
  loadingMore: boolean
  moreFailed: boolean
  onLoadMore: () => void
}) {
  const { t } = useI18n()
  // What is typed; it becomes the search on Enter.
  const [text, setText] = useState(searchQuery)
  // The search is set from outside as well (a new mailbox starts unsearched):
  // the field shows what is in force.
  useEffect(() => {
    setText(searchQuery)
  }, [searchQuery])
  const [spinning, setSpinning] = useState(false)
  // Rows that are folding away, by id: they are no longer in "emails" once
  // the server has deleted them, but are still shown until the fold is over.
  const [leaving, setLeaving] = useState<Record<string, EmailSummary>>({})

  // Each deletion runs its own course, whatever else is asked meanwhile.
  const letGo = (email: EmailSummary) => {
    setLeaving((prev) => {
      const next = { ...prev }
      delete next[email.id]
      return next
    })
  }

  useEffect(() => {
    if (!deleting) return
    const email = deleting
    const started = performance.now()
    setLeaving((prev) => ({ ...prev, [email.id]: email }))
    onDelete(email)
      .catch(() => false)
      .then(async (ok) => {
        // A row whose deletion was refused opens up again where it was.
        if (ok) {
          // The fold has had its time by now, most of it while the request
          // was made.
          await new Promise((resolve) => window.setTimeout(resolve, Math.max(0, FOLD_MS - (performance.now() - started))))
        }
        letGo(email)
        onDeleted(email)
      })
    // onDeleted is the page letting go of "deleting"; it is not a dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deleting])

  const rows = [...emails, ...Object.values(leaving).filter((row) => !emails.some((e) => e.id === row.id))].sort(
    newestFirst,
  )

  const refresh = () => {
    setSpinning(true)
    window.setTimeout(() => setSpinning(false), 500)
    onRefresh()
  }

  const count = unreadCount > 0 ? unreadCount : emails.length

  return (
    // flex-1: the list takes the height of the box it is put in, whatever that
    // is, and the mails scroll inside it. Laid out by its own content it would
    // be as long as the mails are, and those past the edge of the box could
    // not be reached.
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex shrink-0 flex-col gap-2.5 border-b border-border/60 p-3 sm:p-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            {title}
            {count > 0 && (
              <span
                // Says what the number is: it is the unread ones when there
                // are any, and all the mail otherwise - which only its colour said.
                aria-label={unreadCount > 0 ? t("home.unreadCount", { n: count }) : undefined}
                className={cn(
                  "rounded-full px-2 py-0.5 text-xs font-medium tabular-nums",
                  unreadCount > 0
                    ? "bg-[hsl(var(--kind)/0.14)] text-kind-ink"
                    : "bg-secondary text-muted-foreground",
                )}
              >
                {count}
              </span>
            )}
          </h2>
          <IconButton label={t("common.refresh")} onClick={refresh} disabled={loading}>
            <RefreshCw className={cn("h-4 w-4", spinning && "animate-spin-once")} />
          </IconButton>
        </div>
        <div className="relative">
          <Search
            className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            type="text"
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              // The Enter that ends an IME composition (Safari sends it as a
              // plain one) only ends the composition: a search for Chinese or
              // Japanese went off half typed.
              const composing = event.nativeEvent.isComposing || event.keyCode === 229
              if (event.key === "Enter" && !composing) onSearch(text.trim())
            }}
            placeholder={t("home.searchEmails")}
            aria-label={t("home.searchEmails")}
            className="bg-background pe-9 ps-9"
          />
          {text && (
            <button
              type="button"
              aria-label={t("home.clearSearch")}
              title={t("home.clearSearch")}
              onClick={() => {
                setText("")
                onSearch("")
              }}
              className="absolute end-1.5 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-colors duration-fast hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="h-4 w-4" aria-hidden />
            </button>
          )}
        </div>
      </header>

      <ul role="listbox" aria-label={title} className="min-h-0 flex-1 overflow-y-auto">
        {loadFailed && (
          <li
            role="alert"
            className="flex flex-wrap items-center gap-2 border-b border-destructive/30 bg-destructive/10 px-4 py-2.5 text-sm text-destructive"
          >
            <span className="flex-1">{t("home.failedToLoad")}</span>
            <button
              type="button"
              onClick={onRetry}
              className="rounded-md px-2 py-1 text-sm font-medium underline-offset-2 transition-colors duration-fast hover:bg-destructive/10 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {t("home.retry")}
            </button>
          </li>
        )}
        {loading && emails.length === 0 ? (
          <ListSkeleton />
        ) : rows.length === 0 ? (
          // With nothing loaded and the load failed, the notice above says
          // it; "no emails" would say the opposite.
          !loadFailed && <EmptyInbox autoRefresh={autoRefresh} searching={Boolean(searchQuery)} />
        ) : (
          rows.map((email, index) => (
            <EmailRow
              key={email.id}
              email={email}
              index={index}
              selected={selectedId === email.id}
              arrived={arrivedIds.has(email.id)}
              closing={Boolean(leaving[email.id])}
              stagger={Boolean(staggerIds?.has(email.id))}
              onOpen={onOpen}
            />
          ))
        )}
        {rows.length > 0 && hasMore && (
          // Not an option of the list: the way to the mails before the
          // oldest one on screen.
          <li role="presentation" className="border-b border-border/60 p-3">
            {moreFailed && (
              <p role="alert" className="mb-2 text-center text-xs text-destructive">
                {t("home.loadMoreFailed")}
              </p>
            )}
            <Button variant="outline" size="sm" className="w-full" onClick={onLoadMore} disabled={loadingMore}>
              {loadingMore && <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden />}
              {moreFailed ? t("home.retry") : t("home.loadMore")}
            </Button>
          </li>
        )}
      </ul>

      {autoRefresh && lastRefreshed && (
        <p className="shrink-0 border-t border-border/60 px-4 py-2 text-xs text-muted-foreground">
          {t("home.lastRefreshed", { time: lastRefreshed })}
        </p>
      )}
    </div>
  )
}
