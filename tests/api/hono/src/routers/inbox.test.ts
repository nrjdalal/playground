import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { join } from "node:path"

// The router's auth refuses Better Auth's default secret under NODE_ENV=production, which CI's build step sets; any secret serves requests that carry no session. Set before the router loads.
process.env.BETTER_AUTH_SECRET ||= "inbox-router-test-secret-not-for-use-anywhere"
const { inboxRouter } = await import("../../../../../api/hono/src/routers/inbox")
const { env } = await import("../../../../../packages/env/dist/api-hono.mjs")
const { refuseAgent } = await import("../../../../../api/hono/src/middlewares/dashboard")
const { refuseAgentOffFixture } = await import("../../../../../api/hono/src/middlewares/agent")
const { site } = await import("../../../../../packages/config/src/site")
const store = await import("../../../../../api/hono/src/lib/dashboard/inbox")
const { baseApp } = await import("../../../../../api/hono/src/lib/base-app")
// Resolved from the API's own source, so the test holds the same auth instance the middlewares do.
const { auth } = await import(
  Bun.resolveSync(
    "@packages/auth",
    new URL("../../../../../api/hono/src", import.meta.url).pathname,
  )
)

// Validated, the setting is a list; with validation skipped, as in CI, it is the raw comma-separated string.
const trusted = (): string => {
  const origins: unknown = env.HONO_TRUSTED_ORIGINS
  return Array.isArray(origins) ? String(origins[0]) : String(origins).split(",")[0]!.trim()
}

// Stands in for the Bun server hono/bun reads the peer from; with none, the peer is unknown.
const peer = (address: string) => ({
  requestIP: () => ({ address, family: address.includes(":") ? "IPv6" : "IPv4", port: 50000 }),
})

// The router on its own, at its own root (the API mounts it at /api/v1/inbox).
const answer = (headers: Record<string, string>, server?: ReturnType<typeof peer>) =>
  inboxRouter.request(
    "http://127.0.0.1/0b9c6f1e-1111-4111-8111-000000000001/answer",
    {
      body: JSON.stringify({ action: "approve" }),
      headers: { "content-type": "application/json", ...headers },
      method: "POST",
    },
    server,
  )

describe("the inbox routes", () => {
  test("the list turns away a request with no session", async () => {
    expect((await inboxRouter.request("http://127.0.0.1/")).status).toBe(401)
  })

  test("an answer from any origin but the dashboard's own is refused before the session is read", async () => {
    expect((await answer({}, peer("127.0.0.1"))).status).toBe(403)
    expect((await answer({ origin: "http://evil.localhost" }, peer("127.0.0.1"))).status).toBe(403)
  })

  test("an answer from another machine is refused, and so is one whose peer cannot be read", async () => {
    const refused = await answer({ origin: trusted() }, peer("192.168.1.20"))
    expect(refused.status).toBe(403)
    expect(await refused.text()).toContain("this machine only")
    expect((await answer({ origin: trusted() })).status).toBe(403)
  })

  test("an answer from the dashboard's own page on this machine still needs a session", async () => {
    expect((await answer({ origin: trusted() }, peer("127.0.0.1"))).status).toBe(401)
    expect((await answer({ origin: trusted() }, peer("::ffff:127.0.0.1"))).status).toBe(401)
    expect((await answer({ origin: trusted() }, peer("::1"))).status).toBe(401)
  })

  test("an answer past its cap is refused with a message naming the field and its bound, which the card shows (#2970)", async () => {
    const { invalidAnswer } = await import("../../../../../api/hono/src/routers/inbox")
    const { answerInputSchema } = await import("../../../../../api/hono/src/lib/dashboard/inbox")
    const source = await Bun.file(
      join(import.meta.dir, "../../../../../api/hono/src/routers/inbox.ts"),
    ).text()
    expect(source).toContain('sValidator("json", answerInputSchema, invalidAnswer)')
    // the route's validator hands its hook the schema's standard issues, as here
    const check = async (body: object) => {
      const result = await answerInputSchema["~standard"].validate(body)
      return () =>
        invalidAnswer(result.issues ? { error: result.issues, success: false } : { success: true })
    }
    expect(await check({ action: "approve", note: "x".repeat(3001) })).toThrow(
      "note: Must be at most 3000 characters as sent, a line break or a quote counting twice",
    )
    expect(await check({ action: "approve", note: "x".repeat(3000) })).not.toThrow()
  })
})

