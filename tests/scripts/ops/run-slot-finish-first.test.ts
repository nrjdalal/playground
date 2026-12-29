import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { chmodSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { SCRIPT, WAITING, machine } from "./run-slot-fake"

setDefaultTimeout(60_000)

const GREEN_PR = "https://github.com/acme/app/pull/5"
const OPEN_PR = "https://github.com/acme/app/pull/6"
const run = (name: string, conclusion: string, id: number) => ({
  conclusion,
  id,
  name,
  status: "completed",
})
// gh as the CI read meets it: PR 5's head has every required check passed, PR 6's a failed test, and any other read fails
const GH = {
  down: "exit 1",
  green: `case "$2" in
  */pulls/5) echo green ;;
  */pulls/6) echo red ;;
  */commits/green/check-runs*) echo '${JSON.stringify([run("Audit, Lint, and Build", "success", 1), run("test", "success", 2)])}' ;;
  */commits/red/check-runs*) echo '${JSON.stringify([run("Audit, Lint, and Build", "success", 1), run("test", "failure", 2)])}' ;;
  *) exit 1 ;;
esac`,
  slow: "exec sleep 8",
}

// The order two waiters take the one slot a held run frees: `first`'s run, asked first and medium unless `sizes` says, then `second`'s newer one, small unless `sizes` says, a touched-green chunk when it names its set (RUN_SLOT_FILES); a small run holds each of the four slots, so either run fits the units beside them and the order alone decides, and run-slot is the one that frees
const order = async (
  agents: { name: string; owner?: string; pr?: string; worker?: string }[],
  first: string,
  second: string,
  gh = GH.green,
  sizes = ["medium", "small"],
) => {
  const m = machine({ idle: 30, roster: { agents } })
  // the CI read takes the factory's repo from this store, since the runner host's checkout has no origin to take it from (issue 4681)
  m.set({ "factory.repo": "acme/app", "slots.playgroundRuns": 4 })
  writeFileSync(join(m.bin, "gh"), `#!/bin/bash\n${gh}\n`)
  chmodSync(join(m.bin, "gh"), 0o755)
  for (const slot of ["run-slot", "run-slot-2", "run-slot-3", "run-slot-4"])
    m.hold(slot, 1, "small")
  const older = m.start(first, { RUN_SLOT_SIZE: sizes[0]! })
  expect(await older.saw(WAITING)).toBe(true)
  const newer = m.start(second, { RUN_SLOT_FILES: "12", RUN_SLOT_SIZE: sizes[1]! })
  expect(await newer.saw(WAITING)).toBe(true)
  m.release("run-slot")
  expect(await older.ran()).toBe(true)
  expect(await newer.ran()).toBe(true)
  return readFileSync(join(m.ops, "run-slot.runs.log"), "utf8")
    .split("\n")
    .filter((l) => l.split(" ")[1] === "start")
    .map((l) => l.split(" ")[2])
}

describe("finish-first: a checker's run for a PR whose CI is otherwise green is its last gate", () => {
  const worker = (pr: string) => [
    { name: "worker-a", pr },
    { name: "a1b2c3-tester", worker: "worker-a" },
    { name: "worker-b" },
  ]

  test("a tester's run on a green PR starts before a newer worker's touched-green start", async () => {
    expect(await order(worker(GREEN_PR), "a1b2c3-tester", "worker-b")).toEqual([
      "a1b2c3-tester",
      "worker-b",
    ])
  })

  test("an owner's-ask touched-green start, newer and bigger, still goes before a finish-first one", async () => {
    const agents = [...worker(GREEN_PR), { name: "worker-e", owner: "the owner" }]
    expect(await order(agents, "a1b2c3-tester", "worker-e", GH.green, ["small", "medium"])).toEqual(
      ["worker-e", "a1b2c3-tester"],
    )
  })

  // a reviewer's run on a green PR against a newer small run of a reviewer whose PR has a failed check
  const reviewers = [
    { name: "worker-a", pr: GREEN_PR },
    { name: "a1b2c3-reviewer", worker: "worker-a" },
    { name: "worker-d", pr: OPEN_PR },
    { name: "d4e5f6-reviewer", worker: "worker-d" },
  ]

  test("a reviewer's run on a green PR starts before a newer run of a reviewer whose PR is not", async () => {
    expect(await order(reviewers, "a1b2c3-reviewer", "d4e5f6-reviewer")).toEqual([
      "a1b2c3-reviewer",
      "d4e5f6-reviewer",
    ])
  })

  test("a failed CI read ranks it as before, small first", async () => {
    expect(await order(reviewers, "a1b2c3-reviewer", "d4e5f6-reviewer", GH.down)).toEqual([
      "d4e5f6-reviewer",
      "a1b2c3-reviewer",
    ])
  })

  test("so does a CI read slower than its bound", async () => {
    expect(await order(reviewers, "a1b2c3-reviewer", "d4e5f6-reviewer", GH.slow)).toEqual([
      "d4e5f6-reviewer",
      "a1b2c3-reviewer",
    ])
  })

  test("a run on a PR with a failed check ranks as before", async () => {
    const agents = [...reviewers, { name: "g7h8j9-reviewer" }]
    expect(await order(agents, "d4e5f6-reviewer", "g7h8j9-reviewer")).toEqual([
      "g7h8j9-reviewer",
      "d4e5f6-reviewer",
    ])
  })
})

describe("the tester class", () => {
  test("a tester's run, its PR's CI unread, starts before a newer worker's", async () => {
    const agents = [
      { name: "worker-a", pr: OPEN_PR },
      { name: "a1b2c3-tester", worker: "worker-a" },
      { name: "worker-b" },
    ]
    expect(await order(agents, "a1b2c3-tester", "worker-b", GH.down)).toEqual([
      "a1b2c3-tester",
      "worker-b",
    ])
  })

  test("while a worker's medium run keeps today's order behind a newer small one", async () => {
    expect(
      await order([{ name: "worker-c" }, { name: "worker-b" }], "worker-c", "worker-b"),
    ).toEqual(["worker-b", "worker-c"])
  })
})

// review round 1: the seventh class left the wall's reset at six, so a worker's ticket behind an unranked one stopped the walk under set -u
describe("a wall", () => {
  test("keeps a worker's ticket behind it in the queue's order", () => {
    const m = machine()
    m.ticket(1, "worker-old", "s2")
    m.ticket(2, "worker-x", "s2 21 1 small")
    const run = Bun.spawnSync(["bash", SCRIPT, "room"], { cwd: m.root, env: m.env() })
    expect(run.stderr.toString()).not.toContain("unbound variable")
    expect(run.stdout.toString().trim().split(" ")[3]).toBe("2")
  })
})
