"use client"

import type { ReactNode } from "react"
import { Check, Mail } from "lucide-react"
import { ExpiryRing } from "@/components/inbox/expiry-ring"
import { useCopy } from "@/hooks/use-copy"
import { useI18n } from "@/lib/i18n"
import { KIND_TILE } from "@/components/tones"
import { cn } from "@/lib/utils"

// The address of the mailbox, large, with what is done to it. This is the one
// thing every visitor came for, so it is the first thing on the page and the
// only element that carries the colour of the brand.
//
// The address itself is a button: a click on it copies it, and a small "copied"
// appears beside it. What belongs next to it (copy, a new mailbox, the token,
// signing out) is given as children; what belongs under it, on its own row
// (a domain picker, a notice about the token), as "footer".

// The address in the pieces a line may end after: the name with its "@",
// then each part of the domain with its dot. A phone that has not the width
// for the address breaks it at one of these places, and in balance - not
// with the last letters of the domain alone on the second line. A piece
// longer than the line is broken inside it.
function addressPieces(email: string): string[] {
  const at = email.lastIndexOf("@")
  if (at < 0) return [email]
  const parts = email.slice(at + 1).split(".")
  return [email.slice(0, at + 1), ...parts.map((part, index) => (index < parts.length - 1 ? `${part}.` : part))].filter(
    Boolean,
  )
}

export function AddressBar({
  email,
  label,
  description,
  expiryText,
  remainingMs,
  totalMs,
  autoRefresh,
  onAutoRefreshChange,
  polling = false,
  footer,
  children,
}: {
  email: string
  // What kind of mailbox this is ("Your Temporary Email").
  label: string
  // A line under the address (how long the mail is kept).
  description?: ReactNode
  // "Expires in 9 hr 41 min", or "never expires"; null while it is not known.
  expiryText: string | null
  remainingMs: number | null
  totalMs: number | null
  autoRefresh: boolean
  onAutoRefreshChange: (on: boolean) => void
  // A poll is in flight: the dot of the switch breathes once.
  polling?: boolean
  footer?: ReactNode
  children?: ReactNode
}) {
  const { t } = useI18n()
  const { copied, copy } = useCopy(1600)

  return (
    <section
      aria-label={label}
      className="animate-fade-up relative isolate overflow-hidden rounded-xl border bg-card bg-gradient-to-br from-card via-card to-[hsl(var(--kind)/0.1)] p-4 shadow-card sm:p-5"
    >
      {/* The sign of a mail, large and faint, at the end of the card: there
          is something to see where the card is only an address. Behind what
          is on the card (the card is a layer of its own: isolate). */}
      <Mail
        aria-hidden
        strokeWidth={0.75}
        className="pointer-events-none absolute -bottom-14 end-10 -z-10 hidden h-48 w-48 text-[hsl(var(--kind)/0.08)] sm:block"
      />
      <div className="flex flex-col gap-4 xl:flex-row xl:items-center">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <div aria-hidden className="relative hidden h-12 w-12 shrink-0 sm:block">
            {/* A breath of the colour of the mailbox behind the tile, in and
                out: the address is the one live thing on the page. Off under
                "reduce motion" (globals.css). */}
            <span className="animate-halo absolute -inset-2 rounded-2xl bg-[hsl(var(--kind)/0.45)] blur-lg" />
            <div className={cn("relative grid h-full w-full place-items-center rounded-xl", KIND_TILE)}>
              <Mail className="h-5 w-5" />
            </div>
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium uppercase tracking-wide text-kind-ink">{label}</p>
            <div className="flex items-center gap-2">
              {/* The button starts half a padding to the left, so that the
                  address lines up with the label above, and is as wide as
                  there is, plus that. */}
              <button
                type="button"
                onClick={() => copy(email)}
                // Its name stays the same when "copied" appears: a name
                // that changes under the pointer is said again, whole.
                aria-label={`${t("ui.clickToCopy")}: ${email}`}
                className="-ms-2 h-auto min-w-0 max-w-[calc(100%+0.5rem)] justify-start rounded-md px-2 py-1 transition-colors duration-fast hover:bg-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
              >
                <span
                  title={t("ui.clickToCopy")}
                  // Not cut short with an ellipsis: the address is what the
                  // page is for, and a long one goes on to a second line
                  // (addressPieces). It reads from the left whatever the
                  // language does: the pieces are boxes, and boxes in a page
                  // that reads from the right were put from the right - "com
                  // example. demo@" in Arabic. Aligned as the page is.
                  dir="ltr"
                  className="block font-mono text-lg tracking-tight text-foreground text-balance transition-colors duration-fast hover:text-primary rtl:text-right sm:text-xl"
                >
                  {addressPieces(email).map((piece, index) => (
                    <span key={index} className="inline-block max-w-full align-bottom [overflow-wrap:anywhere]">
                      {piece}
                    </span>
                  ))}
                </span>
              </button>
              {copied && (
                <span
                  role="status"
                  className="inline-flex shrink-0 animate-pop items-center gap-1 rounded-full bg-success/10 px-2 py-0.5 text-xs font-medium text-success"
                >
                  <Check className="h-3.5 w-3.5" aria-hidden />
                  {t("common.copied")}
                </span>
              )}
            </div>
            {description && <p className="mt-1 text-xs text-muted-foreground">{description}</p>}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 xl:flex-nowrap">
          {expiryText !== null && (
            <span
              className={cn(
                "inline-flex h-9 items-center gap-2 rounded-full border px-3 text-xs font-medium tabular-nums sm:text-sm",
                remainingMs !== null && remainingMs < 5 * 60000
                  ? "border-destructive/30 bg-destructive/10 text-destructive"
                  : remainingMs !== null && remainingMs < 30 * 60000
                    ? "border-warning/30 bg-warning/10 text-warning"
                    : "border-border bg-background text-muted-foreground",
              )}
            >
              {/* No ring on a mailbox that does not expire: an empty one
                  beside "never expires" reads as one that has. */}
              {remainingMs !== null && <ExpiryRing remainingMs={remainingMs} totalMs={totalMs} />}
              {expiryText}
            </span>
          )}

          <button
            type="button"
            role="switch"
            aria-checked={autoRefresh}
            // Its name has the words that are read on it ("Live", "Paused").
            aria-label={`${t("ui.autoRefresh")}: ${autoRefresh ? t("ui.live") : t("ui.paused")}`}
            onClick={() => onAutoRefreshChange(!autoRefresh)}
            className={cn(
              "inline-flex h-9 items-center gap-2 rounded-full border px-3 text-xs font-medium transition-colors duration-fast focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:text-sm",
              // Live is green, as it is wherever something is running.
              autoRefresh
                ? "border-success/30 bg-success/10 text-success"
                : "border-border bg-background text-muted-foreground hover:text-foreground",
            )}
          >
            <span className="relative flex h-2 w-2" aria-hidden>
              {autoRefresh && polling && <span className="absolute inset-0 animate-ping rounded-full bg-current" />}
              <span className={cn("relative h-2 w-2 rounded-full", autoRefresh ? "bg-current" : "bg-muted-foreground/40")} />
            </span>
            {autoRefresh ? t("ui.live") : t("ui.paused")}
          </button>

          {children}
        </div>
      </div>

      {footer && (
        // What stands here is on a line together (the name of a picker and
        // the picker), or takes the row (a notice); what wraps goes a
        // little apart.
        <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-border/60 pt-4">{footer}</div>
      )}
    </section>
  )
}
