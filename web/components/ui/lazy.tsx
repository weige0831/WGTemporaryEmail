"use client"

import { createElement, useEffect, useState, type ComponentType } from "react"
import { Alert } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { useI18n } from "@/lib/i18n"

type Loader<P> = () => Promise<{ default: ComponentType<P> }>

// A piece of the page whose code is fetched only when it is needed: a dialog
// that has to be opened first, a menu that has to be pressed. Until then it
// costs nothing at all; preload() fetches it ahead of the moment, when the
// button that opens it is pointed at.
//
// If its files cannot be fetched - offline, or a new release has replaced
// them - a notice stands where the piece would have been, with the way out: a
// reload gets the new files. A fetch that failed is not remembered.
export function lazily<P extends object>(load: Loader<P>) {
  let loaded: ComponentType<P> | null = null
  let fetching: Promise<void> | null = null

  const fetchModule = (): Promise<void> => {
    if (loaded) return Promise.resolve()
    if (!fetching) {
      fetching = load().then(
        (module) => {
          loaded = module.default
          fetching = null
        },
        (error) => {
          fetching = null
          throw error
        },
      )
    }
    return fetching
  }

  function Lazy(props: P) {
    // Only how far the piece is, never the component itself: a function given
    // to useState is called to get the first state, and one given to its
    // setter is called to get the next - the piece would be rendered with
    // nothing for props.
    const [state, setState] = useState<"loading" | "shown" | "unavailable">(loaded ? "shown" : "loading")

    useEffect(() => {
      if (loaded) {
        setState("shown")
        return
      }
      let live = true
      fetchModule().then(
        () => {
          if (live && loaded) setState("shown")
        },
        () => {
          if (live) setState("unavailable")
        },
      )
      return () => {
        live = false
      }
    }, [])

    return state === "unavailable" ? <Unavailable /> : state === "shown" && loaded ? createElement(loaded, props) : null
  }

  Lazy.preload = () => {
    fetchModule().catch(() => {})
  }
  return Lazy
}

// The same, for a dialog: it is not in the page at all before it is first
// opened (its code is not fetched either), and from then on it stays, so that
// its closing can be animated.
export function lazilyDialog<P extends { open: boolean }>(load: Loader<P>) {
  const Lazy = lazily(load)

  function LazyDialog(props: P) {
    const [mounted, setMounted] = useState(false)
    if (props.open && !mounted) setMounted(true)
    return mounted ? <Lazy {...props} /> : null
  }

  LazyDialog.preload = Lazy.preload
  return LazyDialog
}

function Unavailable() {
  const { t } = useI18n()
  return (
    <Alert variant="destructive" title={t("error.title")} className="animate-fade-in">
      <p className="mb-2">{t("error.desc")}</p>
      <Button variant="outline" size="sm" onClick={() => window.location.reload()}>
        {t("common.reload")}
      </Button>
    </Alert>
  )
}
