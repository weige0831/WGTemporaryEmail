"use client"

import {
  cloneElement,
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from "react"
import { createPortal } from "react-dom"
import { Check } from "lucide-react"
import { cn } from "@/lib/utils"

// How long the menu takes to go away (its closing animation).
const CLOSE_MS = 150

// Between the button and the menu, and between the menu and the edges of the
// screen.
const GAP = 6
const EDGE = 8

// What an item calls when it is chosen: the focus goes back to the button,
// then the menu closes.
const MenuContext = createContext<{ choose: () => void } | null>(null)

export interface PopupMenuProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  // What the menu is called, for a screen reader.
  label: string
  // The button it drops from. It is given what makes it that: the attributes,
  // the press and the arrow keys that open the menu.
  trigger: ReactElement<ComponentProps<"button">>
  // Which edge of the button it hangs from.
  align?: "start" | "end"
  className?: string
  children: ReactNode
}

// Where the menu is put on the screen.
type Placement = {
  // Under the button, or over it when there is more room there.
  below: boolean
  left: number
  // From the top edge of the screen to the menu when it is under the button.
  top: number
  // From the bottom edge of the screen to it when it is over the button.
  bottom: number
  // The height it may take at most; it scrolls inside when it is longer.
  maxHeight: number
}

// What Tab and Shift+Tab go to: the controls after and before the button.
const FOCUSABLE = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",")

// step: 1 for the control after the button in the order, -1 for the one before.
function nextControl(button: HTMLElement, step: 1 | -1) {
  const controls = Array.from(document.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (element) =>
      element.tabIndex >= 0 &&
      element.getClientRects().length > 0 &&
      getComputedStyle(element).visibility !== "hidden",
  )
  const at = controls.indexOf(button)
  if (at < 0) return null
  // Past either end, the order starts again at the other end, as it does by itself.
  return controls[(at + step + controls.length) % controls.length] ?? null
}

