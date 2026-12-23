import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { join } from "node:path"

// The router's auth refuses Better Auth's default secret under NODE_ENV=production, which CI's build step sets; any secret serves requests that carry no session. Set before the router loads.
process.env.BETTER_AUTH_SECRET ||= "sandbox-router-test-secret-not-for-use-anywhere"
const { sandboxBodySchema, sandboxLimiter, whatsappSandboxRouter } =
  await import("../../../../../api/hono/src/routers/whatsapp-sandbox")
const { Hono } = await import("../../../../../api/hono/node_modules/hono")
const { env } = await import("../../../../../packages/env/dist/api-hono.mjs")
const { relayAllowed } = await import("../../../../../api/hono/src/lib/relay/protocol")
const { importGraph, SRC } = await import("../import-graph")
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
  requestIP: () => ({ address, family: "IPv4", port: 50000 }),
})
const LOOPBACK = peer("127.0.0.1")

const post = (body: unknown, origin = trusted(), server?: ReturnType<typeof peer>) =>
  whatsappSandboxRouter.request(
    "http://127.0.0.1/",
    {
      body: JSON.stringify(body),
      headers: { "content-type": "application/json", origin },
      method: "POST",
    },
    server,
  )

// Stands in for Better Auth's session read: authMiddleware asks with returnHeaders and takes { headers, response }, requireConsoleRole asks without and takes the session.
const signedIn = (role: string, userId = `u-sandbox-${role}`) =>
  spyOn(auth.api, "getSession").mockImplementation((async (options: {
    returnHeaders?: boolean
  }) => {
    const session = {
      session: { id: "s-sandbox", userId },
      user: { banned: false, id: userId, role },
    }
    return options.returnHeaders ? { headers: new Headers(), response: session } : session
  }) as never)

let spy: { mockRestore: () => void } | null = null
afterEach(() => {
  spy?.mockRestore()
  spy = null
})

describe("the sandbox route's guards", () => {
  test("an untrusted origin is refused", async () => {
    spy = signedIn("owner")
    expect((await post({ kind: "open" }, "http://evil.localhost", LOOPBACK)).status).toBe(403)
  })

  test("another machine is refused, and so is a peer that cannot be read", async () => {
    spy = signedIn("owner")
    expect((await post({ kind: "open" }, trusted(), peer("192.168.1.20"))).status).toBe(403)
    expect((await post({ kind: "open" })).status).toBe(403)
  })

  test("no session is refused, and so is one below the owner rung", async () => {
    expect((await post({ kind: "open" }, trusted(), LOOPBACK)).status).toBe(401)
    spy = signedIn("admin")
    expect((await post({ kind: "open" }, trusted(), LOOPBACK)).status).toBe(403)
  })

  test("the 31st call in a minute is refused", async () => {
    const app = new Hono<{ Variables: { session: { userId: string } } }>()
      .use("*", async (c, next) => {
        c.set("session", { userId: "u-sandbox-limit" })
        await next()
      })
      .use("*", sandboxLimiter)
      .post("/", (c) => c.text("ok"))
    const statuses: number[] = []
    for (let i = 0; i < 31; i++) statuses.push((await app.request("/", { method: "POST" })).status)
    expect(statuses.slice(0, 30).every((status) => status === 200)).toBe(true)
    expect(statuses[30]).toBe(429)
    const handlers = whatsappSandboxRouter.routes
      .filter((r) => r.method === "POST")
      .map((r) => r.handler)
    expect(handlers).toContain(sandboxLimiter)
  })

  test("takes only its three acts, each with its own fields", () => {
    for (const body of [
      { kind: "open" },
      { kind: "reply", text: "1 #i1" },
      { kind: "reply", quote: "sim-out-1", text: "yes" },
      { kind: "vote", of: "sim-out-4", values: [] },
    ])
      expect(sandboxBodySchema.safeParse(body).success).toBe(true)
    for (const body of [
      {},
      { kind: "open", text: "hi" },
      { kind: "reply", text: "  " },
      { kind: "reply", text: "x".repeat(2001) },
      { kind: "vote", of: "", values: [] },
      { kind: "vote", of: "sim-out-4", values: Array.from({ length: 13 }, String) },
      { kind: "send", text: "hi" },
    ])
      expect(sandboxBodySchema.safeParse(body).success).toBe(false)
  })
})

describe("the sandbox route", () => {
  test("deals a fresh deck, takes an act on it, and answers 404 for a message it does not hold", async () => {
    spy = signedIn("owner")
    const send = async (body: unknown) => {
      const response = await post(body, trusted(), LOOPBACK)
      // a refusal is plain text here, since the app's error handler sits above the router
      const { data } = (response.ok ? await response.json() : { data: { lines: [] } }) as {
        data: { lines: { id: string; kind: string; text?: string }[] }
      }
      return { lines: data.lines, status: response.status }
    }
    const dealt = await send({ kind: "open" })
    expect(dealt.status).toBe(200)
    const poll = dealt.lines.find((line) => line.kind === "poll")!
    const voted = await send({ kind: "vote", of: poll.id, values: ["2. not now"] })
    expect(voted.lines.filter((line) => line.kind === "text").at(-1)!.text).toBe(
      "answered #i1: not now.",
    )
    expect((await send({ kind: "vote", of: "missing", values: [] })).status).toBe(404)
    // a second open starts over
    expect((await send({ kind: "open" })).lines).toHaveLength(dealt.lines.length)
  })

  test("reaches no WhatsApp client, linked device's keys or live ops-wa", () => {
    const { files, packages } = importGraph(join(SRC, "routers/whatsapp-sandbox.ts"))
    expect(packages.filter((name) => /baileys|sharp/i.test(name))).toEqual([])
    expect(
      files.filter((file) =>
        /ops-wa\/(cli|life|owner-run|photo|restore|server|votes)\.ts$/.test(file),
      ),
    ).toEqual([])
  })

  test("reaches nothing that answers a real card", () => {
    const answers = (entry: string) =>
      importGraph(join(SRC, entry)).files.filter((file) =>
        /^(lib\/dashboard\/(inbox|whatsapp-answer)|routers\/inbox)\.ts$/.test(file),
      )
    expect(answers("routers/whatsapp-sandbox.ts")).toEqual([])
    expect(answers("routers/inbox.ts")).toContain("lib/dashboard/inbox.ts")
  })

  test("reaches no live chat: neither the file that reads ops-wa's record nor the router that serves it", () => {
    const { files } = importGraph(join(SRC, "routers/whatsapp-sandbox.ts"))
    expect(files).not.toContain("lib/apps/whatsapp.ts")
    expect(files).not.toContain("routers/apps.ts")
  })

  test("the relay carries it from nowhere, and the hosted build does not mount it", () => {
    expect(relayAllowed("POST", "/api/v1/apps/whatsapp/sandbox")).toBe(false)
    expect(importGraph(join(SRC, "hosted.ts")).files).not.toContain("routers/whatsapp-sandbox.ts")
  })
})
