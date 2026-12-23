import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

// The routers' auth refuses Better Auth's default secret under NODE_ENV=production, which CI's build step sets. Set before the router loads.
process.env.BETTER_AUTH_SECRET ||= "tunnel-test-secret-not-for-use-anywhere"
const { tunnelRoutes } = await import("../../../../../api/hono/src/routers/tunnel")
const { baseApp } = await import("../../../../../api/hono/src/lib/base-app")
const { onboardRoutes } = await import("../../../../../api/hono/src/routers/onboard")
const { setupApp } = await import("../../../../../api/hono/src/lib/setup/app")
const { org } = await import("../../../../../api/hono/src/lib/org")
const { mintLink } = await import("../../../../../api/hono/src/lib/tunnel-link")
const { env } = await import("../../../../../packages/env/dist/api-hono.mjs")

// Validated, the setting is a list; with validation skipped, as in CI, it is the raw comma-separated string.
const origins: unknown = env.HONO_TRUSTED_ORIGINS
const LOCAL = Array.isArray(origins) ? String(origins[0]) : String(origins).split(",")[0]!.trim()
const HOST = "spark.playground.localhost"
const TUNNEL = `http://${HOST}:13000`
const dir = mkdtempSync(join(tmpdir(), "tunnel-router-"))
afterAll(() => rmSync(dir, { force: true, recursive: true }))

// The env joins the tunnel's origin as it loads, so a test that names one here adds it by hand.
const trust = (value: unknown) => {
  ;(env as { HONO_TRUSTED_ORIGINS: unknown }).HONO_TRUSTED_ORIGINS = value
}

beforeEach(() => {
  org.tunnel.host = HOST
  trust([LOCAL, TUNNEL])
})
afterEach(() => {
  org.tunnel.host = undefined
  trust(origins)
})

const peer = {
  requestIP: () => ({ address: "127.0.0.1", family: "IPv4", port: 50000 }),
}

const world = (enabled = true, openMs = 0) => {
  const opened: [string, string | null][] = []
  const signedIn: string[] = []
  const app = tunnelRoutes({
    dir: () => dir,
    enabled: () => enabled,
    open: async (url, target) => {
      opened.push([url, target])
      await Bun.sleep(openMs)
      return 0
    },
    owners: async () => ["owner-1"],
    signIn: async (_c, id) => void signedIn.push(id),
  })
  return { app, opened, signedIn }
}

type App = ReturnType<typeof world>["app"]
const post = (app: App, path: string, origin: string, token?: string) =>
  app.request(
    `http://127.0.0.1${path}`,
    {
      body: token === undefined ? undefined : new URLSearchParams({ token }),
      headers: { origin },
      method: "POST",
    },
    peer,
  )

describe("POST /send-link", () => {
  test("opens a link on this machine for its own web origin, once a minute", async () => {
    const { app, opened } = world()
    expect((await post(app, "/send-link", LOCAL)).status).toBe(200)
    expect(opened[0]![0]).toStartWith(`${LOCAL}/api/v1/tunnel/sign-in#token=`)
    expect(opened[0]![1]).toBeNull()
    expect((await post(app, "/send-link", LOCAL)).status).toBe(429)
    expect(opened).toHaveLength(1)
  })

  test("opens a link on the far machine for the tunnel's own origin", async () => {
    const { app, opened } = world()
    expect((await post(app, "/send-link", TUNNEL)).status).toBe(200)
    expect(opened[0]![0]).toStartWith(`${TUNNEL}/api/v1/tunnel/sign-in#token=`)
    expect(opened[0]![1]).toBe(org.tunnel.target)
  })

  test("refuses another Origin, and opens nothing", async () => {
    const { app, opened } = world()
    for (const origin of ["http://evil.localhost", `https://${HOST}`, `http://${HOST}`])
      expect((await post(app, "/send-link", origin)).status).toBe(403)
    expect(opened).toEqual([])
  })

  // Bun ends an idle request 4 s into a 1 s limit
  test("waits for an opener that takes longer than the server lets a request idle", async () => {
    const { app } = world(true, 5_000)
    const server = Bun.serve({ fetch: app.fetch, hostname: "127.0.0.1", idleTimeout: 1, port: 0 })
    try {
      const res = await fetch(`http://127.0.0.1:${server.port}/send-link`, {
        headers: { origin: LOCAL },
        method: "POST",
      })
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ data: { opened: true } })
    } finally {
      await server.stop(true)
    }
  }, 15_000)

  test("is not there with no tunnel set", async () => {
    const { app, opened } = world(false)
    expect((await post(app, "/send-link", LOCAL)).status).toBe(404)
    expect(opened).toEqual([])
  })
})

