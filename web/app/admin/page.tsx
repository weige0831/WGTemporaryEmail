"use client"

import { useEffect, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { Eye, EyeOff, KeyRound, ShieldCheck } from "lucide-react"
import { Alert } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { IconButton } from "@/components/ui/icon-button"
import { cn } from "@/lib/utils"
import { adminApi, ApiError, clearAdminToken, getAdminToken, setAdminToken } from "@/lib/admin-api"
import { toneOf } from "@/components/tones"
import { useDocumentTitle } from "@/hooks/use-document-title"
import { useI18n } from "@/lib/i18n"

export default function AdminLogin() {
  const router = useRouter()
  const { t } = useI18n()
  const [token, setToken] = useState("")
  // Whether the token is shown as typed: it is a key, and a wrong one pasted
  // in is easier to see than to guess at behind dots.
  const [shown, setShown] = useState(false)
  const [error, setError] = useState("")
  const [loading, setLoading] = useState(false)
  // The same request running twice in the same instant is refused here
  // (Enter twice, before the page had drawn the busy button).
  const working = useRef(false)

  useDocumentTitle(t("admin.adminPanel"))

  // A token that is already here, and works, needs no typing: on to the
  // panel. (The page of the form was what one came to who was logged in
  // already, from a bookmark or a link.) One that no longer works is taken
  // out, and the form stays.
  useEffect(() => {
    if (!getAdminToken()) return
    let current = true
    adminApi
      .ping()
      .then(() => {
        if (current) router.replace("/admin/dashboard")
      })
      .catch((e) => {
        if (current && e instanceof ApiError && e.status === 401) clearAdminToken()
      })
    return () => {
      current = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const handleLogin = async () => {
    if (working.current) return
    working.current = true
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
      // Taken out, not written as an empty string.
      clearAdminToken()
    } finally {
      setLoading(false)
      working.current = false
    }
  }

  return (
    <div className="relative flex min-h-screen items-center justify-center bg-background p-4">
      {/* A soft tint of the accent at the very top of the page. */}
      <div aria-hidden className="pointer-events-none fixed inset-x-0 top-0 -z-10 h-80 bg-glow" />
      <Card className="w-full max-w-sm animate-fade-up">
        <CardHeader className="text-center">
          <span className={`mx-auto mb-3 grid h-12 w-12 animate-scale-in place-items-center rounded-xl ${toneOf(6)}`}>
            <ShieldCheck className="h-6 w-6" aria-hidden />
          </span>
          <CardTitle className="text-xl">{t("admin.loginTitle")}</CardTitle>
          <CardDescription>{t("admin.loginDesc")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="relative">
            <KeyRound className="pointer-events-none absolute start-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input
              type={shown ? "text" : "password"}
              aria-label={t("admin.loginPlaceholder")}
              placeholder={t("admin.loginPlaceholder")}
              value={token}
              onChange={(e) => setToken(e.target.value)}
              onKeyDown={(e) => {
                // Not the Enter that ends an IME composition (Safari sends it
                // as a plain one), and not while one is on its way.
                if (e.key === "Enter" && !e.nativeEvent.isComposing && !loading) void handleLogin()
              }}
              autoComplete="off"
              spellCheck={false}
              className={cn("ps-9 pe-10", error && "border-destructive")}
              aria-invalid={error ? true : undefined}
              autoFocus
            />
            <IconButton
              type="button"
              size="icon-sm"
              label={shown ? t("admin.hideToken") : t("admin.showToken")}
              aria-pressed={shown}
              onClick={() => setShown((current) => !current)}
              className="absolute end-1 top-1/2 -translate-y-1/2"
            >
              {shown ? <EyeOff className="h-4 w-4" aria-hidden /> : <Eye className="h-4 w-4" aria-hidden />}
            </IconButton>
          </div>
          {/* Refused: the reason comes with a shake, and it stays. */}
          {error && (
            <Alert variant="destructive" key={error} className="animate-shake">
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
