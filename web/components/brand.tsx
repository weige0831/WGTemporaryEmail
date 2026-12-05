import { cn } from "@/lib/utils"
import { SITE_NAME } from "@/lib/site";

// The mark: an envelope on a tile that goes from indigo to violet. The same
// drawing is the favicon (app/icon.svg), with the colours of the light theme.
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={cn("h-8 w-8 shrink-0", className)} aria-hidden fill="none">
      <defs>
        <linearGradient id="wg-brand-gradient" x1="0" y1="0" x2="32" y2="32" gradientUnits="userSpaceOnUse">
          <stop stopColor="hsl(var(--brand-from))" />
          <stop offset="1" stopColor="hsl(var(--brand-to))" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="9" fill="url(#wg-brand-gradient)" />
      <rect x="8.5" y="10.5" width="15" height="11" rx="2.5" stroke="#fff" strokeWidth="2" />
      <path
        d="M9.5 12.5 16 17l6.5-4.5"
        stroke="#fff"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

// The name next to it.
export function Brand({ className, nameClassName }: { className?: string; nameClassName?: string }) {
  return (
    <span className={cn("flex min-w-0 items-center gap-2.5", className)}>
      <BrandMark />
      <span className={cn("truncate text-base font-semibold tracking-tight", nameClassName)}>
        {SITE_NAME}
      </span>
    </span>
  );
}
