"use client"

import type { ReactNode } from "react"
import { lazily } from "@/components/ui/lazy"

export interface PickerOption {
  value: string
  label: ReactNode
  // Options with the same group, one after the other, are listed under it.
  group?: string
}

export interface PickerProps {
  id?: string
  // What it is called, for a screen reader.
  label: string
  value: string
  onValueChange: (value: string) => void
  options: PickerOption[]
  disabled?: boolean
  className?: string
  itemClassName?: string
}

// A choice from a list, as a dropdown. Its code (a generic dropdown, with
// what positions and scrolls it) is fetched when there is first something
// to pick - a moment after the page, when the list has come in.
export const Picker = lazily(() => import("./picker-impl"))
