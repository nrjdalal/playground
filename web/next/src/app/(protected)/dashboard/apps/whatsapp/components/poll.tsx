import { RiCheckboxBlankCircleLine, RiCheckboxCircleFill } from "@remixicon/react"

import type { PollOption } from "@/lib/whatsapp-chat"

// A poll as your phone draws it: its question, how many you may pick, and each option with its votes and a bar, yours filled.
export function Poll({
  name,
  options,
  selectableCount,
}: {
  name: string
  options: PollOption[]
  selectableCount: 0 | 1
}) {
  const most = Math.max(1, ...options.map((option) => option.votes))
  return (
    <span className="flex min-w-56 flex-col gap-1.5">
      <span className="font-medium">{name}</span>
      <span className="text-muted-foreground text-xs">
        {selectableCount === 1 ? "Select one" : "Select one or more"}
      </span>
      {options.map((option) => {
        const Mark = option.mine ? RiCheckboxCircleFill : RiCheckboxBlankCircleLine
        return (
          <span key={option.value} className="flex flex-col gap-1">
            <span className="flex items-center gap-2">
              <Mark
                aria-label={option.mine ? "your pick" : undefined}
                className="size-4 shrink-0"
              />
              <span className="flex-1">{option.value}</span>
              <span className="font-mono text-xs tabular-nums">{option.votes}</span>
            </span>
            <span className="bg-muted ml-6 h-1 rounded-full">
              <span
                className="bg-chart-2 block h-1 rounded-full"
                style={{ width: `${(option.votes / most) * 100}%` }}
              />
            </span>
          </span>
        )
      })}
    </span>
  )
}
