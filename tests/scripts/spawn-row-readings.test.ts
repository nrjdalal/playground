import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { OLD } from "../session-names"
import { procDir } from "./fixtures/proc"
import { capacityLog, minutesAgo, spawn } from "./spawn-fake"

// Every case runs spawn.sh, which starts fake processes and waits on them; one took 19.9s on the loaded runner box, so each gets twice that.
setDefaultTimeout(40_000)

// /proc/stat's cpu line in procText reads 851000 idle and iowait jiffies of 1001500, so a sample 600 idle of 1000 behind it reads 60% idle between them.
const NOW_TICKS = { idle: 851_000, total: 1_001_500 }
const tick = (minutes: number, back = { idle: 600, total: 1000 }) =>
  JSON.stringify({
    at: minutesAgo(minutes),
    idle: NOW_TICKS.idle - back.idle,
    total: NOW_TICKS.total - back.total,
  })
const ticksPath = (home: string) => join(home, ".playground", "ops", "cpu-ticks.jsonl")
const withTicks = (lines: string[]) => (home: string) =>
  writeFileSync(ticksPath(home), `${lines.join("\n")}\n`)

const calm = () => ({ FAKE_CPU_IDLE: "55.00", FAKE_FREE: "62", PLAYGROUND_PROC: procDir() })
const worker = ["worker", "worker-brave-otter", "b.md", "--size", "small"]

// The Planner's read of the load gate (#3566) needs the CPU's idle share, free memory and reads-only on every row, so each row carries them whichever gate decided it; the gate's own decision reads none of them.
describe("every capacity row carries cpu_idle, cpu_idle5, free and reads_only", () => {
  test("a load refusal row carries all four, and the load still refuses it", async () => {
    const r = await spawn(worker, [], { ...calm(), FAKE_LOAD5: "34.00" })
    expect(r.code).not.toBe(0)
    expect(r.err).toContain("the load gate holds it")
    expect(capacityLog(r)).toEqual([
      expect.objectContaining({
        gate: "load",
        readings: expect.objectContaining({
          cpu_idle: 55,
          cpu_idle5: null,
          free: 62,
          reads_only: false,
        }),
        verdict: "refused",
      }),
    ])
  })

  test("a --reads-only start's load refusal carries reads_only true", async () => {
    const r = await spawn([...worker, "--reads-only"], [], { ...calm(), FAKE_LOAD5: "34.00" })
    expect(r.code).not.toBe(0)
    expect(capacityLog(r)).toEqual([
      expect.objectContaining({
        gate: "load",
        readings: expect.objectContaining({ cpu_idle: 55, free: 62, reads_only: true }),
        verdict: "refused",
      }),
    ])
  })

  test("a pass row carries all four", async () => {
    const r = await spawn(worker, [], calm())
    expect(r.code, r.err).toBe(0)
    expect(capacityLog(r)).toEqual([
      expect.objectContaining({
        readings: expect.objectContaining({
          cpu_idle: 55,
          cpu_idle5: null,
          free: 62,
          reads_only: false,
        }),
        verdict: "pass",
      }),
    ])
  })

  test("a memory refusal row carries the free share its gate read", async () => {
    const r = await spawn(worker, [], { ...calm(), FAKE_FREE: "7" })
    expect(r.code).not.toBe(0)
    expect(r.err).toContain("the memory gate holds it: free is 7%")
    expect(capacityLog(r).at(-1).readings).toEqual(
      expect.objectContaining({ cpu_idle: 55, free: 7, reads_only: false }),
    )
  })

  test("a manager's row keeps the idle share its gate read, with one CPU read", async () => {
    const r = await spawn(["column", "lead", OLD.planner, OLD.dispatcher, "w1:p2", "h.md"], [], {
      ...calm(),
      FAKE_LOAD5: "34.00",
    })
    expect(r.code, r.err).toBe(0)
    expect(capacityLog(r).at(-1).readings).toEqual(
      expect.objectContaining({ cpu_idle: 55, free: 62, reads_only: false }),
    )
    expect(readFileSync(join(r.home, "top.calls"), "utf8").trim().split("\n")).toHaveLength(1)
  })
})

describe("cpu_idle5 reads the CPU's idle share over the last 4 to 6 minutes", () => {
  test("a sample 5 minutes back gives the idle share since it", async () => {
    const r = await spawn(worker, [], calm(), undefined, undefined, withTicks([tick(5)]))
    expect(r.code, r.err).toBe(0)
    expect(capacityLog(r).at(-1).readings.cpu_idle5).toBe(60)
  })

  test("the sample nearest 5 minutes back wins", async () => {
    const r = await spawn(
      worker,
      [],
      calm(),
      undefined,
      undefined,
      withTicks([
        tick(5.8, { idle: 100, total: 1000 }),
        tick(5.1),
        tick(4.1, { idle: 0, total: 10 }),
      ]),
    )
    expect(capacityLog(r).at(-1).readings.cpu_idle5).toBe(60)
  })

  // each row builds its lines as its test runs, since a timestamp built as the file loads ages past the window on a loaded machine (PG-3761)
  test.each<[string, () => string[]]>([
    ["none", () => []],
    ["only samples under 4 minutes back", () => [tick(1), tick(3.5)]],
    ["only samples over 6 minutes back", () => [tick(6.5), tick(12)]],
    ["a sample whose ticks do not rise", () => [tick(5, { idle: 0, total: 0 })]],
    ["a line that does not read", () => ["not json", JSON.stringify({ at: minutesAgo(5) })]],
  ])("it is null with %s", async (_, lines) => {
    const r = await spawn(worker, [], calm(), undefined, undefined, withTicks(lines()))
    expect(r.code, r.err).toBe(0)
    expect(capacityLog(r).at(-1).readings.cpu_idle5).toBeNull()
  })

  test("a line that is not UTF-8 is skipped, and the gate and the other lines still read", async () => {
    const r = await spawn(worker, [], calm(), undefined, undefined, (home) =>
      writeFileSync(
        ticksPath(home),
        Buffer.concat([Buffer.from([0xff, 0xfe, 0x0a]), Buffer.from(`${tick(5)}\n`)]),
      ),
    )
    expect(r.code, r.err).toBe(0)
    expect(capacityLog(r).at(-1).readings.cpu_idle5).toBe(60)
  })

  test("each row appends this call's ticks and keeps only the last 15 minutes", async () => {
    const r = await spawn(
      worker,
      [],
      { ...calm(), FAKE_LOAD5: "34.00" },
      undefined,
      undefined,
      withTicks([tick(20), tick(16), tick(14), tick(5)]),
    )
    expect(r.code).not.toBe(0)
    const kept = readFileSync(ticksPath(r.home), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l))
    expect(kept).toHaveLength(3)
    expect(kept.at(-1)).toEqual({ at: expect.any(String), ...NOW_TICKS })
    expect(Date.parse(kept[0].at)).toBeGreaterThan(Date.now() - 15 * 60_000)
  })
})
