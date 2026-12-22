import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

// The router's auth refuses Better Auth's default secret under NODE_ENV=production, which CI's build step sets; any secret serves requests that carry no session. Set before the router loads.
process.env.BETTER_AUTH_SECRET ||= "apps-router-test-secret-not-for-use-anywhere"
const { appsRouter, deleteLimiter, orderBodySchema, orderLimiter, serveChatFile, servePreview } =
  await import("../../../../../api/hono/src/routers/apps")
const { readPreview } = await import("../../../../../api/hono/src/lib/apps/previews")
const { Hono } = await import("../../../../../api/hono/node_modules/hono")
const { env } = await import("../../../../../packages/env/dist/api-hono.mjs")
const { site } = await import("../../../../../packages/config/src/site")
const { relayAllowed } = await import("../../../../../api/hono/src/lib/relay/protocol")
const { importGraph, SRC } = await import("../import-graph")
const { agentReadRefusal, refuseAgentReadOffFixture } =
  await import("../../../../../api/hono/src/middlewares/agent")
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

// The router on its own, at its own root (the API mounts it at /api/v1/apps).
const request = (path: string) => appsRouter.request(`http://127.0.0.1${path}`)

const reorder = (headers: Record<string, string>, server?: ReturnType<typeof peer>) =>
  appsRouter.request(
    "http://127.0.0.1/plan/order",
    {
      body: JSON.stringify({ lanes: { easy: ["F2", "F3"] } }),
      headers: { "content-type": "application/json", ...headers },
      method: "POST",
    },
    server,
  )

// A page's delete, as the Pages tab sends it.
const remove = (name: string, headers: Record<string, string>, server?: ReturnType<typeof peer>) =>
  appsRouter.request(`http://127.0.0.1/previews/${name}`, { headers, method: "DELETE" }, server)

// Stands in for Better Auth's session read: authMiddleware asks with returnHeaders and takes { headers, response }, requireConsoleRole asks without and takes the session.
const signedIn = (role: string, email?: string) =>
  spyOn(auth.api, "getSession").mockImplementation((async (options: {
    returnHeaders?: boolean
  }) => {
    const session = {
      session: { id: "s-pages", userId: `u-${role}` },
      user: { banned: false, email, id: `u-${role}`, role },
    }
    return options.returnHeaders ? { headers: new Headers(), response: session } : session
  }) as never)

let spy: { mockRestore: () => void } | null = null
afterEach(() => {
  spy?.mockRestore()
  spy = null
})

describe("the apps routes", () => {
  test("every route turns away a request with no session", async () => {
    for (const path of [
      "/plan",
      "/previews",
      "/previews/spinner-preview.html",
      "/previews/spinner-preview.html?download=1",
      "/previews/sidebar-mock.pdf?download=1",
      "/usage",
      "/whatsapp/chat",
      "/whatsapp/files/photo.png",
    ]) {
      expect((await request(path)).status).toBe(401)
    }
  })

  test("a board order from any origin but the dashboard's own is refused before the session is read", async () => {
    expect((await reorder({}, peer("127.0.0.1"))).status).toBe(403)
    expect((await reorder({ origin: "http://evil.localhost" }, peer("127.0.0.1"))).status).toBe(403)
  })

  test("a board order from another machine is refused, and so is one whose peer cannot be read", async () => {
    expect((await reorder({ origin: trusted() }, peer("192.168.1.20"))).status).toBe(403)
    expect((await reorder({ origin: trusted() })).status).toBe(403)
  })

  test("a board order from the dashboard's own page on this machine still needs a session", async () => {
    expect((await reorder({ origin: trusted() }, peer("127.0.0.1"))).status).toBe(401)
  })
})

