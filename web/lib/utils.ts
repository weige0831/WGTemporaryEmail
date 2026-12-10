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

// The policy of a mail whose images from other servers are left out. It is
// written into the mail itself, so the browser keeps the rule as well: a
// policy in a document can only be stricter than the page's, and it holds
// where a filter did not see what the browser would have fetched. Nothing is
// fetched from anywhere - no image, font, frame or media file, no script -
// and the styles of the mail stay, they are what lays it out.
const BLOCKED_IMAGES_POLICY =
  '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'none\'; ' +
  'style-src \'unsafe-inline\'; img-src data:; font-src data:; connect-src \'none\'; media-src \'none\'; ' +
  'object-src \'none\'; frame-src \'none\'; form-action \'none\'; base-uri \'none\'">'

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
    // The policy goes in first: a policy counts for what comes after it.
    const shown = options.remoteImages ? clean.innerHTML : BLOCKED_IMAGES_POLICY + clean.innerHTML
    return { html: shown, blockedImages }
  } catch (e) {
    console.warn("Failed to sanitize email HTML", e)
    return empty
  }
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

// The URL parser drops tabs and newlines wherever they are in a URL, and
// the blanks at its ends. "ht&#10;tps://tracker.example/x.gif" is
// "https://tracker.example/x.gif" to the browser, and was no remote image to
// a look at the text as written.
function withoutBlanks(url: string): string {
  return url.replace(/[\t\n\r]/g, "").replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g, "")
}

// A source of an image is from another server unless it is inside the mail
// (data:) or part of it (cid:). A scheme with blanks in it, one the browser
// does not show, a name without any: each of them is the browser asking
// somewhere for a file.
function isRemoteImage(src: string | null, srcset: string | null): boolean {
  const inside = (url: string) => /^(data|cid):/i.test(withoutBlanks(url))
  if (src && !inside(src)) return true
  // srcset is a list of "url descriptor" candidates, and a candidate may
  // hold commas of their own (a data: URL does), so it is not split on them:
  // what is looked for is a candidate that starts with a scheme other than
  // the mail's own, or without one. A backslash is a slash to the browser in
  // an address of the web ("/\host/x.png" is "//host/x.png"), so the
  // candidates are read with their backslashes made into slashes.
  const list = withoutBlanks(srcset || "").replace(/\\/g, "/")
  return /(?:^|,)\s*(?!(?:data|cid):)[a-z][a-z0-9+.-]*:/i.test(list) || /(?:^|[\s,])\/\//.test(list)
}

// How the browser reads a style sheet, with the place each of its characters
// came from. An escape is a character written another way ("\72 " is "r"),
// and the browser reads u\72 l( as url(: looked at as written, it was
// neither. What keeps a string a string is left as written: a quote it is
// escaped from, and a backslash, which hides the one after it.
interface CssText {
  text: string
  // For each character of text, the place it starts in the sheet as written.
  from: number[]
}

function cssUnescaped(css: string): CssText {
  let text = ""
  const from: number[] = []
  let quote = ""
  for (let i = 0; i < css.length; i++) {
    const ch = css[i]
    if (quote) {
      if (ch === quote) quote = ""
      if (ch !== "\\") {
        text += ch
        from.push(i)
        continue
      }
      // A quote and a backslash stay escapes; a newline ends the line.
      const next = css[i + 1]
      if (next === undefined || next === quote || next === "\\" || next === "\n") {
        text += css.slice(i, i + 2)
        from.push(i)
        if (next !== undefined) from.push(i + 1)
        i++
        continue
      }
    } else if (ch === '"' || ch === "'" || ch !== "\\") {
      if (ch === '"' || ch === "'") quote = ch
      text += ch
      from.push(i)
      continue
    }
    // An escape, read as the browser does.
    const escape = /^\\([0-9a-fA-F]{1,6})[ \t\n\r\f]?/.exec(css.slice(i, i + 9))
    if (escape) {
      const code = parseInt(escape[1], 16)
      text += code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? "\ufffd" : String.fromCodePoint(code)
      from.push(i)
      i += escape[0].length - 1
    } else if (css[i + 1] !== undefined && css[i + 1] !== "\n") {
      text += css[i + 1]
      from.push(i)
      i++
    } else {
      // A backslash before a newline ends the line; one alone is nothing.
      text += ch
      from.push(i)
    }
  }
  return { text, from }
}

