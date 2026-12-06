"use client"

import { useState } from "react"
import { Languages } from "lucide-react"
import { PopupMenu, PopupRadioItem } from "@/components/ui/popup-menu"
import { LANGUAGES, useI18n } from "@/lib/i18n"
import { cn } from "@/lib/utils"

// The sixteen languages, each named in itself; a tick on the one in use.
// nameAt: from which width its name stands beside the sign (the header of
// the site gives it by the language; elsewhere it is 2xl).
export function LanguageSwitcher({ nameAt = "2xl:inline" }: { nameAt?: string } = {}) {
  const { lang, setLang, t } = useI18n()
  const current = LANGUAGES.find((entry) => entry.code === lang) ?? LANGUAGES[0]
  const [open, setOpen] = useState(false)

  return (
    <PopupMenu
      open={open}
      onOpenChange={setOpen}
      label={t("common.language")}
      className="w-48"
      trigger={
        <button
          type="button"
          aria-label={t("common.language")}
          className="inline-flex h-9 items-center gap-1.5 rounded-md px-2 text-sm text-muted-foreground transition-colors duration-fast hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-secondary aria-expanded:text-foreground"
        >
          <Languages className="h-4 w-4" aria-hidden />
          {/* The name of the language from where there is the room for it
              beside the tabs and the three other pages (site-header.tsx). */}
          <span className={cn("hidden max-w-28 truncate", nameAt)}>{current.name}</span>
        </button>
      }
    >
      {LANGUAGES.map((entry) => (
        <PopupRadioItem key={entry.code} checked={entry.code === lang} onChoose={() => setLang(entry.code)}>
          {entry.name}
        </PopupRadioItem>
      ))}
    </PopupMenu>
  )
}
