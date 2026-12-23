import { site } from "@packages/config/site"
import { tunnelOrigin } from "@packages/config/tunnel"
import { isLocal } from "@packages/env"
import { env } from "@packages/env/api-hono"
import { type Context, Hono } from "hono"
import { describeRoute } from "hono-openapi"
import { rateLimiter } from "hono-rate-limiter"

import { ApiError, errorHandler, forbiddenErrorResponses, jsonError } from "@/lib/error"
import { keepOpen } from "@/lib/keep-open"
import { org } from "@/lib/org"
import { dataDir } from "@/lib/sessions/paths"
import { signInAs } from "@/lib/sign-in"
import { linkUrl, mintLink, openLink, takeLink } from "@/lib/tunnel-link"
import { guardWrites } from "@/middlewares/dashboard"
import { owners, theOwner } from "@/routers/onboard"

const SPENT = "This sign-in link is used or expired: ask for a new one"
// Takes the token from the fragment, clears it from the address bar and sends it on, so no request line carries it. Its referrer rule stands in for baseApp's, under which a browser posts the form with no Origin to trust.
const PAGE = `<!doctype html><meta charset="utf-8"><meta name="referrer" content="same-origin"><meta name="color-scheme" content="light dark"><title>Sign in</title><form method="post"><input type="hidden" name="token"><button>Sign in to ${site.name}</button></form><script>const form=document.forms[0];form.token.value=location.hash.replace("#token=","");history.replaceState(null,"",location.pathname);if(form.token.value)form.submit()</script>`

export type TunnelDeps = {
  dir: () => string
  enabled: () => boolean
  open: (url: string, target: string | null) => Promise<number>
  owners: () => Promise<string[]>
  signIn: (c: Context, userId: string) => Promise<void>
}

// The one-time sign-in link, served only while a tunnel is set. send-link opens a new one in a browser on the machine that asked, so only someone at that screen gets it; it needs no session, and at most one a minute. The link's GET writes nothing, and its POST takes the write guards as every dashboard write does, spends the link and signs the browser in as the one owner.
export const tunnelRoutes = (deps: TunnelDeps) =>
  new Hono()
    .onError(errorHandler)
    .use("/*", guardWrites)
    .use(async (c, next) => (deps.enabled() ? next() : c.notFound()))
    .post(
      "/send-link",
      describeRoute({
        tags: ["Onboarding"],
        description:
          "Opens a new one-time sign-in link in the default browser of the machine that asked: through the tunnel on its far end, else on this machine.",
        responses: { 200: { description: "Opened" }, ...forbiddenErrorResponses },
      }),
      rateLimiter({
        handler: (c) =>
          jsonError(c, 429, "TOO_MANY_REQUESTS", "A link was just sent: try again in a minute"),
        keyGenerator: () => "tunnel-link",
        limit: 1,
        windowMs: 60_000,
      }),
      async (c) => {
        theOwner(await deps.owners())
        // the opener, or ssh to the far machine, can take 20 s
        keepOpen(c)
        // guardWrites has judged the Origin trusted, so it is one of this dashboard's own web origins
        const origin = c.req.header("origin")!
        const { host, target: far, web } = org.tunnel
        const target = origin === tunnelOrigin(host, web) ? far : null
        if ((await deps.open(linkUrl(origin, mintLink(deps.dir())), target)) !== 0) {
          throw new ApiError(
            500,
            "INTERNAL_SERVER_ERROR",
            "The browser could not be opened: check that the machine is awake and signed in",
          )
        }
        return c.json({ data: { opened: true as const } })
      },
    )
    .get(
      "/sign-in",
      describeRoute({
        tags: ["Onboarding"],
        description: "The page a one-time sign-in link opens, which sends its token on.",
        responses: { 200: { description: "OK" }, ...forbiddenErrorResponses },
      }),
      (c) => {
        c.header("cache-control", "no-store")
        return c.html(PAGE)
      },
    )
    .post(
      "/sign-in",
      describeRoute({
        tags: ["Onboarding"],
        description: "Spends a one-time sign-in link and signs this browser in as the one owner.",
        responses: { 303: { description: "Signed in" }, ...forbiddenErrorResponses },
      }),
      async (c) => {
        const { token } = await c.req.parseBody()
        if (typeof token !== "string" || !takeLink(deps.dir(), token)) {
          throw new ApiError(403, "FORBIDDEN", SPENT)
        }
        await deps.signIn(c, theOwner(await deps.owners()))
        return c.redirect("/dashboard", 303)
      },
    )

export const tunnelRouter = tunnelRoutes({
  dir: dataDir,
  enabled: () => isLocal(env.NODE_ENV) && Boolean(org.tunnel.host),
  open: openLink,
  owners,
  signIn: signInAs,
})
