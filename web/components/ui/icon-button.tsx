"use client"

import type { ComponentProps } from "react"
import { Button, type ButtonProps } from "@/components/ui/button"
import { cn } from "@/lib/utils"

export type TipSide = "top" | "bottom"
export type TipAlign = "center" | "start" | "end"

// A button that is only an icon: its "label" is its accessible name and the
// line shown under the pointer (pure CSS, see .tip in globals.css). There is
// no such button without one.
export function IconButton({
  label,
  children,
  className,
  size = "icon-sm",
  variant = "ghost",
  tipSide = "bottom",
  tipAlign = "center",
  ...props
}: ButtonProps & {
  label: string
  tipSide?: TipSide
  // "end" for a control at the end edge of the screen, so its line stays inside.
  tipAlign?: TipAlign
}) {
  return (
    <Button
      type="button"
      variant={variant}
      size={size}
      aria-label={label}
      data-tip={label}
      data-tip-side={tipSide}
      data-tip-align={tipAlign}
      className={cn("tip text-muted-foreground hover:text-foreground", className)}
      {...props}
    >
      {children}
    </Button>
  )
}

export type IconButtonProps = ComponentProps<typeof IconButton>