describe("the page delete route", () => {
  // The owner's session is stubbed in the origin and machine cases, so each 403 can come only from guardWrites.
  test("refuses a request with no origin before the session is read", async () => {
    spy = signedIn("owner")
    expect((await remove("lookup.html", {}, peer("127.0.0.1"))).status).toBe(403)
  })

  test("refuses an untrusted origin before the session is read", async () => {
    spy = signedIn("owner")
    const at = { origin: "http://evil.localhost" }
    expect((await remove("lookup.html", at, peer("127.0.0.1"))).status).toBe(403)
  })

  test("refuses a request from another machine before the session is read", async () => {
    spy = signedIn("owner")
    expect((await remove("lookup.html", { origin: trusted() }, peer("192.168.1.20"))).status).toBe(
      403,
    )
  })

  test("refuses a request whose peer cannot be read", async () => {
    spy = signedIn("owner")
    expect((await remove("lookup.html", { origin: trusted() })).status).toBe(403)
  })

  test("refuses a request with no session", async () => {
    expect((await remove("lookup.html", { origin: trusted() }, peer("127.0.0.1"))).status).toBe(401)
  })

  test("refuses a session below the owner rung", async () => {
    spy = signedIn("admin")
    expect((await remove("lookup.html", { origin: trusted() }, peer("127.0.0.1"))).status).toBe(403)
  })

  test("the route passes its limiter, behind the router's guards", () => {
    const handlers = appsRouter.routes
      .filter((r) => r.method === "DELETE" && r.path === "/previews/:name")
      .map((r) => r.handler)
    expect(handlers).toContain(deleteLimiter)
  })

  test("the owner deletes a page pages.jsonl names, and a name that names no page is a 404 that leaves every file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dashboard-previews-delete-"))
    const saved = {
      dir: process.env.PLAYGROUND_PREVIEWS_DIR,
      live: process.env.PLAYGROUND_LIVE_READS,
    }
    try {
      Object.assign(process.env, { PLAYGROUND_LIVE_READS: "1", PLAYGROUND_PREVIEWS_DIR: dir })
      writeFileSync(join(dir, "lookup.html"), "<p>hi</p>")
      writeFileSync(join(dir, "lookup.txt"), "Lookup\n")
      writeFileSync(join(dir, "shot.html"), "<p>not kept</p>")
      writeFileSync(
        join(dir, "pages.jsonl"),
        `${JSON.stringify({ at: "2026-11-03T10:00:00.000Z", by: "planner", file: "lookup.html", for: null, title: "Lookup" })}\n`,
      )
      spy = signedIn("owner")
      const at = { origin: trusted() }
      for (const name of ["shot.html", "missing.html", "..%2Flookup.html", "lookup.txt"]) {
        expect((await remove(name, at, peer("127.0.0.1"))).status).toBe(404)
      }
      expect(existsSync(join(dir, "shot.html"))).toBe(true)
      const deleted = await remove("lookup.html", at, peer("127.0.0.1"))
      expect(deleted.status).toBe(200)
      expect(await deleted.json()).toEqual({ data: { name: "lookup.html" } })
      expect(existsSync(join(dir, "lookup.html"))).toBe(false)
      expect(existsSync(join(dir, "lookup.txt"))).toBe(false)
      expect((await remove("lookup.html", at, peer("127.0.0.1"))).status).toBe(404)
    } finally {
      for (const [key, value] of [
        ["PLAYGROUND_PREVIEWS_DIR", saved.dir],
        ["PLAYGROUND_LIVE_READS", saved.live],
      ] as const) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  })

  test("the owner's ?download saves a page under its title through the router, and without it the page shows inline (#821)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dashboard-previews-route-download-"))
    const saved = {
      dir: process.env.PLAYGROUND_PREVIEWS_DIR,
      live: process.env.PLAYGROUND_LIVE_READS,
    }
    try {
      Object.assign(process.env, { PLAYGROUND_LIVE_READS: "1", PLAYGROUND_PREVIEWS_DIR: dir })
      writeFileSync(join(dir, "lookup.html"), "<p>hi</p>")
      writeFileSync(
        join(dir, "pages.jsonl"),
        `${JSON.stringify({ at: "2026-11-03T10:00:00.000Z", by: "planner", file: "lookup.html", for: null, title: "Lookup: weekly" })}\n`,
      )
      spy = signedIn("owner")
      const download = await request("/previews/lookup.html?download=1")
      expect(download.status).toBe(200)
      expect(download.headers.get("content-disposition")).toBe(
        "attachment; filename=\"Lookup weekly.html\"; filename*=UTF-8''Lookup%20weekly.html",
      )
      const shown = await request("/previews/lookup.html")
      expect(shown.status).toBe(200)
      expect(shown.headers.get("content-disposition")).toBe("inline")
    } finally {
      for (const [key, value] of [
        ["PLAYGROUND_PREVIEWS_DIR", saved.dir],
        ["PLAYGROUND_LIVE_READS", saved.live],
      ] as const) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
      rmSync(dir, { force: true, recursive: true })
    }
  })
})

describe("the order route's own checks", () => {
  test("the route passes its limiter, behind the router's guards", () => {
    const handlers = appsRouter.routes
      .filter((r) => r.method === "POST" && r.path === "/plan/order")
      .map((r) => r.handler)
    expect(handlers).toContain(orderLimiter)
  })

  test("lets one person reorder 30 times a minute and refuses the 31st", async () => {
    const app = new Hono<{ Variables: { session: { userId: string } } }>()
      .use("*", async (c, next) => {
        c.set("session", { userId: "u-order" })
        await next()
      })
      .use("*", orderLimiter)
      .post("/", (c) => c.text("ok"))
    const statuses: number[] = []
    for (let i = 0; i < 31; i++) statuses.push((await app.request("/", { method: "POST" })).status)
    expect(statuses.slice(0, 30).every((status) => status === 200)).toBe(true)
    expect(statuses[30]).toBe(429)
  })

  test("takes only lanes of item ids, each id once", () => {
    expect(orderBodySchema.safeParse({ lanes: { easy: ["F2"], hard: [] } }).success).toBe(true)
    for (const body of [
      { lanes: { easy: ["F2"], medium: ["F2"] } },
      { lanes: { easy: ["F2", "F2"] } },
      { lanes: { easy: [""] } },
      { lanes: { easy: "F2" } },
      { lanes: { easy: ["F2"] }, plan: {} },
      {},
    ]) {
      expect(orderBodySchema.safeParse(body).success).toBe(false)
    }
  })
})

