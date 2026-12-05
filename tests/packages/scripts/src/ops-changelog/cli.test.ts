import { afterAll, describe, expect, test } from "bun:test"
import { randomUUID } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { dataDirOf } from "../../../../../packages/env/src/data-dir"
import { BEATS } from "../../../../../packages/scripts/src/ops-changelog/cli"
import type { Context } from "../../../../../packages/scripts/src/ops-tick/tick"

const fake = (ps: string) => {
  const ran: string[][] = []
  const ctx: Context = {
    now: new Date(),
    ops: "",
    repo: "/dashboard",
    run: async (argv) => {
      ran.push(argv)
      if (argv[0] === "sysctl") return { code: 0, out: "{ 1.00 2.00 3.00 }\n1\n" }
      if (argv[0] === "ps") return { code: 0, out: ps }
      return { code: 0, out: "ran changelog\n" }
    },
    send: async () => true,
  }
  return { ctx, ran }
}

describe("the changelog beat", () => {
  test("runs at 4-59/5 * * * * in the dashboard's checkout and appends to its log", async () => {
    expect(BEATS.map((b) => [b.name, b.cron])).toEqual([["changelog", "4-59/5 * * * *"]])
    const { ctx, ran } = fake("COMMAND\n")
    await BEATS[0]!.run(ctx)
    expect(ran.at(-1)).toEqual([
      process.execPath,
      "run",
      "--cwd",
      "/dashboard",
      ...["changelog", "sync"],
    ])
    expect(readFileSync(join(dataDirOf(process.env), "dashboard-changelog.log"), "utf8")).toContain(
      "ran changelog\n",
    )
  })

  test("holds quietly while a seed runs", async () => {
    const { ctx, ran } = fake("COMMAND\nbun api/hono/src/plugins/changelog/cli.ts seed\n")
    await BEATS[0]!.run(ctx)
    expect(ran.some((argv) => argv[0] === process.execPath)).toBe(false)
  })
})

// gh-auth keyring leak: the sync waits while ops-tick's gh-auth beat reads failed and fresh (ghDown), since every gh start reaches the locked keyring, and its log takes one line per outage.
describe("the changelog beat while gh fails", () => {
  const dirs: string[] = []
  afterAll(() => {
    for (const dir of dirs) rmSync(dir, { force: true, recursive: true })
  })
  const withGhAuth = (ok: boolean, reason: string) => {
    const made = fake("COMMAND\n")
    made.ctx.ops = mkdtempSync(join(tmpdir(), "ops-changelog-"))
    dirs.push(made.ctx.ops)
    mkdirSync(join(made.ctx.ops, "tick"))
    writeFileSync(
      join(made.ctx.ops, "tick", "gh-auth.json"),
      JSON.stringify({ at: new Date(made.ctx.now.getTime() - 30_000).toISOString(), ok, reason }),
    )
    return made
  }
  const synced = (ran: string[][]) => ran.filter((argv) => argv[0] === process.execPath)
  const skips = (reason: string) =>
    readFileSync(join(dataDirOf(process.env), "dashboard-changelog.log"), "utf8")
      .split("\n")
      .filter((line) => line.includes(reason))

  test("starts no sync while gh-auth.json reads failed and fresh, logging once per outage", async () => {
    const reason = `sign in at the desktop to unlock the keyring ${randomUUID()}`
    const { ctx, ran } = withGhAuth(false, reason)
    await BEATS[0]!.run(ctx)
    await BEATS[0]!.run(ctx)
    expect(synced(ran)).toEqual([])
    expect(skips(reason)).toHaveLength(1)
  })

  test("runs the sync once gh-auth.json reads ok", async () => {
    const { ctx, ran } = withGhAuth(true, "")
    await BEATS[0]!.run(ctx)
    expect(synced(ran)).toHaveLength(1)
  })
})
