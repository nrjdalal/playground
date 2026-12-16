import { existsSync } from "node:fs"
import { join } from "node:path"

import { firstEnv } from "../../../../api/hono/src/lib/dev/first-env"

// A building worker's own worktree, which spawn.sh's worker start takes by --in: <main>/.claude/worktrees/<name> on a new branch <name> from origin's canary, as AGENTS.md's Workflow cuts one, with its .env by the dev skill's Start; a folder already there, a retry's, is taken as it is, its .env made when missing.
export const workerTree = (main: string, name: string): { tree: string } | { error: string } => {
  const tree = join(main, ".claude", "worktrees", name)
  const git = (...args: string[]) => {
    const run = Bun.spawnSync(["git", "-C", main, ...args], { stderr: "pipe", stdout: "ignore" })
    if (run.exitCode === 0) return ""
    return run.stderr.toString().trim().split("\n")[0] || `git ${args[0]} exited ${run.exitCode}`
  }
  if (!existsSync(tree)) {
    const failed =
      git("fetch", "-q", "origin", "canary") ||
      git("worktree", "add", "-q", "--no-track", tree, "-b", name, "origin/canary")
    if (failed) return { error: `${name} has no worktree to start in: ${failed}` }
  }
  firstEnv(tree)
  return { tree }
}

// spawn.sh's argv for a worker, started --in the worktree cut gives it, or why it has none.
export const workerArgv = (
  argv: string[],
  main: string,
  cut = workerTree,
): { argv: string[] } | { error: string } => {
  const made = cut(main, argv[1]!)
  return "error" in made ? made : { argv: [...argv, "--in", made.tree] }
}