describe("servePreview", () => {
  test("an HTML preview is served as a sandboxed page only the dashboard may frame, and a name that finds nothing is a 404", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dashboard-previews-serve-"))
    try {
      writeFileSync(join(dir, "spin.html"), "<p>hi</p>")
      const origins = ["https://playground.localhost"]
      const response = await servePreview("spin.html", (name) => readPreview(name, dir), origins)
      expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8")
      expect(response.headers.get("x-content-type-options")).toBe("nosniff")
      expect(response.headers.get("content-security-policy")).toStartWith(
        "sandbox allow-scripts; default-src 'none'",
      )
      expect(response.headers.get("content-security-policy")).toContain(
        `frame-ancestors ${origins[0]}`,
      )
      expect(await response.text()).toBe("<p>hi</p>")
      for (const name of ["missing.png", "../spin.html", "spin.txt"]) {
        const gone = await servePreview(name, (n) => readPreview(n, dir), origins).catch(
          (thrown: { status: number }) => thrown,
        )
        expect(gone).toMatchObject({ status: 404 })
      }
    } finally {
      rmSync(dir, { force: true, recursive: true })
    }
  })

  test("with download a file saves under the name it gives, and a name outside the folder is a 404 that asks for no name (#783)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dashboard-previews-download-"))
    const outside = mkdtempSync(join(tmpdir(), "dashboard-previews-outside-"))
    try {
      writeFileSync(join(dir, "spin.html"), "<p>hi</p>")
      writeFileSync(join(dir, "spin.pdf"), "%PDF-1.4\n%%EOF\n")
      writeFileSync(join(outside, "secret.pdf"), "%PDF-1.4\n%%EOF\n")
      const named: string[] = []
      const download = async (name: string) => {
        named.push(name)
        return name === "spin.pdf" ? "Spinner, both speeds.pdf" : "Spinner, both speeds.html"
      }
      const read = (name: string) => readPreview(name, dir)
      const page = await servePreview("spin.html", read, [], download)
      expect(page.headers.get("content-disposition")).toBe(
        "attachment; filename=\"Spinner, both speeds.html\"; filename*=UTF-8''Spinner%2C%20both%20speeds.html",
      )
      expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8")
      const pdf = await servePreview("spin.pdf", read, [], download)
      expect(pdf.headers.get("content-type")).toBe("application/pdf")
      expect(pdf.headers.get("content-disposition")).toStartWith(
        'attachment; filename="Spinner, both speeds.pdf"',
      )
      expect(named).toEqual(["spin.html", "spin.pdf"])
      const outsideName = `../${outside.split("/").at(-1)}/secret.pdf`
      for (const name of [outsideName, "../spin.pdf", `${outside}/secret.pdf`]) {
        const gone = await servePreview(name, read, [], download).catch(
          (thrown: { status: number }) => thrown,
        )
        expect(gone).toMatchObject({ status: 404 })
      }
      expect(named).toEqual(["spin.html", "spin.pdf"])
    } finally {
      rmSync(dir, { force: true, recursive: true })
      rmSync(outside, { force: true, recursive: true })
    }
  })
})

