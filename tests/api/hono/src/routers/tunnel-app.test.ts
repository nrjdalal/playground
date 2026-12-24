import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import { SQL } from "bun"

import { testContainerName } from "../../../../container"

const ROOT = resolve(import.meta.dir, "../../../../..")
const API = join(ROOT, "api/hono")
const MIGRATIONS = join(ROOT, "packages/db/drizzle")
const PASSWORD = crypto.randomUUID()

// Every route that answers a request with no session while a tunnel's name is set, and why. Any other route has to refuse with 401 or 403.
const OPEN: Record<string, string> = {
  "GET /": "names the version and the environment",
  "GET /api/auth/*": "Better Auth's own handler, its sign-in paths asked in tunnel-scenario.ts",
  "GET /api/auth/get-session": "says null with no session",
  "GET /api/docs": "the API reference page",
  "GET /api/docs/scalar.js": "the reference page's script",
  "GET /api/health": "up or down, and whether a tunnel is set, read before sign-in",
  "GET /api/health/ws": "the same health as a socket",
  "GET /api/openapi.json": "the API's shape, no data",
  "GET /api/v1/onboard/checks": "tells the sign-in page an owner exists",
  "GET /api/v1/tunnel/sign-in": "the page a one-time link opens",
  "POST /api/auth/*": "Better Auth's own handler, its sign-in paths asked in tunnel-scenario.ts",
  "POST /api/v1/tunnel/send-link": "opens a link on the asking machine's own screen",
}
// Each route whose feature is off here, so it answers 404.
const OFF: Record<string, string> = {
  "GET /api/waitlist": "the waitlist feature is off",
  "POST /api/agents/sign-in-as": "agent sign-in is off while a tunnel is set",
  "POST /api/waitlist": "the waitlist feature is off",
}

const dockerUp = (): boolean =>
  Bun.which("docker") !== null &&
  Bun.spawnSync(["docker", "info"], { stderr: "ignore", stdout: "ignore" }).exitCode === 0

