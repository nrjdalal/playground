"use client"

import { RiCheckboxBlankCircleLine, RiCheckboxCircleFill } from "@remixicon/react"
import { useState } from "react"

import { Button } from "@/components/ui/button"
import type { PollOption } from "@/lib/whatsapp-chat"

// A poll as your phone draws it: its question, how many you may pick, and each option with its votes and a bar, yours filled. With onVote, which the sandbox alone gives, an option is a button: a pick of one votes at once, and picks of several go together with Vote.
export function Poll({
  name,
  onVote,
  options,
  selectableCount,
}: {
  name: string
  onVote?: (values: string[]) => void
  options: PollOption[]
  selectableCount: 0 | 1
}) {
  const several = selectableCount === 0
  // null until the first press after a vote, so a new vote starts from the picks already sent
  const [ticks, setTicks] = useState<string[] | null>(null)
  const picked = ticks ?? options.filter((option) => option.mine).map((option) => option.value)
  const most = Math.max(1, ...options.map((option) => option.votes))
  const pick = (value: string) => {
    if (!several) return onVote?.([value])
    setTicks(picked.includes(value) ? picked.filter((tick) => tick !== value) : [...picked, value])
  }
  return (
    <span className="flex min-w-[min(14rem,100cqw-6rem)] flex-col gap-1.5">
      <span className="font-medium">{name}</span>
      <span className="text-muted-foreground text-xs">
        {several ? "Select one or more" : "Select one"}
      </span>
      {options.map((option) => {
        const on = picked.includes(option.value)
        const Mark = on ? RiCheckboxCircleFill : RiCheckboxBlankCircleLine
        const row = (
          <>
            <span className="flex items-center gap-2">
              <Mark
                aria-label={option.mine && on ? "your pick" : undefined}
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
          </>
        )
        return onVote ? (
          <button
            key={option.value}
            type="button"
            aria-pressed={on}
            className="flex flex-col gap-1 text-left"
            onClick={() => pick(option.value)}
          >
            {row}
          </button>
        ) : (
          <span key={option.value} className="flex flex-col gap-1">
            {row}
          </span>
        )
      })}
      {onVote && several ? (
        <Button
          variant="outline"
          size="sm"
          disabled={!ticks?.length}
          onClick={() => {
            onVote(picked)
            setTicks(null)
          }}
        >
          Vote
        </Button>
      ) : null}
    </span>
  )
}