describe("an unchanged list is not sent again (PG-4758)", () => {
  const app = baseApp().route("/api/v1/inbox", inboxRouter)
  // one read can renew both: the sign-in cookie, once a day, and the 5-minute copy of the session
  const cookies = [
    "session_token=made-up; Path=/; HttpOnly",
    "session_data=made-up; Path=/; HttpOnly",
  ]
  const spies: { mockRestore: () => void }[] = []
  afterEach(() => {
    for (const spy of spies.splice(0)) spy.mockRestore()
  })
  // signs that account in, its role the owner's unless named, with that list of made-up cards
  const as = (id: string | null, titles: string[] = [], role = "owner") => {
    for (const spy of spies.splice(0)) spy.mockRestore()
    const session = id && { session: { id, userId: id }, user: { banned: false, id, role } }
    spies.push(
      spyOn(auth.api, "getSession").mockImplementation((async (options: {
        returnHeaders?: boolean
      }) =>
        options.returnHeaders
          ? {
              headers: new Headers(cookies.map((cookie) => ["set-cookie", cookie])),
              response: session,
            }
          : session) as never),
      spyOn(store, "listItems").mockImplementation((async () => ({ items: titles })) as never),
    )
  }
  const read = (tag?: string) =>
    app.request(
      "http://127.0.0.1/api/v1/inbox",
      { headers: { origin: trusted(), ...(tag ? { "if-none-match": tag } : {}) } },
      peer("127.0.0.1"),
    )

  test("the second read is a 304 with no body, which the page may read and which keeps both cookies that a read can renew, and a changed list is a 200", async () => {
    as("first", ["one"])
    const first = await read()
    const tag = first.headers.get("etag")!
    expect([first.status, await first.json()]).toEqual([200, { data: { items: ["one"] } }])
    expect(first.headers.get("cache-control")).toBe("private, no-cache")
    const second = await read(tag)
    expect([second.status, await second.text()]).toEqual([304, ""])
    for (const name of [
      "access-control-allow-credentials",
      "access-control-allow-origin",
      "cache-control",
      "etag",
      "vary",
    ])
      expect([name, second.headers.get(name)]).toEqual([name, first.headers.get(name)!])
    expect(second.headers.getSetCookie()).toEqual(cookies)
    // a header that a read starts to send turns this red until its place on the 304 is decided
    expect([...first.headers.keys()].filter((name) => !second.headers.has(name))).toEqual([
      "access-control-expose-headers",
      "content-type",
      "ratelimit-limit",
      "ratelimit-policy",
      "ratelimit-remaining",
      "ratelimit-reset",
    ])
    as("first", ["one", "two"])
    const third = await read(tag)
    expect([third.status, await third.json()]).toEqual([200, { data: { items: ["one", "two"] } }])
  })

  test("the weak form a proxy makes of the tag is the same tag", async () => {
    as("first", ["one"])
    const tag = (await read()).headers.get("etag")!
    expect((await read(`W/${tag}`)).status).toBe(304)
  })

  test("a tag gives another account its own list or its refusal, and an ended session its refusal", async () => {
    as("first", ["one"])
    const tag = (await read()).headers.get("etag")!
    as("second", ["its own"])
    const other = await read(tag)
    expect([other.status, await other.json()]).toEqual([200, { data: { items: ["its own"] } }])
    as("third", ["one"], "member")
    expect((await read(tag)).status).toBe(403)
    as(null)
    const [ended, untagged] = [await read(tag), await read()]
    expect([ended.status, await ended.text()]).toEqual([401, await untagged.text()])
  })
})

