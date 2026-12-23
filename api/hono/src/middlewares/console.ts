import type { Session } from "@packages/auth"
import { auth } from "@packages/auth"
import type { ConsoleRole } from "@packages/auth/access"
import { ACCESS_ROLE, reachesConsole } from "@packages/auth/access"
import { createMiddleware } from "hono/factory"

import { ApiError } from "@/lib/error"

// Gate for console routes and, at the user rung, for any signed-in route, mirroring the console page gate's rule and its freshness: re-read the session with the cookie cache bypassed so a grant, a demotion or a ban takes effect on the next request, not after the cache window. Mount downstream of authMiddleware, which already 401s anonymous requests off the cached read.
// A ban deletes the person's sessions, so the uncached read alone ejects a banned admin (with the cache they would keep access for the rest of the window); banned is still checked here so a ban written straight to the database, without that sweep, cannot leave a live session privileged.
export function requireConsoleRole(minimum: ConsoleRole) {
  return createMiddleware<{ Variables: Session }>(async (c, next) => {
    const session = await auth.api.getSession({
      headers: c.req.raw.headers,
      query: { disableCookieCache: true },
    })
    if (!session) {
      throw new ApiError(401, "UNAUTHORIZED", "Unauthorized")
    }
    if (!reachesConsole(session.user, minimum)) {
      throw new ApiError(
        403,
        "FORBIDDEN",
        minimum === "user" ? "This account is not active" : "Console access required",
      )
    }
    // Hand the uncached session to downstream handlers.
    c.set("session", session.session)
    c.set("user", session.user)
    return next()
  })
}

const WATCH_MS = 30_000
const WATCH_RETRY_MS = 5_000

// The same gate for a connection that stays open: reads its session past the cookie cache every WATCH_MS and calls refused once, on a clear refusal alone, since a read that fails says nothing about the account and is tried again after WATCH_RETRY_MS. Returns what stops the watch. disableRefresh, since no cookie can follow a session extended here.
export function watchConsoleRole(headers: Headers, minimum: ConsoleRole, refused: () => void) {
  let stopped = false
  const beat = async () => {
    let next = WATCH_MS
    try {
      const session = await auth.api.getSession({
        headers,
        query: { disableCookieCache: true, disableRefresh: true },
      })
      if (stopped) return
      if (!session || !reachesConsole(session.user, minimum)) return refused()
    } catch {
      next = WATCH_RETRY_MS
    }
    if (!stopped) timer = setTimeout(beat, next)
  }
  let timer = setTimeout(beat, WATCH_MS)
  return () => {
    stopped = true
    clearTimeout(timer)
  }
}

// The console's own surfaces, and so every route serving them, are an admin concern. A surface meant for a member calls the factory with its own rung rather than reusing this.
export const consoleAdminMiddleware = requireConsoleRole(ACCESS_ROLE)
