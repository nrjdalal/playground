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
  let out: Record<string, unknown>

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
    out = JSON.parse(last) as typeof out
  }, 120_000)

  afterAll(() => {
    if (container)
      Bun.spawnSync(["docker", "rm", "-fv", container], { stderr: "ignore", stdout: "ignore" })
  })

  test.each([
    ["two role sets", "200 ok", "200 ok,ok"],
    ["two ban sets", "200 ok", "200 ok,ok"],
    ["a role set, then a ban set", "200 ok", "200 ok,ok"],
    ["a ban set, then a role set", "200 ok", "200 ok,ok"],
    ["an admin's set, then an owner's on that admin", "200 ok", "200 ok,ok,ok"],
    ["two owners setting each other", "200 ok", "403"],
    ["two sets over several targets", "200 ok,ok", "200 ok,ok,ok"],
    ["an account made an owner while a set waits", "200 ok,ok", "200 ok,ok"],
    [
      "an admin's sets on an owner and on no account",
      "200 FORBIDDEN,NOT_FOUND",
      "200 FORBIDDEN,NOT_FOUND",
    ],
  ])("%s", (name, first, second) => {
    expect(out[name]).toEqual([first, second])
  })

  test.each([
    ["role: the actor drops to admin", "200 FORBIDDEN,ok", ["admin", "member"], 1],
    ["role: the actor drops to member", "403", ["admin", "user"], 0],
    ["role: a target becomes an owner", "200 FORBIDDEN,ok", ["owner", "member"], 1],
    ["status: the actor drops to admin", "200 FORBIDDEN,ok", ["open", "banned"], 1],
    ["status: the actor drops to member", "403", ["open", "open"], 0],
    ["status: a target becomes an owner", "200 FORBIDDEN,ok", ["open", "banned"], 1],
    ["role: the actor is banned", "403", ["admin", "user"], 0],
    ["status: the actor is banned", "403", ["open", "open"], 0],
  ] as const)(
    "the guards weigh the locked rows, the actor's included: %s",
    (name, answer, rows, recorded) => {
      expect(out[name]).toEqual({ answer, recorded, rows })
    },
  )

  test.each([
    ["two sole owners demoting each other", "200 FORBIDDEN"],
    ["two sole owners banning each other", "403"],
  ])("%s leaves an owner who can sign in", (name, second) => {
    expect(out[name]).toEqual({ answers: ["200 ok", second], ownersWhoCanSignIn: 1 })
  })

  test("an actor's expired ban does not count, and the sign-in owner count still holds", () => {
    expect(out["an actor's expired ban"]).toEqual(["200 FORBIDDEN"])
  })

  test("Postgres stops no transaction for a deadlock", () => {
    expect(out.deadlocks).toBe(0)
  })
})