describe("scheduling an item", () => {
  test("is a write, guarded like an answer, and takes the time alone", async () => {
    const schedule = (
      body: string,
      headers: Record<string, string>,
      server?: ReturnType<typeof peer>,
    ) =>
      inboxRouter.request(
        "http://127.0.0.1/0b9c6f1e-1111-4111-8111-000000000001/schedule",
        { body, headers: { "content-type": "application/json", ...headers }, method: "POST" },
        server,
      )
    const at = JSON.stringify({ at: "2026-10-08T09:00:00.000Z" })
    expect(
      (await schedule(at, { origin: "http://evil.localhost" }, peer("127.0.0.1"))).status,
    ).toBe(403)
    expect((await schedule(at, { origin: trusted() }, peer("192.168.1.20"))).status).toBe(403)
    expect((await schedule(at, { origin: trusted() }, peer("127.0.0.1"))).status).toBe(401)
    // validation runs once the write guards pass, so an unauthenticated call stops at 401, not 400
    expect(
      (await schedule(JSON.stringify({ until: at }), { origin: trusted() }, peer("127.0.0.1")))
        .status,
    ).toBe(401)
  })
})

describe("pinning an item (PG-3362)", () => {
  test("is a write, guarded like an answer, and takes pinned alone", async () => {
    const pin = (body: string, headers: Record<string, string>, server?: ReturnType<typeof peer>) =>
      inboxRouter.request(
        "http://127.0.0.1/0b9c6f1e-1111-4111-8111-000000000001/pin",
        { body, headers: { "content-type": "application/json", ...headers }, method: "POST" },
        server,
      )
    const body = JSON.stringify({ pinned: true })
    expect((await pin(body, {}, peer("127.0.0.1"))).status).toBe(403)
    expect((await pin(body, { origin: "http://evil.localhost" }, peer("127.0.0.1"))).status).toBe(
      403,
    )
    expect((await pin(body, { origin: trusted() }, peer("192.168.1.20"))).status).toBe(403)
    expect((await pin(body, { origin: trusted() })).status).toBe(403)
    expect((await pin(body, { origin: trusted() }, peer("127.0.0.1"))).status).toBe(401)
    // validation runs once the write guards pass, so an unauthenticated call stops at 401, not 400
    expect(
      (await pin(JSON.stringify({ pinned: "yes" }), { origin: trusted() }, peer("127.0.0.1")))
        .status,
    ).toBe(401)
    const source = await Bun.file(
      join(import.meta.dir, "../../../../../api/hono/src/routers/inbox.ts"),
    ).text()
    expect(source).toContain('sValidator("json", pinInputSchema, invalid)')
    expect(source).toContain('by: "owner"')
  })
})

describe("a secret ask's Submit (PG-59)", () => {
  test("is a write, guarded like an answer, and no refusal echoes the value", async () => {
    const value = `made-up-secret-${crypto.randomUUID()}`
    const submit = (headers: Record<string, string>, server?: ReturnType<typeof peer>) =>
      inboxRouter.request(
        "http://127.0.0.1/0b9c6f1e-1111-4111-8111-000000000001/secret",
        {
          body: JSON.stringify({ value }),
          headers: { "content-type": "application/json", ...headers },
          method: "POST",
        },
        server,
      )
    const refusals = [
      await submit({ origin: "http://evil.localhost" }, peer("127.0.0.1")),
      await submit({ origin: trusted() }, peer("192.168.1.20")),
      await submit({ origin: trusted() }),
    ]
    for (const refused of refusals) {
      expect(refused.status).toBe(403)
      expect(await refused.text()).not.toContain(value)
    }
    const unsigned = await submit({ origin: trusted() }, peer("127.0.0.1"))
    expect(unsigned.status).toBe(401)
    expect(await unsigned.text()).not.toContain(value)
  })
})

describe("marking updates read", () => {
  test("is a write, guarded like an answer", async () => {
    const read = (headers: Record<string, string>, server?: ReturnType<typeof peer>) =>
      inboxRouter.request(
        "http://127.0.0.1/read",
        { body: "{}", headers: { "content-type": "application/json", ...headers }, method: "POST" },
        server,
      )
    expect((await read({ origin: "http://evil.localhost" }, peer("127.0.0.1"))).status).toBe(403)
    expect((await read({ origin: trusted() }, peer("192.168.1.20"))).status).toBe(403)
    expect((await read({ origin: trusted() }, peer("127.0.0.1"))).status).toBe(401)
  })
})

