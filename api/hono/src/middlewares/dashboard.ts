import type { Session } from "@packages/auth"
import { site } from "@packages/config/site"
import { env } from "@packages/env/api-hono"
import type { Context } from "hono"
import { getConnInfo } from "hono/bun"
import { createMiddleware } from "hono/factory"

import { ApiError } from "@/lib/error"
import { org } from "@/lib/org"
import { isRelayed } from "@/lib/relay/relayed"

// A WebSocket handshake or a form post is not subject to CORS, so a page on another localhost port could send one with the session cookie; only the dashboard's own web origin may, and a write from Yard that answerRelay marked in process once the paired key's signature checked out.
export const requireTrustedOrigin = createMiddleware(async (c, next) => {
  if (isRelayed(c.req.raw)) return next()
  const origin = c.req.header("origin")
  if (!origin || !env.HONO_TRUSTED_ORIGINS.includes(origin)) {
    throw new ApiError(403, "FORBIDDEN", "Untrusted origin")
  }
  await next()
})

const LOOPBACK_RE = /^(?:127(?:\.\d{1,3}){3}|::1|::ffff:127(?:\.\d{1,3}){3})$/

// The API binds loopback, and a dashboard write checks its peer as well, so a HONO_HOSTNAME widened by mistake still takes no write from the network. A peer it cannot read (no Bun server behind the request) is refused, but for the write from Yard answerRelay marked in process, which has none.
export const requireLoopback = createMiddleware(async (c, next) => {
  if (isRelayed(c.req.raw)) return next()
  let address: string | undefined
  try {
    address = getConnInfo(c).remote.address
  } catch {
    address = undefined
  }
  if (!address || !LOOPBACK_RE.test(address)) {
    throw new ApiError(403, "FORBIDDEN", "Writes are taken from this machine only")
  }
  await next()
})

// Whether a request names the ssh tunnel: its Host, or the host a proxy forwarded it for, is the tunnel's name or its API's (portless's `api` label), since a tunnel's peer is loopback like this machine's own.
const namesTunnel = (c: Context): boolean => {
  const tunnel = org.tunnel.host
  if (!tunnel) return false
  return [c.req.header("host"), ...(c.req.header("x-forwarded-host") ?? "").split(",")].some(
    (value) => {
      const host = (value ?? "").trim().toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "")
      return host === tunnel || host === `api.${tunnel}` || host.replace(".api.", ".") === tunnel
    },
  )
}

// Behind portless or tailscale serve the peer is a proxy on loopback, so the client a proxy names counts too: a tailnet identity header, any hop it forwarded from off loopback, or the tunnel's name is refused.
export const requireThisMachine = createMiddleware(async (c, next) => {
  const hops = (c.req.header("x-forwarded-for") ?? "")
    .split(",")
    .map((hop) => hop.trim())
    .filter(Boolean)
  if (
    c.req.header("tailscale-user-login") ||
    hops.some((hop) => !LOOPBACK_RE.test(hop)) ||
    namesTunnel(c)
  ) {
    throw new ApiError(403, "FORBIDDEN", "Writes are taken from this machine only")
  }
  await next()
})

export const NO_TUNNEL_YET = "Finish first run with no tunnel set, then set the tunnel"

// First run has no session yet, and a process on a tunnel's far end can send any Host and Origin, so no first-run write is taken while a tunnel is set.
export const refuseTunnel = createMiddleware(async (_c, next) => {
  if (org.tunnel.host) throw new ApiError(403, "FORBIDDEN", NO_TUNNEL_YET)
  await next()
})

// The agent sign-in (routers/agents.ts) holds the owner rung, so a route that moves a secret refuses its account after the rung, and a session's curl reads or writes no Keychain item: only the owner's own click does.
export const refuseAgent = createMiddleware<{ Variables: Session }>(async (c, next) => {
  if (c.get("user")?.email === site.agent.email) {
    throw new ApiError(403, "FORBIDDEN", "A secret moves on the owner's own click alone")
  }
  await next()
})

export const READS = new Set(["GET", "HEAD", "OPTIONS"])

// A write types into sessions that bypass permission prompts, so before anything else it must come from the dashboard's own web origin, which a form or fetch on another localhost port cannot claim, over a loopback connection. Mounted on "/*" by method in every owner-rung router, so a write added later is guarded with no change here; a GET is never guarded, so a GET must never write.
export const guardWrites = createMiddleware(async (c, next) => {
  if (READS.has(c.req.method)) return next()
  await requireTrustedOrigin(c, async () => {
    await requireLoopback(c, next)
  })
})

export type StoreVariables = Session
