"use client"

import { useState } from "react"
import { Languages } from "lucide-react"
import { PopupMenu, PopupRadioItem } from "@/components/ui/popup-menu"
import { LANGUAGES, useI18n } from "@/lib/i18n"

// The sixteen languages, each named in itself; a tick on the one in use.
export function LanguageSwitcher() {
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
          {/* The name of the language from 2xl on. Under that the tabs are
              in the header, from xl the three other pages too, and in a
              language with long words (Russian) there was not the room for
              the name beside them. */}
          <span className="hidden max-w-28 truncate 2xl:inline">{current.name}</span>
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
