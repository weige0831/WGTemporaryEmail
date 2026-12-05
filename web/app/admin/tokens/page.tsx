"use client"

import { useEffect, useState } from "react"
import { CircleCheck, Copy, KeyRound, Plus, RefreshCw, Trash2 } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import {
  adminApi,
  ApiError,
  formatDateTime,
  type ApiTokenSummary,
} from "@/lib/admin-api"
import { useI18n } from "@/lib/i18n"
import { copyToClipboard } from "@/lib/utils"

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
  const [tokens, setTokens] = useState<ApiTokenSummary[]>([])
  const [legacyConfigured, setLegacyConfigured] = useState(false)
  const [name, setName] = useState("")
  const [scopes, setScopes] = useState<Set<string>>(new Set([SCOPE_PERMANENT]))
  const [creating, setCreating] = useState(false)
  const [busyId, setBusyId] = useState("")
  const [newToken, setNewToken] = useState("")
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")

  const fetchTokens = async () => {
    setError("")
    try {
      const res = await adminApi.listTokens()
      setTokens(res.tokens)
      setLegacyConfigured(res.legacy_configured)
    } catch (e) {
      if (e instanceof ApiError) setError(e.message)
      else setError(t("admin.loadFailed"))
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
    const trimmed = name.trim()
    if (!trimmed || scopes.size === 0) return
    setCreating(true)
    setError("")
    setNotice("")
    setNewToken("")
    setCopied(false)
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
    }
  }

  const handleCopy = async () => {
    try {
      await copyToClipboard(newToken)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      // 剪贴板不可用时用户仍可手动全选复制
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
    if (!confirm(t("admin.deleteTokenConfirm", { name: token.name }))) return
    setBusyId(token.id)
    setError("")
    setNotice("")
    try {
      await adminApi.deleteToken(token.id)
      setNotice(t("admin.tokenDeletedNotice", { name: token.name }))
      await fetchTokens()
    } catch (e) {
      if (e instanceof ApiError) setError(e.message)
      else setError(t("admin.tokenUpdateFailed"))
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
      <div>
        <h1 className="text-xl sm:text-2xl font-bold">{t("admin.apiTokensTitle")}</h1>
        <p className="text-sm text-muted-foreground mt-1">{t("admin.apiTokensDesc")}</p>
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <Plus className="h-4 w-4" />
            {t("admin.createTokenTitle")}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div>
            <label htmlFor="tokens-field-1" className="text-sm font-medium">{t("admin.tokenNameLabel")}</label>
            <Input
              id="tokens-field-1"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("admin.tokenNamePlaceholder")}
              onKeyDown={(e) => e.key === "Enter" && handleCreate()}
              className="mt-1 max-w-md"
              maxLength={100}
            />
            <p className="text-xs text-muted-foreground mt-1">{t("admin.tokenNameHint")}</p>
          </div>

          <div>
            <p id="token-scopes-label" className="text-sm font-medium">{t("admin.tokenScopesLabel")}</p>
            <div className="mt-1 space-y-2" role="group" aria-labelledby="token-scopes-label">
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={scopes.has(SCOPE_PERMANENT)}
                  onChange={() => toggleScope(SCOPE_PERMANENT)}
                  className="mt-0.5 h-4 w-4 rounded border-input"
                />
                <span>
                  <span className="font-medium">{t("admin.scopePermanentCreate")}</span>
                  <span className="block text-xs text-muted-foreground">
                    {t("admin.scopePermanentCreateHint")}
                  </span>
                </span>
              </label>
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={scopes.has(SCOPE_TEMP)}
                  onChange={() => toggleScope(SCOPE_TEMP)}
                  className="mt-0.5 h-4 w-4 rounded border-input"
                />
                <span>
                  <span className="font-medium">{t("admin.scopeTempCreate")}</span>
                  <span className="block text-xs text-muted-foreground">
                    {t("admin.scopeTempCreateHint")}
                  </span>
                </span>
              </label>
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={scopes.has(SCOPE_SHORT_DOMAINS)}
                  onChange={() => toggleScope(SCOPE_SHORT_DOMAINS)}
                  className="mt-0.5 h-4 w-4 rounded border-input"
                />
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
            <KeyRound className="h-4 w-4 mr-2" />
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
                <Button size="sm" variant="outline" onClick={handleCopy}>
                  <Copy className="h-3.5 w-3.5 mr-1.5" />
                  {copied ? t("admin.copied") : t("admin.copyToken")}
                </Button>
              </div>
              <p className="text-xs text-warning">{t("admin.tokenCreatedWarning")}</p>
            </div>
          )}
          <p className="text-xs text-muted-foreground">{t("admin.tokenUsageHint")}</p>
        </CardContent>
      </Card>

      {error && <p className="text-sm text-destructive">{error}</p>}
      {notice && <p className="text-sm text-primary">{notice}</p>}

      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <CardTitle className="text-base flex items-center gap-2">
              <KeyRound className="h-4 w-4" />
              {t("admin.tokenListTitle", { n: tokens.length })}
            </CardTitle>
            <Button onClick={fetchTokens} variant="ghost" size="icon"
              aria-label={t("admin.refresh")}
              title={t("admin.refresh")}>
              <RefreshCw className="h-4 w-4" />
            </Button>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <table className="w-full text-sm min-w-[720px]">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="p-3 font-medium">{t("admin.tokenNameCol")}</th>
                  <th className="p-3 font-medium">{t("admin.tokenPrefixCol")}</th>
                  <th className="p-3 font-medium">{t("admin.tokenScopesCol")}</th>
                  <th className="p-3 font-medium">{t("admin.tokenStatusCol")}</th>
                  <th className="p-3 font-medium">{t("admin.tokenCreatedCol")}</th>
                  <th className="p-3 font-medium">{t("admin.tokenLastUsedCol")}</th>
                  <th className="p-3 font-medium text-right">{t("admin.actionsCol")}</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {tokens.length === 0 && (
                  <tr>
                    <td colSpan={7} className="p-6 text-center text-muted-foreground">
                      {t("admin.noTokens")}
                    </td>
                  </tr>
                )}
                {tokens.map((token) => (
                  <tr key={token.id} className="hover:bg-accent/50">
                    <td className="p-3 font-medium">{token.name}</td>
                    <td className="p-3 font-mono text-xs">{token.prefix}…</td>
                    <td className="p-3">
                      <div className="flex flex-wrap gap-1">
                        {token.scopes.map((scope) => (
                          <Badge key={scope} variant="outline">
                            {scopeLabel(scope)}
                          </Badge>
                        ))}
                      </div>
                    </td>
                    <td className="p-3">
                      {token.enabled ? (
                        <Badge variant="success">{t("admin.tokenEnabled")}</Badge>
                      ) : (
                        <Badge variant="outline">{t("admin.tokenDisabled")}</Badge>
                      )}
                    </td>
                    <td className="p-3 text-xs text-muted-foreground">
                      {formatDateTime(token.created_at)}
                    </td>
                    <td className="p-3 text-xs text-muted-foreground">
                      {token.last_used_at ? formatDateTime(token.last_used_at) : t("admin.tokenNeverUsed")}
                    </td>
                    <td className="p-3 text-right whitespace-nowrap">
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busyId === token.id}
                        onClick={() => handleToggle(token)}
                      >
                        {token.enabled ? t("admin.tokenDisable") : t("admin.tokenEnable")}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busyId === token.id}
                        onClick={() => handleDelete(token)}
                        title={t("admin.deleteToken")}
                      >
                        <Trash2 className="h-4 w-4 text-destructive" />
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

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
