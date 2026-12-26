import { auth } from "@packages/auth"
import { Hono } from "hono"

export const authRouter = new Hono()
  .get("/get-session", (c) => auth.handler(c.req.raw))
  .on(["GET", "POST"], "/*", (c) => {
    if (c.req.method === "GET" && !/\/(list-sessions|one-time-token\/generate)$/.test(c.req.path)) {
      return auth.handler(c.req.raw)
    }
    // WHY: a change to an account reads the session from the database.
    const headers = new Headers(c.req.raw.headers)
    const cookie = headers.get("cookie")
    if (cookie) headers.set("cookie", cookie.replace(/(session_data[^=;]*)(=?)[^;]*/g, "$1$2"))
    return auth.handler(new Request(c.req.raw, { headers }))
  })
