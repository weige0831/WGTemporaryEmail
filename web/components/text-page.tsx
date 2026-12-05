"use client"

import type { ReactNode } from "react"
import { MobileTabBar } from "@/components/mobile-tab-bar"
import { SiteFooter } from "@/components/site-footer"
import { SiteHeader } from "@/components/site-header"
import { toneOf } from "@/components/tones"
import { cn } from "@/lib/utils"
import { useDocumentTitle } from "@/hooks/use-document-title"

const WIDTHS = {
  // A reading column (about, privacy).
  prose: "prose-container",
  wide: "mx-auto w-full max-w-4xl px-4 sm:px-6",
  // The app's width (the API reference, with its side navigation).
  full: "app-container",
}

// What the page holds, inside that width: at the app's width it is a column
// of 96rem in the middle of it.
const COLUMNS: Record<keyof typeof WIDTHS, string> = {
  prose: "w-full",
  wide: "w-full",
  full: "mx-auto w-full max-w-[96rem]",
}

// The page of a text that is read: the header, a title with a line under it,
// what the page puts below, the footer and - on a phone - the bar at the
// bottom. On a wide screen text that spanned the whole app width would be too
// long to read.
export function TextPageShell({
  title,
  description,
  width = "prose",
  children,
}: {
  title: string
  // The first line under the title.
  description?: ReactNode
  width?: keyof typeof WIDTHS
  children: ReactNode
}) {
  useDocumentTitle(title)

  return (
    <div className="relative flex min-h-screen flex-col">
      {/* A soft tint of the accent at the very top of the page. */}
      <div aria-hidden className="pointer-events-none fixed inset-x-0 top-0 -z-10 h-80 bg-glow" />
      <SiteHeader />
      <main className={`${WIDTHS[width]} flex flex-1 flex-col pb-10 pt-8 sm:pt-12 md:pb-16`}>
        <div className={COLUMNS[width]}>
          <header className="animate-fade-up">
            <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">{title}</h1>
            {description && <p className="mt-3 max-w-2xl text-base leading-relaxed text-muted-foreground">{description}</p>}
          </header>
          <div className="mt-8 animate-fade-up [animation-delay:80ms] sm:mt-10">{children}</div>
        </div>
      </main>
      <SiteFooter />
      <MobileTabBar />
    </div>
  )
}

// A part of such a page: its title, with what it is about, then the text -
// and its lists, and its links, already made readable.
export function TextSection({
  icon: Icon,
  tone = 0,
  title,
  children,
}: {
  icon?: React.ComponentType<{ className?: string }>
  // The tint of the tile the icon is in (tones.ts).
  tone?: number
  title: ReactNode
  children: ReactNode
}) {
  return (
    <section className="border-t border-border/70 py-8 first:border-t-0 first:pt-0 sm:py-10">
      <h2 className="flex items-center gap-2.5 text-lg font-semibold tracking-tight">
        {Icon && (
          <span className={cn("grid h-8 w-8 shrink-0 place-items-center rounded-lg", toneOf(tone))}>
            <Icon className="h-4 w-4" aria-hidden />
          </span>
        )}
        {title}
      </h2>
      <div className="mt-4 space-y-3 text-[15px] leading-7 text-foreground/80 [&_a]:text-primary [&_a]:underline-offset-4 [&_a:hover]:underline [&_li]:marker:text-muted-foreground [&_ul]:list-disc [&_ul]:space-y-1.5 [&_ul]:ps-5">
        {children}
      </div>
    </section>
  )
}
