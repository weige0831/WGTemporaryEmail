"use client"

import { useEffect, useRef, useState } from "react"
import { CircleCheck, KeyRound, Plus, RefreshCw, Trash2 } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { FormField } from "@/components/ui/field"
import { IconButton } from "@/components/ui/icon-button"
import { DataTable, Td, Th } from "@/components/admin/data-table"
import { PageHeader } from "@/components/admin/page-header"
import { useConfirm } from "@/components/admin/confirm-provider"
import { CopyButton } from "@/components/ui/copy-button"
import { Input } from "@/components/ui/input"
import {
  adminApi,
  ApiError,
  formatDateTime,
  type ApiTokenSummary,
} from "@/lib/admin-api"
import { useI18n } from "@/lib/i18n"

const SCOPE_TEMP = "temp.create"
const SCOPE_PERMANENT = "permanent.create"
const SCOPE_SHORT_DOMAINS = "short.domains.manage"

// One place per scope, so a scope is never shown under another one's name.
const SCOPE_LABELS: Record<string, { label: string; hint: string }> = {
  [SCOPE_PERMANENT]: { label: "admin.scopePermanentCreate", hint: "admin.scopePermanentCreateHint" },
  [SCOPE_TEMP]: { label: "admin.scopeTempCreate", hint: "admin.scopeTempCreateHint" },
  [SCOPE_SHORT_DOMAINS]: { label: "admin.scopeShortDomains", hint: "admin.scopeShortDomainsHint" },
}