describe("/sign-in", () => {
  test("the page holds no token and writes nothing", async () => {
    const { app, signedIn } = world()
    const res = await app.request("http://127.0.0.1/sign-in")
    expect(res.status).toBe(200)
    expect(await res.text()).toContain("location.hash")
    expect(signedIn).toEqual([])
  })

  test("the page's form signs in with the Origin a browser posts under the page's referrer rule", async () => {
    const { app, signedIn } = world()
    const served = baseApp().route("/", app) as unknown as App
    const page = await served.request("http://127.0.0.1/sign-in")
    // the Fetch standard: no-referrer sends a form's post with Origin null, same-origin sends the page's own
    const origin = page.headers.get("referrer-policy") === "same-origin" ? LOCAL : "null"
    const answer = await post(served, "/sign-in", origin, mintLink(dir))
    expect([answer.status, answer.headers.get("location")]).toEqual([303, "/dashboard"])
    expect(signedIn).toEqual(["owner-1"])
  })

  test("signs in once with the link, then refuses it", async () => {
    const { app, signedIn } = world()
    const token = mintLink(dir)
    const first = await post(app, "/sign-in", LOCAL, token)
    expect(first.status).toBe(303)
    expect(first.headers.get("location")).toBe("/dashboard")
    expect((await post(app, "/sign-in", LOCAL, token)).status).toBe(403)
    expect(signedIn).toEqual(["owner-1"])
  })

  test("refuses no link, a made-up one, an expired one and another Origin", async () => {
    const { app, signedIn } = world()
    const expired = mintLink(dir, 0)
    for (const token of [undefined, "a".repeat(43), expired]) {
      expect((await post(app, "/sign-in", LOCAL, token)).status).toBe(403)
    }
    expect((await post(app, "/sign-in", "http://evil.localhost", mintLink(dir))).status).toBe(403)
    expect(signedIn).toEqual([])
  })
})

const onboard = (owners: string[]) => {
  const signedIn: string[] = []
  const app = onboardRoutes({
    createOwner: async () => "owner-new",
    enabled: () => true,
    owners: async () => owners,
    signIn: async (_c, id) => void signedIn.push(id),
  })
  const call = (path: string, headers: Record<string, string> = {}) =>
    app.request(
      `http://127.0.0.1${path}`,
      { headers: { origin: LOCAL, ...headers }, method: "POST" },
      peer,
    )
  return { call, signedIn }
}

describe("passwordless sign-in while a tunnel is set", () => {
  test("is refused for the owner, even with Host localhost and a trusted Origin", async () => {
    const { call, signedIn } = onboard(["owner-1"])
    for (const path of ["/sign-in", "/finish"]) {
      const res = await call(path, { host: "localhost:14000" })
      expect(res.status).toBe(403)
      expect((await res.json()).error.code).toBe("SIGN_IN_LINK_ONLY")
    }
    expect(signedIn).toEqual([])
  })

  test("makes no first owner either", async () => {
    const { call, signedIn } = onboard([])
    for (const path of ["/sign-in", "/finish"]) expect((await call(path)).status).toBe(403)
    expect(signedIn).toEqual([])
  })

  test("is as before with no tunnel set", async () => {
    org.tunnel.host = undefined
    const { call, signedIn } = onboard(["owner-1"])
    expect((await call("/sign-in", { host: HOST })).status).toBe(200)
    expect((await call("/finish")).status).toBe(200)
    expect(signedIn).toEqual(["owner-1", "owner-1"])
  })
})

describe("first run's setup routes", () => {
  const setup = () => setupApp(async () => {})
  const NAMES: Record<string, string>[] = [
    { host: HOST },
    { host: `${HOST}:13000` },
    { host: `api.${HOST}:14000` },
    { host: "spark.api.playground.localhost" },
    { host: `api.${HOST}` },
    { host: "localhost", "x-forwarded-host": `${HOST}:13000` },
  ]

  test.each(NAMES)("refuse the tunnel's name: %o", async (headers) => {
    for (const [path, method] of [
      ["/api/v1/onboard/checks", "GET"],
      ["/api/v1/onboard/fix/database", "GET"],
      ["/api/v1/onboard/fix/database", "POST"],
      ["/api/setup/container", "POST"],
    ] as const) {
      const res = await setup().request(
        `http://127.0.0.1${path}`,
        { headers: { origin: LOCAL, ...headers }, method },
        peer,
      )
      expect(res.status).toBe(403)
    }
  })

  test("take this machine's own name as before", async () => {
    const res = await setup().request(
      "http://127.0.0.1/api/v1/onboard/fix/database",
      { headers: { host: "playground.localhost" } },
      peer,
    )
    expect(res.status).toBe(200)
  })
})
