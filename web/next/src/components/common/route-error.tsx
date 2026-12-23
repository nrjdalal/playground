"use client"

import { RiRefreshLine } from "@remixicon/react"
import { useEffect } from "react"

import { RetryState } from "@/components/common/api-retry"
import { Button } from "@/components/ui/button"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty"
import { API_UNAVAILABLE } from "@/lib/auth/session"

export type RouteErrorProps = {
  error: Error & { digest?: string }
  reset: () => void
  retry: () => void
}

export function RouteError({
  error,
  reset,
  retry,
  className,
}: RouteErrorProps & { className?: string }) {
  const apiDown = error.digest === API_UNAVAILABLE

  useEffect(() => {
    if (!apiDown) console.error(error)
  }, [apiDown, error])

  // A page opened by a click runs no layout again, so its own session read lands here
  if (apiDown) return <RetryState className={className} retry={retry} />

  return (
    <Empty className={className}>
      <EmptyHeader>
        <EmptyTitle>Something went wrong</EmptyTitle>
        <EmptyDescription>An unexpected error occurred while loading this page.</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button variant="outline" onClick={() => reset()}>
          <RiRefreshLine />
          Try again
        </Button>
      </EmptyContent>
    </Empty>
  )
}
