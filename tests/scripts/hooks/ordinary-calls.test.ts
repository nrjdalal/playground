import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { check, type Guard, GUARDS } from "../../../scripts/hooks/guards"
import { check as mainCheckout } from "../../../scripts/hooks/no-main-checkout"
import { check as unslottedRun } from "../../../scripts/hooks/no-unslotted-run"
import { storeWith } from "./render-set"
import { git } from "./scratch-git"

// The calls a worker makes every day, judged by all guards in a real worktree of a made-up factory: a guard that refuses one of them through run-slot.sh alone stops ordinary work.
const ROOT = join(import.meta.dir, "..", "..", "..")
const SLOT = "~/.playground/ops/run-slot.sh w --"
const FORMS: [string, (call: string) => string][] = [
  ["plain", (call) => call],
  ["through run-slot", (call) => `${SLOT} ${call}`],
  ["in a shell through run-slot", (call) => `${SLOT} bash -c '${call}'`],
]
const LIGHT = [
  "git status",
  "git fetch origin canary",
  "git add -A",
  'git commit -m "fix: one thing"',
  "git pull --rebase origin canary",
  "git merge origin/canary",
  "git rebase origin/canary",
  "git push origin work",
  "gh pr view 12",
  "gh pr checks 12",
  "gh pr list --state open",
  "gh pr diff 12",
  'gh pr comment 12 --body "Done."',
  'gh pr edit 12 --title "fix: one thing"',
  "bun run format",
  "bun run lint",
  "bun run test:file tests/a.test.ts",
]
// A push of the checked-out branch, which runs from a branch of the worktree's own alone
const OWN_BRANCH = [
  "git push",
  "git push origin HEAD",
  "git push -u origin HEAD",
  "git push --force-with-lease",
]
const CHAIN = 'git add -A && git commit -m "fix: one thing" && git push origin HEAD'
// A run that needs a slot, so its plain form is refused
const HEAVY = ["bun install", "bun run build", "bun run check-types", "bun run test"]
const trees: Record<string, string> = {}
let scratch = ""
let env: Record<string, string> = {}
let guards: Guard[] = []

const ok = (dir: string, ...args: string[]) => {
  const run = git(dir, ...args)
  if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`)
}

beforeAll(async () => {
  scratch = await realpath(await mkdtemp(join(tmpdir(), "ordinary-calls-")))
  const app = join(scratch, "app")
  await mkdir(app)
  ok(app, "init", "-q", "-b", "main")
  ok(app, "commit", "-q", "--allow-empty", "-m", "first")
  ok(app, "remote", "add", "origin", "https://github.com/made-up/app.git")
  ok(app, "update-ref", "refs/remotes/origin/canary", "HEAD")
  for (const [name, ...how] of [
    ["work", "-b", "work"],
    ["canary", "-b", "canary"],
    ["detached", "--detach"],
  ] as const) {
    trees[name] = join(app, ".claude", "worktrees", name)
    ok(app, "worktree", "add", "-q", ...how, trees[name])
  }
  const home = join(scratch, "home")
  await mkdir(home)
  env = {
    HOME: home,
    PATH: process.env.PATH ?? "",
    PLAYGROUND_DATA_DIR: storeWith(
      join(scratch, "data"),
      {
        "no-public-leak.json": JSON.stringify({
          companies: ["Vantorix"],
          handles: ["quillco"],
          linearKeys: ["MADEVX"],
          names: ["Quilla Marsh"],
          slackIds: ["C0MADE0401"],
        }),
        "playground-terms.json": await Bun.file(
          join(ROOT, "extensions", "core", "lists", "playground-terms.json"),
        ).text(),
        "release-owners.json": await Bun.file(
          join(ROOT, "extensions", "core", "lists", "release-owners.json"),
        ).text(),
        "slack-cleared.json": "{}",
      },
      { "factory.repo": "made-up/app" },
    ),
    PLAYGROUND_ROLE: "worker",
  }
  // the two guards that find the main checkout from their own folder take the made-up one
  const own = { "no-main-checkout": mainCheckout, "no-unslotted-run": unslottedRun }
  guards = GUARDS.map((guard) => {
    const run = own[guard.name as keyof typeof own]
    return run ? { ...guard, run: (raw, environment) => run(raw, environment, app) } : guard
  })
})

afterAll(async () => {
  await rm(scratch, { force: true, recursive: true })
})

const judge = (command: string, tree: string) =>
  check(
    JSON.stringify({
      cwd: trees[tree],
      hook_event_name: "PreToolUse",
      tool_input: { command },
      tool_name: "Bash",
    }),
    env,
    guards,
  )

describe.each(FORMS)("an ordinary call, %s", (form, as) => {
  test.each(["work", "canary", "detached"])("runs from a worktree on %s", async (tree) => {
    for (const call of LIGHT) expect([call, await judge(as(call), tree)]).toEqual([call, undefined])
  })

  test("a push of the checked-out branch runs from a branch of its own", async () => {
    for (const call of OWN_BRANCH)
      expect([call, await judge(as(call), "work")]).toEqual([call, undefined])
  })

  // through run-slot the slot holds the first step alone, so this form is no everyday call
  if (form !== "through run-slot")
    test("a commit and its push run", async () => {
      expect(await judge(as(CHAIN), "work")).toBeUndefined()
    })

  test("a heavy run needs the slot", async () => {
    for (const call of HEAVY)
      expect([call, await judge(as(call), "work")]).toEqual([
        call,
        form === "plain" ? expect.stringContaining("no-unslotted-run") : undefined,
      ])
  })
})
