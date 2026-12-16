import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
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
    { name: "worker-zr", repo: "acme/zerostarter" },
    { name: "reviewer-pg", worker: "worker-pg" },
    { name: "reviewer-zr", worker: "worker-zr" },
  ],
}
// a machine at the factory's cap of 2 Playground runs, every lane open
const capped = (setup: Setup = {}) => machine({ playgroundRuns: 2, roster: ROSTER, ...setup })
// a Playground run, started in this checkout
const pg = (m: Machine, who = "worker-pg") => m.start(who, SMALL, SCRIPT, ["touch"], REPO)
// a repo of its own, as ZeroStarter's checkout is
const zsRepo = (m: Machine) => {
  const dir = join(m.root, "zerostarter")
  mkdirSync(dir)
  Bun.spawnSync(["git", "init", "-q", dir])
  return dir
}
// a run started in that repo
const zs = (m: Machine) => m.start("worker-zs", SMALL, SCRIPT, ["touch"], zsRepo(m))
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

  // review round 1: an org's session runs from the Playground checkout, so its roster entry (an org's repo, CLASS 1) puts it outside
  test("an org's run from this checkout starts beside the two while a Playground run waits", async () => {
    const m = capped()
    twoHeld(m)
    const run = pg(m)
    expect(await run.saw(WAITING)).toBe(true)
    expect(await pg(m, "worker-lw").ran()).toBe(true)
    expect(await run.waits()).toBe(true)
  })

  // review round 1: a ZeroStarter session's roster pr or repo names another repo than factory.repo, so a chain that cd's into its clone from this checkout starts too
  for (const who of ["worker-zr", "reviewer-zr"])
    test(`a run from this checkout by ${who}, whose roster names another repo than factory.repo, starts beside the two`, async () => {
      const m = capped()
      twoHeld(m)
      expect(await pg(m, who).ran()).toBe(true)
    })

  test("a ZeroStarter run starts beside the two, past an older Playground waiter", async () => {
    const m = capped()
    twoHeld(m)
    const run = pg(m)
    expect(await run.saw(WAITING)).toBe(true)
    expect(await zs(m).ran()).toBe(true)
    expect(await run.waits()).toBe(true)
  })

  // review round 1: a ZeroStarter or org session runs from the Playground checkout and names its own folder by a -C or --cwd word (box_dir)
  test("a run from this checkout whose env -C names another repo starts beside the two", async () => {
    const m = capped()
    twoHeld(m)
    expect(
      await m.start("worker-zs", SMALL, SCRIPT, ["env", "-C", zsRepo(m), "touch"], REPO).ran(),
    ).toBe(true)
  })

  test("a run from outside whose env -C names this checkout waits as a Playground run", async () => {
    const m = capped()
    twoHeld(m)
    expect(await m.start("worker-pg", SMALL, SCRIPT, ["env", "-C", REPO, "touch"]).waits()).toBe(
      true,
    )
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

  // review round 2: run-slot itself writes the marker as an outside run takes its slot, and free() takes it away as that run ends
  test("a live ZeroStarter run marks its own slot outside, so a second Playground run starts beside it, and its end takes the marker", async () => {
    const m = capped()
    m.hold("run-slot", 1, "small")
    const gate = join(m.root, "gate.sh")
    writeFileSync(gate, '#!/bin/sh\nwhile [ ! -e "$1.go" ]; do sleep 0.05; done\ntouch "$1"\n', {
      mode: 0o755,
    })
    const outside = m.start("worker-zs", SMALL, SCRIPT, [gate], zsRepo(m))
    const slots = ["run-slot-2", "run-slot-3", "run-slot-4"]
    const held = () =>
      slots.find((s) => {
        const line = existsSync(join(m.ops, `${s}.holder`))
          ? readFileSync(join(m.ops, `${s}.holder`), "utf8")
          : ""
        return line.startsWith("worker-zs ")
      })
    expect(await outside.saw(/^run-slot\.sh: worker-zs holds run-slot-[234]$/gm)).toBe(true)
    const slot = held()
    expect(slot).toBeDefined()
    const pid = readFileSync(join(m.ops, `${slot}.holder`), "utf8").split(" ")[1]
    expect(readFileSync(join(m.ops, `${slot}.outside`), "utf8").trim()).toBe(pid)
    expect(await pg(m).ran()).toBe(true)
    writeFileSync(`${outside.marker}.go`, "")
    expect(await outside.ran()).toBe(true)
    expect(existsSync(join(m.ops, `${slot}.outside`))).toBe(false)
  })

  test("a cap of 3 lets a third Playground run start", async () => {
    const m = capped({ playgroundRuns: 3 })
    twoHeld(m)
    expect(await pg(m).ran()).toBe(true)
  })

  // issue 3653, 12 Dec: the cap moved from 2 to 3 at about 19:25Z, and 11 runs queued before it still waited on 2 at 19:37Z with run-slot-3 and run-slot-4 empty
  test("a cap moved from 2 to 3 under a queued waiter reaches it on its next look, so it takes run-slot-3 without a restart", async () => {
    const m = capped()
    twoHeld(m)
    const run = pg(m)
    expect(await run.saw(/^run-slot\.sh: waiting for one of the 2 Playground runs /gm)).toBe(true)
    m.cap(3)
    expect(await run.ran()).toBe(true)
    expect(run.stderr()).toContain("run-slot.sh: worker-pg holds run-slot-3")
  })

  // review round 1: a cap written after a waiter's first read and before its first look was older than every look's mark, so the waiter kept 2
  test("a cap written right after a waiter's first read reaches it, so it takes run-slot-3", async () => {
    const m = capped({ capAfterRead: 3 })
    twoHeld(m)
    const run = pg(m)
    expect(await run.ran()).toBe(true)
    expect(run.stderr()).toContain("run-slot.sh: worker-pg holds run-slot-3")
  })

  for (const who of ["ops-merge-train", "ops-dashboard"])
    test(`${who} starts past the cap, as it passes single`, async () => {
      const m = capped()
      twoHeld(m)
      expect(await m.start(who, SMALL, SCRIPT, ["touch"], REPO).ran()).toBe(true)
    })

  test("a waiter at the cap says it waits for one of the Playground runs to end", async () => {
    const m = capped()
    twoHeld(m)
    const run = pg(m)
    expect(
      await run.saw(
        /^run-slot\.sh: waiting for one of the 2 Playground runs that hold run-slot to run-slot-4 \(slots\.playgroundRuns\) to end$/gm,
      ),
    ).toBe(true)
    expect(await run.waits()).toBe(true)
  })

  // review round 1: spawn.sh's slots gate reads room for any session's start, so a ZeroStarter or org start is never refused for Playground waiters at the cap
  test("room leaves the cap out: two lanes read free beside a Playground waiter at the cap", () => {
    const m = capped()
    twoHeld(m)
    m.ticket(1, "worker-pg", `s2 21 1 small - ${Math.floor(Date.now() / 1000)}`)
    const run = Bun.spawnSync(["bash", SCRIPT, "room"], { cwd: m.root, env: m.env() })
    expect(run.stdout.toString()).toBe("4 2 2 1\n")
  })

  test("can-take reads a ticket's outside mark against the cap", async () => {
    const m = capped()
    twoHeld(m)
    const asked = Math.floor(Date.now() / 1000)
    m.ticket(1, "worker-pg", `s2 21 1 small - ${asked}`)
    m.ticket(2, "worker-zs", `s2 21 1 small - ${asked} - outside`)
    const can = Bun.spawnSync(
      ["bash", SCRIPT, "can-take", "run-slot-3", `1-${process.pid}-worker-pg`],
      { cwd: m.root, env: m.env() },
    )
    expect(can.exitCode).toBe(1)
    expect(can.stderr.toString()).toContain(
      "run-slot.sh: held by the Playground cap: 2 Playground runs hold run-slot to run-slot-4 (slots.playgroundRuns)",
    )
    expect(await m.canTake("run-slot-3", `2-${process.pid}-worker-zs`)).toBe(true)
  })
})
