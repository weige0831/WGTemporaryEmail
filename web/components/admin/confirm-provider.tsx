"use client"

import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from "react"
import { ConfirmDialog, type ConfirmDialogProps } from "@/components/ui/confirm-dialog"
import { useI18n } from "@/lib/i18n"

export interface ConfirmRequest {
  title: string
  description: string
  // "destructive" (the default) for an action that cannot be taken back.
  variant?: ConfirmDialogProps["variant"]
  confirmLabel?: string
}

// Asks the question and resolves with the answer. One question is on the
// screen at a time: a second one that is asked before the first is answered
// takes its place, and the first is answered "no".
type Ask = (request: ConfirmRequest) => Promise<boolean>

const ConfirmContext = createContext<Ask>(() => Promise.resolve(false))

// In place of the browser's own confirm(): a question in the panel's own
// dialog, in the language of the page, that can be left with Escape and
// gives the focus back to what asked.
//   const confirm = useConfirm()
//   if (!(await confirm({ title, description }))) return
export function useConfirm(): Ask {
  return useContext(ConfirmContext)
}

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const { t } = useI18n()
  const [request, setRequest] = useState<ConfirmRequest | null>(null)
  const answer = useRef<((ok: boolean) => void) | null>(null)

  const ask = useCallback<Ask>((next) => {
    return new Promise<boolean>((resolve) => {
      answer.current?.(false)
      answer.current = resolve
      setRequest(next)
    })
  }, [])

  // The answer is given, and the question goes: both, whichever way it was
  // answered (the button, Escape, a press outside).
  const settle = (ok: boolean) => {
    const resolve = answer.current
    answer.current = null
    setRequest(null)
    resolve?.(ok)
  }

  return (
    <ConfirmContext.Provider value={ask}>
      {children}
      <ConfirmDialog
        open={request !== null}
        onOpenChange={(open) => {
          if (!open) settle(false)
        }}
        title={request?.title ?? ""}
        description={request?.description ?? ""}
        variant={request?.variant}
        confirmLabel={request?.confirmLabel ?? t("common.confirm")}
        cancelLabel={t("common.cancel")}
        onConfirm={() => settle(true)}
      />
    </ConfirmContext.Provider>
  )
}
