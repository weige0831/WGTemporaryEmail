import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { LoaderCircle } from "lucide-react"
import { cn } from "@/lib/utils"

// motion is only ever transform and opacity (plus colour): nothing here makes
// the browser lay the page out again on every frame.
// no-underline: a button is a button where it is a link in a text that
// underlines its links when they are pointed at (.text-links, globals.css).
//
// A button that cannot be used just now is grey, and its name is still to
// be read (5.6:1 and more, in both themes). Faded to half, as it was, the
// name of the main button - white, on the light indigo that was left of
// its colour over a white card - was 1.5:1: it could not be read at all
// (contrast_sum.py). Pointed at, the main button is let up by 6 %, not
// 10: at 10 white on the light end of it, next to its name, was 4.6:1.
const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium no-underline transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] duration-fast ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70 focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:pointer-events-none disabled:shadow-none disabled:text-muted-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default:
          // btn-shine (globals.css): a band of light crosses it once when the pointer comes over it.
          "btn-shine bg-gradient-to-br from-[hsl(var(--brand-from))] to-[hsl(var(--brand-to))] text-primary-foreground shadow-[0_6px_14px_-6px_hsl(var(--brand-to)/0.65)] hover:brightness-[1.06] hover:saturate-110 focus-visible:brightness-110 active:scale-[0.98] disabled:bg-none disabled:bg-secondary disabled:brightness-100 disabled:saturate-100",
        destructive:
          "bg-destructive text-destructive-foreground shadow-xs hover:bg-destructive/90 active:scale-[0.98] disabled:bg-secondary",
        outline:
          "border border-input bg-card shadow-xs hover:bg-secondary hover:text-secondary-foreground active:scale-[0.98] disabled:border-border/70 disabled:bg-transparent",
        secondary:
          "bg-secondary text-secondary-foreground hover:bg-secondary/70 active:scale-[0.98] disabled:bg-secondary/60",
        ghost: "hover:bg-secondary hover:text-secondary-foreground active:bg-secondary/80",
        link: "text-primary underline-offset-4 hover:underline",
      },
      size: {
        default: "h-10 px-4 py-2",
        sm: "h-9 rounded-md px-3",
        lg: "h-11 rounded-md px-6",
        icon: "h-10 w-10",
        "icon-sm": "h-9 w-9",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  // Busy: a spinner in place of the leading icon, and no second click.
  loading?: boolean
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, loading = false, disabled, children, ...props }, ref) => {
    return (
      <button
        className={cn(buttonVariants({ variant, size, className }))}
        ref={ref}
        disabled={disabled || loading}
        aria-busy={loading || undefined}
        {...props}
      >
        {loading && <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden />}
        {children}
      </button>
    )
  }
)
Button.displayName = "Button"

export { Button, buttonVariants }
