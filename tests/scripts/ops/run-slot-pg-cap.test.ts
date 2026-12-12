import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { SCRIPT, WAITING, machine, type Setup } from "./run-slot-fake"

// a check waits on its run's exit or a line it prints, so the timeout only catches a hang
setDefaultTimeout(60_000)

type Machine = ReturnType<typeof machine>

// this checkout, so a run started in it is a Playground run, as one in any of its worktrees is
const REPO = join(import.meta.dir, "../../..")
const SMALL = { RUN_SLOT_SIZE: "small" }
const ROSTER = {
  agents: [
    { name: "worker-lw", repo: "acme-co/web" },
    { name: "worker-pg", pr: "https://github.com/acme/app/pull/1" },
    { name: "reviewer-pg", worker: "worker-pg" },
  ],
}
// a machine at the factory's cap of 2 Playground runs, every lane open
const capped = (setup: Setup = {}) => machine({ playgroundRuns: 2, roster: ROSTER, ...setup })
// a Playground run, started in this checkout
const pg = (m: Machine, who = "worker-pg") => m.start(who, SMALL, SCRIPT, ["touch"], REPO)
// a run started in a repo of its own, as ZeroStarter's checkout is
const zs = (m: Machine) => {
  const dir = join(m.root, "zerostarter")
  mkdirSync(dir)
  Bun.spawnSync(["git", "init", "-q", dir])
  return m.start("worker-zs", SMALL, SCRIPT, ["touch"], dir)
}
// two Playground runs hold run-slot and run-slot-2, so two lanes stay open
const twoHeld = (m: Machine) => {
  m.hold("run-slot", 1, "small")
  m.hold("run-slot-2", 1, "small")
}
// a run outside the cap holds the slot: its marker names the holder's pid, as run-slot writes it when such a run takes a slot
const outsideHolds = (m: Machine, slot: string, pid = process.pid) => {
  m.hold(slot, 1, "small")
  writeFileSync(join(m.ops, `${slot}.outside`), `${pid}\n`)
}

describe("run-slot holds the Playground runs to slots.playgroundRuns at once, 2 here", () => {
  test("a worker's third Playground run waits while two hold slots", async () => {
    const m = capped()
    twoHeld(m)
    expect(await pg(m).waits()).toBe(true)
  })

  test("a checker's third Playground run waits while two hold slots", async () => {
    const m = capped()
    twoHeld(m)
    expect(await pg(m, "reviewer-pg").waits()).toBe(true)
  })

  test("when one of the two ends, the queued Playground run starts", async () => {
    const m = capped()
    twoHeld(m)
    const run = pg(m)
    expect(await run.saw(WAITING)).toBe(true)
    m.release("run-slot-2")
    expect(await run.ran()).toBe(true)
  })

  test("an org's run starts beside the two while a Playground run waits", async () => {
    const m = capped()
    twoHeld(m)
    const run = pg(m)
    expect(await run.saw(WAITING)).toBe(true)
    expect(await m.runs("worker-lw", SMALL)).toBe(true)
    expect(await run.waits()).toBe(true)
  })

  test("a ZeroStarter run starts beside the two, past an older Playground waiter", async () => {
    const m = capped()
    twoHeld(m)
    const run = pg(m)
    expect(await run.saw(WAITING)).toBe(true)
    expect(await zs(m).ran()).toBe(true)
    expect(await run.waits()).toBe(true)
  })

  test("a run outside the cap leaves the count, so a second Playground run starts beside it", async () => {
    const m = capped()
    m.hold("run-slot", 1, "small")
    outsideHolds(m, "run-slot-2")
    expect(await pg(m).ran()).toBe(true)
  })

  test("a marker that names another pid counts its holder as a Playground run", async () => {
    const m = capped()
    m.hold("run-slot", 1, "small")
    outsideHolds(m, "run-slot-2", 1)
    expect(await pg(m).waits()).toBe(true)
  })

  test("a cap of 3 lets a third Playground run start", async () => {
    const m = capped({ playgroundRuns: 3 })
    twoHeld(m)
    expect(await pg(m).ran()).toBe(true)
  })

  test("the merge train starts past the cap, as it passes single", async () => {
    const m = capped()
    twoHeld(m)
    expect(await m.start("ops-merge-train", SMALL, SCRIPT, ["touch"], REPO).ran()).toBe(true)
  })

  test("can-take reads a ticket's outside mark against the cap", async () => {
    const m = capped()
    twoHeld(m)
    const asked = Math.floor(Date.now() / 1000)
    m.ticket(1, "worker-pg", `s2 21 1 small - ${asked}`)
    m.ticket(2, "worker-zs", `s2 21 1 small - ${asked} - outside`)
    expect(await m.canTake("run-slot-3", `1-${process.pid}-worker-pg`)).toBe(false)
    expect(await m.canTake("run-slot-3", `2-${process.pid}-worker-zs`)).toBe(true)
  })
})
