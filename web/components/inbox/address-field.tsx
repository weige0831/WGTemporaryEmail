"use client"

import { Input } from "@/components/ui/input"
import { Picker } from "@/components/ui/picker"
import { cn } from "@/lib/utils"

// A name in front of a domain: what an address is made of. The part after the
// @ is picked from the pool; a wildcard ("*.example.com") shows as itself
// here and leaves the sub-domain to another field.
//
// It is one control to the eye and to the keyboard: the field takes the
// focus, the picker is reached with the Tab key after it.
export function AddressField({
  id,
  value,
  onChange,
  onSubmit,
  placeholder,
  domains,
  domain,
  onDomainChange,
  domainLabel,
  invalid = false,
  disabled = false,
  "aria-describedby": describedBy,
  "aria-invalid": ariaInvalid,
}: {
  id?: string
  value: string
  onChange: (value: string) => void
  // Enter in the name: the same as the page's main button.
  onSubmit?: () => void
  placeholder?: string
  // What the pool offers; nothing to pick when it is empty.
  domains: string[]
  domain: string
  onDomainChange: (domain: string) => void
  // What the picker is called, for a screen reader.
  domainLabel: string
  invalid?: boolean
  disabled?: boolean
  "aria-describedby"?: string
  "aria-invalid"?: boolean
}) {
  return (
    <div
      className={cn(
        "flex items-stretch overflow-hidden rounded-md border border-input bg-card shadow-xs transition-[border-color,box-shadow] duration-fast focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/30",
        invalid && "border-destructive",
      )}
    >
      <Input
        id={id}
        autoComplete="off"
        spellCheck={false}
        placeholder={placeholder}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          // The Enter that ends an IME composition (Safari sends it as a
          // plain one) only ends the composition: the form went off half typed.
          const composing = event.nativeEvent.isComposing || event.keyCode === 229
          if (event.key === "Enter" && !composing && onSubmit && !disabled) {
            event.preventDefault()
            onSubmit()
          }
        }}
        aria-describedby={describedBy}
        aria-invalid={ariaInvalid}
        className="min-w-0 flex-1 border-0 bg-transparent shadow-none focus-visible:ring-0"
      />
      <span className="grid place-items-center px-1 text-muted-foreground" aria-hidden>
        @
      </span>
      {domains.length > 0 && (
        <Picker
          label={domainLabel}
          value={domain}
          onValueChange={onDomainChange}
          options={domains.map((name) => ({ value: name, label: name }))}
          itemClassName="font-mono text-xs"
          disabled={disabled}
          // As wide as the name of the domain, and at most three fifths of
          // the field, whatever its width: at two fifths a name of nineteen
          // letters ("tempmail.example.com") was cut short on the card of the
          // permanent mailbox page and in the dialog of a new address. The
          // name in front of the @ is what is typed, and is the shorter. On
          // a phone, where three fifths of the field is 186px, the name is
          // in the size of the list it opens.
          className="w-auto min-w-28 max-w-[60%] gap-1 rounded-none border-0 bg-transparent px-2 font-mono text-xs shadow-none focus:ring-0 data-[placeholder]:text-muted-foreground sm:text-sm [&>span]:truncate"
        />
      )}
    </div>
  )
}
