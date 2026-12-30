import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import {
  appendFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"

import { herdrCalls, herdrPin, lw, opened, root, scratch, spawn } from "./spawn-fake"

// Every case runs spawn.sh, which starts fake processes and waits on them.
setDefaultTimeout(40_000)

const NAME = "k7pq2m-worker"
// A session's data folder is never inside the test sandbox, so a marker naming another folder has spawn.sh compare its copy as a session's start does.
const SESSION = { TEST_SANDBOX_HOME: "/elsewhere" }

// A main checkout of its own and two worktrees of it: one holding the same spawn.sh, one holding a changed copy.
let main: string
const copy = (tree: "" | "changed" | "same") => join(main, tree, "scripts", "spawn.sh")
beforeAll(() => {
  main = realpathSync(mkdtempSync(join(scratch, "main-own-copy-")))
  const git = (...args: string[]) =>
    expect(Bun.spawnSync(["git", ...args], { cwd: main, stderr: "ignore" }).exitCode).toBe(0)
  mkdirSync(join(main, "scripts", "ops"), { recursive: true })
  for (const file of ["scripts/spawn.sh", "scripts/ops/run-slot.sh", "packages/env/src"])
    cpSync(join(root, file), join(main, file), { recursive: true })
  // the open pull requests' count runs the checkout's own helper, and an empty one caps nothing
  mkdirSync(join(main, "packages", "scripts", "src", "spawn"), { recursive: true })
  writeFileSync(join(main, "packages", "scripts", "src", "spawn", "open-prs.ts"), "")
  git("init", "-q", "-b", "main")
  git("add", ".")
  git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "x")
  for (const tree of ["changed", "same"]) git("worktree", "add", "-q", "--detach", tree)
  appendFileSync(copy("changed"), "# a change\n")
})

const differs = () =>
  `spawn.sh refuses: this copy, ${copy("changed")}, differs from the main checkout's, so it can lack a fix; run ${copy("")} with the same words\n`

// What a run adds to its home, bun's own cache aside, so a refusal is seen to write and open nothing.
const run = async (args: string[], env: Record<string, string>, path: string) => {
  let before: string[] = []
  const list = (home: string) => readdirSync(home, { recursive: true }).map(String).sort()
  const r = await spawn(args, [], env, path, undefined, (home) => {
    writeFileSync(join(home, "key"), "fake key\n")
    before = list(home)
  })
  return {
    ...r,
    wrote: list(r.home).filter((file) => !before.includes(file) && !file.startsWith(".bun")),
  }
}

describe("a start from a worktree's copy that differs from the main checkout's is refused", () => {
  test.each([
    ["a worker's start", ["worker", NAME, "b.md"]],
    ["a runner's start", ["runner", "k7pq2m-runner", "b.md"]],
    ["a checker's column", ["column", "reviewer", "k7pq2m-reviewer", NAME, "w1:p1", "b.md"]],
    ["a probe's start", ["probe", "k7pq2m-probe", NAME, "b.md"]],
    ["a manager's start", ["manager", "ops", "b.md"]],
    ["a resume", ["resume", NAME, "{home}"]],
    ["a restore", ["restore"]],
    ["--check", ["worker", NAME, "b.md", "--check"]],
    [
      "a start on another machine",
      ["worker", NAME, "b.md", "--ssh", "pride@spark-bravo", "--key", "{home}/key"],
    ],
  ])("%s, writing nothing and naming the path to run", async (_, args) => {
    const r = await run(args, SESSION, copy("changed"))
    expect(r.err).toBe(differs())
    expect(r.code).toBe(1)
    expect(r.wrote).toEqual([])
  })

  test("with no test sandbox named at all", async () => {
    const r = await run(["worker", NAME, "b.md"], { TEST_SANDBOX_HOME: "" }, copy("changed"))
    expect(r.err).toBe(differs())
    expect(r.code).toBe(1)
  })

  test("a main checkout with no spawn.sh to compare is refused in its own words", async () => {
    renameSync(copy(""), `${copy("")}.gone`)
    try {
      const r = await run(["worker", NAME, "b.md"], SESSION, copy("same"))
      expect(r.err).toBe(
        `spawn.sh refuses: it cannot compare this copy with the main checkout's, since ${copy("")} is missing or cannot be read\n`,
      )
      expect(r.code).toBe(1)
      expect(r.wrote).toEqual([])
    } finally {
      renameSync(`${copy("")}.gone`, copy(""))
    }
  })
})

describe("every other run goes on", () => {
  test.each([
    ["the main checkout's copy", ""],
    ["a worktree's same copy", "same"],
  ] as const)("a start from %s", async (_, tree) => {
    // --reads-only, since a building worker is refused in the main checkout
    const r = await run(["worker", NAME, "b.md", "--reads-only"], SESSION, copy(tree))
    expect(r.code, r.err).toBe(0)
    expect(opened(r)?.[3]).toBe(join(main, tree).replace(/\/$/, ""))
  })

  test("a test's changed copy, whose data folder is inside the test sandbox", async () => {
    const r = await run(["worker", NAME, "b.md"], {}, copy("changed"))
    expect(r.code, r.err).toBe(0)
  })

  const pane = (home: string) => {
    herdrPin()(home)
    for (const dir of ["resume", "runtimes"]) mkdirSync(lw(home, dir), { recursive: true })
    writeFileSync(lw(home, "resume", `${NAME}.sh`), "#!/bin/bash\n# server: playground\nexec x\n")
    writeFileSync(lw(home, "runtimes", NAME), "herdr\n")
    const panes = [{ label: NAME, pane_id: "w3:p1", workspace_id: "w3" }]
    writeFileSync(join(home, "herdr.panes"), JSON.stringify({ result: { panes } }))
  }
  test.each(["close", "read"])("%s from a changed copy, since it starts nothing", async (mode) => {
    const r = await spawn([mode, NAME], [], SESSION, copy("changed"), undefined, pane)
    expect(r.code, r.err).toBe(0)
    expect(herdrCalls(r).some((c) => c[0] === "pane" && c[1] === mode)).toBe(true)
  })

  test("a call with no mode prints the usage", async () => {
    const r = await spawn([], [], SESSION, copy("changed"))
    expect(r.code).toBe(2)
    expect(r.err).toContain("spawn.sh worker")
  })
})
