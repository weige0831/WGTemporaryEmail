"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { KeyRound, ShieldCheck } from "lucide-react"
import { Alert } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { adminApi, ApiError, setAdminToken } from "@/lib/admin-api"
import { useDocumentTitle } from "@/hooks/use-document-title"
import { useI18n } from "@/lib/i18n"

export default function AdminLogin() {
  const router = useRouter()
  const { t } = useI18n()
  const [token, setToken] = useState("")
  const [error, setError] = useState("")
  const [loading, setLoading] = useState(false)

  useDocumentTitle(t("admin.adminPanel"))

  const handleLogin = async () => {
    setError("")
    setLoading(true)
    // 先写入本地，用一次真实请求验证令牌
    setAdminToken(token.trim())
    try {
      // Cheap endpoint: validating the token must not trigger the table-wide
      // wildcard counts (those can take seconds on a large mailbox).
      await adminApi.ping()
      router.replace("/admin/dashboard")
    } catch (e) {
      if (e instanceof ApiError) {
        // 401：令牌错误（登录场景），与"会话过期"区分开
        if (e.status === 401) {
          setError(t("admin.wrongToken"))
        } else {
          setError(e.message)
        }
      } else {
        setError(t("admin.loginFailed"))
      }
      setAdminToken("")
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="relative flex min-h-screen items-center justify-center bg-background p-4">
      {/* A soft tint of the accent at the very top of the page. */}
      <div aria-hidden className="pointer-events-none fixed inset-x-0 top-0 -z-10 h-80 bg-glow" />
      <Card className="w-full max-w-sm animate-fade-up">
        <CardHeader className="text-center">
          <span className="mx-auto mb-3 grid h-12 w-12 animate-scale-in place-items-center rounded-xl bg-primary/10 text-primary">
            <ShieldCheck className="h-6 w-6" aria-hidden />
          </span>
          <CardTitle className="text-xl">{t("admin.loginTitle")}</CardTitle>
          <CardDescription>{t("admin.loginDesc")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="relative">
            <KeyRound className="pointer-events-none absolute start-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input
              type="password"
              aria-label={t("admin.loginPlaceholder")}
              placeholder={t("admin.loginPlaceholder")}
              value={token}
              onChange={(e) => setToken(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleLogin()
              }}
              autoComplete="off"
              spellCheck={false}
              className="ps-9"
              autoFocus
            />
          </div>
          {error && (
            <Alert variant="destructive" className="animate-fade-down">
              {error}
            </Alert>
          )}
          <Button onClick={handleLogin} disabled={!token.trim()} loading={loading} className="w-full">
            {loading ? t("admin.loggingIn") : t("admin.loginBtn")}
          </Button>
          <p className="text-center text-xs text-muted-foreground">{t("admin.loginLocalNote")}</p>
        </CardContent>
      </Card>
    </div>
  )
}
