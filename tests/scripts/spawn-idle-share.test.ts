import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { OLD } from "../session-names"
import { procDir } from "./fixtures/proc"
import { capacityLog, minutesAgo, placing, spawn } from "./spawn-fake"

// Every case runs spawn.sh, which starts fake processes and waits on them; one took 19.9s on the loaded runner box, so each gets twice that.
setDefaultTimeout(40_000)

const ticksPath = (home: string) => join(home, ".playground", "ops", "cpu-ticks.jsonl")
// One CPU ticks sample 5 minutes behind /proc/stat's recorded line (851000 idle of 1001500), so the share since it reads `idle5`%.
const ticks = (idle5: number) => (home: string) =>
  writeFileSync(
    ticksPath(home),
    `${JSON.stringify({ at: minutesAgo(5), idle: 851_000 - idle5 * 100, total: 1_001_500 - 10_000 })}\n`,
  )
// A medium start's line is the cores less a quarter, so 11.25 of 15 cores.
const medium = ["runner", "runner-x", "b.md", "--size", "medium"]

type Machine = {
  cores?: number
  idle?: number
  idle5?: number | null
  load1?: number
  load5?: number
}
const start = (
  { cores = 15, idle = 55, idle5 = 60, load1 = 1, load5 = 13 }: Machine = {},
  { args = medium, env = {} }: { args?: string[]; env?: Record<string, string> } = {},
) =>
  spawn(
    args,
    [],
    {
      FAKE_CPU_IDLE: idle.toFixed(2),
      FAKE_LOAD1: load1.toFixed(2),
      FAKE_LOAD5: load5.toFixed(2),
      FAKE_NCPU: String(cores),
      PLAYGROUND_PROC: procDir(),
      ...env,
    },
    undefined,
    undefined,
    idle5 === null ? undefined : ticks(idle5),
  )

describe("a start over the load line passes only at 40% idle now, 40% idle over 5 minutes and load5 under the cores", () => {
  test.each<[string, Machine]>([
    ["40% idle now", { idle: 40 }],
    ["40% idle over 5 minutes", { idle5: 40 }],
    ["load5 just under 15 cores", { load5: 14.99 }],
    ["load5 just under 20 cores", { cores: 20, load5: 19.99 }],
    ["load5 just under 8 cores", { cores: 8, load5: 7.99 }],
    ["load1 alone over the line", { load1: 40, load5: 2 }],
    ["a load at the line itself", { load5: 11.25 }],
  ])("%s passes, its row naming the way", async (_, machine) => {
    const r = await start(machine)
    expect(r.code, r.err).toBe(0)
    expect(capacityLog(r).at(-1)).toMatchObject({
      readings: { load_pass: "idle share" },
      verdict: "pass",
    })
  })

  test.each<[string, Machine, string]>([
    ["39.99% idle now", { idle: 39.99 }, "the CPU reads 39.99% idle now, under 40%"],
    [
      "39.99% idle over 5 minutes",
      { idle5: 39.99 },
      "the CPU reads 39.99% idle over the last 5 minutes, under 40%",
    ],
    ["load5 at 15 cores", { load5: 15 }, "load5 15.00 is not under the 15 cores"],
    ["load5 at 20 cores", { cores: 20, load5: 20 }, "load5 20.00 is not under the 20 cores"],
    ["load5 at 8 cores", { cores: 8, load5: 8 }, "load5 8.00 is not under the 8 cores"],
    [
      "no idle share over 5 minutes",
      { idle5: null },
      "the CPU's idle share over the last 5 minutes does not read",
    ],
  ])("%s waits, and the refusal names that one alone", async (_, machine, miss) => {
    const r = await start(machine)
    expect(r.code).not.toBe(0)
    expect(placing(r)).toEqual([])
    expect(r.err).toContain(`; an idle CPU does not pass it, since ${miss}. Wait for it to fall`)
    const row = capacityLog(r).at(-1)
    expect(row).toMatchObject({ gate: "load", verdict: "refused" })
    expect(row.readings.load_pass).toBeUndefined()
  })

  test("a small start past its own line still waits at load5 over the cores", async () => {
    const r = await start(
      { load1: 40, load5: 20 },
      { args: ["runner", "runner-x", "b.md", "--size", "small"] },
    )
    expect(r.code).not.toBe(0)
    expect(placing(r)).toEqual([])
    expect(r.err).toContain(
      "at or over 33, the 15 cores at gates.smallLoadMult 2.2; an idle CPU does not pass it, since load5 20.00 is not under the 15 cores. Wait",
    )
  })

  test("a refusal names all three when none holds", async () => {
    const r = await start({ idle: 10, idle5: 20, load5: 16 })
    expect(r.code).not.toBe(0)
    expect(r.err).toContain(
      "since the CPU reads 10% idle now, under 40% and the CPU reads 20% idle over the last 5 minutes, under 40% and load5 16.00 is not under the 15 cores.",
    )
  })

  test("the starts of the last 5 minutes push a start over the line, and the idle share passes it", async () => {
    const recent = `${JSON.stringify({ at: new Date().toISOString(), readings: {}, verdict: "pass" })}\n`
    const r = await start({ load5: 2 }, { env: { CAPACITY_JSONL: recent.repeat(12) } })
    expect(r.code, r.err).toBe(0)
    expect(capacityLog(r).at(-1).readings).toMatchObject({ load_pass: "idle share", starts: 12 })
  })

  test("the memory gate still holds a start that the idle share passed", async () => {
    const r = await start({}, { env: { FAKE_PRESSURE: "4" } })
    expect(r.code).not.toBe(0)
    expect(placing(r)).toEqual([])
    expect(r.err).toContain("the memory gate holds it")
  })

  test("each idle share is read once, so the row's figures are the ones that decided", async () => {
    const r = await start()
    expect(r.code, r.err).toBe(0)
    expect(capacityLog(r).at(-1).readings).toMatchObject({ cpu_idle: 55, cpu_idle5: 60 })
    expect(readFileSync(join(r.home, "top.calls"), "utf8").trim().split("\n")).toHaveLength(1)
    expect(readFileSync(ticksPath(r.home), "utf8").trim().split("\n")).toHaveLength(2)
  })
})

