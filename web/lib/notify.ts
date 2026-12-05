"use client"

import type { ReactNode } from "react"

// Global messages, through sonner - which is only loaded when there is
// something to show. A page that never sends one never downloads it, and the
// first message is held until the place it appears in is there.
//
// sonner's options, kept structural so that "sonner" itself stays out of the
// first load (a type-only import of it would be fine, an import would not).
export interface ToastOptions {
  description?: ReactNode
  duration?: number
  action?: { label: string; onClick: () => void }
}

type ToastInput = string | ReactNode
type Send = (input: ToastInput, options?: ToastOptions) => void
type Kind = "toast" | "success" | "error" | "warning" | "info"

// sonner's "toast" itself: called for a plain message, and carrying the
// kinds (toast.success, ...).
type Sonner = typeof import("sonner")["toast"]

let api: Sonner | null = null
let pending: Array<() => void> = []
let loading: Promise<Sonner> | null = null
const waiters = new Set<() => void>()

function load(): Promise<Sonner> {
  if (!loading) {
    loading = import("sonner")
      .then((module) => {
        api = module.toast
        const queued = pending
        pending = []
        for (const send of queued) send()
        return module.toast
      })
      .catch((error) => {
        // Forgotten, so that the next message tries again: left as it was,
        // one failure dropped every message of the page for good.
        loading = null
        throw error
      })
  }
  return loading
}

function send(kind: Kind, input: ToastInput, options?: ToastOptions) {
  const deliver = () => {
    if (kind === "toast") api!(input as never, options as never)
    else api![kind](input as never, options as never)
  }
  if (api) deliver()
  else {
    pending.push(deliver)
    load().catch(() => {
      // The message library could not be loaded; nothing is shown for it.
      pending = []
    })
  }
  for (const notify of waiters) notify()
}

export const toast: Send & {
  success: Send
  error: Send
  warning: Send
  info: Send
  dismiss: () => void
} = Object.assign((input: ToastInput, options?: ToastOptions) => send("toast", input, options), {
  success: (input: ToastInput, options?: ToastOptions) => send("success", input, options),
  error: (input: ToastInput, options?: ToastOptions) => send("error", input, options),
  warning: (input: ToastInput, options?: ToastOptions) => send("warning", input, options),
  info: (input: ToastInput, options?: ToastOptions) => send("info", input, options),
  dismiss: () => api?.dismiss(),
})

// Whether a message has been asked for (the place they appear in is needed
// from then on), and a way to be told when one is.
export function toastsRequested(): boolean {
  return api !== null || pending.length > 0
}

export function onToast(callback: () => void): () => void {
  waiters.add(callback)
  return () => {
    waiters.delete(callback)
  }
}
