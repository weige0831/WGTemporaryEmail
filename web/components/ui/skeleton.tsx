import { cn } from "@/lib/utils"

// A placeholder for content that is still on its way: a band of light sweeps
// across it (see bg-shimmer), which stops under "reduce motion".
function Skeleton({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("rounded-md bg-muted bg-shimmer animate-shimmer", className)} {...props} />
}

export { Skeleton }
