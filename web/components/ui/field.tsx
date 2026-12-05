"use client"

import * as React from "react"
import { Label } from "@/components/ui/label"
import { cn } from "@/lib/utils"

// One control with its label, a line of explanation and, when there is one,
// the reason it was refused. The label is tied to the control (htmlFor), and
// the control is told which texts describe it.
export function FormField({
  label,
  htmlFor,
  description,
  error,
  required,
  className,
  children,
}: {
  label?: React.ReactNode
  htmlFor?: string
  description?: React.ReactNode
  error?: React.ReactNode
  required?: boolean
  className?: string
  children: React.ReactNode
}) {
  const id = React.useId()
  const control = React.isValidElement<React.HTMLAttributes<HTMLElement>>(children) ? children : null
  const controlId = htmlFor ?? control?.props.id ?? (label ? id : undefined)
  const describedBy = [description ? `${id}-desc` : null, error ? `${id}-error` : null]
    .filter(Boolean)
    .join(" ")

  return (
    <div className={cn("space-y-1.5", className)}>
      {label && (
        <Label htmlFor={controlId}>
          {label}
          {required && (
            <span className="ms-0.5 text-destructive" aria-hidden>
              *
            </span>
          )}
        </Label>
      )}
      {control
        ? React.cloneElement(control, {
            id: controlId,
            "aria-describedby": describedBy || undefined,
            "aria-invalid": error ? true : undefined,
            "aria-required": required || undefined,
          })
        : children}
      {description && (
        <p id={`${id}-desc`} className="text-pretty text-xs text-muted-foreground">
          {description}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} role="alert" className="text-xs font-medium text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}
