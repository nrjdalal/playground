import { env } from "@packages/env/api-hono"
import { Hono } from "hono"
import { cors } from "hono/cors"
import { logger } from "hono/logger"
import { secureHeaders } from "hono/secure-headers"

import { errorHandler, jsonError } from "@/lib/error"
import { rateLimiterMiddleware } from "@/middlewares/rate-limiter"

// The Hono app both builds start from (local.ts and hosted.ts): CORS for the trusted origins, Hono's secure headers, the request log, the rate limit, and the JSON error and 404 bodies.
export const baseApp = () => {
  const app = new Hono()
  app.use(
    "*",
    cors({
      origin: env.HONO_TRUSTED_ORIGINS,
      allowHeaders: ["content-type", "authorization"],
      allowMethods: ["DELETE", "GET", "OPTIONS", "PATCH", "POST", "PUT"],
      exposeHeaders: ["content-disposition", "content-length"],
      maxAge: 600,
      credentials: true,
    }),
    // the referrer rule is set below; the opener, resource, agent cluster and frame rules stay off, since the web frames a preview and reads a file from its own origin, and strict transport is the host's to set; these overwrite a route's own value, so a policy or a frame rule is a route's alone
    secureHeaders({
      crossOriginOpenerPolicy: false,
      crossOriginResourcePolicy: false,
      originAgentCluster: false,
      referrerPolicy: false,
      strictTransportSecurity: false,
      xFrameOptions: false,
    }),
    // same-origin, since under no-referrer a browser posts a page's own form with Origin null; a route's own rule stands
    async (c, next) => {
      await next()
      if (!c.res.headers.has("referrer-policy")) c.res.headers.set("referrer-policy", "same-origin")
    },
    logger(),
    rateLimiterMiddleware,
  )
  app.onError(errorHandler)
  app.notFound((c) => jsonError(c, 404, "NOT_FOUND", "Not Found"))
  return app
}
