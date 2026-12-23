import { afterAll, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { copyKeeper } from "../../../../../packages/scripts/src/ops-tick/copy-keeper"
import { BEATS, type Context } from "../../../../../packages/scripts/src/ops-tick/tick"
import { scratchEnv } from "../../../../scratch-env"

const dir = mkdtempSync(join(tmpdir(), "copy-keeper-"))
afterAll(() => rmSync(dir, { force: true, recursive: true }))
const home = join(dir, "home")
mkdirSync(home)
const env = scratchEnv(home, {
  GIT_AUTHOR_EMAIL: "a@example.test",
  GIT_AUTHOR_NAME: "a",
  GIT_COMMITTER_EMAIL: "a@example.test",
  GIT_COMMITTER_NAME: "a",
  GIT_CONFIG_NOSYSTEM: "1",
})
const sh = (argv: string[]) => {
  const run = Bun.spawnSync(argv, { env, stderr: "pipe", stdout: "pipe" })
  return { code: run.exitCode ?? 1, out: run.stdout.toString() + run.stderr.toString() }
}

// A remote with one commit and a clone of it, in a folder of its own.
const world = (name: string) => {
  const at = join(dir, name)
  const remote = join(at, "remote")
  const copy = join(at, "copy")
  const ops = join(at, "ops")
  mkdirSync(ops, { recursive: true })
  const commit = () => sh(["git", "-C", remote, "commit", "-q", "--allow-empty", "-m", "x"])
  sh(["git", "init", "-q", "-b", "canary", remote])
  commit()
  sh(["git", "clone", "-q", remote, copy])
  const headOf = (path: string) => sh(["git", "-C", path, "rev-parse", "HEAD"]).out.trim()
  const list = (rows: object[]) =>
    writeFileSync(join(ops, "local-builds.json"), JSON.stringify(rows))
  // The real commands, with GitHub's address read as the scratch remote and ssh to a machine that never answers.
  const beat = async (minute: number) => {
    const sent: string[] = []
    const runs: string[][] = []
    const ctx: Context = {
      now: new Date(Date.parse("2026-12-23T08:00:00Z") + minute * 60_000),
      ops,
      repo: "/repo",
      run: async (argv) => {
        runs.push(argv)
        if (argv[0] === "ssh") return { code: 255, out: "ssh: connect: timed out" }
        return sh(argv.map((word) => (word.startsWith("https://github.com/") ? remote : word)))
      },
      send: async (_to, text) => sent.push(text) > 0,
    }
    await copyKeeper(ctx)
    return { runs, sent }
  }
  return { beat, commit, copy, headOf, list, ops, remote }
}

test("no list runs nothing, and the beat comes every 5 minutes", async () => {
  expect(BEATS.find((b) => b.name === "copy-keeper")?.cron).toBe("*/5 * * * *")
  const { beat, ops } = world("none")
  expect((await beat(0)).runs).toEqual([])
  expect(existsSync(join(ops, "tick"))).toBe(false)
})

test("a copy behind its remote is fast-forwarded, and ops hears only when a browser loads it", async () => {
  const w = world("moves")
  const row = { branch: "canary", path: w.copy, repo: "acme/app" }
  w.list([row])
  w.commit()
  expect((await w.beat(0)).sent).toEqual([])
  expect(w.headOf(w.copy)).toBe(w.headOf(w.remote))
  expect(readFileSync(join(w.ops, "log", "copy-keeper.log"), "utf8")).toContain(" moved ")
  w.list([{ ...row, browser: "Chrome" }])
  expect((await w.beat(5)).sent).toEqual([])
  w.commit()
  const { sent } = await w.beat(10)
  expect(sent).toHaveLength(1)
  expect(sent[0]).toContain("reload the extension in Chrome")
  expect(sent[0]).toContain("chrome://extensions")
})

test("a dirty copy is left as it is, told once after 15 minutes, and told again when it is current", async () => {
  const w = world("dirty")
  w.list([{ branch: "canary", path: w.copy, repo: "acme/app" }])
  const old = w.headOf(w.copy)
  writeFileSync(join(w.copy, "mine.txt"), "work")
  w.commit()
  expect((await w.beat(0)).sent).toEqual([])
  expect((await w.beat(10)).sent).toEqual([])
  const { sent } = await w.beat(15)
  expect(sent).toHaveLength(1)
  expect(sent[0]).toContain("cannot fast-forward (dirty, off canary, or diverged) since 08:00Z")
  expect((await w.beat(20)).sent).toEqual([])
  expect(w.headOf(w.copy)).toBe(old)
  expect(readFileSync(join(w.copy, "mine.txt"), "utf8")).toBe("work")
  rmSync(join(w.copy, "mine.txt"))
  const back = await w.beat(25)
  expect(back.sent).toHaveLength(1)
  expect(back.sent[0]).toContain("is current again")
  expect((await w.beat(30)).sent).toEqual([])
})

test("a row with a host is read over ssh, and one that never answers reads as out of reach", async () => {
  const w = world("far")
  w.list([{ branch: "canary", host: "far-box", path: "~/app", repo: "acme/app" }])
  const { runs } = await w.beat(0)
  expect(runs.at(-1)).toEqual([
    "ssh",
    "-o",
    "ConnectTimeout=10",
    "-o",
    "BatchMode=yes",
    "far-box",
    "git -C ~/app rev-parse HEAD",
  ])
  expect((await w.beat(15)).sent[0]).toContain("cannot be reached since 08:00Z")
})

test("a row whose value is no plain word runs no command", async () => {
  const w = world("odd")
  const row = { branch: "canary", path: w.copy, repo: "acme/app" }
  for (const odd of [
    { branch: "canary; echo hi" },
    { path: "/tmp/$(echo hi)" },
    { host: "-oProxyCommand=x" },
  ]) {
    w.list([{ ...row, ...odd }])
    expect((await w.beat(0)).runs).toEqual([])
  }
})