export default function AdminTokens() {
  const { t } = useI18n()
  const confirm = useConfirm()
  const [tokens, setTokens] = useState<ApiTokenSummary[]>([])
  const [legacyConfigured, setLegacyConfigured] = useState(false)
  const [name, setName] = useState("")
  const [scopes, setScopes] = useState<Set<string>>(new Set([SCOPE_PERMANENT]))
  const [creating, setCreating] = useState(false)
  const [busyId, setBusyId] = useState("")
  const [newToken, setNewToken] = useState("")
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  // Whether the list has been asked for at least once: until it has, the
  // page said "No tokens" - it is in the HTML the page starts with - and so
  // it did for good when the request failed.
  const [loaded, setLoaded] = useState(false)
  // The same request running twice in the same instant is refused here
  // (Enter twice, before the page had drawn the busy button): a second token
  // was made, and the first - the one on screen - lost.
  const working = useRef(false)

  const fetchTokens = async () => {
    setError("")
    try {
      const res = await adminApi.listTokens()
      setTokens(res.tokens)
      setLegacyConfigured(res.legacy_configured)
    } catch (e) {
      if (e instanceof ApiError) setError(e.message)
      else setError(t("admin.loadFailed"))
    } finally {
      setLoaded(true)
    }
  }

  useEffect(() => {
    fetchTokens()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const toggleScope = (scope: string) => {
    setScopes((prev) => {
      const next = new Set(prev)
      if (next.has(scope)) next.delete(scope)
      else next.add(scope)
      return next
    })
  }

  const handleCreate = async () => {
    if (working.current) return
    const trimmed = name.trim()
    if (!trimmed || scopes.size === 0) return
    working.current = true
    setCreating(true)
    setError("")
    setNotice("")
    setNewToken("")
    try {
      const created = await adminApi.createToken(trimmed, [...scopes])
      setNewToken(created.token)
      setName("")
      setNotice(t("admin.tokenCreatedNotice", { name: created.name }))
      await fetchTokens()
    } catch (e) {
      if (e instanceof ApiError) setError(e.message)
      else setError(t("admin.tokenCreateFailed"))
    } finally {
      setCreating(false)
      working.current = false
    }
  }

  const handleToggle = async (token: ApiTokenSummary) => {
    setBusyId(token.id)
    setError("")
    setNotice("")
    try {
      await adminApi.updateToken(token.id, { enabled: !token.enabled })
      await fetchTokens()
    } catch (e) {
      if (e instanceof ApiError) setError(e.message)
      else setError(t("admin.tokenUpdateFailed"))
    } finally {
      setBusyId("")
    }
  }

  const handleDelete = async (token: ApiTokenSummary) => {
    const yes = await confirm({ title: t("admin.deleteToken"), description: t("admin.deleteTokenConfirm", { name: token.name }), confirmLabel: t("common.delete") })
    if (!yes) return
    setBusyId(token.id)
    setError("")
    setNotice("")
    try {
      await adminApi.deleteToken(token.id)
      setNotice(t("admin.tokenDeletedNotice", { name: token.name }))
      await fetchTokens()
    } catch (e) {
      // Said of the deletion, not of an update.
      if (e instanceof ApiError) setError(e.message)
      else setError(t("admin.tokenDeleteFailed"))
    } finally {
      setBusyId("")
    }
  }

  // A scope this panel does not know is shown as its raw name rather than
  // under the label of a different one.
  const scopeLabel = (scope: string) => {
    const entry = SCOPE_LABELS[scope]
    return entry ? t(entry.label) : scope
  }

  return (
    <div className="space-y-4">
      <PageHeader title={t("admin.apiTokensTitle")} description={t("admin.apiTokensDesc")} />

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <Plus className="h-4 w-4" />
            {t("admin.createTokenTitle")}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <FormField label={t("admin.tokenNameLabel")} htmlFor="token-name" description={t("admin.tokenNameHint")} className="max-w-md">
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("admin.tokenNamePlaceholder")}
              // Not the Enter that ends an IME composition (Safari sends it
              // as a plain one).
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) void handleCreate()
              }}
              maxLength={100}
            />
          </FormField>
          <div>
            <p id="token-scopes-label" className="text-sm font-medium">{t("admin.tokenScopesLabel")}</p>
            <div className="mt-1 space-y-2" role="group" aria-labelledby="token-scopes-label">
              <label className="flex items-start gap-2 text-sm">
                <Checkbox checked={scopes.has(SCOPE_PERMANENT)} onCheckedChange={() => toggleScope(SCOPE_PERMANENT)} className="mt-0.5" />
                <span>
                  <span className="font-medium">{t("admin.scopePermanentCreate")}</span>
                  <span className="block text-xs text-muted-foreground">
                    {t("admin.scopePermanentCreateHint")}
                  </span>
                </span>
              </label>
              <label className="flex items-start gap-2 text-sm">
                <Checkbox checked={scopes.has(SCOPE_TEMP)} onCheckedChange={() => toggleScope(SCOPE_TEMP)} className="mt-0.5" />
                <span>
                  <span className="font-medium">{t("admin.scopeTempCreate")}</span>
                  <span className="block text-xs text-muted-foreground">
                    {t("admin.scopeTempCreateHint")}
                  </span>
                </span>
              </label>
              <label className="flex items-start gap-2 text-sm">
                <Checkbox checked={scopes.has(SCOPE_SHORT_DOMAINS)} onCheckedChange={() => toggleScope(SCOPE_SHORT_DOMAINS)} className="mt-0.5" />
                <span>
                  <span className="font-medium">{t("admin.scopeShortDomains")}</span>
                  <span className="block text-xs text-muted-foreground">
                    {t("admin.scopeShortDomainsHint")}
                  </span>
                </span>
              </label>
            </div>
          </div>

          <Button onClick={handleCreate} disabled={creating || !name.trim() || scopes.size === 0}>
            <KeyRound className="h-4 w-4 me-2" aria-hidden />
            {creating ? t("admin.creatingToken") : t("admin.createToken")}
          </Button>

          {newToken && (
            <div className="rounded-md border border-success/30 bg-success/5 p-3 space-y-2">
              <p className="text-sm font-medium flex items-center gap-2 text-success">
                <CircleCheck className="h-4 w-4" />
                {t("admin.tokenCreatedTitle")}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <code className="rounded bg-muted px-2 py-1 text-xs sm:text-sm break-all">{newToken}</code>
                <CopyButton value={newToken} label={t("admin.copyToken")} size="sm" />
              </div>
              <p className="text-xs text-warning">{t("admin.tokenCreatedWarning")}</p>
            </div>
          )}
          <p className="text-xs text-muted-foreground">{t("admin.tokenUsageHint")}</p>
        </CardContent>
      </Card>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="text-sm text-primary">
          {notice}
        </p>
      )}

      <section className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h2 className="flex items-center gap-2 text-base font-semibold">
            <KeyRound className="h-4 w-4" aria-hidden />
            {t("admin.tokenListTitle", { n: tokens.length })}
          </h2>
          <IconButton label={t("admin.refresh")} onClick={fetchTokens}>
            <RefreshCw className="h-4 w-4" aria-hidden />
          </IconButton>
        </div>
        <DataTable loading={!loaded} columns={7} minWidth={720} empty={loaded && tokens.length === 0 ? t("admin.noTokens") : null}>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/40 text-muted-foreground">
                <Th>{t("admin.tokenNameCol")}</Th>
                <Th>{t("admin.tokenPrefixCol")}</Th>
                <Th>{t("admin.tokenScopesCol")}</Th>
                <Th>{t("admin.tokenStatusCol")}</Th>
                <Th className="whitespace-nowrap">{t("admin.tokenCreatedCol")}</Th>
                <Th className="whitespace-nowrap">{t("admin.tokenLastUsedCol")}</Th>
                <Th className="text-end">{t("admin.actionsCol")}</Th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {tokens.map((token) => (
                <tr key={token.id} className="transition-colors duration-fast hover:bg-accent/50">
                  <Td className="font-medium">{token.name}</Td>
                  <Td className="font-mono text-xs">{token.prefix}…</Td>
                  <Td>
                    <div className="flex flex-wrap gap-1">
                      {token.scopes.map((scope) => (
                        <Badge key={scope} variant="outline">
                          {scopeLabel(scope)}
                        </Badge>
                      ))}
                    </div>
                  </Td>
                  <Td>{token.enabled ? <Badge variant="success">{t("admin.tokenEnabled")}</Badge> : <Badge variant="outline">{t("admin.tokenDisabled")}</Badge>}</Td>
                  <Td className="text-xs text-muted-foreground tabular-nums">{formatDateTime(token.created_at)}</Td>
                  <Td className="text-xs text-muted-foreground tabular-nums">
                    {token.last_used_at ? formatDateTime(token.last_used_at) : t("admin.tokenNeverUsed")}
                  </Td>
                  <Td className="whitespace-nowrap text-end">
                    <Button size="sm" variant="ghost" disabled={busyId === token.id} onClick={() => handleToggle(token)}>
                      {token.enabled ? t("admin.tokenDisable") : t("admin.tokenEnable")}
                    </Button>
                    <IconButton
                      size="icon-sm"
                      label={t("admin.deleteToken")}
                      disabled={busyId === token.id}
                      onClick={() => handleDelete(token)}
                      className="text-destructive hover:text-destructive"
                    >
                      <Trash2 className="h-4 w-4" aria-hidden />
                    </IconButton>
                  </Td>
                </tr>
              ))}
            </tbody>
          </table>
        </DataTable>
      </section>

      {legacyConfigured && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">{t("admin.legacyTokenTitle")}</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-muted-foreground">{t("admin.legacyTokenDesc")}</p>
          </CardContent>
        </Card>
      )}
    </div>
  )
}
