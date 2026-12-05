import { type ClassValue, clsx } from "clsx"
import { twMerge } from "tailwind-merge"
import DOMPurify, { type Config } from "dompurify"
import { currentLang } from "@/lib/i18n"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

// --- mail HTML ---------------------------------------------------------------
// What a mail may contain when it is shown. DOMPurify strips scripts, event
// handlers and other active content, and the frame the result goes into is
// sandboxed (EMAIL_SANDBOX): neither is enough on its own.
// Forms and form controls are removed: a rendered mail must not be able to
// present a convincing credential form inside the trusted site frame. So is
// everything that plays media, or has the browser fetch one.
const MAIL_FORBIDDEN_TAGS = [
  "form", "input", "button", "select", "option", "textarea", "base", "link", "meta",
  "video", "audio", "source", "track", "object", "embed", "iframe", "frame", "frameset",
]
const MAIL_FORBIDDEN_ATTRS = ["formaction", "poster", "background", "srcdoc", "ping"]

// The frame's sandbox: no scripts and no origin of its own, but a link may
// open a tab, and that tab is a normal one (see sanitizeEmailHtml).
export const EMAIL_SANDBOX = "allow-popups allow-popups-to-escape-sandbox"

export interface SanitizedMail {
  html: string
  // Images from other servers that were left out; 0 when they are allowed.
  blockedImages: number
}

// sanitizeEmailHtml makes a mail's HTML safe to show, and returns how many
// remote images it had to leave out.
export function sanitizeEmailHtml(
  html: string,
  options: { remoteImages?: boolean; blockedImageNote?: string; dark?: boolean } = {},
): SanitizedMail {
  const empty: SanitizedMail = { html: "", blockedImages: 0 }
  if (!html) return empty
  if (typeof window === "undefined") {
    // DOMPurify has no DOM on the server; every call site is a client
    // component, so this only fires if one is ever rendered server-side.
    console.warn("sanitizeEmailHtml called without a DOM - returning empty content")
    return empty
  }
  try {
    const settings: Config & { RETURN_DOM: true } = {
      USE_PROFILES: { html: true },
      FORBID_TAGS: MAIL_FORBIDDEN_TAGS,
      FORBID_ATTR: MAIL_FORBIDDEN_ATTRS,
      RETURN_DOM: true,
    }
    const clean = DOMPurify.sanitize(html, settings)

    // A link opens a tab of its own: inside the sandboxed frame it would go
    // nowhere, and the tab must not get a handle on this page.
    for (const link of Array.from(clean.querySelectorAll("a[href]"))) {
      link.setAttribute("target", "_blank")
      link.setAttribute("rel", "noopener noreferrer")
    }

    const blockedImages = options.remoteImages
      ? 0
      : blockRemoteImages(clean, options.blockedImageNote ?? "", Boolean(options.dark))
    return { html: clean.innerHTML, blockedImages }
  } catch (e) {
    console.warn("Failed to sanitize email HTML", e)
    return empty
  }
}

// sanitizeHtml is sanitizeEmailHtml for a caller that only wants the markup,
// with remote images left out.
export function sanitizeHtml(html: string): string {
  return sanitizeEmailHtml(html).html
}