describe("on Linux the idle share now comes from two /proc/stat reads", () => {
  const linux = (later: string[][]) => ({
    FAKE_LINUX: "1",
    PLAYGROUND_PROC: procDir({ cores: 20, idle: 55, load5: 19 }, [], later),
  })

  test("a start over the line passes at 55% idle", async () => {
    const r = await start({}, { env: linux([["stat"]]) })
    expect(r.code, r.err).toBe(0)
    expect(capacityLog(r).at(-1).readings).toMatchObject({ cpu_idle: 55, load_pass: "idle share" })
  })

  test("with no idle share now, it waits", async () => {
    const r = await start({}, { env: linux([]) })
    expect(r.code).not.toBe(0)
    expect(r.err).toContain(
      "; an idle CPU does not pass it, since the CPU's idle share now does not read. Wait",
    )
  })
})

describe("the row names the way each other start passed the load gate", () => {
  test("a start just under the line", async () => {
    const r = await start({ idle: 5, idle5: null, load5: 11.24 })
    expect(r.code, r.err).toBe(0)
    expect(capacityLog(r).at(-1).readings.load_pass).toBe("under the line")
  })

  test.each([
    ["over", 34, "priority"],
    ["under", 2, "under the line"],
  ] as const)("a --priority start %s the line, on an idle CPU", async (_, load5, way) => {
    const r = await spawn(
      [...medium, "--priority"],
      [],
      { FAKE_CPU_IDLE: "95.00", FAKE_LOAD5: load5.toFixed(2) },
      undefined,
      undefined,
      (home) => writeFileSync(join(home, ".playground", "priority.json"), "{}"),
    )
    expect(r.code, r.err).toBe(0)
    expect(capacityLog(r).at(-1).readings.load_pass).toBe(way)
  })

  test("a manager over the line, on its idle share now alone", async () => {
    const r = await start(
      { idle5: null, load5: 34 },
      { args: ["column", "lead", OLD.planner, OLD.dispatcher, "w1:p2", "h.md"] },
    )
    expect(r.code, r.err).toBe(0)
    expect(capacityLog(r).at(-1).readings.load_pass).toBe("manager")
    expect(existsSync(ticksPath(r.home))).toBe(true)
  })
})
