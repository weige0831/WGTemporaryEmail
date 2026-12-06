"use client"

import type { ReactNode } from "react"

// The top of a page of the panel: its title (the page's one heading of the
// first level), a line under it, and what can be done from here at the end.
export function PageHeader({ title, description, actions }: { title: ReactNode; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="grid gap-y-1 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:gap-x-6">
      <h1 className="min-w-0 text-xl font-bold tracking-tight sm:col-start-1 sm:row-start-1 sm:text-2xl">{title}</h1>
      {description && (
        <p className="max-w-3xl text-sm text-muted-foreground sm:col-start-1 sm:row-start-2">{description}</p>
      )}
      {actions && (
        // On the line of the title from sm on, centred on it; under what the
        // page is about on a phone.
        <div className="mt-3 flex flex-wrap items-center gap-2 sm:col-start-2 sm:row-start-1 sm:mt-0">{actions}</div>
      )}
    </div>
  )
}
