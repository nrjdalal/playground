import { afterAll, describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { workerArgv, workerTree } from "../../../../../packages/scripts/src/playground/worker-tree"

const scratch = mkdtempSync(join(tmpdir(), "worker-tree-"))
afterAll(() => rmSync(scratch, { force: true, recursive: true }))

const git = (cwd: string, ...args: string[]) =>
  Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.test", ...args], {
    cwd,
  }).stdout.toString()

// A main checkout cloned from an origin whose canary holds an .env.example with an empty BETTER_AUTH_SECRET, as the repo's does.
const checkout = (label: string) => {
  const seed = join(scratch, `${label}-seed`)
  git(scratch, "init", "-q", "-b", "canary", seed)
  writeFileSync(join(seed, ".env.example"), "NODE_ENV=local\nBETTER_AUTH_SECRET=\n")
  git(seed, "add", ".env.example")
  git(seed, "commit", "-q", "-m", "seed")
  const main = join(scratch, label)
  git(scratch, "clone", "-q", seed, main)
  return main
}

describe("workerTree", () => {
  test("cuts the worker's worktree on a branch of its name from origin's canary, with an .env", () => {
    const main = checkout("fresh")
    const made = workerTree(main, "abc123-worker")
    const tree = join(main, ".claude", "worktrees", "abc123-worker")
    expect(made).toEqual({ tree })
    expect(git(tree, "branch", "--show-current").trim()).toBe("abc123-worker")
    expect(git(tree, "rev-parse", "HEAD")).toBe(git(main, "rev-parse", "origin/canary"))
    expect(readFileSync(join(tree, ".env"), "utf8")).toMatch(/^BETTER_AUTH_SECRET=.+$/m)
  })

  test("takes a worktree already there as it is, a retry's", () => {
    const main = checkout("again")
    workerTree(main, "abc123-worker")
    const tree = join(main, ".claude", "worktrees", "abc123-worker")
    const env = readFileSync(join(tree, ".env"), "utf8")
    expect(workerTree(main, "abc123-worker")).toEqual({ tree })
    expect(readFileSync(join(tree, ".env"), "utf8")).toBe(env)
  })

  test("names why when origin has no canary", () => {
    const main = join(scratch, "bare")
    git(scratch, "init", "-q", "-b", "main", main)
    const made = workerTree(main, "abc123-worker")
    expect(made).toHaveProperty("error")
    expect((made as { error: string }).error).toStartWith(
      "abc123-worker has no worktree to start in: ",
    )
    expect(existsSync(join(main, ".claude", "worktrees", "abc123-worker"))).toBe(false)
  })
})

describe("workerArgv", () => {
  const argv = ["worker", "abc123-worker", "b.md", "--title", "t"]

  test("starts the worker --in the worktree cut gives it", () => {
    const cut = (main: string, name: string) => ({ tree: join(main, ".claude", "worktrees", name) })
    expect(workerArgv(argv, "/m", cut)).toEqual({
      argv: [...argv, "--in", "/m/.claude/worktrees/abc123-worker"],
    })
  })

  test("hands back why, and no argv, when the cut fails", () => {
    expect(workerArgv(argv, "/m", () => ({ error: "no canary" }))).toEqual({ error: "no canary" })
  })
})
