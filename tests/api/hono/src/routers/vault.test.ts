import { afterEach, describe, expect, spyOn, test } from "bun:test"

// The router's auth refuses Better Auth's default secret under NODE_ENV=production, which CI's build step sets; any secret serves these requests. Set before the router loads.
process.env.BETTER_AUTH_SECRET ||= "vault-router-test-secret-not-for-use-anywhere"
const { lockedCopyRouter } = await import("../../../../../api/hono/src/routers/locked-copy")
const { vaultRouter } = await import("../../../../../api/hono/src/routers/vault")
const { RELAY_GETS, RELAY_WRITES } = await import("../../../../../api/hono/src/lib/relay/protocol")
const { Hono } = await import("../../../../../api/hono/node_modules/hono")
const { errorHandler } = await import("../../../../../api/hono/src/lib/error")
const { site } = await import("../../../../../packages/config/src/site")
const { env } = await import("../../../../../packages/env/dist/api-hono.mjs")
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
const peer = { requestIP: () => ({ address: "127.0.0.1", family: "IPv4", port: 50000 }) }
const app = new Hono().route("/vault", vaultRouter).route("/locked-copy", lockedCopyRouter)
app.onError(errorHandler as never)
const get = (path: string) => app.request(`http://127.0.0.1${path}`)
const post = (path: string, body: object, origin = trusted()) =>
  app.request(
    `http://127.0.0.1${path}`,
    {
      body: JSON.stringify(body),
      headers: { "content-type": "application/json", origin },
      method: "POST",
    },
    peer,
  )
const signedIn = (role: string, email = "someone@made-up.example") =>
  spyOn(auth.api, "getSession").mockImplementation((async (options: {
    returnHeaders?: boolean
  }) => {
    const session = {
      session: { id: "s-vault", userId: `u-${role}` },
      user: { banned: false, email, id: `u-${role}`, role },
    }
    return options.returnHeaders ? { headers: new Headers(), response: session } : session
  }) as never)

const live = process.env.PLAYGROUND_LIVE_READS
let spy: { mockRestore: () => void } | null = null
afterEach(() => {
  spy?.mockRestore()
  spy = null
  if (live === undefined) delete process.env.PLAYGROUND_LIVE_READS
  else process.env.PLAYGROUND_LIVE_READS = live
})

const ITEM = { account: "taylor", service: "playground-atlas-maps" }
const DETAILS = {
  folder: "Shared",
  kind: "key",
  login: "",
  name: "Atlas maps",
  notes: "",
  website: "",
}

describe("the Vault's routes", () => {
  test("on a real computer's set-up an agent's sign-in gets 403 on both lists, on Show and on a save", async () => {
    process.env.PLAYGROUND_LIVE_READS = "true"
    spy = signedIn("owner", site.agent.email)
    const answers = [
      await get("/vault"),
      await get("/locked-copy"),
      await post("/vault/reveal", ITEM),
      await post("/vault/details", { ...ITEM, ...DETAILS }),
    ]
    expect(answers.map(({ status }) => status)).toEqual([403, 403, 403, 403])
  })

  test("nothing a request carries makes a real computer count as made-up data", async () => {
    process.env.PLAYGROUND_LIVE_READS = "true"
    spy = signedIn("owner", site.agent.email)
    const headers = { "x-dashboard": "fixture", "x-playground-fixture": "shipped" }
    const url = "http://127.0.0.1/vault?dashboard=fixture&PLAYGROUND_FIXTURE=shipped"
    expect((await app.request(url, { headers })).status).toBe(403)
  })

  test("on made-up data an agent's sign-in can drive the page", async () => {
    spy = signedIn("owner", site.agent.email)
    const list = await get("/vault")
    expect(list.status).toBe(200)
    expect((await list.json()).data.items).toContainEqual(expect.objectContaining(ITEM))
    const shown = await post("/vault/reveal", ITEM)
    expect(await shown.json()).toEqual({ data: { value: "made-up-value-one" } })
    for (const { headers } of [list, shown]) expect(headers.get("cache-control")).toBe("no-store")
  })

  test("turn away no session, a lower rung and another origin", async () => {
    expect((await get("/vault")).status).toBe(401)
    expect((await post("/vault/reveal", ITEM)).status).toBe(401)
    spy = signedIn("admin")
    expect((await get("/vault")).status).toBe(403)
    expect((await post("/vault/reveal", ITEM)).status).toBe(403)
    spy.mockRestore()
    spy = signedIn("owner")
    expect((await post("/vault/reveal", ITEM, "http://evil.localhost")).status).toBe(403)
  })

  test("are carried by no relay list", () => {
    const routes: string[] = [...RELAY_GETS, ...RELAY_WRITES]
    expect(routes.filter((route) => route.includes("vault"))).toEqual([])
  })

  test("a refused form names its field and no word of what was typed", async () => {
    spy = signedIn("owner")
    const typed = "made-up-password-in-the-wrong-field"
    for (const [path, body, field] of [
      ["details", { ...ITEM, ...DETAILS, website: typed }, "website"],
      ["details", { ...ITEM, ...DETAILS, website: `javascript:${typed}` }, "website"],
      ["details", { ...ITEM, ...DETAILS, kind: typed }, "kind"],
      ["details", { ...ITEM, ...DETAILS, [typed]: typed }, ""],
      ["reveal", { ...ITEM, [typed]: typed }, ""],
    ] as const) {
      const answer = await post(`/vault/${path}`, body)
      const text = await answer.text()
      expect([answer.status, text.includes(typed)]).toEqual([400, false])
      expect(text).toContain(field)
    }
  })
})
