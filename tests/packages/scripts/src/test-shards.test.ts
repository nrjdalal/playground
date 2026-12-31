import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { clockExempt } from "../../../../packages/scripts/src/clock-exempt"
import { CLOCK_SETUP, clocksFor, shards } from "../../../../packages/scripts/src/test-shards"

const sum = (files: string[], timings: Record<string, number>) =>
  files.reduce((total, file) => total + (timings[file] ?? 0), 0)

test("files go longest first to the lightest shard, as many shards as the budget needs", () => {
  const timings = { a: 90, b: 80, c: 70, d: 30, e: 20, f: 10 }
  const split = shards(timings, Object.keys(timings), 100)
  expect(split).toHaveLength(3)
  expect(split.map((files) => sum(files, timings))).toEqual([100, 100, 100])
  expect(split).toEqual([
    ["a", "f"],
    ["b", "e"],
    ["c", "d"],
  ])
})

test("a file with no timing goes to the lightest shard, and none is dropped", () => {
  const timings = { a: 90, b: 40, c: 30 }
  const split = shards(timings, ["a", "b", "c", "new"], 120)
  expect(split).toEqual([["a"], ["b", "c", "new"]])
  expect(split.flat().sort()).toEqual(["a", "b", "c", "new"])
})

test("several new files spread across the shards rather than piling on one", () => {
  const split = shards({ a: 60, b: 60 }, ["a", "b", "x", "y"], 120)
  expect(split).toEqual([
    ["a", "x"],
    ["b", "y"],
  ])
})

test("a timing for a file that is gone is ignored, and one shard is the least", () => {
  expect(shards({ gone: 500, a: 10 }, ["a"], 100)).toEqual([["a"]])
  expect(shards({}, [], 100)).toEqual([[]])
})

test("the shard count grows with the suite", () => {
  const timings = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`f${i}`, 25]))
  expect(shards(timings, Object.keys(timings).slice(0, 20), 100)).toHaveLength(5)
  expect(shards(timings, Object.keys(timings), 100)).toHaveLength(10)
})

test("a plain pull request leaves the clock-ahead pass out; a ship, a change to its set-up and the daily run start it", () => {
  const real = { ahead: false, real: true }
  const both = { ahead: true, real: true }
  expect(clocksFor("pull_request", false, ["README.md", "tests/a.test.ts"])).toEqual(real)
  expect(clocksFor("workflow_dispatch", false, [])).toEqual(both)
  for (const path of CLOCK_SETUP)
    expect(clocksFor("pull_request", false, ["README.md", path])).toEqual(both)
  for (const daily of ["schedule", "workflow_dispatch"])
    expect(clocksFor(daily, true, [])).toEqual({ ahead: true, real: false })
  expect(clocksFor(undefined, false, [])).toEqual(both)
})

test("every file of the clock-ahead pass's set-up stands", async () => {
  for (const path of CLOCK_SETUP)
    expect([path, await Bun.file(join(import.meta.dir, "../../../..", path)).exists()]).toEqual([
      path,
      true,
    ])
})

test("legs reads the event, CLOCK_ONLY and what the merge changes over its first parent", () => {
  const cli = join(import.meta.dir, "../../../../packages/scripts/src/test-shards.ts")
  const repo = mkdtempSync(join(tmpdir(), "test-shards-"))
  const git = (...args: string[]) => {
    const run = Bun.spawnSync(
      [
        "git",
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@example.com",
        "-c",
        "core.hooksPath=/dev/null",
        ...args,
      ],
      { cwd: repo },
    )
    expect(run.exitCode).toBe(0)
  }
  // the merge GitHub checks out: a branch that touched `path` into its base
  const merge = (path: string) => {
    git("checkout", "-q", "-b", "side")
    mkdirSync(join(repo, path, ".."), { recursive: true })
    writeFileSync(join(repo, path), "// changed\n")
    git("add", "-A")
    git("commit", "-qm", "side")
    git("checkout", "-q", "base")
    git("merge", "-q", "--no-ff", "-m", "merge", "side")
    git("branch", "-qD", "side")
  }
  const { CLOCK_AHEAD_DAYS: _, ...env } = process.env
  const clocks = (event: string, only = "") => {
    const child = Bun.spawnSync(["bun", cli, "legs"], {
      cwd: repo,
      env: { ...env, CLOCK_ONLY: only, GITHUB_EVENT_NAME: event },
    })
    expect(child.stderr.toString()).toBe("")
    const { include } = JSON.parse(child.stdout.toString()) as { include: { clock: string }[] }
    return include.map((leg) => leg.clock)
  }
  try {
    git("init", "-q", "-b", "base")
    mkdirSync(join(repo, "tests"))
    writeFileSync(join(repo, "tests/a.test.ts"), "")
    git("add", "-A")
    git("commit", "-qm", "base")
    merge("tests/b.test.ts")
    expect(clocks("pull_request")).toEqual([""])
    expect(clocks("workflow_dispatch")).toEqual(["", "30"])
    expect(clocks("schedule", "true")).toEqual(["30"])
    expect(clocks("workflow_dispatch", "true")).toEqual(["30"])
    merge("tests/clock-ahead.ts")
    expect(clocks("pull_request")).toEqual(["", "30"])
  } finally {
    rmSync(repo, { force: true, recursive: true })
  }
})

test("the CLI prints both clocks' legs and each shard's files as paths bun reads as paths, the clock-ahead pass without its exempt files", () => {
  const cli = join(import.meta.dir, "../../../../packages/scripts/src/test-shards.ts")
  const { CLOCK_AHEAD_DAYS: _, ...env } = process.env
  const run = (clock: string, ...args: string[]) => {
    const child = Bun.spawnSync(["bun", cli, ...args], {
      env: clock ? { ...env, CLOCK_AHEAD_DAYS: clock } : env,
    })
    expect(child.stderr.toString()).toBe("")
    expect(child.exitCode).toBe(0)
    return child.stdout.toString()
  }
  const { include } = JSON.parse(run("", "legs")) as { include: { clock: string; shard: number }[] }
  const files = (clock: string) => {
    const legs = include.filter((leg) => leg.clock === clock).map((leg) => leg.shard)
    expect(legs).toEqual(legs.map((_, i) => i + 1))
    return legs.flatMap((shard) => run(clock, "files", String(shard)).trim().split("\n"))
  }
  const real = files("")
  const ahead = files("30")
  expect(real.length).toBeGreaterThan(ahead.length)
  for (const all of [real, ahead]) {
    expect(all.every((file) => file.startsWith("./tests/") && file.endsWith(".test.ts"))).toBe(true)
    expect(new Set(all).size).toBe(all.length)
  }
  expect(real).toContain("./tests/packages/scripts/src/test-shards.test.ts")
  expect(ahead.toSorted()).toEqual(real.filter((file) => !clockExempt(file)).toSorted())
  expect(real).toContain("./tests/scripts/roster.test.ts")
  expect(ahead).not.toContain("./tests/scripts/roster.test.ts")
})