// What in a style sheet takes a file from another server: an @import, a
// font face (its "src" also takes a bare address, which the last two do not
// see), a declaration with a url() of anything but the mail's own image in
// it, and one with an image-set(): a list of candidates, and which of them
// is from another server is not told by where the list starts.
const REMOTE_CSS = [
  /@import[^;{}]*;?/gi,
  /@font-face\s*\{[^{}]*\}/gi,
  // A data: image in quotes is inside the mail as well (it was taken out,
  // with its declaration: the quote came before what was looked for).
  /[^{};]*url\((?!\s*(['"]?)data:)[^)]*\)[^{};]*;?/gi,
  /[^{};]*(?:image-set|-webkit-image-set)\([^)]*\)[^{};]*;?/gi,
]

// The same, written without their end: a url( or an image-set( with no ")"
// after it, a font face with no "}". The browser does not drop those - what
// is opened runs on to the end of the sheet and is taken as written - so each
// of them takes its declaration with it, from where it starts to the end.
const REMOTE_CSS_UNCLOSED = [
  /[^{};]*url\((?!\s*(['"]?)data:)[^)]*$/gi,
  /[^{};]*(?:image-set|-webkit-image-set)\([^)]*$/gi,
  /@font-face\s*\{[^{}]*$/gi,
]

// The rules run over the text as the browser reads it, with one thing
// changed for the moment: the ";" of a data: URL (";base64,") is not the end
// of a declaration. (A declaration with a data: image and one from another
// server was cut in the middle of the first, and what was left of it held
// the end of the rule open.)
function forTheRules(text: string): string {
  return text.replace(/data:[^)"']*/gi, (span: string) => span.replace(/;/g, "\u0001"))
}

// The sheet with what was taken out covered by blanks, so that what is
// looked for next is not found inside it. (It is split into single units, the
// ones a match is counted in.)
function blanked(text: string, gone: number[][]): string {
  const units = text.split("")
  for (const [start, stop] of gone) {
    for (let at = start; at < stop && at < units.length; at++) units[at] = " "
  }
  return units.join("")
}

// Drops all of those. Images inside the mail (data:) stay.
function withoutRemoteUrls(css: string): string {
  const read = cssUnescaped(css)
  // What goes is found on the text as the browser reads it, and is cut out
  // of the text as written: what is left is shown as it was, in its own
  // characters.
  const scan = forTheRules(read.text)
  const gone: number[][] = []
  const take = (text: string, rules: RegExp[]) => {
    for (const rule of rules) {
      for (const found of text.matchAll(rule)) {
        const start = found.index ?? 0
        gone.push([start, start + found[0].length])
      }
    }
  }
  take(scan, REMOTE_CSS)
  take(gone.length ? blanked(scan, gone) : scan, REMOTE_CSS_UNCLOSED)
  if (gone.length === 0) return css
  const written = (at: number) => (at < read.from.length ? read.from[at] : css.length)
  gone.sort((a, b) => a[0] - b[0])
  let kept = ""
  let end = 0
  for (const [start, stop] of gone) {
    if (stop <= end) continue
    kept += css.slice(written(end), written(Math.max(start, end)))
    end = stop
  }
  return kept + css.slice(written(end))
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
// The formatter is made once per language: the list asks for every row, and
// did so at every render.
let relativeFormat: { lang: string; format: Intl.RelativeTimeFormat } | null = null
export function formatRelativeTime(date: string | Date): string {
  const now = new Date()
  const past = new Date(date)
  const diffMs = now.getTime() - past.getTime()
  const diffMins = Math.floor(diffMs / 60000)
  const diffHours = Math.floor(diffMs / 3600000)
  const diffDays = Math.floor(diffMs / 86400000)

  try {
    const lang = currentLang()
    if (!relativeFormat || relativeFormat.lang !== lang) {
      relativeFormat = { lang, format: new Intl.RelativeTimeFormat(lang, { numeric: 'auto' }) }
    }
    const rtf = relativeFormat.format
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
