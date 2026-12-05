"use client"

import { lazilyDialog } from "@/components/ui/lazy"

// "Generate New Email": a username (blank for a random one) on a domain of
// the pool. Its code is fetched when it is first opened; point at the button
// that opens it to fetch it earlier (NewAddressDialog.preload).
export const NewAddressDialog = lazilyDialog(() => import("./new-address-dialog-impl"))