describe("an Approve the dashboard carries out: an accept, an apps change, a grant, a guard setting or an own account change (PG-658, PG-1090, PG-1162)", () => {
  // the same answer such a card's Approve posts; past every guard it runs the decision's step (stepOf), so each refusal below is one that runs nothing
  const approve = (headers: Record<string, string>, server?: ReturnType<typeof peer>) =>
    inboxRouter.request(
      "http://127.0.0.1/0b9c6f1e-1111-4111-8111-000000000658/answer",
      {
        body: JSON.stringify({ action: "approve", seen: "2026-11-03T20:00:00.000Z" }),
        headers: { "content-type": "application/json", ...headers },
        method: "POST",
      },
      server,
    )

  test("is refused without the dashboard's own origin", async () => {
    expect((await approve({}, peer("127.0.0.1"))).status).toBe(403)
    expect((await approve({ origin: "http://evil.localhost" }, peer("127.0.0.1"))).status).toBe(403)
  })

  test("is refused off loopback, and where the peer cannot be read", async () => {
    expect((await approve({ origin: trusted() }, peer("192.168.1.20"))).status).toBe(403)
    expect((await approve({ origin: trusted() })).status).toBe(403)
  })

  test("is refused with no session, so only the signed-in owner's click reaches it", async () => {
    expect((await approve({ origin: trusted() }, peer("127.0.0.1"))).status).toBe(401)
  })

  test("a guard setting's or an own account change's Approve takes the same guards, and the route hands it this machine's data folder alone", async () => {
    const source = await Bun.file(
      join(import.meta.dir, "../../../../../api/hono/src/routers/inbox.ts"),
    ).text()
    expect(source).toContain("settingsData: dataDir(),")
    expect(source).toContain('import { dataDir } from "@/lib/sessions/paths"')
    expect((await approve({ origin: "http://evil.localhost" }, peer("127.0.0.1"))).status).toBe(403)
    expect((await approve({ origin: trusted() }, peer("192.168.1.20"))).status).toBe(403)
    expect((await approve({ origin: trusted() }, peer("127.0.0.1"))).status).toBe(401)
  })

  test("a clone's Approve takes the same guards, and the route hands it the CLI only on a stack that reads this machine (PG-2205)", async () => {
    const source = await Bun.file(
      join(import.meta.dir, "../../../../../api/hono/src/routers/inbox.ts"),
    ).text()
    expect(source).toContain("clone: readsLive() ? cloneRun() : undefined,")
    expect((await approve({}, peer("127.0.0.1"))).status).toBe(403)
    expect((await approve({ origin: "http://evil.localhost" }, peer("127.0.0.1"))).status).toBe(403)
    expect((await approve({ origin: trusted() }, peer("192.168.1.20"))).status).toBe(403)
    expect((await approve({ origin: trusted() }, peer("127.0.0.1"))).status).toBe(401)
  })

  // the one place pkexec is wired: a test or fixture stack reads no live machine, so no test reaches the password window on the owner's screen
  test("a root step's Approve gets pkexec only on a Linux stack that reads this machine (PG-2433)", async () => {
    const source = await Bun.file(
      join(import.meta.dir, "../../../../../api/hono/src/routers/inbox.ts"),
    ).text()
    expect(source).toContain('readsLive() && process.platform === "linux"')
    expect(source).toContain("? (argv, input) => runArgv(argv, ROOT_TIMEOUT_MS, input)")
    expect(source.match(/runArgv\(argv, ROOT_TIMEOUT_MS, input\)/g)).toHaveLength(1)
  })
})

describe("a secret's two routes refuse the agent sign-in (PG-1023)", () => {
  // the agent sign-in holds the owner rung, so each route that moves a secret carries refuseAgent after it
  test("Submit and Show each carry refuseAgent", () => {
    for (const path of ["/:id/secret", "/:id/reveal"]) {
      const handlers = inboxRouter.routes.filter(
        (route) => route.method === "POST" && route.path === path,
      )
      expect(handlers.map((route) => route.handler)).toContain(refuseAgent)
    }
  })

  test("refuseAgent turns away the agent's account with 403, and lets the owner's through", async () => {
    const { Hono } = await import("hono")
    const as = (email: string) =>
      new Hono<{ Variables: { user: { email: string } } }>()
        .use("/*", async (c, next) => {
          c.set("user", { email })
          await next()
        })
        .post("/reveal", refuseAgent, (c) => c.text("shown"))
        .request("http://127.0.0.1/reveal", { method: "POST" })
    const refused = await as(site.agent.email)
    expect(refused.status).toBe(403)
    expect(await refused.text()).toContain("owner's own click")
    expect(await (await as(site.owner.email)).text()).toBe("shown")
  })
})

