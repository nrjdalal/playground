import { expect, test } from "bun:test"
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { hooksPath } from "../../../../../packages/scripts/src/ops-tick/hooks-path"
import { BEATS, type Context } from "../../../../../packages/scripts/src/ops-tick/tick"
import { scratchEnv } from "../../../../scratch-env"

// The scratch folder stays for the system to clear, since a test removes no tree.
const scratch = mkdtempSync(join(tmpdir(), "hooks-path-"))
const repo = join(scratch, "repo")
const ops = join(scratch, "ops")
const config = join(repo, ".git", "config")
const home = join(scratch, "home")
const global = join(home, ".gitconfig")
mkdirSync(home)

// git as the beat runs it, at a scratch home with no system config, so it reads the scratch repo's and that home's config alone.
const gitEnv = scratchEnv(home, {
  GIT_CONFIG_NOSYSTEM: "1",
  XDG_CONFIG_HOME: join(home, ".config"),
})
const run: Context["run"] = async (argv) => {
  const proc = Bun.spawnSync(argv, { env: gitEnv, stderr: "pipe", stdout: "pipe" })
  return { code: proc.exitCode ?? 1, out: proc.stdout.toString() + proc.stderr.toString() }
}
expect((await run(["git", "init", "-q", repo])).code).toBe(0)
const clean = readFileSync(config, "utf8")

// One beat run on the scratch repo, recording each send.
const beat = async (sendOk = true) => {
  const sent: { text: string; to: string }[] = []
  await hooksPath({
    now: new Date(Date.UTC(2026, 11, 19, 12, 0)),
    ops,
    repo,
    run,
    send: async (to, text) => {
      sent.push({ text, to })
      return sendOk
    },
  })
  return sent
}

test("a core.hooksPath planted in the shared config alerts Ops once, and the beat is quiet once it is gone", async () => {
  expect(await beat()).toEqual([])
  appendFileSync(config, "[core]\n\thooksPath = /dev/null\n")
  const first = await beat()
  expect(first).toEqual([
    {
      text: `core.hooksPath is saved in git config (file:.git/config /dev/null), so no worktree's git hooks run: no pre-commit, no pre-push. Fix: git -C ${repo} config --file .git/config --unset-all core.hooksPath, then find the session that saved it.`,
      to: "ops",
    },
  ])
  expect(await beat()).toEqual([])
  writeFileSync(config, clean)
  expect(await beat()).toEqual([])
  expect(existsSync(join(ops, "tick", "hooks-path.json"))).toBe(false)
})

test("a global save alerts Ops too, naming the home's config in its fix, and a new save tells again", async () => {
  writeFileSync(global, "[core]\n\thooksPath = /tmp/g\n")
  expect(await beat()).toEqual([
    {
      text: `core.hooksPath is saved in git config (file:${global} /tmp/g), so no worktree's git hooks run: no pre-commit, no pre-push. Fix: git -C ${repo} config --file ${global} --unset-all core.hooksPath, then find the session that saved it.`,
      to: "ops",
    },
  ])
  appendFileSync(config, "[core]\n\thooksPath = /dev/null\n")
  const both = await beat()
  expect(both).toHaveLength(1)
  expect(both[0]!.text).toContain(
    `Fix: git -C ${repo} config --file ${global} --unset-all core.hooksPath; git -C ${repo} config --file .git/config --unset-all core.hooksPath,`,
  )
  writeFileSync(global, "")
  writeFileSync(config, clean)
  expect(await beat()).toEqual([])
})

test("a send that fails is not marked told, so the next run tells it", async () => {
  appendFileSync(config, "[core]\n\thooksPath = /tmp/x\n")
  expect(await beat(false)).toHaveLength(1)
  expect(await beat()).toHaveLength(1)
  writeFileSync(config, clean)
  expect(await beat()).toEqual([])
})

test("a config git cannot read throws, so the heartbeat names it", async () => {
  await expect(
    hooksPath({
      now: new Date(),
      ops,
      repo: join(scratch, "missing"),
      run,
      send: async () => true,
    }),
  ).rejects.toThrow("git config --get-all core.hooksPath")
})

test("ops-tick reads the git config every 5 minutes for Ops", () => {
  expect(BEATS.find((b) => b.name === "hooks-path")).toMatchObject({
    cron: "*/5 * * * *",
    run: hooksPath,
    to: "ops",
  })
})
