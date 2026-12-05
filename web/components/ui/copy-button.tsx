"use client"

import * as React from "react"
import { Check, Copy } from "lucide-react"
import { Button, type ButtonProps } from "@/components/ui/button"
import { useCopy } from "@/hooks/use-copy"
import { useI18n } from "@/lib/i18n"
import { toast } from "@/lib/notify"

export interface CopyButtonProps extends Omit<ButtonProps, "onChange" | "children"> {
  // What goes onto the clipboard.
  value: string
  // The resting label; the accessible name, and all there is with "iconOnly".
  label: string
  iconOnly?: boolean
  // Without the icons, when the content is its own label (an address).
  showIcon?: boolean
  // A message at the corner of the screen as well (the default).
  announce?: boolean
  onCopied?: () => void
  // What the button says instead of the label; a function is told whether it
  // was just copied ("curl" / "Copied").
  children?: React.ReactNode | ((copied: boolean) => React.ReactNode)
}

// Copy, with the whole feedback in one place: the icon turns into a tick with
// a small overshoot (a keyframe: no animation code has to load for it), the
// label changes, and a message confirms it.
export function CopyButton({
  value,
  label,
  iconOnly = false,
  showIcon = true,
  announce = true,
  onCopied,
  className,
  children,
  variant = "outline",
  size = iconOnly ? "icon" : "default",
  ...props
}: CopyButtonProps) {
  const { t } = useI18n()
  const { copied, copy } = useCopy()

  const handleCopy = async (event: React.MouseEvent<HTMLButtonElement>) => {
    props.onClick?.(event)
    if (event.defaultPrevented) return
    if (await copy(value)) {
      if (announce) toast.success(t("common.copied"))
      onCopied?.()
    } else {
      // Said too: a token that is shown once, and not copied, is lost - in
      // silence, as it was.
      toast.error(t("common.copyFailed"))
    }
  }

  return (
    <Button
      variant={variant}
      size={size}
      className={className}
      aria-label={label}
      {...props}
      onClick={handleCopy}
    >
      {typeof children === "function" ? (
        children(copied)
      ) : (
        children ?? (
          <span aria-live="polite">{copied ? t("common.copied") : iconOnly ? null : label}</span>
        )
      )}
      {showIcon && (
        <span className="relative inline-flex h-4 w-4 shrink-0" aria-hidden>
          {copied ? (
            <span
              key="check"
              className="animate-pop absolute inset-0 flex items-center justify-center text-success"
            >
              <Check className="h-4 w-4" />
            </span>
          ) : (
            // No entrance for the resting icon: it is what the page starts
            // with; the tick is what takes its place, with the overshoot.
            <span key="copy" className="absolute inset-0 flex items-center justify-center">
              <Copy className="h-4 w-4" />
            </span>
          )}
        </span>
      )}
    </Button>
  )
}
