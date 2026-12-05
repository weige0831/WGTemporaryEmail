"use client"

import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import type { PickerOption, PickerProps } from "@/components/ui/picker"

export default function PickerImpl({
  id,
  label,
  value,
  onValueChange,
  options,
  disabled,
  className,
  itemClassName,
}: PickerProps) {
  // The options as they are listed: runs of the same group together.
  const groups: { name?: string; items: PickerOption[] }[] = []
  for (const option of options) {
    const last = groups[groups.length - 1]
    if (option.group && last && last.name === option.group) last.items.push(option)
    else groups.push({ name: option.group, items: [option] })
  }

  return (
    <Select value={value} onValueChange={onValueChange} disabled={disabled}>
      <SelectTrigger id={id} aria-label={label} className={className}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {groups.map((group, index) =>
          group.name ? (
            <SelectGroup key={`${group.name}-${index}`}>
              <SelectLabel>{group.name}</SelectLabel>
              {group.items.map((item) => (
                <SelectItem key={item.value} value={item.value} className={itemClassName}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectGroup>
          ) : (
            group.items.map((item) => (
              <SelectItem key={item.value} value={item.value} className={itemClassName}>
                {item.label}
              </SelectItem>
            ))
          ),
        )}
      </SelectContent>
    </Select>
  )
}