describe.skipIf(!dockerUp())("the local API behind a tunnel", () => {
  const dir = mkdtempSync(join(tmpdir(), "tunnel-app-"))
  let container = ""
  let url = ""

  const run = async (env: Record<string, string>, scenario = "tunnel-scenario.ts") => {
    const child = Bun.spawnSync(
      ["bun", "-e", await Bun.file(join(import.meta.dir, scenario)).text()],
      {
        cwd: API,
        env: {
          HOME: process.env.HOME ?? "",
          PATH: process.env.PATH ?? "",
          AGENT_SIGNIN_ENABLED: "true",
          BETTER_AUTH_SECRET: "tunnel-test-secret",
          HONO_RATE_LIMIT: "1000",
          HONO_APP_URL: "https://made-up.api.playground.localhost",
          // set, so a checkout's .env cannot fill it in and the API binds its default
          HONO_HOSTNAME: "",
          HONO_TRUSTED_ORIGINS: "https://made-up.playground.localhost",
          LOCAL_APP: join(API, "src/index.ts"),
          NODE_ENV: "local",
          PLAYGROUND_FIXTURE: "shipped",
          PLAYGROUND_FIXTURE_DIR: join(dir, "fixture"),
          PORT: "0",
          POSTGRES_URL: url,
          ...env,
        },
        stderr: "pipe",
        stdout: "pipe",
        timeout: 30_000,
      },
    )
    const out = child.stdout.toString()
    expect(child.stderr.toString()).not.toContain("error:")
    return JSON.parse(out.trim().split("\n").at(-1)!)
  }

  beforeAll(async () => {
    container = Bun.spawnSync([
      "docker",
      "run",
      "-d",
      "--rm",
      "--name",
      testContainerName("routers-tunnel"),
      "-e",
      `POSTGRES_PASSWORD=${PASSWORD}`,
      "-p",
      "127.0.0.1::5432",
      "postgres:18-alpine",
    ])
      .stdout.toString()
      .trim()
    const port = Bun.spawnSync(["docker", "port", container, "5432/tcp"])
      .stdout.toString()
      .trim()
      .split(":")
      .at(-1)
    url = `postgres://postgres:${PASSWORD}@127.0.0.1:${port}/postgres`
    let sql = new SQL(url, { max: 1 })
    for (let i = 0; i < 60; i++) {
      try {
        sql = new SQL(url, { max: 1 })
        await sql`select 1`
        break
      } catch {
        await Bun.sleep(500)
      }
    }
    const journal = await Bun.file(join(MIGRATIONS, "meta/_journal.json")).json()
    for (const { tag } of journal.entries as { tag: string }[])
      for (const statement of (await Bun.file(join(MIGRATIONS, `${tag}.sql`)).text()).split(
        "--> statement-breakpoint",
      ))
        if (statement.trim()) await sql.unsafe(statement)
    await sql`insert into "user" (id, name, email, role) values ('owner', 'Owner', 'owner@example.com', 'owner')`
    await sql.close()
  }, 60_000)

  afterAll(() => {
    if (container)
      Bun.spawnSync(["docker", "rm", "-fv", container], { stderr: "ignore", stdout: "ignore" })
    rmSync(dir, { force: true, recursive: true })
  })

  // the cookie this machine's https address sets, the same with a tunnel set and with none
  const SECURE =
    "__Secure-made-up.session_token; Domain=.playground.localhost; HttpOnly; Path=/; SameSite=Lax; Secure"
  const PLAIN =
    "tunnel.session_token; Domain=spark.playground.localhost; HttpOnly; Path=/; SameSite=Lax"
  const REFUSED = { code: "FORBIDDEN", cookies: [], sessions: 0, status: 403 }

  test("with no tunnel set, signs in, a banned user gets no session, and the tunnel's origin and cookie mean nothing", async () => {
    const { kept, ...answers } = await run({})
    expect(kept).toStartWith("__Secure-made-up.session_token=")
    expect(answers).toEqual({
      agent: 302,
      agentAccounts: 0,
      agentRefused: Array(2).fill([403, "AGENT_LOGIN_FAILED"]),
      allowed: [null, null],
      bannedAgent: REFUSED,
      bannedPasswordless: REFUSED,
      bound: "127.0.0.1",
      cookies: [SECURE],
      linkRoute: 404,
      passwordless: 200,
      tunnelCookie: 401,
      tunnelOrigin: 403,
      tunnelSession: null,
      write: 200,
    })
  }, 60_000)

  test("takes the owner's write from the tunnel after the one-time link alone, on a cookie http keeps, refuses a banned user's link, and leaves this machine's sign-in as it was", async () => {
    const { kept } = await run({})
    expect(
      await run({ KEPT_COOKIE: kept, PLAYGROUND_TUNNEL_HOST: "spark.playground.localhost" }),
    ).toEqual({
      afterOwnSignOut: 401,
      afterSignOut: 401,
      agent: 404,
      agentFar: 404,
      allowed: Array(2).fill("http://spark.playground.localhost:13000"),
      bannedLink: REFUSED,
      bannedOwnLink: REFUSED,
      besideAnother: 200,
      bound: "127.0.0.1",
      cookies: [PLAIN],
      forged: 401,
      keptSession: "owner",
      keptWrite: 200,
      link: 303,
      linkAgain: 403,
      noCookie: 401,
      noLink: 403,
      otherAllowed: [],
      otherCookie: 401,
      otherCookieHere: 200,
      otherCookieHost: 401,
      otherCookieRender: null,
      otherCookieRewrite: 401,
      otherCookieSocket: "refused",
      otherOrigins: Array(7).fill(403),
      otherSockets: Array(7).fill("refused"),
      otherWaysIn: [false, false, false],
      ownCookies: [SECURE],
      ownLink: 303,
      ownSignOut: [SECURE],
      ownStillIn: 200,
      ownWrite: 200,
      passwordless: 403,
      passwordlessFar: 403,
      renders: ["owner", "owner"],
      rewrites: [200, 200],
      session: "owner",
      sessionCookies: [PLAIN.replace("session_token", "session_data")],
      signOut: [PLAIN],
      socket: "open",
      write: 200,
    })
  }, 90_000)

  test("refuses every route with no session but the listed ones, so a new open route fails here", async () => {
    const answers: Record<string, number | null> = await run(
      {
        HOME: join(dir, "home"),
        PLAYGROUND_DATA_DIR: join(dir, "data"),
        PLAYGROUND_TUNNEL_HOST: "spark.playground.localhost",
        UNASKED: JSON.stringify(Object.keys(OPEN)),
      },
      "tunnel-routes.ts",
    )
    const routes = Object.entries(answers)
    expect(routes.length).toBeGreaterThan(150)
    expect(Object.keys(OPEN).filter((route) => !(route in answers))).toEqual([])
    expect(
      Object.fromEntries(
        routes.filter(([, status]) => status !== null && status !== 401 && status !== 403),
      ),
    ).toEqual(Object.fromEntries(Object.keys(OFF).map((route) => [route, 404])))
  }, 90_000)
})
