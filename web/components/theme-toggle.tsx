"use client"

import * as React from "react"
import { flushSync } from "react-dom"
import { Moon, Sun } from "lucide-react"
import { useTheme } from "next-themes"
import { IconButton } from "@/components/ui/icon-button"
import { useI18n } from "@/lib/i18n"

// Light and dark, following the system until the visitor chooses. The switch
// spreads out of the button as a circle (View Transitions API); a browser
// without it, or a system set to "reduce motion", switches at once.
export function ThemeToggle() {
  const { resolvedTheme, setTheme } = useTheme()
  const { t } = useI18n()
  const [mounted, setMounted] = React.useState(false)

  React.useEffect(() => {
    setMounted(true)
  }, [])

  const toggle = (event: React.MouseEvent<HTMLButtonElement>) => {
    const next = resolvedTheme === "dark" ? "light" : "dark"
    const root = document.documentElement
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    if (reduce || typeof document.startViewTransition !== "function") {
      setTheme(next)
      return
    }
    // Where the click was; the middle of the button for a key press.
    const rect = event.currentTarget.getBoundingClientRect()
    const x = event.clientX || rect.left + rect.width / 2
    const y = event.clientY || rect.top + rect.height / 2
    const radius = Math.hypot(Math.max(x, root.clientWidth - x), Math.max(y, root.clientHeight - y))
    const transition = document.startViewTransition(() => {
      flushSync(() => setTheme(next))
    })
    transition.ready
      .then(() => {
        root.animate(
          { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
          { duration: 400, easing: "cubic-bezier(0.2, 0, 0, 1)", pseudoElement: "::view-transition-new(root)" },
        )
      })
      .catch(() => {
        // The transition was skipped (another one started): the theme is set.
      })
  }

  const dark = mounted && resolvedTheme === "dark"
  const motion = mounted
    ? "transition-[transform,opacity] duration-slow ease-out"
    : undefined

  return (
    // The last control of every header: its line ends with the button, so
    // that it stays inside the page.
    <IconButton
      label={dark ? t("common.toLight") : t("common.toDark")}
      tipAlign="end"
      onClick={toggle}
    >
      <span className="relative h-5 w-5" aria-hidden>
        <Sun
          className={`absolute inset-0 h-5 w-5 ${motion} ${dark ? "rotate-0 scale-100 opacity-100" : "rotate-90 scale-50 opacity-0"}`}
        />
        <Moon
          className={`absolute inset-0 h-5 w-5 ${motion} ${dark ? "-rotate-90 scale-50 opacity-0" : "rotate-0 scale-100 opacity-100"}`}
        />
      </span>
    </IconButton>
  )
}
