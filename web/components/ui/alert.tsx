import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { CircleAlert, CircleCheck, Info, TriangleAlert } from "lucide-react"
import { cn } from "@/lib/utils"

// A message that stays on the page (a refusal, a warning, a result to keep):
// icon and text in the colour of its kind, on a tint of the same colour.
const alertVariants = cva(
  "relative w-full rounded-lg border px-4 py-3 text-sm [&>svg]:absolute [&>svg]:start-4 [&>svg]:top-3.5 [&>svg]:h-4 [&>svg]:w-4 has-[>svg]:ps-9 [&_a]:underline [&_a]:underline-offset-2",
  {
    variants: {
      variant: {
        default: "bg-card text-card-foreground [&>svg]:text-muted-foreground",
        destructive: "border-destructive/30 bg-destructive/10 text-destructive [&>svg]:text-destructive",
        success: "border-success/30 bg-success/10 text-success [&>svg]:text-success",
        warning: "border-warning/30 bg-warning/10 text-warning [&>svg]:text-warning",
        info: "border-info/30 bg-info/10 text-info [&>svg]:text-info",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

const ALERT_ICONS = {
  default: CircleAlert,
  destructive: TriangleAlert,
  success: CircleCheck,
  warning: TriangleAlert,
  info: Info,
}

export interface AlertProps
  extends Omit<React.HTMLAttributes<HTMLDivElement>, "title">,
    VariantProps<typeof alertVariants> {
  title?: React.ReactNode
}

function Alert({ className, variant = "default", title, children, ...props }: AlertProps) {
  const Icon = ALERT_ICONS[variant ?? "default"]
  return (
    <div
      // Said by a screen reader when it appears: a warning or an error at once,
      // anything else politely.
      role={variant === "destructive" || variant === "warning" ? "alert" : "status"}
      className={cn(alertVariants({ variant }), className)}
      {...props}
    >
      <Icon aria-hidden />
      {title && <h5 className="mb-1 font-medium leading-none">{title}</h5>}
      {children}
    </div>
  )
}

export { Alert, alertVariants }
