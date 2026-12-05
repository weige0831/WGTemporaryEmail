"use client"

import { useRef } from "react"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import type { EmailSummary } from "@/lib/api"
import { useReturnFocus } from "@/hooks/use-return-focus"
import { useI18n } from "@/lib/i18n"

// The mail next to the one being deleted: the one after it, or the one before
// it when it was the last. The one being deleted is still in the list while
// it folds up (data-closing), so it can be told from the others; when it is
// gone already, the first one gets the focus.
function nextRow() {
  const rows = Array.from(document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]'))
  const closing = rows.findIndex((row) => row.hasAttribute("data-closing"))
  return rows[closing + 1] ?? rows[closing - 1] ?? null
}

// The question before a mail is deleted: open while there is a mail to ask
// about. Its code is fetched ahead of the moment when what opens it is
// pointed at (DeleteDialog.preload).
export function DeleteDialog({
  email,
  onCancel,
  onConfirm,
}: {
  email: EmailSummary | null
  onCancel: () => void
  onConfirm: () => void
}) {
  const { t } = useI18n()
  // Answered with "delete": the mail goes, and with it the button that asked,
  // so the focus goes to the mail next to it instead of back to that button.
  const confirmed = useRef(false)
  const onCloseAutoFocus = useReturnFocus(email !== null, () => {
    if (!confirmed.current) return null
    confirmed.current = false
    return nextRow()
  })
  return (
    <ConfirmDialog
      open={email !== null}
      onOpenChange={(open) => {
        if (!open) onCancel()
      }}
      title={t("common.delete")}
      description={t("home.deleteEmailConfirm")}
      confirmLabel={t("common.delete")}
      cancelLabel={t("common.cancel")}
      onConfirm={() => {
        confirmed.current = true
        onConfirm()
      }}
      onCloseAutoFocus={onCloseAutoFocus}
    />
  )
}

DeleteDialog.preload = ConfirmDialog.preload
