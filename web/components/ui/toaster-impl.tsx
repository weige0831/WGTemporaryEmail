"use client"

import { useTheme } from "next-themes"
import { Toaster as Sonner, type ToasterProps } from "sonner"
import { useMediaQuery } from "@/hooks/use-media-query"

// Loaded on its own, with sonner, the first time a message is sent (see
// lib/notify.ts and ToasterHost). Bottom right on a desktop, centred above
// the tab bar on a phone, in the colours of the active theme.
export default function Toaster({ ...props }: ToasterProps) {
  const { resolvedTheme } = useTheme()
  const phone = useMediaQuery("(max-width: 767px)")
  return (
    <Sonner
      theme={resolvedTheme === "dark" ? "dark" : "light"}
      position={phone ? "bottom-center" : "bottom-right"}
      offset={phone ? 88 : undefined}
      toastOptions={{
        duration: 3500,
        classNames: {
          toast: "!font-sans !rounded-lg !border-border !bg-popover !text-popover-foreground !shadow-popover",
          description: "!text-muted-foreground",
          actionButton: "!bg-primary !text-primary-foreground",
          cancelButton: "!bg-secondary !text-secondary-foreground",
        },
      }}
      {...props}
    />
  )
}