// A remote image is a call home: it hands the sender the reader's address
// and the moment the mail was opened. Unless the site allows them, every
// image from another server is taken out and replaced by a notice.
function blockRemoteImages(root: Element, note: string, dark = false): number {
  const doc = root.ownerDocument
  let blocked = 0
  // The notice sits in its own document (the frame), where the tokens of the
  // page do not reach: its colours are written out, for each theme.
  const colours = dark
    ? "border:1px dashed #4b5563;color:#9ca3af;background:#111827"
    : "border:1px dashed #9ca3af;color:#6b7280;background:#f9fafb"
  for (const image of Array.from(root.querySelectorAll("img"))) {
    if (!isRemoteImage(image.getAttribute("src"), image.getAttribute("srcset"))) continue
    const box = doc.createElement("span")
    box.setAttribute("data-blocked-image", "1")
    box.style.cssText = `display:inline-block;padding:14px 18px;margin:8px 0;border-radius:4px;font:13px/1.4 sans-serif;${colours}`
    box.textContent = note
    const alt = image.getAttribute("alt")
    if (alt) box.setAttribute("title", alt)
    image.replaceWith(box)
    blocked++
  }
  // A style sheet can point at an image as well as an <img> can.
  for (const styled of Array.from(root.querySelectorAll<HTMLElement>("[style]"))) {
    const kept = withoutRemoteUrls(styled.getAttribute("style") || "")
    if (kept.trim()) styled.setAttribute("style", kept)
    else styled.removeAttribute("style")
  }
  for (const sheet of Array.from(root.querySelectorAll("style"))) {
    sheet.textContent = withoutRemoteUrls(sheet.textContent || "")
  }
  return blocked
}

// A source is remote when it names a server: with a scheme, or without one.
function isRemoteImage(src: string | null, srcset: string | null): boolean {
  const names = (url: string) => /^(https?:)?\/\//i.test(url.trim())
  if (src && names(src)) return true
  // srcset is a list of "url descriptor" candidates.
  return (srcset || "").split(",").some((candidate) => names(candidate.trim().split(/\s+/)[0]))
}

// Drops every @import and every declaration that points at a file. Images
// inside the mail (data:) stay.
function withoutRemoteUrls(css: string): string {
  return css
    .replace(/@import[^;{}]*;?/gi, "")
    .replace(/[^{};]*(?:url|image-set|-webkit-image-set)\(\s*(['"]?)(?!data:)[^)]*\)[^{};]*;?/gi, "")
}

export function formatBytes(bytes: number): string {
  // Not a size (a field the API left out, say) reads as nothing, not as
  // "NaN undefined".
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const k = 1024
  const sizes = ['B', 'KB', 'MB', 'GB']
  const i = Math.floor(Math.log(bytes) / Math.log(k))
  return Math.round(bytes / Math.pow(k, i) * 100) / 100 + ' ' + sizes[i]
}

// Localized relative time ("5 minutes ago" / "5分钟前" / "5分前") via Intl,
// so every one of the supported languages is covered without extra keys.
export function formatRelativeTime(date: string | Date): string {
  const now = new Date()
  const past = new Date(date)
  const diffMs = now.getTime() - past.getTime()
  const diffMins = Math.floor(diffMs / 60000)
  const diffHours = Math.floor(diffMs / 3600000)
  const diffDays = Math.floor(diffMs / 86400000)

  try {
    const rtf = new Intl.RelativeTimeFormat(currentLang(), { numeric: 'auto' })
    if (diffMins < 1) return rtf.format(0, 'minute')
    if (diffMins < 60) return rtf.format(-diffMins, 'minute')
    if (diffHours < 24) return rtf.format(-diffHours, 'hour')
    if (diffDays < 7) return rtf.format(-diffDays, 'day')
  } catch {
    // Intl 不可用时回退到本地日期
  }

  return past.toLocaleDateString(currentLang())
}

export async function copyToClipboard(text: string): Promise<void> {
  // Clipboard API 只在安全上下文（HTTPS/localhost）可用；HTTP 部署时回退到
  // execCommand("copy") 兼容路径，保证复制功能在所有环境可用。
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text)
      return
    }
  } catch {
    // 继续走兼容路径
  }

  const textarea = document.createElement("textarea")
  textarea.value = text
  textarea.setAttribute("readonly", "")
  textarea.style.position = "fixed"
  textarea.style.top = "-9999px"
  document.body.appendChild(textarea)

  const selection = document.getSelection()
  const prevRange = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null
  textarea.select()
  textarea.setSelectionRange(0, text.length)

  let ok = false
  try {
    ok = document.execCommand("copy")
  } catch {
    ok = false
  }

  document.body.removeChild(textarea)
  if (prevRange && selection) {
    selection.removeAllRanges()
    selection.addRange(prevRange)
  }

  if (!ok) throw new Error("Copy failed")
}
