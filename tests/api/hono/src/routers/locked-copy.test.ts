import { afterEach, describe, expect, spyOn, test } from "bun:test"

// The router's auth refuses Better Auth's default secret under NODE_ENV=production, which CI's build step sets; any secret serves these requests. Set before the router loads.
process.env.BETTER_AUTH_SECRET ||= "locked-copy-router-test-secret-not-for-use-anywhere"
const { lockedCopyRouter } = await import("../../../../../api/hono/src/routers/locked-copy")
const agent = await import("../../../../../api/hono/src/middlewares/agent")
const { RELAY_GETS, RELAY_WRITES } = await import("../../../../../api/hono/src/lib/relay/protocol")
const { Hono } = await import("../../../../../api/hono/node_modules/hono")
const { errorHandler } = await import("../../../../../api/hono/src/lib/error")
const { env } = await import("../../../../../packages/env/dist/api-hono.mjs")
const { generateIdentity } =
  await import("../../../../../packages/settings/node_modules/age-encryption")
// Resolved from the API's own source, so the test holds the same auth instance the middlewares do.
const { auth } = await import(
  Bun.resolveSync(
    "@packages/auth",
    new globalThis.URL("../../../../../api/hono/src", import.meta.url).pathname,
  )
)

const trusted = (): string => {
  const origins: unknown = env.HONO_TRUSTED_ORIGINS
  return Array.isArray(origins) ? String(origins[0]) : String(origins).split(",")[0]!.trim()
}
const peer = (address: string) => ({
  requestIP: () => ({ address, family: "IPv4", port: 50000 }),
})
const app = new Hono().route("/api/v1/locked-copy", lockedCopyRouter)
app.onError(errorHandler as never)
const URL = "http://127.0.0.1/api/v1/locked-copy"
const post = (path: string, body: string, headers: Record<string, string> = {}) =>
  app.request(
    `${URL}${path}`,
    {
      body,
      headers: { "content-type": "application/json", origin: trusted(), ...headers },
      method: "POST",
    },
    peer("127.0.0.1"),
  )
const signedIn = (role: string) =>
  spyOn(auth.api, "getSession").mockImplementation((async (options: {
    returnHeaders?: boolean
  }) => {
    const session = {
      session: { id: "s-copy", userId: `u-${role}` },
      user: { banned: false, id: `u-${role}`, role },
    }
    return options.returnHeaders ? { headers: new Headers(), response: session } : session
  }) as never)

let spy: { mockRestore: () => void } | null = null
afterEach(() => {
  spy?.mockRestore()
  spy = null
})

describe("the locked copy's routes", () => {
  test("refuse the agent sign-in off a fixture stack on every path, reads included", () => {
    const every = lockedCopyRouter.routes.filter((r) => r.path === "/*").map((r) => r.handler)
    expect(every).toContain(agent.refuseAgentOffFixture)
    expect(every).toContain(agent.refuseAgentReadOffFixture)
  })

  test("are carried by no relay list", () => {
    expect(
      [...RELAY_GETS, ...RELAY_WRITES].filter((route) => route.includes("locked-copy")),
    ).toEqual([])
  })

  test("turn away no session, a lower rung and another origin", async () => {
    expect((await app.request(URL)).status).toBe(401)
    expect((await post("/lock", "{}")).status).toBe(401)
    expect((await post("/lock", "{}", { origin: "http://evil.localhost" })).status).toBe(403)
    spy = signedIn("admin")
    expect((await app.request(URL)).status).toBe(403)
    expect((await post("/prove", "{}")).status).toBe(403)
  })

  test("a recovery key sent by mistake is refused with no word of it, and no answer is kept by a cache", async () => {
    spy = signedIn("owner")
    const key = await generateIdentity()
    for (const [path, body] of [
      ["/lock", JSON.stringify({ recipient: key })],
      ["/lock", JSON.stringify({ [key]: key })],
      ["/prove", JSON.stringify({ fileKey: key, id: crypto.randomUUID() })],
      ["/prove", JSON.stringify({ fileKey: "0".repeat(32), id: key })],
      ["/prove", key],
    ] as const) {
      const answer = await post(path, body)
      expect(answer.status).toBe(400)
      expect(await answer.text()).not.toContain(key.slice(0, 30))
    }
    const read = await app.request(URL)
    expect(read.headers.get("cache-control")).toBe("no-store")
    // the key's file names this computer, and a stack that does not read it a made-up one
    expect((await read.json()).data.computer).toBe("made-up-computer")
  })
})
