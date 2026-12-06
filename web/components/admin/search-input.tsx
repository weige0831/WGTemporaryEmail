"use client"

import { Search, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useI18n } from "@/lib/i18n"

// The search box of a list of the panel: Enter asks (not the Enter that ends
// an input-method composition), the button asks, the cross takes the text
// away and asks for everything again.
export function SearchInput({
  value,
  onChange,
  onSearch,
  placeholder,
  className,
}: {
  value: string
  onChange: (value: string) => void
  onSearch: (value: string) => void
  placeholder: string
  className?: string
}) {
  const { t } = useI18n()
  return (
    <div className={"flex gap-2 " + (className ?? "")}>
      <div className="relative min-w-0 flex-1 max-w-md">
        <Search className="pointer-events-none absolute start-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <Input
          type="text"
          enterKeyHint="search"
          placeholder={placeholder}
          aria-label={placeholder}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault()
              onSearch(value.trim())
            }
          }}
          className="ps-9 pe-9"
        />
        {value && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="absolute end-0.5 top-1/2 -translate-y-1/2"
            aria-label={t("ui.clearSearch")}
            onClick={() => {
              onChange("")
              onSearch("")
            }}
          >
            <X className="h-4 w-4" aria-hidden />
          </Button>
        )}
      </div>
      <Button variant="outline" onClick={() => onSearch(value.trim())}>
        {t("admin.search")}
      </Button>
    </div>
  )
}
