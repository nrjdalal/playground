"use client"

import { useRouter } from "next/navigation"
import { useEffect, useState } from "react"

import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"

const RETRY_SECONDS = 5

// Shows the seconds left and calls retry at the end of each RETRY_SECONDS; the returned function stops it.
export function countdown(show: (left: number) => void, retry: () => void) {
  let left = RETRY_SECONDS
  const tick = setInterval(() => {
    left = left > 1 ? left - 1 : RETRY_SECONDS
    show(left)
    if (left === RETRY_SECONDS) retry()
  }, 1000)
  return () => clearInterval(tick)
}

// What a page shows while its session read gets no answer, in place of next's error document: it counts down and reads again in place, so the page comes back once the API does.
export function ApiRetry() {
  const { refresh } = useRouter()
  return <RetryState className="min-h-svh" retry={refresh} />
}

// The same state for the error page, whose own retry also clears the error; global-error draws outside the router, so this one never reads it.
export function RetryState({ className, retry }: { className?: string; retry: () => void }) {
  const [left, setLeft] = useState(RETRY_SECONDS)

  useEffect(() => countdown(setLeft, retry), [retry])

  return (
    <Empty className={className}>
      <EmptyHeader>
        <EmptyTitle>Can't reach the API</EmptyTitle>
        <EmptyDescription>Retrying in {left}s</EmptyDescription>
      </EmptyHeader>
    </Empty>
  )
}
