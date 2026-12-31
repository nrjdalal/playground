import { afterAll, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const DIST = join(import.meta.dir, "../../../../packages/env/dist")
// A folder whose ../../.env does not exist, so the env modules' dotenv load finds no URL.
const dir = mkdtempSync(join(tmpdir(), "env-keys-"))
const cwd = join(dir, "a", "b")
mkdirSync(cwd, { recursive: true })
afterAll(() => rmSync(dir, { force: true, recursive: true }))

test("the db schema reads a POSTGRES_URL set after the API's env loaded, as first run's setup sets it in process", () => {
  const url = "postgres://postgres:pw@127.0.0.1:5999/postgres"
  const script = [
    `await import(${JSON.stringify(join(DIST, "api-hono.mjs"))})`,
    `process.env.POSTGRES_URL = ${JSON.stringify(url)}`,
    `const { env } = await import(${JSON.stringify(join(DIST, "db.mjs"))})`,
    `process.stdout.write(env.POSTGRES_URL)`,
  ].join("; ")
  const run = Bun.spawnSync([process.execPath, "--no-env-file", "-e", script], {
    cwd,
    env: {
      HOME: process.env.HOME ?? "",
      HONO_APP_URL: "http://127.0.0.1:4000",
      HONO_TRUSTED_ORIGINS: "http://127.0.0.1:3000",
      NODE_ENV: "local",
      PATH: process.env.PATH ?? "",
    },
  })
  expect(run.stderr.toString()).toBe("")
  expect(run.stdout.toString()).toBe(url)
})

test.each(["api-hono", "auth"])(
  "%s: a tunnel's name adds its one http origin to the trusted ones, and none adds nothing",
  (entry) => {
    const read = (extra: Record<string, string>) => {
      const script = [
        `const { env } = await import(${JSON.stringify(join(DIST, `${entry}.mjs`))})`,
        `process.stdout.write(JSON.stringify(env.HONO_TRUSTED_ORIGINS))`,
      ].join("; ")
      const run = Bun.spawnSync([process.execPath, "--no-env-file", "-e", script], {
        cwd: tmpdir(),
        env: {
          HOME: process.env.HOME ?? "",
          BETTER_AUTH_SECRET: "keys-test-secret",
          HONO_APP_URL: "http://127.0.0.1:4000",
          HONO_TRUSTED_ORIGINS: "http://127.0.0.1:3000",
          NODE_ENV: "local",
          PATH: process.env.PATH ?? "",
          ...extra,
        },
      })
      return JSON.parse(run.stdout.toString())
    }
    expect(read({})).toEqual(["http://127.0.0.1:3000"])
    expect(read({ PLAYGROUND_TUNNEL_WEB_PORT: "13001" })).toEqual(["http://127.0.0.1:3000"])
    const PLAYGROUND_TUNNEL_HOST = "spark.playground.localhost"
    for (const port of [{}, { PLAYGROUND_TUNNEL_WEB_PORT: "" }])
      expect(read({ PLAYGROUND_TUNNEL_HOST, ...port })).toEqual([
        "http://127.0.0.1:3000",
        "http://spark.playground.localhost:13000",
      ])
    for (const port of ["13001", "013001"])
      expect(read({ PLAYGROUND_TUNNEL_HOST, PLAYGROUND_TUNNEL_WEB_PORT: port })).toEqual([
        "http://127.0.0.1:3000",
        "http://spark.playground.localhost:13001",
      ])
  },
)

test("a .env that still holds YARD_API_URL and YARD_WEB_URL, a malformed one too, loads as if they were gone", () => {
  const script = [
    `const { env } = await import(${JSON.stringify(join(DIST, "api-hono.mjs"))})`,
    `process.stdout.write(JSON.stringify([env.HONO_APP_URL, env.YARD_API_URL ?? null, env.YARD_WEB_URL ?? null]))`,
  ].join("; ")
  const run = Bun.spawnSync([process.execPath, "--no-env-file", "-e", script], {
    cwd: tmpdir(),
    env: {
      HOME: process.env.HOME ?? "",
      HONO_APP_URL: "http://127.0.0.1:4000",
      HONO_TRUSTED_ORIGINS: "http://127.0.0.1:3000",
      NODE_ENV: "local",
      PATH: process.env.PATH ?? "",
      YARD_API_URL: "not a url",
      YARD_WEB_URL: "https://yard.example",
    },
  })
  expect(run.stderr.toString()).toBe("")
  expect(JSON.parse(run.stdout.toString())).toEqual(["http://127.0.0.1:4000", null, null])
})

test("the web's client reads the tunnel's name and API port from PLAYGROUND_TUNNEL_*, and neither without a name", () => {
  const read = (extra: Record<string, string>) => {
    const script = [
      `const { env } = await import(${JSON.stringify(join(DIST, "web-next.mjs"))})`,
      `process.stdout.write(JSON.stringify([env.NEXT_PUBLIC_PLAYGROUND_TUNNEL_HOST ?? null, env.NEXT_PUBLIC_PLAYGROUND_TUNNEL_API_PORT ?? null]))`,
    ].join("; ")
    const run = Bun.spawnSync([process.execPath, "--no-env-file", "-e", script], {
      cwd: tmpdir(),
      env: {
        HOME: process.env.HOME ?? "",
        NEXT_PUBLIC_API_URL: "http://127.0.0.1:4000",
        NEXT_PUBLIC_APP_URL: "http://127.0.0.1:3000",
        NODE_ENV: "local",
        PATH: process.env.PATH ?? "",
        ...extra,
      },
    })
    return JSON.parse(run.stdout.toString())
  }
  expect(read({})).toEqual([null, null])
  expect(read({ PLAYGROUND_TUNNEL_API_PORT: "14001" })).toEqual([null, null])
  const PLAYGROUND_TUNNEL_HOST = "spark.playground.localhost"
  expect(read({ PLAYGROUND_TUNNEL_HOST })).toEqual([PLAYGROUND_TUNNEL_HOST, "14000"])
  expect(read({ PLAYGROUND_TUNNEL_API_PORT: "14001", PLAYGROUND_TUNNEL_HOST })).toEqual([
    PLAYGROUND_TUNNEL_HOST,
    "14001",
  ])
})
