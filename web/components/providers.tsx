"use client"

import { useEffect } from "react"
import { useTheme } from "next-themes"
import { ThemeProvider } from "@/components/theme-provider"
import { ToasterHost } from "@/components/ui/sonner"
import { I18nProvider } from "@/lib/i18n"

// The colour of the browser's own chrome (the address bar on a phone) is told
// with <meta name="theme-color">, which the page sends in the light colour.
// It follows the theme here, also when the visitor chose it by hand - and it
// is read from the page rather than written twice.
function ThemeColor() {
  const { resolvedTheme } = useTheme()

  useEffect(() => {
    // On the next frame: the theme's class is put on <html> by the provider
    // around this, whose own work comes after a child's.
    const frame = requestAnimationFrame(() => {
      // Both tags (the page has one for a light system and one for a
      // dark): the first one alone was rewritten, and with a dark system and
      // a light theme chosen by hand the address bar stayed dark.
      const metas = document.querySelectorAll('meta[name="theme-color"]')
      const channels = getComputedStyle(document.body).backgroundColor.match(/\d+/g)
      if (!metas.length || !channels || channels.length < 3) return
      const colour = "#" + channels.slice(0, 3).map((channel) => Number(channel).toString(16).padStart(2, "0")).join("")
      for (const meta of Array.from(metas)) meta.setAttribute("content", colour)
    })
    return () => cancelAnimationFrame(frame)
  }, [resolvedTheme])

  return null
}

// Everything a page needs around it: the theme (light, dark or whatever the
// system uses), the language, and the place the global messages appear in
// once there is one.
export function AppProviders({ children }: { children: React.ReactNode }) {
  return (
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
      <ThemeColor />
      <I18nProvider>
        {children}
        <ToasterHost />
      </I18nProvider>
    </ThemeProvider>
  )
}
