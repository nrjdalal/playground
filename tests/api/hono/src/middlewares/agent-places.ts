// Run by agent.test.ts in a process of its own, signed in as the agent: what each place behind the two refusals answers, and what a plain route behind them does.
process.env.BETTER_AUTH_SECRET ||= "agent-places-test-secret-not-for-use-anywhere"
const { Hono } = await import("../../../../../api/hono/node_modules/hono")
const { errorHandler } = await import("../../../../../api/hono/src/lib/error")
const { refuseAgentOffFixture, refuseAgentReadOffFixture } =
  await import("../../../../../api/hono/src/middlewares/agent")
const { appsRouter } = await import("../../../../../api/hono/src/routers/apps")
const { dashboardRouter } = await import("../../../../../api/hono/src/routers/dashboard")
const { dispatcherRouter } = await import("../../../../../api/hono/src/routers/dispatcher")
const { inboxRouter } = await import("../../../../../api/hono/src/routers/inbox")
const { site } = await import("../../../../../packages/config/src/site")
const { env } = await import("../../../../../packages/env/dist/api-hono.mjs")
// Resolved from the API's own source, so this holds the same auth instance the middlewares do.
const { auth } = await import(
  Bun.resolveSync(
    "@packages/auth",
    new URL("../../../../../api/hono/src", import.meta.url).pathname,
  )
)

const user = { banned: false, email: site.agent.email, id: "u-agent", role: "owner" }
auth.api.getSession = async ({ returnHeaders }: { returnHeaders?: boolean }) => {
  const session = { session: { id: "s-agent", userId: user.id }, user }
  return returnHeaders ? { headers: new Headers(), response: session } : session
}

const app = new Hono()
  .route("/apps", appsRouter)
  .route("/dispatcher", dispatcherRouter)
  .route("/inbox", inboxRouter)
  .route("/dashboard", dashboardRouter)
app.onError(errorHandler as never)

const origins: unknown = env.HONO_TRUSTED_ORIGINS
const origin = Array.isArray(origins) ? String(origins[0]) : String(origins).split(",")[0]!.trim()
const peer = { requestIP: () => ({ address: "127.0.0.1", family: "IPv4", port: 50000 }) }
const ask = async (method: string, path: string) => {
  const headers = { "content-type": "application/json", origin }
  const body = method === "POST" ? "{}" : undefined
  const answer = await app.request(`http://127.0.0.1${path}`, { body, headers, method }, peer)
  return answer.status
}

export const places = async () => ({
  "a chat file": await ask("GET", "/apps/whatsapp/files/made-up"),
  "a message": await ask("POST", "/dashboard/messages"),
  "an Inbox answer": await ask("POST", "/inbox/made-up/answer"),
  "the chat": await ask("GET", "/apps/whatsapp/chat?since=made-up"),
  "the dispatcher": await ask("POST", "/dispatcher/switch"),
  "Update now": await ask("POST", "/dashboard/update-now"),
})

export const behind = async () => {
  const plain = new Hono<{ Variables: { user: typeof user } }>()
    .use("/*", async (c, next) => {
      c.set("user", user)
      await next()
    })
    .post("/write", refuseAgentOffFixture as never, (c) => c.text("done"))
    .get("/read", refuseAgentReadOffFixture as never, (c) => c.text("done"))
  return [
    (await plain.request("/read")).status,
    (await plain.request("/write", { method: "POST" })).status,
  ]
}
