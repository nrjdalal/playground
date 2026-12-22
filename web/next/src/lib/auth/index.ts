import type { Session } from "@packages/auth"
import { headers } from "next/headers"

import { ownApiClient } from "@/lib/api/client"
import { readSession } from "@/lib/auth/session"
import { tunnelPageOrigin } from "@/lib/config"

// The page request's headers for a call to the API, without its Host: Bun's fetch would send that one on, and portless picks the app by it. On the tunnel's page it names that page's origin, so the API reads the tunnel's cookie alone.
export const apiHeaders = async () => {
  const sent = new Headers(await headers())
  const origin = tunnelPageOrigin(
    process.env.NEXT_PUBLIC_PLAYGROUND_TUNNEL_HOST,
    sent.get("host") ?? undefined,
  )
  if (origin) sent.set("origin", origin)
  sent.delete("host")
  return Object.fromEntries(sent.entries())
}

export const auth = {
  api: {
    // Signed out (null) only on the API's word; while it restarts the read waits, then throws ApiUnavailable for the error boundary, so a dashboard roll never drops the page to the first-run pane.
    getSession: async (opts?: { disableCookieCache?: boolean }) => {
      const url = ownApiClient.auth["get-session"].$url()
      // Bypass the 300s session cookie cache so a just-changed role takes effect immediately (used by the console gate).
      if (opts?.disableCookieCache) url.searchParams.set("disableCookieCache", "true")
      const sent = await apiHeaders()
      return readSession<Session>((signal) => fetch(url, { headers: sent, signal }))
    },
  },
}
