"use client"

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react"

// useLayoutEffect runs before the browser paints, so switching the language
// there is invisible to the user; on the server it degrades to useEffect.
const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect
// Only English (the prerender/fallback language) and Simplified Chinese (the
// majority of visitors) ship in the initial bundle. The other fourteen
// dictionaries are imported on demand: all sixteen together weigh ~210 KB
// gzipped, which used to be downloaded on every first visit.
import { en, type DeepPartial, type Dict } from "./en"
import { zhCN } from "./zh-CN"
import { extraZhCN } from "./extra-zh"

function deepMerge(base: Partial<Dict>, extra?: DeepPartial<Dict>): Partial<Dict> {
  const out: Record<string, unknown> = { ...base }
  for (const [k, v] of Object.entries(extra ?? {})) {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      out[k] = { ...((out[k] as Record<string, unknown>) ?? {}), ...(v as Record<string, unknown>) }
    } else {
      out[k] = v
    }
  }
  return out as Partial<Dict>
}

export const DICTS: Record<string, Partial<Dict>> = {
  en,
  "zh-CN": deepMerge(zhCN, extraZhCN),
}

// Languages loaded on demand. Each loader returns the base dictionary and the
// extra (admin/setup/api) section, both merged when it arrives.
const LAZY_DICTS: Record<string, () => Promise<[Partial<Dict>, DeepPartial<Dict> | undefined]>> = {
  "zh-TW": () =>
    Promise.all([import("./zh-TW"), import("./extra-zh")]).then(([b, e]) => [b.zhTW, e.extraZhTW]),
  ja: () =>
    Promise.all([import("./ja"), import("./extra-jako")]).then(([b, e]) => [b.ja, e.extraJa]),
  ko: () =>
    Promise.all([import("./ko"), import("./extra-jako")]).then(([b, e]) => [b.ko, e.extraKo]),
  es: () =>
    Promise.all([import("./es"), import("./extra-esfr")]).then(([b, e]) => [b.es, e.extraEs]),
  fr: () =>
    Promise.all([import("./fr"), import("./extra-esfr")]).then(([b, e]) => [b.fr, e.extraFr]),
  de: () =>
    Promise.all([import("./de"), import("./extra-dept")]).then(([b, e]) => [b.de, e.extraDe]),
  pt: () =>
    Promise.all([import("./pt"), import("./extra-dept")]).then(([b, e]) => [b.pt, e.extraPt]),
  ru: () =>
    Promise.all([import("./ru"), import("./extra-ruar")]).then(([b, e]) => [b.ru, e.extraRu]),
  ar: () =>
    Promise.all([import("./ar"), import("./extra-ruar")]).then(([b, e]) => [b.ar, e.extraAr]),
  hi: () =>
    Promise.all([import("./hi"), import("./extra-hiit")]).then(([b, e]) => [b.hi, e.extraHi]),
  it: () =>
    Promise.all([import("./it"), import("./extra-hiit")]).then(([b, e]) => [b.it, e.extraIt]),
  tr: () =>
    Promise.all([import("./tr"), import("./extra-tridvi")]).then(([b, e]) => [b.tr, e.extraTr]),
  id: () =>
    Promise.all([import("./id"), import("./extra-tridvi")]).then(([b, e]) => [b.id, e.extraId]),
  vi: () =>
    Promise.all([import("./vi"), import("./extra-tridvi")]).then(([b, e]) => [b.vi, e.extraVi]),
}

const SUPPORTED_LANGS = new Set([...Object.keys(DICTS), ...Object.keys(LAZY_DICTS)])

/** Load a language dictionary if it is not in the bundle yet. */
async function ensureDict(code: string): Promise<boolean> {
  if (DICTS[code]) return true
  const loader = LAZY_DICTS[code]
  if (!loader) return false
  try {
    const [base, extra] = await loader()
    DICTS[code] = deepMerge(base, extra)
    return true
  } catch {
    return false
  }
}

// 语言列表（以各自母语显示）
export const LANGUAGES: { code: string; name: string }[] = [
  { code: "en", name: "English" },
  { code: "zh-CN", name: "简体中文" },
  { code: "zh-TW", name: "繁體中文" },
  { code: "ja", name: "日本語" },
  { code: "ko", name: "한국어" },
  { code: "es", name: "Español" },
  { code: "fr", name: "Français" },
  { code: "de", name: "Deutsch" },
  { code: "pt", name: "Português" },
  { code: "ru", name: "Русский" },
  { code: "ar", name: "العربية" },
  { code: "hi", name: "हिन्दी" },
  { code: "it", name: "Italiano" },
  { code: "tr", name: "Türkçe" },
  { code: "id", name: "Bahasa Indonesia" },
  { code: "vi", name: "Tiếng Việt" },
]

