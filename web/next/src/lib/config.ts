import { BUILD_VERSION } from "@packages/env"
import { env } from "@packages/env/web-next"

// Server-only env vars
const getInternalApiUrl = () => {
  if (typeof window === "undefined") {
    return env.INTERNAL_API_URL
  }
  return undefined
}

// The API under the tunnel's name, on the port the tunnel opens for it, only when the browser's host is that name exactly: a lookalike, a suffix or no name keeps the default.
export const tunnelApiUrl = (
  tunnel: string | undefined,
  port: string | undefined,
  hostname: string | undefined,
) => (tunnel && hostname === tunnel ? `http://api.${tunnel}:${port}` : undefined)

// The page's own origin when it is served under the tunnel's name, which a server render names to the API, since it calls the API's own address.
export const tunnelPageOrigin = (tunnel: string | undefined, host: string | undefined) =>
  tunnel && host?.split(":")[0] === tunnel ? `http://${host}` : undefined

// On a public hosting suffix (baked NEXT_PUBLIC_IS_PRIVATE) the api is a sibling site the browser cannot share a cookie with, so client calls target the app origin and Next's /api rewrite proxies them to the api; the session cookie then lands first-party on the web. Server-side keeps the real api url (SSR reaches the api via internalUrl).
const getClientApiUrl = () => {
  if (typeof window !== "undefined") {
    const tunneled = tunnelApiUrl(
      process.env.NEXT_PUBLIC_PLAYGROUND_TUNNEL_HOST,
      process.env.NEXT_PUBLIC_PLAYGROUND_TUNNEL_API_PORT,
      window.location.hostname,
    )
    if (tunneled) return tunneled
  }
  if (typeof window !== "undefined" && process.env.NEXT_PUBLIC_IS_PRIVATE === "true") {
    return env.NEXT_PUBLIC_APP_URL
  }
  return env.NEXT_PUBLIC_API_URL
}

export const config = {
  // Runtime / env-derived app values (NOT brand, brand lives in @packages/config/site)
  app: {
    url: env.NEXT_PUBLIC_APP_URL,
    version: BUILD_VERSION,
  },

  // API configuration
  api: {
    url: getClientApiUrl(),
    internalUrl: getInternalApiUrl(),
  },

  // Playground's hosted build (Yard): the dashboard's local pages answer 404 (lib/local-pages.ts) and sign-in is GitHub's
  hosted: env.NEXT_PUBLIC_PLAYGROUND_HOSTED,
} as const
