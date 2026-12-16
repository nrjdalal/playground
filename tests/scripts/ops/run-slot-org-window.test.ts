import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { SCRIPT, machine, runSlot, type Setup } from "./run-slot-fake"

// a check waits on its run's exit or a line it prints, so the timeout only catches a hang
setDefaultTimeout(60_000)

type Machine = ReturnType<typeof machine>

// "HH:MM" in UTC, `minutes` from now
const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString().slice(11, 16)
const today = () => new Date().toISOString().slice(0, 10)
const INSIDE = () => `${at(-60)}-${at(60)}`
const OUTSIDE = () => `${at(120)}-${at(180)}`

// a fixture jobs.json in the case's own data folder: the start job's row, which slots.windowJob names, with its hours and days off, and any other rows
const jobs = (
  m: Machine,
  config: Record<string, unknown>,
  row: Record<string, unknown> = {},
  others: Record<string, unknown>[] = [],
) => {
  const ops = join(m.root, "claude", "playground", "ops")
  mkdirSync(ops, { recursive: true })
  writeFileSync(
    join(ops, "jobs.json"),
    JSON.stringify({ jobs: [{ config, name: "acme-start", org: "acme-co", ...row }, ...others] }),
  )
}
// a machine whose slots.windowJob names the start job's row
const windowed = (setup: Setup = {}) => machine({ windowJob: "acme-start", ...setup })
const ORG = { agents: [{ name: "worker-lw", repo: "acme-co/web" }] }

// three of the four lanes held, so one lane stays open
const threeHeld = (m: Machine) => {
  for (const s of ["run-slot", "run-slot-2", "run-slot-3"]) m.hold(s, 1, "small")
}

describe("in an org job's window, a run that is not an org's leaves the org's runs a lane", () => {
  // a medium run, since a small one may take the last lane while no org run waits (below)
  test("a Playground run waits rather than take the last open lane", async () => {
    const m = windowed()
    jobs(m, { hours: INSIDE() })
    threeHeld(m)
    expect(await m.waits("worker-pg", { RUN_SLOT_SIZE: "medium" })).toBe(true)
  })

  // the start job's inWindow reads a row with no hours as any time
  test("a row with no hours stands all day", async () => {
    const m = windowed()
    jobs(m, {})
    threeHeld(m)
    expect(await m.waits("worker-pg", { RUN_SLOT_SIZE: "medium" })).toBe(true)
  })

  test("a Playground run takes a lane while another stays free", async () => {
    const m = windowed()
    jobs(m, { hours: INSIDE() })
    m.hold("run-slot", 1, "small")
    m.hold("run-slot-2", 1, "small")
    expect(await m.runs("worker-pg", { RUN_SLOT_SIZE: "medium" })).toBe(true)
  })

  test("an org's run takes the last open lane", async () => {
    const m = windowed({ roster: ORG })
    jobs(m, { hours: INSIDE() })
    threeHeld(m)
    expect(await m.runs("worker-lw", { RUN_SLOT_SIZE: "small" })).toBe(true)
  })

  test("an org's run takes the one open lane", async () => {
    const m = windowed({ load1: 50, load5: 2, roster: ORG })
    jobs(m, { hours: INSIDE() })
    expect(await m.runs("worker-lw", { RUN_SLOT_SIZE: "small" })).toBe(true)
  })
})

