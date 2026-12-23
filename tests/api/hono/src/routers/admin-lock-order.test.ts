import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import { SQL } from "bun"

import { testContainerName } from "../../../../container"

const ROOT = resolve(import.meta.dir, "../../../../..")
const MIGRATIONS = join(ROOT, "packages/db/drizzle")
const SCENARIO = join(import.meta.dir, "admin-lock-order-scenario.ts")
const WEB = "http://127.0.0.1:3000"
const PASSWORD = crypto.randomUUID()

const dockerUp = (): boolean =>
  Bun.which("docker") !== null &&
  Bun.spawnSync(["docker", "info"], { stderr: "ignore", stdout: "ignore" }).exitCode === 0

// Two set requests at once once took the same rows in opposite orders, and Postgres stopped one, which answered 500.
describe.skipIf(!dockerUp())("two admin set requests at once", () => {
  let container = ""
  let out: Record<string, number[]>

  beforeAll(async () => {
    container = Bun.spawnSync([
      "docker",
      "run",
      "-d",
      "--rm",
      "--name",
      testContainerName("routers-admin-lock-order"),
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

    const scratch = mkdtempSync(join(tmpdir(), "admin-lock-order-"))
    // A child Bun in the API's folder, so its packages resolve and its env, the database URL included, is read fresh.
    const run = Bun.spawnSync(["bun", "-e", await Bun.file(SCENARIO).text()], {
      cwd: join(ROOT, "api/hono"),
      env: {
        HOME: process.env.HOME ?? "",
        PATH: process.env.PATH ?? "",
        BETTER_AUTH_SECRET: crypto.randomUUID(),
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
    out = JSON.parse(last) as Record<string, number[]>
  }, 120_000)

  afterAll(() => {
    if (container)
      Bun.spawnSync(["docker", "rm", "-fv", container], { stderr: "ignore", stdout: "ignore" })
  })

  test.each([
    "two role sets",
    "two ban sets",
    "a role set, then a ban set",
    "a ban set, then a role set",
    "an admin's set, then an owner's on that admin",
    "two owners setting each other",
    "two sets over several targets",
    "an account made an owner while a set waits",
  ])("%s both answer", (name) => {
    expect(out[name]).toEqual([200, 200])
  })

  test("Postgres stops no transaction for a deadlock", () => {
    expect(out.deadlocks).toEqual([0])
  })
})
