"use client"

import {
  cloneElement,
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from "react"
import { Check } from "lucide-react"
import { cn } from "@/lib/utils"

// How long the menu takes to go away (its closing animation).
const CLOSE_MS = 150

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

// A small menu that drops from a button: the languages in the header. It is
// laid out inside the button's container - not carried to <body> - so it must
// not stand in anything that clips or scrolls.
//
// It behaves: the press or the arrow keys open it; the focus goes to the item
// that is ticked (or the first); the arrow keys walk it, typing picks an item
// by its first letters; Escape and a pointer down elsewhere close it; a
// choice closes it and gives the focus back to the button.
export function PopupMenu({ open, onOpenChange, label, trigger, align = "end", className, children }: PopupMenuProps) {
  const id = useId()
  const rootRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  // Stays a moment after closing, for the closing animation.
  const [shown, setShown] = useState(open)
  if (open && !shown) setShown(true)
  // What has been typed to pick an item, and when the last letter was.
  const typed = useRef({ text: "", at: 0 })

  useEffect(() => {
    if (open) return
    const timer = window.setTimeout(() => setShown(false), CLOSE_MS)
    return () => window.clearTimeout(timer)
  }, [open])

  // Opening: the focus goes to the item that is ticked, or the first one.
  useEffect(() => {
    if (!open) return
    const items = rootRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]')
    if (!items?.length) return
    const ticked = Array.from(items).find((item) => item.getAttribute("aria-checked") === "true")
    ;(ticked ?? items[0]).focus()
  }, [open, shown])

  // A pointer down elsewhere closes; so does the focus leaving for elsewhere.
  useEffect(() => {
    if (!open) return
    const outside = (target: EventTarget | null) =>
      !(target instanceof Node) || !rootRef.current?.contains(target)
    const onPointerDown = (event: PointerEvent) => {
      if (outside(event.target)) onOpenChange(false)
    }
    const onFocusOut = (event: FocusEvent) => {
      if (outside(event.relatedTarget)) onOpenChange(false)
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
      // The focus moves on by itself.
      onOpenChange(false)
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
    <div ref={rootRef} className="relative inline-flex">
      {button}
      {shown && (
        <div
          id={id}
          role="menu"
          aria-label={label}
          data-state={open ? "open" : "closed"}
          onKeyDown={onMenuKeyDown}
          className={cn(
            "absolute top-full z-50 mt-1.5 min-w-[8rem] overflow-hidden rounded-lg border bg-popover p-1 text-popover-foreground shadow-popover outline-none data-[state=open]:duration-base data-[state=closed]:duration-fast",
            align === "end" ? "end-0 origin-top-right rtl:origin-top-left" : "start-0 origin-top-left rtl:origin-top-right",
            "data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=open]:slide-in-from-top-1",
            "data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95",
            className,
          )}
        >
          <MenuContext.Provider value={{ choose }}>{children}</MenuContext.Provider>
        </div>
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