describe("a reveal card's Show (PG-1023)", () => {
  const reveal = (headers: Record<string, string>, server?: ReturnType<typeof peer>) =>
    inboxRouter.request(
      "http://127.0.0.1/0b9c6f1e-1111-4111-8111-000000000001/reveal",
      { headers, method: "POST" },
      server,
    )

  test("is a write, refused off the dashboard's origin, off loopback, and with no session", async () => {
    expect((await reveal({}, peer("127.0.0.1"))).status).toBe(403)
    expect((await reveal({ origin: "http://evil.localhost" }, peer("127.0.0.1"))).status).toBe(403)
    expect((await reveal({ origin: trusted() }, peer("192.168.1.20"))).status).toBe(403)
    expect((await reveal({ origin: trusted() })).status).toBe(403)
    expect((await reveal({ origin: trusted() }, peer("127.0.0.1"))).status).toBe(401)
  })
})

describe("an Inbox answer refuses the agent sign-in off a fixture stack", () => {
  test("POST /:id/answer carries refuseAgentOffFixture", () => {
    const handlers = inboxRouter.routes
      .filter((route) => route.method === "POST" && route.path === "/:id/answer")
      .map((route) => route.handler)
    expect(handlers).toContain(refuseAgentOffFixture)
  })
})

// PG-2736: Plan holds a card on the Planned shelf and Move back clears it, one owner-rung write that takes the flag alone
describe("planning an item", () => {
  test("is a route, a write guarded like an answer, that takes planned alone", async () => {
    expect(inboxRouter.routes.some((r) => r.method === "POST" && r.path === "/:id/plan")).toBe(true)
    const plan = (
      body: string,
      headers: Record<string, string>,
      server?: ReturnType<typeof peer>,
    ) =>
      inboxRouter.request(
        "http://127.0.0.1/0b9c6f1e-1111-4111-8111-000000000001/plan",
        { body, headers: { "content-type": "application/json", ...headers }, method: "POST" },
        server,
      )
    const body = JSON.stringify({ planned: true })
    expect((await plan(body, { origin: "http://evil.localhost" }, peer("127.0.0.1"))).status).toBe(
      403,
    )
    expect((await plan(body, { origin: trusted() }, peer("192.168.1.20"))).status).toBe(403)
    expect((await plan(body, { origin: trusted() }, peer("127.0.0.1"))).status).toBe(401)
  })
})

describe("moving an item within its tab (PG-2737)", () => {
  test("is a write, guarded like an answer, and its route is mounted", async () => {
    const move = (headers: Record<string, string>, server?: ReturnType<typeof peer>) =>
      inboxRouter.request(
        "http://127.0.0.1/0b9c6f1e-1111-4111-8111-000000000001/move",
        {
          body: JSON.stringify({ order: ["0b9c6f1e-1111-4111-8111-000000000001"] }),
          headers: { "content-type": "application/json", ...headers },
          method: "POST",
        },
        server,
      )
    expect((await move({}, peer("127.0.0.1"))).status).toBe(403)
    expect((await move({ origin: "http://evil.localhost" }, peer("127.0.0.1"))).status).toBe(403)
    expect((await move({ origin: trusted() }, peer("192.168.1.20"))).status).toBe(403)
    expect((await move({ origin: trusted() })).status).toBe(403)
    expect((await move({ origin: trusted() }, peer("127.0.0.1"))).status).toBe(401)
    // the router's guards answer any path, so a 403 or 401 alone would pass with no route at all
    expect(
      inboxRouter.routes.some((route) => route.method === "POST" && route.path === "/:id/move"),
    ).toBe(true)
  })
})
