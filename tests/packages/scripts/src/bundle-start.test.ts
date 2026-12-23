import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { makeScratch, removeScratch } from "../../../../packages/safe-delete/src"
import { bundleStarts } from "../../../../packages/scripts/src/bundle-start"

const root = makeScratch("bundle-start-test-")
afterAll(() => void removeScratch(root))

const bundle = (name: string, code: string): string => {
  const dir = join(root, name)
  mkdirSync(dir)
  writeFileSync(join(dir, "index.mjs"), code)
  return dir
}

const SERVES = `Bun.serve({ hostname: process.env.HONO_HOSTNAME, port: process.env.HONO_PORT, fetch: () => new Response("ok") })`

describe("bundleStarts", () => {
  test("passes a bundle that answers, and hands it nothing of the caller's", async () => {
    const seen = join(root, "seen.json")
    const dir = bundle(
      "answers",
      `await Bun.write(${JSON.stringify(seen)}, JSON.stringify({ cwd: process.cwd(), env: process.env }))\n${SERVES}`,
    )
    expect(await bundleStarts(dir)).toBeNull()
    const { cwd, env } = JSON.parse(readFileSync(seen, "utf8"))
    expect(cwd.endsWith("/api/hono")).toBe(true)
    expect(Object.keys(env).sort()).toEqual([
      "BETTER_AUTH_SECRET",
      "HOME",
      "HONO_APP_URL",
      "HONO_HOSTNAME",
      "HONO_PORT",
      "HONO_TRUSTED_ORIGINS",
      "NODE_ENV",
      "PATH",
      "POSTGRES_URL",
      "TMPDIR",
    ])
    expect(env.HOME).not.toBe(process.env.HOME)
    expect(env.TMPDIR).not.toBe(process.env.TMPDIR)
    expect(env.POSTGRES_URL).toBe("postgres://none:none@127.0.0.1:1/none")
  })

  test("fails a bundle that runs git as it loads, with its error", async () => {
    const dir = bundle("runs-git", `Bun.spawnSync(["git", "--version"])\n${SERVES}`)
    expect(await bundleStarts(dir)).toContain('Executable not found in $PATH: "git"')
  })

  test("fails a bundle that never answers, and stops it", async () => {
    const urlFile = join(root, "url")
    const dir = bundle(
      "silent",
      `await Bun.write(${JSON.stringify(urlFile)}, process.env.HONO_APP_URL)\nBun.serve({ hostname: process.env.HONO_HOSTNAME, port: process.env.HONO_PORT, fetch: () => new Response("no", { status: 503 }) })`,
    )
    expect(await bundleStarts(dir, 2000)).toStartWith("no answer from /api/health in 2000 ms")
    await expect(fetch(readFileSync(urlFile, "utf8"))).rejects.toThrow()
  })
})
