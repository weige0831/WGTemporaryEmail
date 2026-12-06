"use client"

import { Plus } from "lucide-react"
import { AddressField } from "@/components/inbox/address-field"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { FormField } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { useI18n } from "@/lib/i18n"

export interface NewAddressDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  domains: string[]
  selectedDomain: string
  onSelectDomain: (domain: string) => void
  username: string
  onUsernameChange: (value: string) => void
  // Only for a wildcard domain; the base it is written in front of.
  subdomain: string
  onSubdomainChange: (value: string) => void
  subdomainInvalid: boolean
  creating: boolean
  onCreate: () => void
}

// The dialog itself, on its own (new-address-dialog.tsx says when it is
// fetched): a username (blank for a random one) on a domain of the pool; a
// wildcard domain ("*.example.com") adds a field for the part in front of it.
// The decisions (what the pool offers, what a sub-domain may look like) stay
// with the page; this only asks for them.
export default function NewAddressDialogImpl({
  open,
  onOpenChange,
  domains,
  selectedDomain,
  onSelectDomain,
  username,
  onUsernameChange,
  subdomain,
  onSubdomainChange,
  subdomainInvalid,
  creating,
  onCreate,
}: NewAddressDialogProps) {
  const { t } = useI18n()
  const wildcard = selectedDomain.startsWith("*.")
  const base = wildcard ? selectedDomain.slice(2) : selectedDomain

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* As wide as every dialog (the width of dialog.tsx): narrower, the
          name of the domain was cut short in the picker, and the line under
          the field ended with its last characters alone. */}
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("home.dialogTitle")}</DialogTitle>
          <DialogDescription>{t("home.dialogDesc")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <FormField label={t("home.usernameLabel")} htmlFor="new-address-name">
            <AddressField
              id="new-address-name"
              placeholder={t("home.customNamePlaceholder")}
              value={username}
              onChange={onUsernameChange}
              onSubmit={() => {
                if (!creating && !subdomainInvalid) onCreate()
              }}
              domains={domains}
              domain={selectedDomain}
              onDomainChange={onSelectDomain}
              domainLabel={t("home.domainLabel")}
              disabled={creating}
            />
          </FormField>

          {wildcard && (
            <FormField
              label={t("home.subdomainLabel")}
              htmlFor="new-address-subdomain"
              description={t("home.subdomainHint")}
              error={subdomain && subdomainInvalid ? t("home.subdomainInvalid") : undefined}
            >
              <div className="flex items-stretch overflow-hidden rounded-md border border-input bg-card shadow-xs transition-[border-color,box-shadow] duration-fast focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/30 aria-[invalid=true]:border-destructive">
                <Input
                  id="new-address-subdomain"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={t("home.subdomainPlaceholder")}
                  value={subdomain}
                  onChange={(event) => onSubdomainChange(event.target.value.toLowerCase().trim())}
                  className="min-w-0 flex-1 border-0 bg-transparent font-mono shadow-none focus-visible:ring-0"
                />
                <span className="grid place-items-center px-2 font-mono text-sm text-muted-foreground" aria-hidden>
                  .{base}
                </span>
              </div>
            </FormField>
          )}

          <p className="text-pretty text-xs leading-relaxed text-muted-foreground">{t("home.dialogHint")}</p>
          <Button className="min-h-11 w-full" loading={creating} disabled={subdomainInvalid} onClick={onCreate}>
            {!creating && <Plus className="h-4 w-4" aria-hidden />}
            {creating ? t("home.creating") : t("home.generateEmail")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
