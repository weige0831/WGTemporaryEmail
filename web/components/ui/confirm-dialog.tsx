"use client"

import type { ComponentProps } from "react"
import type { AlertDialogAction } from "@/components/ui/alert-dialog"
import { lazilyDialog } from "@/components/ui/lazy"

export interface ConfirmDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description: string
  confirmLabel: string
  cancelLabel: string
  // "destructive" (the default) for an action that cannot be taken back.
  variant?: ComponentProps<typeof AlertDialogAction>["variant"]
  onConfirm: () => void
  // Where the focus goes when the dialog closes; by default back to what
  // opened it (use-return-focus.ts).
  onCloseAutoFocus?: (event: Event) => void
}

// A question that has to be answered before anything happens ("delete this
// mail?"). Its code is fetched when it is first needed; point at what opens
// it to fetch it earlier (ConfirmDialog.preload).
export const ConfirmDialog = lazilyDialog(() => import("./confirm-dialog-impl"))
