"use client"

import { useEffect, useState } from "react"
import { lazily } from "@/components/ui/lazy"
import { onToast, toastsRequested } from "@/lib/notify"

// The place the global messages appear in. Nothing at all - not even a
// download - until the first message is sent; from then on it stays.
const LazyToaster = lazily(() => import("./toaster-impl"))

export function ToasterHost() {
  const [needed, setNeeded] = useState(toastsRequested)

  useEffect(() => onToast(() => setNeeded(true)), [])

  return needed ? <LazyToaster /> : null
}
