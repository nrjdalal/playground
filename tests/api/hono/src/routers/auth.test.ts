import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { join, resolve } from "node:path"

import { SQL } from "bun"

import { testContainerName } from "../../../../container"

const ROOT = resolve(import.meta.dir, "../../../../..")
const MIGRATIONS = join(ROOT, "packages/db/drizzle")
const SCENARIO = join(import.meta.dir, "auth-scenario.ts")
const WEB = "http://127.0.0.1:3000"
const PASSWORD = crypto.randomUUID()

const dockerUp = (): boolean =>
  Bun.which("docker") !== null &&
  Bun.spawnSync(["docker", "info"], { stderr: "ignore", stdout: "ignore" }).exitCode === 0

type Out = {
  images: (number | null)[]
  leftAfterSignOut: number
  noCookie: Record<string, number>
  pieces: number
  read: boolean
  withoutRow: Record<string, number>
  withRow: Record<string, number>
}

describe.skipIf(!dockerUp())("a change to an account reads the session from the database", () => {
  let container = ""
  let out: Out

  beforeAll(async () => {
    container = Bun.spawnSync([
      "docker",
      "run",
      "-d",
      "--rm",
      "--name",
      testContainerName("routers-auth"),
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
    const url = `postgres://postgres:${PASSWORD}@127.0.0.1:${port}/postgres`
    let sql = new SQL(url, { max: 1 })
    for (let i = 0; i < 60; i++) {
      try {
        await sql`select 1`
        break
      } catch {
        await Bun.sleep(500)
        sql = new SQL(url, { max: 1 })
      }
    }
    const journal = await Bun.file(join(MIGRATIONS, "meta/_journal.json")).json()
    for (const { tag } of journal.entries as { tag: string }[])
      for (const statement of (await Bun.file(join(MIGRATIONS, `${tag}.sql`)).text()).split(
        "--> statement-breakpoint",
      ))
        if (statement.trim()) await sql.unsafe(statement)
    await sql.close()

    // A child Bun in the API's folder, so its packages resolve and its env, the hosted switch and the database URL included, is read fresh.
    const run = Bun.spawnSync(["bun", "-e", await Bun.file(SCENARIO).text()], {
      cwd: join(ROOT, "api/hono"),
      env: {
        HOME: process.env.HOME ?? "",
        PATH: process.env.PATH ?? "",
        BETTER_AUTH_SECRET: crypto.randomUUID(),
        GITHUB_CLIENT_ID: "made-up-client",
        GITHUB_CLIENT_SECRET: "made-up-client-secret",
        HONO_APP_URL: "http://127.0.0.1:4000",
        HONO_RATE_LIMIT: "1000",
        HONO_TRUSTED_ORIGINS: WEB,
        HONO_WEB_URL: WEB,
        NODE_ENV: "test",
        PLAYGROUND_HOSTED: "1",
        POSTGRES_URL: url,
        REPO_ROOT: ROOT,
      },
      stderr: "pipe",
      stdout: "pipe",
      timeout: 60_000,
    })
    const last = run.stdout.toString().trim().split("\n").at(-1) ?? ""
    if (run.exitCode !== 0 || !last.startsWith("{"))
      throw new Error(`the scenario stopped: ${run.stderr.toString()}\n${run.stdout.toString()}`)
    out = JSON.parse(last) as Out
  }, 120_000)

  afterAll(() => {
    if (container)
      Bun.spawnSync(["docker", "rm", "-fv", container], { stderr: "ignore", stdout: "ignore" })
  })

  test("each call follows the session's row", () => {
    const calls = Object.keys(out.withRow)
    expect(calls).toHaveLength(9)
    expect(out.withRow).toEqual(Object.fromEntries(calls.map((call) => [call, 200])))
    expect(out.withoutRow).toEqual(Object.fromEntries(calls.map((call) => [call, 401])))
  })

  test("/get-session answers from its cookie", () => {
    expect(out.read).toBe(true)
  })

  test("a call with no cookie is answered", () => {
    expect(out.noCookie).toEqual({ "GET /list-sessions": 401, "POST /sign-in/social": 200 })
  })

  test("a session's cookie in several pieces follows a change and a sign-out", () => {
    expect(out.pieces).toBeGreaterThan(2)
    expect(out.images).toEqual([null, 3000])
    expect(out.leftAfterSignOut).toBe(0)
  })
})
