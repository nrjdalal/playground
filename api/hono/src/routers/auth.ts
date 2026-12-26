import { auth } from "@packages/auth"
import { Hono } from "hono"

export const authRouter = new Hono()
  .get("/get-session", (c) => auth.handler(c.req.raw))
  // the token that opens Yard's connection reads the session's own row, past the cookie cache
  .get("/one-time-token/generate", (c) => {
    const url = new URL(c.req.url)
    url.searchParams.set("disableCookieCache", "true")
    return auth.handler(new Request(url, c.req.raw))
  })
  .on(["GET", "POST"], "/*", (c) => auth.handler(c.req.raw))