// PG-3520, 11 Dec: with the lanes shut and nothing held, a medium head waited 2723 s on an idle queue for the lane kept for an org's run, which no org run asked for; the ruling lets a small run take it while no org run waits
describe("in an org job's window, a small run takes the reserved lane while no org run waits", () => {
  const PG = { agents: [...ORG.agents, { name: "worker-pg", status: "working" }] }

  test("a small run takes the one open lane, nothing held and no org run waiting", async () => {
    const m = windowed({ load1: 50, load5: 2 })
    jobs(m, { hours: INSIDE() })
    expect(await m.runs("worker-pg", { RUN_SLOT_SIZE: "small" })).toBe(true)
  })

  test("a small run takes the last open lane of four, no org run waiting", async () => {
    const m = windowed()
    jobs(m, { hours: INSIDE() })
    threeHeld(m)
    expect(await m.runs("worker-pg", { RUN_SLOT_SIZE: "small" })).toBe(true)
  })

  for (const size of ["medium", "big"])
    test(`a ${size} run still waits while one lane alone is open`, async () => {
      const m = windowed({ load1: 50, load5: 2 })
      jobs(m, { hours: INSIDE() })
      expect(await m.waits("worker-pg", { RUN_SLOT_SIZE: size })).toBe(true)
    })

  test("an org run that asks while a small run holds the lane goes next, ahead of an older Playground waiter", async () => {
    const m = windowed({ load1: 50, load5: 2, roster: PG })
    jobs(m, { hours: INSIDE() })
    m.hold("run-slot", 1, "small")
    m.ticket(2, "worker-pg", "s2 21 1 small", 60)
    m.ticket(3, "worker-lw", "s2 11 1 small")
    const pg = `2-${process.pid}-worker-pg`
    const org = `3-${process.pid}-worker-lw`
    expect(await m.canTake("run-slot", org)).toBe(false)
    m.release("run-slot")
    expect(await m.canTake("run-slot", org)).toBe(true)
    expect(await m.canTake("run-slot", pg)).toBe(false)
  })
})

// medium runs, since a small one takes the last lane inside a window too while no org run waits, so only a medium one tells the window off from on
describe("outside an org job's window the lanes are as before", () => {
  for (const [what, config, row] of [
    ["outside its hours", { hours: OUTSIDE() }, {}],
    ["on a day off", { daysOff: [today()], hours: INSIDE() }, {}],
    ["while its row is disabled", { hours: INSIDE() }, { disabled: true }],
    ["while slots.windowJob names another row", { hours: INSIDE() }, { name: "acme-other" }],
  ] as const)
    test(`a Playground run takes the last open lane ${what}`, async () => {
      const m = windowed()
      jobs(m, config, row)
      threeHeld(m)
      expect(await m.runs("worker-pg", { RUN_SLOT_SIZE: "medium" })).toBe(true)
    })

  // another org row with the same hours and no days off, as a weekday alert keeps its own days in code, keeps no window on the start job's day off
  test("a Playground run takes the last open lane on the start job's day off, beside another org row inside its hours", async () => {
    const m = windowed()
    jobs(m, { daysOff: [today()], hours: INSIDE() }, {}, [
      { config: { hours: INSIDE() }, name: "acme-alert", org: "acme-co" },
    ])
    threeHeld(m)
    expect(await m.runs("worker-pg", { RUN_SLOT_SIZE: "medium" })).toBe(true)
  })

  test("a Playground run takes the last open lane while slots.windowJob is unset", async () => {
    const m = machine()
    jobs(m, { hours: INSIDE() })
    threeHeld(m)
    expect(await m.runs("worker-pg", { RUN_SLOT_SIZE: "medium" })).toBe(true)
  })

  test("a Playground run takes the one open lane with no jobs.json", async () => {
    const m = windowed({ load1: 50, load5: 2 })
    expect(await m.runs("worker-pg", { RUN_SLOT_SIZE: "medium" })).toBe(true)
  })
})

describe("run-slot.sh org-window", () => {
  const window = async (m: Machine) => {
    const p = runSlot(["bash", SCRIPT, "org-window"], { cwd: m.root, env: m.env(), ops: m.ops })
    return await p.exited
  }

  test("exits 0 inside the hours, a window past midnight included", async () => {
    const m = windowed()
    jobs(m, { hours: INSIDE() })
    expect(await window(m)).toBe(0)
    jobs(m, { hours: `${at(5)}-${at(-5)}` })
    expect(await window(m)).toBe(1)
    jobs(m, { hours: `${at(-5)}-${at(-10)}` })
    expect(await window(m)).toBe(0)
  })

  test("exits 1 outside them, on a day off, with no jobs.json and while slots.windowJob is empty", async () => {
    const m = windowed()
    expect(await window(m)).toBe(1)
    jobs(m, { hours: OUTSIDE() })
    expect(await window(m)).toBe(1)
    jobs(m, { daysOff: [today()], hours: INSIDE() })
    expect(await window(m)).toBe(1)
    const unset = machine({ windowJob: "" })
    jobs(unset, { hours: INSIDE() })
    expect(await window(unset)).toBe(1)
  })
})
