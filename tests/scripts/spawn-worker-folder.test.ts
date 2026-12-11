import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { root, scratch, spawn } from "./spawn-fake"

// Every case runs spawn.sh, which starts fake processes and waits on them.
setDefaultTimeout(40_000)

// A worktree of the case's own main checkout, {home}/code/factory, which PLAYGROUND_REPO names; with an .env unless bare.
const worktree =
  (bare = false) =>
  (home: string) => {
    const tree = join(home, "code", "factory", ".claude", "worktrees", "wt")
    mkdirSync(tree, { recursive: true })
    if (!bare) writeFileSync(join(tree, ".env"), "NODE_ENV=local\n")
  }
const TREE = "{home}/code/factory/.claude/worktrees/wt"

describe("a building worker never starts in the main checkout", () => {
  test("a start with no --in, run from the main checkout, is refused, naming a worktree's --in", async () => {
    const r = await spawn(["worker", "worker-x", "b.md", "--check"], [], { PLAYGROUND_REPO: root })
    expect(r.code).toBe(1)
    expect(r.err).toContain(`--in ${root}/.claude/worktrees/`)
    expect(r.out).not.toContain("can start")
  })

  test("a start whose --in is the main checkout is refused", async () => {
    const r = await spawn(
      ["worker", "worker-x", "b.md", "--in", "{home}/code/factory", "--check"],
      [],
      {},
      undefined,
      undefined,
      (home) => mkdirSync(join(home, "code", "factory"), { recursive: true }),
    )
    expect(r.code).toBe(1)
    expect(r.err).toContain("main checkout")
  })

  test("a start with --in a worktree that holds an .env passes", async () => {
    const r = await spawn(
      ["worker", "worker-x", "b.md", "--in", TREE, "--check"],
      [],
      {},
      undefined,
      undefined,
      worktree(),
    )
    expect(r.err).toBe("")
    expect(r.code).toBe(0)
    expect(r.out).toContain("ok: worker-x can start")
  })

  test("a --reads-only start in the main checkout passes", async () => {
    const r = await spawn(["worker", "worker-x", "b.md", "--reads-only", "--check"], [], {
      PLAYGROUND_REPO: root,
    })
    expect(r.err).toBe("")
    expect(r.code).toBe(0)
    expect(r.out).toContain("ok: worker-x can start")
  })
})

describe("a building worker's --in worktree holds an .env", () => {
  test("a worktree with no .env is refused, naming the dev skill's Start", async () => {
    const r = await spawn(
      ["worker", "worker-x", "b.md", "--in", TREE, "--check"],
      [],
      {},
      undefined,
      undefined,
      worktree(true),
    )
    expect(r.code).toBe(1)
    expect(r.err).toContain("has no .env")
    expect(r.err).toContain("dev skill's Start")
  })

  test("a --reads-only start in a worktree with no .env passes", async () => {
    const r = await spawn(
      ["worker", "worker-x", "b.md", "--in", TREE, "--reads-only", "--check"],
      [],
      {},
      undefined,
      undefined,
      worktree(true),
    )
    expect(r.err).toBe("")
    expect(r.code).toBe(0)
  })
})

describe("a building worker resumes only on its roster row's branch", () => {
  const SID = "a1b2c3d4-0000-4000-8000-0000000000b1"
  const pin = { name: "worker-x", backend: "claude" }
  // A folder on its own git branch, outside every checkout.
  const onBranch = (branch: string) => {
    const dir = mkdtempSync(join(scratch, "tree-"))
    Bun.spawnSync(["git", "init", "-q", "-b", branch, dir])
    return dir
  }
  const rowed = (row: object) => ({
    ROSTER_JSON: JSON.stringify({
      agents: [{ name: "worker-x", role: "worker", status: "ended", task: "t", ...row }],
    }),
  })

  test("a folder on another branch is refused, naming both branches and a fresh start", async () => {
    const dir = onBranch("PG-1-old")
    const r = await spawn(
      ["resume", "worker-x", dir, SID, "--check"],
      [],
      rowed({ branch: "PG-2-new" }),
      undefined,
      pin,
    )
    expect(r.code).toBe(1)
    expect(r.err).toContain("PG-1-old")
    expect(r.err).toContain("PG-2-new")
    expect(r.err).toContain("spawn.sh worker worker-x")
  })

  test("a folder on the row's branch passes", async () => {
    const dir = onBranch("PG-2-new")
    const r = await spawn(
      ["resume", "worker-x", dir, SID, "--check"],
      [],
      rowed({ branch: "PG-2-new" }),
      undefined,
      pin,
    )
    expect(r.err).toBe("")
    expect(r.code).toBe(0)
  })

  test("a row with no branch passes", async () => {
    const dir = onBranch("PG-1-old")
    const r = await spawn(
      ["resume", "worker-x", dir, SID, "--check"],
      [],
      rowed({}),
      undefined,
      pin,
    )
    expect(r.err).toBe("")
    expect(r.code).toBe(0)
  })
})
