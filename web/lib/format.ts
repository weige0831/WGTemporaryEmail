import { currentLang } from "@/lib/i18n"

export interface Sender {
  // What the list shows first: the display name, or the part before the @.
  name: string
  // The sender gave no name: the part from the @ on, shown quietly after
  // the name ("billing" + "@acme.example"). Empty when there is a name.
  domain: string
  // The whole address, for where it is written out.
  address: string
  initials: string
  // The class that gives the avatar its colour (avatar-tone-0 to -7).
  tone: string
}

// "Name <address>" or a bare address, in the pieces the list shows.
export function senderOf(from: string): Sender {
  const angled = from.match(/^\s*(?:"?([^"<]*)"?\s*)?<([^>]+)>\s*$/)
  const address = ((angled ? angled[2] : from) || "").trim()
  const displayName = angled?.[1]?.trim().replace(/^"+|"+$/g, "") || ""
  const at = address.lastIndexOf("@")
  const local = at > 0 ? address.slice(0, at) : address
  const name = displayName || local || address
  const first = Array.from(name.trim())[0] ?? "?"
  return {
    name,
    domain: !displayName && at > 0 ? address.slice(at) : "",
    address,
    initials: first.toUpperCase(),
    // The same sender always gets the same colour of avatar (the eight are in
    // globals.css); which one comes from the address.
    tone: `avatar-tone-${hashOf(address || from) % AVATAR_TONES}`,
  }
}

const AVATAR_TONES = 8

// FNV-1a.
function hashOf(text: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash
}

type DurationFormatLike = new (
  lang: string,
  options: { style: "short" },
) => { format(value: { hours?: number; minutes?: number }): string }

// A length of time in the language of the page ("9 hr, 41 min", "9小时41分钟"),
// in hours and minutes. Not every browser has DurationFormat yet; those get
// the short English form.
export function formatDuration(ms: number, lang: string = currentLang()): string {
  const total = Math.max(0, Math.floor(ms / 60000))
  const hours = Math.floor(total / 60)
  const minutes = total % 60
  const Format = (Intl as unknown as { DurationFormat?: DurationFormatLike }).DurationFormat
  if (Format) {
    try {
      return new Format(lang, { style: "short" }).format(hours > 0 ? { hours, minutes } : { minutes })
    } catch {
      // A language the engine does not know: the short English form below.
    }
  }
  return hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`
}