// 需要 RTL 布局的语言
export const RTL_LANGUAGES = new Set(["ar"])

const STORAGE_KEY = "wgtempemail_lang"
const DEFAULT_LANG = "en"

function resolveLang(raw: string | null): string {
  if (raw && SUPPORTED_LANGS.has(raw)) return raw
  const nav = (raw || "").toLowerCase()
  if (nav.startsWith("zh")) {
    return nav.includes("tw") || nav.includes("hk") || nav.includes("mo") ? "zh-TW" : "zh-CN"
  }
  const base = nav.split("-")[0]
  if (base && SUPPORTED_LANGS.has(base)) return base
  return DEFAULT_LANG
}

function detectLang(): string {
  if (typeof window === "undefined") return DEFAULT_LANG
  try {
    const saved = localStorage.getItem(STORAGE_KEY)
    if (saved) return resolveLang(saved)
  } catch {
    // localStorage 不可用时忽略
  }
  return resolveLang(navigator.language || navigator.languages?.[0] || null)
}

function applyDocument(lang: string) {
  if (typeof document === "undefined") return
  document.documentElement.lang = lang
  document.documentElement.dir = RTL_LANGUAGES.has(lang) ? "rtl" : "ltr"
}

interface I18nContextValue {
  lang: string
  setLang: (code: string) => void
  t: (key: string, vars?: Record<string, string | number>) => string
}

const I18nContext = createContext<I18nContextValue>({
  lang: DEFAULT_LANG,
  setLang: () => {},
  t: (key) => key,
})

// Module-level mirror of the active language, so non-React modules (API
// client, date/time helpers) can produce localized text too. Kept in sync by
// the provider below.
let moduleLang: string = DEFAULT_LANG

export function currentLang(): string {
  return moduleLang
}

function interpolate(template: string, vars?: Record<string, string | number>): string {
  let s = template
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      s = s.replaceAll(`{${k}}`, String(v))
    }
  }
  return s
}

function lookup(lang: string, key: string, vars?: Record<string, string | number>): string {
  let value = getValue(DICTS[lang] ?? {}, key)
  if (typeof value !== "string") {
    value = getValue(en, key)
  }
  return interpolate(typeof value === "string" ? value : key, vars)
}

/**
 * Translate outside of React (module-scope helpers, error messages thrown by
 * the API client). Inside components always use the `useI18n()` hook.
 */
export function translate(key: string, vars?: Record<string, string | number>): string {
  return lookup(moduleLang, key, vars)
}

function getValue(dict: Partial<Dict>, path: string): unknown {
  const parts = path.split(".")
  let node: unknown = dict
  for (const p of parts) {
    if (node && typeof node === "object") {
      node = (node as Record<string, unknown>)[p]
    } else {
      return undefined
    }
  }
  return node
}

export function I18nProvider({ children }: { children: ReactNode }) {
  // The statically exported HTML is rendered with the default language (the
  // build has no access to localStorage), so the first client render has to
  // match it or React reports a hydration mismatch (error #418) for every
  // translated string. The stored language is applied in a layout effect
  // instead: it runs after hydration but before the browser paints, so the
  // user still never sees the English frame.
  const [lang, setLangState] = useState<string>(DEFAULT_LANG)

  useIsomorphicLayoutEffect(() => {
    const detected = detectLang()
    applyDocument(detected)
    if (DICTS[detected]) {
      // Eager language (en / zh-CN): switch before paint, no flash.
      if (detected !== DEFAULT_LANG) {
        moduleLang = detected
        setLangState(detected)
      }
      return
    }
    // Lazy language: keep the current text until its chunk arrives, then apply.
    let cancelled = false
    ensureDict(detected).then((ok) => {
      if (!ok || cancelled) return
      moduleLang = detected
      setLangState(detected)
    })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    moduleLang = lang
    applyDocument(lang)
  }, [lang])

  const setLang = useCallback((code: string) => {
    if (!SUPPORTED_LANGS.has(code)) return
    try {
      localStorage.setItem(STORAGE_KEY, code)
    } catch {
      // 忽略存储失败
    }
    applyDocument(code)
    if (DICTS[code]) {
      moduleLang = code
      setLangState(code)
      return
    }
    // The dictionary is a separate chunk; apply it once it arrives.
    ensureDict(code).then((ok) => {
      if (!ok) return
      moduleLang = code
      setLangState(code)
    })
  }, [])

  const t = useCallback(
    (key: string, vars?: Record<string, string | number>) => lookup(lang, key, vars),
    [lang],
  )

  return <I18nContext.Provider value={{ lang, setLang, t }}>{children}</I18nContext.Provider>
}

export function useI18n() {
  return useContext(I18nContext)
}