// A small menu that drops from a button: the languages in the header.
//
// It is carried to <body> and put on the screen by the button's place, not laid
// out inside the button's container: there it was under whatever else the page
// puts on top (the reading pane of the mailbox, the bar at the bottom of a
// phone's screen) and cut off on a short screen. It hangs from the edge of the
// button it is aligned to, turns over when there is more room above, is kept
// inside the screen, and takes no more height than there is - it scrolls
// inside that.
//
// It behaves: the press or the arrow keys open it; the focus goes to the item
// that is ticked (or the first); the arrow keys walk it, typing picks an item
// by its first letters; Escape and a pointer down elsewhere close it; Tab goes
// on from the button, as it would have without the menu; a choice closes it
// and gives the focus back to the button.
export function PopupMenu({ open, onOpenChange, label, trigger, align = "end", className, children }: PopupMenuProps) {
  const id = useId()
  const rootRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  // Stays a moment after closing, for the closing animation.
  const [shown, setShown] = useState(open)
  if (open && !shown) setShown(true)
  // Not known until the menu is there to be measured.
  const [placement, setPlacement] = useState<Placement | null>(null)
  // Whether the focus still has to go into the menu that just came up.
  const focusWanted = useRef(false)
  // What has been typed to pick an item, and when the last letter was.
  const typed = useRef({ text: "", at: 0 })

  useEffect(() => {
    if (open) return
    const timer = window.setTimeout(() => setShown(false), CLOSE_MS)
    return () => window.clearTimeout(timer)
  }, [open])

  useLayoutEffect(() => {
    if (!shown) return
    // The focus is to go into the menu once it is placed (below).
    focusWanted.current = true
    const place = () => {
      const button = buttonRef.current
      const menu = menuRef.current
      if (!button || !menu) return
      const box = button.getBoundingClientRect()
      // Measured at its full length: the height it was limited to before
      // would be measured again instead. It is put back for React, which
      // holds it as set and would not set it again.
      const limit = menu.style.maxHeight
      menu.style.maxHeight = "none"
      const width = menu.offsetWidth
      const height = menu.offsetHeight
      menu.style.maxHeight = limit
      const screen = document.documentElement
      // The start and the end of the button, whichever way the language reads.
      const start = screen.dir === "rtl" ? box.right : box.left
      const end = screen.dir === "rtl" ? box.left : box.right
      const room = screen.clientWidth
      const left = Math.min(
        Math.max(align === "end" ? end - width : start, EDGE),
        Math.max(EDGE, room - EDGE - width),
      )
      // The bar at the bottom of a phone's screen is left free.
      const bar = document.getElementById("mobile-tab-bar")?.offsetHeight ?? 0
      const below = window.innerHeight - box.bottom - GAP - bar - EDGE
      const above = box.top - GAP - EDGE
      const under = height <= below || below >= above
      setPlacement({
        below: under,
        left,
        top: box.bottom + GAP,
        bottom: window.innerHeight - box.top + GAP,
        maxHeight: Math.max(Math.floor(under ? below : above), 0),
      })
    }
    // The menu's own scrolling is not the button going anywhere.
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) return
      place()
    }
    place()
    window.addEventListener("resize", place)
    window.addEventListener("scroll", onScroll, true)
    return () => {
      window.removeEventListener("resize", place)
      window.removeEventListener("scroll", onScroll, true)
    }
  }, [shown, align])

  // Opening: the focus goes to the item that is ticked, or the first one,
  // once the menu is placed - to where the item will be seen.
  useEffect(() => {
    if (!open || !placement || !focusWanted.current) return
    focusWanted.current = false
    const items = menuRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]')
    if (!items?.length) return
    const ticked = Array.from(items).find((item) => item.getAttribute("aria-checked") === "true")
    ;(ticked ?? items[0]).focus()
  }, [open, placement])

  // A pointer down elsewhere closes; so does the focus leaving for elsewhere.
  useEffect(() => {
    if (!open) return
    const inside = (target: EventTarget | null) =>
      target instanceof Node &&
      Boolean(rootRef.current?.contains(target) || menuRef.current?.contains(target))
    const onPointerDown = (event: PointerEvent) => {
      if (!inside(event.target)) onOpenChange(false)
    }
    const onFocusOut = (event: FocusEvent) => {
      if (!inside(event.relatedTarget)) onOpenChange(false)
    }
    document.addEventListener("pointerdown", onPointerDown)
    document.addEventListener("focusout", onFocusOut)
    return () => {
      document.removeEventListener("pointerdown", onPointerDown)
      document.removeEventListener("focusout", onFocusOut)
    }
  }, [open, onOpenChange])

  const choose = () => {
    buttonRef.current?.focus()
    onOpenChange(false)
  }

  const button = cloneElement(trigger, {
    ref: buttonRef,
    "aria-haspopup": "menu",
    "aria-expanded": open,
    "aria-controls": shown ? id : undefined,
    onClick: (event: MouseEvent<HTMLButtonElement>) => {
      trigger.props.onClick?.(event)
      if (!event.defaultPrevented) onOpenChange(!open)
    },
    onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
      trigger.props.onKeyDown?.(event)
      if (event.defaultPrevented) return
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault()
        onOpenChange(true)
      }
    },
  })

  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]'))
    const index = items.indexOf(document.activeElement as HTMLElement)
    const at = (n: number) => items[(n + items.length) % items.length]
    let next: HTMLElement | undefined
    if (event.key === "ArrowDown") next = at(index + 1)
    else if (event.key === "ArrowUp") next = at(index - 1)
    else if (event.key === "Home") next = items[0]
    else if (event.key === "End") next = items[items.length - 1]
    else if (event.key === "Escape") {
      event.preventDefault()
      choose()
      return
    } else if (event.key === "Tab") {
      // On from where the button is in the order. The menu is at the end of
      // the document, so from an item the order would start over at the top
      // of the page.
      event.preventDefault()
      const to = buttonRef.current ? nextControl(buttonRef.current, event.shiftKey ? -1 : 1) : null
      onOpenChange(false)
      to?.focus()
      return
    } else if (event.key.length === 1 && event.key !== " ") {
      // Typed letters pick the first item that starts with them.
      const now = performance.now()
      const text = (now - typed.current.at < 600 ? typed.current.text : "") + event.key
      typed.current = { text, at: now }
      next = items.find((item) => item.textContent?.trim().toLowerCase().startsWith(text.toLowerCase()))
    }
    if (next) {
      event.preventDefault()
      next.focus()
    }
  }

  return (
    <div ref={rootRef} className="inline-flex">
      {button}
      {shown &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={menuRef}
            id={id}
            role="menu"
            aria-label={label}
            data-state={open ? "open" : "closed"}
            onKeyDown={onMenuKeyDown}
            className={cn(
              "fixed z-50 min-w-[8rem] overscroll-contain overflow-x-hidden overflow-y-auto rounded-lg border bg-popover p-1 text-popover-foreground shadow-popover outline-none data-[state=open]:duration-base data-[state=closed]:duration-fast",
              placement?.below ? "origin-top" : "origin-bottom",
              "data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95",
              placement?.below
                ? "data-[state=open]:slide-in-from-top-1"
                : "data-[state=open]:slide-in-from-bottom-1",
              "data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95",
              className,
            )}
            style={
              placement
                ? {
                    left: placement.left,
                    top: placement.below ? placement.top : undefined,
                    bottom: placement.below ? undefined : placement.bottom,
                    maxHeight: placement.maxHeight,
                  }
                // Not shown until it is where it belongs. Transparent
                // rather than hidden: what is hidden takes no focus, and the
                // focus may be asked for while the menu is still held back.
                : { opacity: 0 }
            }
          >
            <MenuContext.Provider value={{ choose }}>{children}</MenuContext.Provider>
          </div>,
          document.body,
        )}
    </div>
  )
}

// One of the menu's choices; the ticked one is the one in use.
export function PopupRadioItem({
  checked,
  onChoose,
  className,
  children,
}: {
  checked: boolean
  onChoose: () => void
  className?: string
  children: ReactNode
}) {
  const menu = useContext(MenuContext)
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={checked}
      tabIndex={-1}
      onClick={() => {
        onChoose()
        menu?.choose()
      }}
      className={cn(
        "relative flex w-full cursor-default select-none items-center rounded-sm py-1.5 pe-8 ps-2 text-start text-sm outline-none transition-colors duration-fast hover:bg-secondary hover:text-secondary-foreground focus:bg-secondary focus:text-secondary-foreground",
        className,
      )}
    >
      {children}
      <span className="absolute end-2 grid h-4 w-4 place-items-center text-primary" aria-hidden>
        {checked && <Check key="tick" className="h-4 w-4 animate-pop" />}
      </span>
    </button>
  )
}
