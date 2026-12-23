import { accessSync, constants } from "node:fs"
import { homedir } from "node:os"

import { unlinked } from "./playground/unlinked"

// Runs a pre-commit step (the build, env-keys' build of @packages/env or a type check) or the pre-push test:skills step through the machine's commit slot, `~/.playground/ops/run-slot.sh commit-<worktree> -- <step>` marked `RUN_SLOT_COMMIT_STEP=1`, which run-slot gives `run-slot-commit` as it gives `run-slot.sh <who> -- git commit` (3 Nov: a plain commit's build waited about an hour in the full queue), when the commit is in a worktree under `.claude/worktrees/` and that script is executable; it runs the step bare anywhere else, in a commit already running under run-slot (whose child carries the `RUN_SLOT_NICE` it exports), so a commit never waits on a slot it holds, and for either build when turbo can replay every task of it from its cache, since a replay ran 2 s or less after waits of up to 1,788 s (2 Nov, run-slot.runs.log); a type check or test:skills reads no such cache, so it takes the slot whenever it would. A test step LIGHT names runs bare everywhere, and any other test:file run takes the slot.

const WORKTREE = /\/\.claude\/worktrees\/([^/]+)/

// The pre-commit test steps that skip the slot, each its whole command: each ends in a second or so and waited minutes behind another commit's long step, and a commit runs them one after another, so it adds one short process at most. tests/lefthook.test.ts holds this to lefthook.yml's test steps, and LIGHT_STEPS in scripts/ops/unstick/run.py names the same runs to its outside-slot alert. A build such a run finds due still asks for the slot, in a commit's hook or by hand, since the run carries the mark (verify/prebuild.ts).
export const LIGHT = [
  "bun run test:file tests/AGENTS.test.ts",
  "bun run test:file tests/cmux.test.ts tests/shell-read-redirect.test.ts",
  "bun run test:file tests/no-raw-delete.test.ts",
  "bun run test:file tests/packages/scripts/src/trace-count/count.test.ts",
  "bun run test:file tests/packages/scripts/src/verify/dashboard-map.test.ts",
  "bun run test:file tests/packages/scripts/src/workflow-runners.test.ts",
  "bun run test:file tests/web/next/src/native-title.test.ts",
]

const DRY_RUN = ["bun", "run", "turbo", "run", "build", "--dry=json"]

// The turbo dry run of a build step, the steps whose cost turbo's cache speaks for: the build, or env-keys' `bunx turbo run build --filter=...` read under its own filters; null for a type check or a test.
export const dryRun = (step: string[]): string[] | null => {
  if (step.join(" ") === "bun run build") return DRY_RUN
  if (step.slice(0, 4).join(" ") !== "bunx turbo run build") return null
  return [...DRY_RUN, ...step.slice(4).filter((arg) => arg.startsWith("--filter="))]
}

export const replays = (dry: string): boolean => {
  try {
    const tasks = (
      JSON.parse(dry).tasks as { cache?: { status?: string }; command?: string }[]
    ).filter((task) => task.command !== "<NONEXISTENT>")
    return tasks.length > 0 && tasks.every((task) => task.cache?.status === "HIT")
  } catch {
    return false
  }
}

export const slotted = ({
  argv,
  cached,
  cwd,
  env,
  executable,
  home,
}: {
  argv: string[]
  cached: () => boolean
  cwd: string
  env: Record<string, string | undefined>
  executable: (path: string) => boolean
  home: string
}): string[] => {
  const folder = WORKTREE.exec(cwd)?.[1]
  const runSlot = `${home}/.playground/ops/run-slot.sh`
  if (!folder || env.RUN_SLOT_NICE !== undefined || !executable(runSlot)) return argv
  if (LIGHT.includes(argv.join(" ")) || cached()) return argv
  return [runSlot, `commit-${folder.replace(/[^A-Za-z0-9._#-]/g, "-")}`, "--", ...argv]
}

// Pure: why the step stops before it asks for a slot, or null: a workspace dependency no node_modules holds, which a canary merge that adds a package leaves until the worktree installs (PG-672: the build waited for a slot, then failed with exit 127, naming nothing).
export const unlinkedRefusal = (missing: string[], cwd: string): string | null =>
  missing.length === 0
    ? null
    : [
        "commit-slot: this checkout's install predates its workspace packages, so the build would fail; unlinked:",
        ...missing.map((line) => `  ${line}`),
        `run \`~/.playground/ops/run-slot.sh <your name> -- bun install --ignore-scripts --cwd ${cwd}\`, then commit again`,
      ].join("\n")

if (import.meta.main) {
  const refusal = unlinkedRefusal(await unlinked(process.cwd()), process.cwd())
  if (refusal) {
    console.error(refusal)
    process.exit(1)
  }
  const step = process.argv.slice(2)
  const argv = slotted({
    argv: step,
    cached: () => {
      const dryArgv = dryRun(step)
      if (!dryArgv) return false
      const dry = Bun.spawnSync(dryArgv, { stderr: "ignore", stdout: "pipe", timeout: 10_000 })
      return dry.exitCode === 0 && replays(dry.stdout.toString())
    },
    cwd: process.cwd(),
    env: process.env,
    executable: (path) => {
      try {
        accessSync(path, constants.X_OK)
        return true
      } catch {
        return false
      }
    },
    home: process.env.HOME || homedir(),
  })
  const child = Bun.spawn(argv, {
    env:
      argv === step && !LIGHT.includes(step.join(" "))
        ? process.env
        : { ...process.env, RUN_SLOT_COMMIT_STEP: "1" },
    stdio: ["inherit", "inherit", "inherit"],
  })
  process.exit(await child.exited)
}
