import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import { SQL } from "bun"

import { testContainerName } from "../../../../container"

const ROOT = resolve(import.meta.dir, "../../../../..")
const MIGRATIONS = join(ROOT, "packages/db/drizzle")
const SCENARIO = join(import.meta.dir, "account-state-scenario.ts")
const WEB = "http://127.0.0.1:3000"
const PASSWORD = crypto.randomUUID()

const dockerUp = (): boolean =>
  Bun.which("docker") !== null &&
  Bun.spawnSync(["docker", "info"], { stderr: "ignore", stdout: "ignore" }).exitCode === 0

type Answers = { read: number; session: number; user: number; write: number }
type Out = {
  afterChange: Record<string, boolean>
  byRoute: Answers
  byRow: Answers
  changedByRoute: number
  normal: Record<string, Answers & { id: string }>
  normalFrames: boolean
  opened: Record<string, boolean>
  reopened: boolean
  walked: Record<string, number>
  whileAway: Record<string, boolean>
  withinOneBeat: boolean
}

describe.skipIf(!dockerUp())("signed-in routes and pages follow the account's state", () => {
  let container = ""
  let out: Out

  beforeAll(async () => {
    container = Bun.spawnSync([
      "docker",
      "run",
      "-d",
      "--rm",
      "--name",
      testContainerName("routers-account-state"),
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

    const scratch = mkdtempSync(join(tmpdir(), "account-state-"))
    // A child Bun in the API's folder, so its packages resolve and its env, the database URL included, is read fresh.
    const run = Bun.spawnSync(["bun", "-e", await Bun.file(SCENARIO).text()], {
      cwd: join(ROOT, "api/hono"),
      env: {
        HOME: process.env.HOME ?? "",
        PATH: process.env.PATH ?? "",
        BETTER_AUTH_SECRET: "account-state-test-secret",
        HONO_APP_URL: "http://127.0.0.1:4000",
        HONO_RATE_LIMIT: "1000",
        HONO_TRUSTED_ORIGINS: WEB,
        HONO_WEB_URL: WEB,
        NODE_ENV: "test",
        PLAYGROUND_DATA_DIR: join(scratch, "data"),
        PLAYGROUND_FIXTURE_DIR: join(scratch, "fixture"),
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

  test("a normal account of each rung sees no change", () => {
    const below = { read: 403, session: 200, user: 200, write: 403 }
    expect(out.normal).toEqual({
      admin: { ...below, id: "normal-admin" },
      member: { ...below, id: "normal-member" },
      owner: { id: "normal-owner", read: 200, session: 200, user: 200, write: 200 },
      user: { ...below, id: "normal-user" },
    })
  })

  test("the next request follows a change made through the admin route", () => {
    expect(out.changedByRoute).toBe(200)
    expect(out.byRoute).toEqual({ read: 401, session: 401, user: 401, write: 401 })
  })

  test("the next request follows a change made on the row", () => {
    expect(out.byRow).toEqual({ read: 403, session: 403, user: 403, write: 403 })
  })

  test("every route of the v1 router follows it", () => {
    expect(Object.keys(out.walked)).toEqual(
      expect.arrayContaining(["GET /session", "GET /user", "GET /admin/users"]),
    )
    expect(Object.entries(out.walked).filter(([, status]) => status !== 403)).toEqual([])
  })

  test("the live connection follows it within one beat, and a normal owner's stays open", () => {
    expect(out.opened).toEqual({
      "live-ban": true,
      "live-demotion": true,
      "live-ended": true,
      "live-normal": true,
    })
    expect(out.afterChange).toEqual({
      "live-ban": false,
      "live-demotion": false,
      "live-ended": false,
      "live-normal": true,
    })
    expect(out.withinOneBeat).toBe(true)
    expect(out.normalFrames).toBe(true)
  })

  test("the live connection stays open while the session cannot be read", () => {
    expect(Object.values(out.whileAway)).toEqual([true, true, true, true])
  })

  // the web waits longer after each try that never opened (reconnectDelay in web/next/src/lib/dashboard.ts)
  test("a closed live connection does not open again", () => {
    expect(out.reopened).toBe(false)
  })
})