describe("the WhatsApp chat route", () => {
  test("the owner reads the fixture's made-up chat, oldest first, and nothing is cached", async () => {
    spy = signedIn("owner", site.owner.email)
    const response = await request("/whatsapp/chat")
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const { data } = (await response.json()) as { data: { lines: { at: string; id: string }[] } }
    expect(data.lines.length).toBeGreaterThan(0)
    const times = data.lines.map((line) => Date.parse(line.at))
    expect(times).toEqual(times.toSorted((a, b) => a - b))
  })

  test("since keeps the lines after it", async () => {
    spy = signedIn("owner", site.owner.email)
    const all = (await (await request("/whatsapp/chat")).json()) as {
      data: { lines: { at: string }[] }
    }
    const since = all.data.lines.at(-2)!.at
    const after = (await (
      await request(`/whatsapp/chat?since=${encodeURIComponent(since)}`)
    ).json()) as { data: { lines: { at: string }[] } }
    expect(after.data.lines).toEqual(all.data.lines.slice(-1))
  })

  test("a since that is not a time is refused", async () => {
    spy = signedIn("owner", site.owner.email)
    expect((await request("/whatsapp/chat?since=yesterday")).status).toBe(400)
  })

  test("the agent sign-in reads a fixture stack's made-up chat and is refused on a live or a person's stack, and the owner reads on each", async () => {
    spy = signedIn("owner", site.agent.email)
    expect((await request("/whatsapp/chat")).status).toBe(200)
    const sources = {
      fixture: { file: null, kind: "fixture", rule: "test" },
      live: { kind: "live", rule: "live-branch" },
      own: { kind: "live", rule: "own" },
    } as const
    const as = (email: string, source: keyof typeof sources) =>
      new Hono<{ Variables: { user: { email: string } } }>()
        .use("/*", async (c, next) => {
          c.set("user", { email })
          await next()
        })
        .get(
          "/chat",
          agentReadRefusal(() => sources[source]),
          (c) => c.text("read"),
        )
        .request("http://127.0.0.1/chat")
    expect((await as(site.agent.email, "live")).status).toBe(403)
    expect((await as(site.agent.email, "own")).status).toBe(403)
    expect(await (await as(site.agent.email, "fixture")).text()).toBe("read")
    for (const source of ["fixture", "live", "own"] as const) {
      expect(await (await as(site.owner.email, source)).text(), source).toBe("read")
    }
  })

  test("the route carries the agent's read refusal", () => {
    const handlers = appsRouter.routes
      .filter((r) => r.method === "GET" && r.path === "/whatsapp/chat")
      .map((r) => r.handler)
    expect(handlers).toContain(refuseAgentReadOffFixture)
  })

  test("a session below the owner rung is refused", async () => {
    spy = signedIn("admin", site.owner.email)
    expect((await request("/whatsapp/chat")).status).toBe(403)
    expect((await request("/whatsapp/files/photo.png")).status).toBe(403)
  })
})

describe("the WhatsApp file route", () => {
  test("carries the chat's agent read refusal", () => {
    const handlers = appsRouter.routes
      .filter((r) => r.method === "GET" && r.path === "/whatsapp/files/:name")
      .map((r) => r.handler)
    expect(handlers).toContain(refuseAgentReadOffFixture)
  })

  test("answers 404 for a name the chat's folders do not hold, never cached", async () => {
    spy = signedIn("owner", site.owner.email)
    for (const name of ["missing.png", "page.svg", "..%2Fchat.jsonl"]) {
      const response = await request(`/whatsapp/files/${name}`)
      expect(response.status, name).toBe(404)
      expect(response.headers.get("cache-control"), name).toBe("no-store")
    }
  })

  test("serves an image inline and a PDF as a download, sandboxed, never sniffed or cached", async () => {
    const bytes = Uint8Array.from([1, 2, 3])
    const image = serveChatFile({ bytes, type: "image/png" })
    expect(new Uint8Array(await image.arrayBuffer())).toEqual(bytes)
    expect(Object.fromEntries(image.headers)).toEqual({
      "cache-control": "no-store",
      "content-disposition": "inline",
      "content-security-policy": "default-src 'none'; sandbox",
      "content-type": "image/png",
      "x-content-type-options": "nosniff",
    })
    const pdf = serveChatFile({ bytes, type: "application/pdf" })
    expect(pdf.headers.get("content-disposition")).toBe("attachment")
    expect(() => serveChatFile(null)).toThrow("No image or PDF by that name")
  })
})

describe("the WhatsApp routes stay on this machine", () => {
  test("the relay carries neither route", () => {
    for (const path of ["/api/v1/apps/whatsapp/chat", "/api/v1/apps/whatsapp/files/photo.png"]) {
      expect(relayAllowed("GET", path), path).toBe(false)
    }
  })

  test("the hosted build mounts neither: its entry reaches neither the apps router nor the WhatsApp reader", () => {
    const { files } = importGraph(join(SRC, "hosted.ts"))
    expect(files.filter((file) => /^(routers\/apps|lib\/apps\/whatsapp)\.ts$/.test(file))).toEqual(
      [],
    )
  })

  test("the routes reach no WhatsApp client, sender, bridge or socket server", () => {
    for (const entry of ["routers/apps.ts", "lib/apps/whatsapp.ts"]) {
      const { files, packages } = importGraph(join(SRC, entry))
      expect(
        packages.filter((name) => /baileys/i.test(name)),
        entry,
      ).toEqual([])
      expect(
        files.filter((file) => /ops-wa\/(bridge|cli|outbound|server)\.ts$/.test(file)),
        entry,
      ).toEqual([])
    }
    expect(importGraph(join(SRC, "lib/apps/whatsapp.ts")).files).toContain(
      "packages/scripts/src/ops-wa/chat.ts",
    )
  })
})
