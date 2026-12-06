import { useSyncExternalStore } from "react"

// The name by which the site is meant to be reached (web.hostname of the
// server's configuration), for the notice over the header when the visitor
// came by another name. It is asked for by the page of a mailbox (which
// needs the same answer for other things) and read by the shell, which
// stands over every page: a value of the page, kept here so that the shell
// can show it without asking again, and so that it stays when the page
// changes.
let hostname = ""
const listeners = new Set<() => void>()

export function setSiteHostname(value: string) {
  if (value === hostname) return
  hostname = value
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useSiteHostname() {
  return useSyncExternalStore(subscribe, () => hostname, () => hostname)
}
