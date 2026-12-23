import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs"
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

  test("a --sandbox start with no --in, which gets a worktree of its own, is not refused in the main checkout", async () => {
    const r = await spawn(["worker", "worker-x", "b.md", "--sandbox", "--check"], [], {
      PLAYGROUND_REPO: root,
    })
    expect(r.err).not.toContain("is the main checkout")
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

  // #3743: firstEnv writes nothing in another repo's clone, so the lead made an empty .env there by hand
  test("another repo's clone with no .env is refused, naming the Playground worktree to start in beside it", async () => {
    const r = await spawn(
      ["worker", "worker-x", "b.md", "--in", TREE, "--check"],
      [],
      {},
      undefined,
      undefined,
      (home) => {
        worktree(true)(home)
        for (const dir of [["factory"], ["factory", ".claude", "worktrees", "wt"]])
          Bun.spawnSync(["git", "init", "-q", join(home, "code", ...dir)])
      },
    )
    expect(r.code).toBe(1)
    expect(r.err).toContain("is a clone of another repo")
    expect(r.err).toContain("the clone beside it")
    expect(r.err).toContain("/code/factory/.claude/worktrees/<branch>")
    expect(r.err).not.toContain('worktrees/wt")')
  })

  test("a real worktree of the main checkout with no .env is asked for one, never called a clone", async () => {
    const r = await spawn(
      ["worker", "worker-x", "b.md", "--in", TREE, "--check"],
      [],
      {},
      undefined,
      undefined,
      (home) => {
        const main = join(home, "code", "factory")
        const git = (...args: string[]) =>
          expect(Bun.spawnSync(["git", "-C", main, ...args]).exitCode).toBe(0)
        mkdirSync(main, { recursive: true })
        git("init", "-q")
        const as = ["-c", "user.name=t", "-c", "user.email=t@example.com"]
        git(...as, "commit", "-q", "--allow-empty", "-m", "start")
        git("worktree", "add", "-q", ".claude/worktrees/wt", "-b", "wt")
      },
    )
    expect(r.code).toBe(1)
    expect(r.err).toContain("has no .env")
    expect(r.err).not.toContain("is a clone of another repo")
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
  // A git folder at dir on branch, made here.
  const onBranch = (dir: string, branch: string) => {
    mkdirSync(dir, { recursive: true })
    Bun.spawnSync(["git", "init", "-q", "-b", branch, dir])
    return dir
  }
  // A main checkout of the case's own on main, which PLAYGROUND_REPO names, and a worktree folder under it on branch.
  const checkout = (branch: string) => {
    const main = onBranch(mkdtempSync(join(scratch, "main-")), "main")
    return { main, tree: onBranch(join(main, ".claude", "worktrees", "wt"), branch) }
  }
  const rowed = (row: object, main: string) => ({
    PLAYGROUND_REPO: main,
    ROSTER_JSON: JSON.stringify({
      agents: [{ name: "worker-x", role: "worker", status: "ended", task: "t", ...row }],
    }),
  })
  const resume = (dir: string, row: object, main: string) =>
    spawn(["resume", "worker-x", dir, SID, "--check"], [], rowed(row, main), undefined, pin)

  test("a worktree on another branch is refused, naming both branches and a fresh start", async () => {
    const { main, tree } = checkout("PG-1-old")
    const r = await resume(tree, { branch: "PG-2-new" }, main)
    expect(r.code).toBe(1)
    expect(r.err).toContain("PG-1-old")
    expect(r.err).toContain("PG-2-new")
    expect(r.err).toContain("spawn.sh worker worker-x")
  })

  test("a worktree on the row's branch passes", async () => {
    const { main, tree } = checkout("PG-2-new")
    const r = await resume(tree, { branch: "PG-2-new" }, main)
    expect(r.err).toBe("")
    expect(r.code).toBe(0)
  })

  // a worker the restart caught mid-rebase, mid-bisect or on a detached HEAD is on no branch, not on another one
  test("a worktree on no branch passes", async () => {
    const { main, tree } = checkout("PG-2-new")
    const git = (...args: string[]) =>
      Bun.spawnSync([
        "git",
        "-C",
        tree,
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@example.test",
        ...args,
      ])
    git("commit", "-q", "--allow-empty", "-m", "c")
    git("checkout", "-q", "--detach")
    const r = await resume(tree, { branch: "PG-2-new" }, main)
    expect(r.err).toBe("")
    expect(r.code).toBe(0)
  })

  test("a row with no branch passes", async () => {
    const { main, tree } = checkout("PG-1-old")
    const r = await resume(tree, {}, main)
    expect(r.err).toBe("")
    expect(r.code).toBe(0)
  })

  test("the main checkout passes, warning once with the worktree fix", async () => {
    const { main } = checkout("PG-1-old")
    const r = await resume(main, { branch: "PG-2-new" }, main)
    expect(r.code).toBe(0)
    expect(r.err.trim().split("\n")).toHaveLength(1)
    expect(r.err).toContain(`--in ${realpathSync(main)}/.claude/worktrees/`)
  })

  // a firefighting worker resumes in the org's folder, whose branch is never its row's
  test("a folder outside the main checkout's worktrees passes on any branch", async () => {
    const { main } = checkout("PG-1-old")
    const org = onBranch(mkdtempSync(join(scratch, "org-")), "develop")
    const r = await resume(org, { branch: "abc-1-fix" }, main)
    expect(r.err).toBe("")
    expect(r.code).toBe(0)
  })
})

describe("a firefighting start in an org's folder takes no new refusal", () => {
  test("a --priority worker --in an org's folder with no .env passes at once", async () => {
    const r = await spawn(
      [
        "worker",
        "worker-x",
        "b.md",
        "--title",
        "ABC-1 firefight",
        "--in",
        "{home}/code/acme/app",
        "--size",
        "medium",
        "--priority",
        "--reports-to",
        "builder",
        "--check",
      ],
      [],
      {},
      undefined,
      undefined,
      (home) => {
        mkdirSync(join(home, "code", "acme", "app"), { recursive: true })
        writeFileSync(join(home, ".playground", "priority-start.json"), "{}")
      },
    )
    expect(r.err).toBe("")
    expect(r.code).toBe(0)
    expect(r.out).toContain("ok: worker-x can start")
  })
})
