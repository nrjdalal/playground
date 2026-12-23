"use client"

import { useQuery } from "@tanstack/react-query"

import { HEADER_GAP, LastReadLine } from "@/components/dashboard/last-read-line"
import { CheckRow, readLiveChecks } from "@/components/first-run/checks"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { config } from "@/lib/config"
import { LIVE_CHECKS_QUERY_KEY, fixTitle, toFix } from "@/lib/onboard"

// Settings > what first run left: each check still missing on this Mac, or optional with a fix the app runs, read live whatever the done mark says, with the fix the app runs for it and Re-check. Shown only while it lists one, so a Mac with nothing to fix or a failed first read shows nothing here, nor does the tunnel's address, where the API refuses the checks.
export function MacChecks() {
  const { data, isFetching, isRefetchError, refetch } = useQuery({
    enabled: !config.tunnel,
    queryKey: LIVE_CHECKS_QUERY_KEY,
    queryFn: readLiveChecks,
  })
  const rows = toFix(data?.checks ?? [])
  if (!rows.length) return null
  return (
    <section aria-labelledby="settings-mac" className="relative flex flex-col gap-2">
      {isRefetchError && <LastReadLine className={HEADER_GAP} />}
      <div className="flex items-center justify-between gap-2">
        <h2 id="settings-mac" className="text-muted-foreground text-sm font-medium">
          {fixTitle(rows.length)}
        </h2>
        <Button variant="outline" size="sm" disabled={isFetching} onClick={() => refetch()}>
          {isFetching && <Spinner />}
          Re-check
        </Button>
      </div>
      <ul className="grid gap-3">
        {rows.map((check) => (
          <CheckRow
            key={check.name}
            className="text-xs"
            check={check}
            onSettled={() => void refetch()}
            signedIn
          />
        ))}
      </ul>
    </section>
  )
}
