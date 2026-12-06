"use client"

import { Fragment, type ComponentType, type ReactNode } from "react"
import { ArrowRight, Download, EyeOff, RefreshCw } from "lucide-react"
import { toneOf } from "@/components/tones"
import { AUTO_REFRESH_SECONDS } from "@/hooks/use-inbox"
import { useI18n } from "@/lib/i18n"
import { cn } from "@/lib/utils"

// What the reading pane adds under "nothing is opened".
//
// HowMailArrives: the list has no mail at all - how the mail gets here, in
// three steps, each on a card with an arrow to the next (one under the other
// where the pane is narrow).
//
// ReadingNotes: there is mail and none is opened - three things to know
// about reading it here, each on a chip.
//
// Both come in a little after the tile and the lines above them.

type Icon = ComponentType<{ className?: string }>

export function HowMailArrives({ label }: { label: string }) {
  const { t } = useI18n()
  const steps = [
    { n: 1, tone: 0, title: t("home.stepCopy"), text: t("home.stepCopyDesc") },
    { n: 2, tone: 4, title: t("home.stepGive"), text: t("home.stepGiveDesc") },
    { n: 3, tone: 6, title: t("home.stepRead"), text: t("home.stepReadDesc") },
  ]
  return (
    <ol
      aria-label={label}
      // In a row from sm on (a column on a phone, where the pane is not
      // seen: it covers the screen only while a mail is open).
      className="mt-1 flex w-full max-w-xs flex-col gap-2 text-start animate-fade-up [animation-delay:160ms] sm:max-w-none sm:flex-row sm:items-stretch sm:justify-center sm:gap-0"
    >
      {steps.map((step, index) => (
        <Fragment key={step.n}>
          {index > 0 && (
            <li aria-hidden className="hidden shrink-0 items-center px-1.5 sm:flex">
              <ArrowRight className="h-4 w-4 text-muted-foreground/70 rtl:rotate-180" />
            </li>
          )}
          <li className="flex min-w-0 flex-1 items-center gap-3 rounded-xl border bg-card/70 px-3.5 py-3 shadow-xs">
            <span
              className={cn(
                "grid h-9 w-9 shrink-0 place-items-center rounded-lg text-sm font-semibold tabular-nums",
                toneOf(step.tone),
              )}
            >
              {step.n}
            </span>
            <span className="min-w-0">
              <span className="block text-sm font-medium">{step.title}</span>
              {/* The line under the title is left out from lg to xl: there
                  the pane is the narrow side of a window of 1024, and under
                  the three lines the words of a language with long ones
                  would have stood past the bottom of the pane. */}
              <span className="block text-xs text-muted-foreground lg:hidden xl:block">{step.text}</span>
            </span>
          </li>
        </Fragment>
      ))}
    </ol>
  )
}

function Note({ icon: Icon, children }: { icon: Icon; children: ReactNode }) {
  return (
    <li className="inline-flex items-center gap-1.5 rounded-full border bg-card/70 px-3 py-1 text-xs text-muted-foreground">
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
      {children}
    </li>
  )
}

export function ReadingNotes({ autoRefresh }: { autoRefresh: boolean }) {
  const { t } = useI18n()
  return (
    <ul className="mt-2 flex max-w-xs flex-wrap justify-center gap-2 animate-fade-up [animation-delay:160ms] sm:max-w-lg">
      {autoRefresh && <Note icon={RefreshCw}>{t("home.autoRefreshingEvery", { sec: AUTO_REFRESH_SECONDS })}</Note>}
      <Note icon={EyeOff}>{t("home.tipImages")}</Note>
      <Note icon={Download}>{t("ui.downloadRaw")}</Note>
    </ul>
  )
}
