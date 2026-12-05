import * as React from "react"
import * as SheetPrimitive from "@radix-ui/react-dialog"
import { X } from "lucide-react"
import { cn } from "@/lib/utils"
import { useI18n } from "@/lib/i18n"
import { OpenerNote, useOpener } from "@/hooks/use-return-focus"

// A panel that slides in over the page: from the bottom on a phone (a menu),
// from a side where a sidebar goes.
const Sheet = SheetPrimitive.Root

const SheetTrigger = SheetPrimitive.Trigger

const SheetClose = SheetPrimitive.Close

const SheetPortal = SheetPrimitive.Portal

const SheetOverlay = React.forwardRef<
  React.ElementRef<typeof SheetPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof SheetPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <SheetPrimitive.Overlay
    ref={ref}
    className={cn(
      "fixed inset-0 z-50 bg-overlay/50 backdrop-blur-[2px] data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0",
      className
    )}
    {...props}
  />
))
SheetOverlay.displayName = SheetPrimitive.Overlay.displayName

type SheetSide = "top" | "bottom" | "start" | "end"

const SheetContent = React.forwardRef<
  React.ElementRef<typeof SheetPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof SheetPrimitive.Content> & { side?: SheetSide }
>(({ className, children, side = "bottom", onCloseAutoFocus, ...props }, ref) => {
  const { t } = useI18n()
  // What opened the sheet gets the focus back (use-return-focus.ts), unless
  // the page says otherwise.
  const { note, returnFocus } = useOpener()
  // "start" is the right-hand side in a right-to-left language, so that is
  // the side the panel comes from there. The panel only exists after a click,
  // so the document is there to be asked.
  const rtl = typeof document !== "undefined" && document.documentElement.dir === "rtl"
  const fromStart = rtl
    ? "data-[state=open]:slide-in-from-right data-[state=closed]:slide-out-to-right"
    : "data-[state=open]:slide-in-from-left data-[state=closed]:slide-out-to-left"
  const fromEnd = rtl
    ? "data-[state=open]:slide-in-from-left data-[state=closed]:slide-out-to-left"
    : "data-[state=open]:slide-in-from-right data-[state=closed]:slide-out-to-right"
  const sides: Record<SheetSide, string> = {
    start: `inset-y-0 start-0 h-full w-3/4 max-w-sm border-e ${fromStart}`,
    end: `inset-y-0 end-0 h-full w-3/4 max-w-sm border-s ${fromEnd}`,
    bottom:
      "inset-x-0 bottom-0 rounded-t-2xl border-t data-[state=open]:slide-in-from-bottom data-[state=closed]:slide-out-to-bottom",
    top: "inset-x-0 top-0 rounded-b-2xl border-b data-[state=open]:slide-in-from-top data-[state=closed]:slide-out-to-top",
  }
  return (
    <SheetPortal>
      <SheetOverlay />
      <SheetPrimitive.Content
        ref={ref}
        className={cn(
          "fixed z-50 flex flex-col gap-4 bg-popover p-6 shadow-drawer transition ease-in-out data-[state=open]:duration-slow data-[state=closed]:duration-base data-[state=open]:animate-in data-[state=closed]:animate-out",
          sides[side],
          className
        )}
        onCloseAutoFocus={onCloseAutoFocus ?? returnFocus}
        {...props}
      >
        <OpenerNote note={note} />
        {children}
        <SheetPrimitive.Close
          aria-label={t("common.close")}
          className="absolute end-4 top-4 rounded-md p-1 text-muted-foreground opacity-70 transition-[opacity,background-color,transform] duration-fast hover:bg-secondary hover:opacity-100 focus:outline-none focus:ring-2 focus:ring-ring active:scale-95"
        >
          <X className="h-4 w-4" aria-hidden />
          <span className="sr-only">{t("common.close")}</span>
        </SheetPrimitive.Close>
      </SheetPrimitive.Content>
    </SheetPortal>
  )
})
SheetContent.displayName = SheetPrimitive.Content.displayName

const SheetHeader = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div className={cn("flex flex-col space-y-1.5 text-center sm:text-start", className)} {...props} />
)
SheetHeader.displayName = "SheetHeader"

const SheetTitle = React.forwardRef<
  React.ElementRef<typeof SheetPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof SheetPrimitive.Title>
>(({ className, ...props }, ref) => (
  <SheetPrimitive.Title
    ref={ref}
    className={cn("text-lg font-semibold leading-snug tracking-tight", className)}
    {...props}
  />
))
SheetTitle.displayName = SheetPrimitive.Title.displayName

const SheetDescription = React.forwardRef<
  React.ElementRef<typeof SheetPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof SheetPrimitive.Description>
>(({ className, ...props }, ref) => (
  <SheetPrimitive.Description
    ref={ref}
    className={cn("text-sm text-muted-foreground", className)}
    {...props}
  />
))
SheetDescription.displayName = SheetPrimitive.Description.displayName

export {
  Sheet,
  SheetPortal,
  SheetOverlay,
  SheetTrigger,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
}
