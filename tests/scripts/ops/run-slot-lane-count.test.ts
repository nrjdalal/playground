import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { SLOTS } from "../../../packages/scripts/src/ops-flow/flow"
import { HOST, NOW, SCRIPT, WAITING, machine, ran, type Setup } from "./run-slot-fake"

// a check waits on its run's exit or a line it prints, so the timeout only catches a hang
setDefaultTimeout(60_000)

const FOUR = ["run-slot", "run-slot-2", "run-slot-3", "run-slot-4"]
const SMALL = { RUN_SLOT_SIZE: "small" }
const MEDIUM = { RUN_SLOT_SIZE: "medium" }
// a machine whose store gives it `lanes`, and the Playground cap out of the way
const laned = (lanes: Record<string, number> = { [HOST]: 6 }, setup: Setup = {}) => {
  const m = machine(setup)
  m.set({ "slots.lanes": lanes, "slots.playgroundRuns": 4 })
  return m
}
type Machine = ReturnType<typeof machine>
const hold = (m: Machine, slots: string[], units = 1, size = "small") => {
  for (const slot of slots) m.hold(slot, units, size)
}
const says = (m: Machine, word: string) =>
  Bun.spawnSync(["bash", SCRIPT, word], { cwd: m.root, env: m.env() }).stdout.toString()

// issue 4668: one lane's units stay for small runs and almost every run counts medium, so a machine with 109 GB free ran three at once while 13 waited
describe("slots.lanes sets how many CPU lanes a machine opens", () => {
  test("six runs hold a lane at once on a machine with six, and a seventh waits until one ends", async () => {
    const m = laned()
    hold(m, FOUR)
    const gate = join(m.root, "go")
    writeFileSync(
      join(m.bin, "gated"),
      `#!/bin/bash\nuntil [ -e ${gate} ]; do sleep 0.05; done\ntouch "$1"\n`,
      { mode: 0o755 },
    )
    const held = ["worker-e", "worker-f"].map((who) => m.start(who, SMALL, SCRIPT, ["gated"]))
    for (const run of held)
      expect(await run.saw(/^run-slot\.sh: worker-[ef] holds run-slot-[56]$/gm)).toBe(true)
    const seventh = m.start("worker-g", SMALL)
    expect(await seventh.saw(WAITING)).toBe(true)
    expect(says(m, "room")).toBe("6 6 0 1\n")
    expect(existsSync(seventh.marker)).toBe(false)
    writeFileSync(gate, "")
    expect(await seventh.ran()).toBe(true)
  })

  test("five medium runs fill six lanes but for the 2 units kept for small runs, which a small run takes", async () => {
    const m = laned()
    hold(m, FOUR, 2, "medium")
    expect(says(m, "room")).toBe("6 4 2 0\n")
    m.hold("run-slot-5", 2, "medium")
    expect(await m.waits("worker-m", MEDIUM)).toBe(true)
    expect(await m.runs("worker-s", SMALL)).toBe(true)
  })

  test("a fifth medium run starts beside four on a machine with six", async () => {
    const m = laned()
    hold(m, FOUR, 2, "medium")
    expect(await m.runs("worker-m", MEDIUM)).toBe(true)
  })

  for (const [label, lanes, setup] of [
    ["a machine with no number", {}, {}],
    ["a number for another machine alone", { "another-box": 6 }, {}],
    ["a number over the setting's most", { [HOST]: 7 }, {}],
    ["six lanes under run-slot.4-off", { [HOST]: 6 }, { off: ["run-slot.4-off"] }],
    ["six lanes while the CPU is busy", { [HOST]: 6 }, { idle: 10 }],
    ["six lanes with the memory short", { [HOST]: 6 }, { free: 10 }],
    ["six lanes with load1 over the stop", { [HOST]: 6 }, { load1: 50, load5: 2 }],
  ] as [string, Record<string, number>, Setup][])
    test(`${label} opens no fifth`, async () => {
      const m = laned(lanes, setup)
      hold(m, FOUR)
      expect(await m.canTake("run-slot-5", "worker-s")).toBe(false)
      expect(await m.waits("worker-s", SMALL)).toBe(true)
      expect(says(m, "slots")).toBe("4\n")
    })

  test("a new number reaches a run that already waits", async () => {
    const m = laned({})
    hold(m, FOUR)
    const run = m.start("worker-s", SMALL)
    expect(await run.saw(WAITING)).toBe(true)
    m.set({ "slots.lanes": { [HOST]: 5 }, "slots.playgroundRuns": 4 })
    expect(await run.ran()).toBe(true)
  })

  test("a run a lowered number leaves in the sixth lane still counts, so no run starts past the number, and the fifth stays shut", async () => {
    const m = laned({})
    hold(m, ["run-slot", "run-slot-2", "run-slot-6"], 2, "medium")
    expect(says(m, "room")).toBe("4 3 0 0\n")
    expect(await m.canTake("run-slot-5", "worker-s")).toBe(false)
    expect(await m.waits("worker-m", MEDIUM)).toBe(true)
  })

  test("two runs a lowered number leaves in the fifth and sixth lanes leave room for one medium run beside them", async () => {
    const m = laned({})
    hold(m, ["run-slot-5", "run-slot-6"], 2, "medium")
    expect(await m.waits("worker-m", MEDIUM)).toBe(false)
    m.hold("run-slot", 2, "medium")
    expect(await m.waits("worker-n", MEDIUM)).toBe(true)
  })

  test("small runs past a lowered number shut every lane until fewer than the number are held", async () => {
    const m = laned({})
    hold(m, ["run-slot", "run-slot-2", "run-slot-5", "run-slot-6"])
    expect(await m.waits("worker-s", SMALL)).toBe(true)
    expect(says(m, "room")).toBe("4 4 0 0\n")
    m.release("run-slot-6")
    expect(await m.waits("worker-t", SMALL)).toBe(false)
  })

  test("room names no lane free, and never fewer than none, while more lanes are held than a lowered number", async () => {
    const m = laned({})
    hold(m, ["run-slot", "run-slot-2", "run-slot-3", "run-slot-5", "run-slot-6"])
    const run = m.start("worker-s", SMALL)
    expect(await run.saw(WAITING)).toBe(true)
    expect(says(m, "room")).toBe("4 5 0 1\n")
  })

  test("a run that started in the fifth lane in the last minute holds a medium one, as one in the fourth does", async () => {
    const m = laned({ [HOST]: 6 }, { now: NOW })
    ran(m.ops, 101, "run-slot-5", 10)
    expect(await m.waits("worker-m", MEDIUM)).toBe(true)
  })

  test("Playground's own runs stay at their cap on six lanes", async () => {
    const m = laned()
    m.set({ "slots.lanes": { [HOST]: 6 }, "slots.playgroundRuns": 2 })
    hold(m, ["run-slot", "run-slot-6"])
    const run = m.start("worker-pg", SMALL, SCRIPT, ["touch"], join(import.meta.dir, "../../.."))
    expect(await run.saw(/2 Playground runs that hold run-slot to run-slot-6 /g)).toBe(true)
    expect(await run.waits()).toBe(true)
  })

  test("ops-flow, which tells of a lane held too long, reads each lane the script names", () => {
    const lanes = /^LANE_SLOTS="(.+)"$/m.exec(readFileSync(SCRIPT, "utf8"))![1]!.split(" ")
    expect(SLOTS.slice(0, lanes.length)).toEqual(lanes)
  })

  test("clear-stale frees a dead run's sixth lane", async () => {
    const m = laned()
    m.hold("run-slot-6", 1, "small")
    const gone = Bun.spawn(["true"])
    await gone.exited
    writeFileSync(
      join(m.ops, "run-slot-6.holder"),
      `worker-x ${gone.pid} 2026-10-18T19:00:00Z 1 small\n`,
    )
    says(m, "clear-stale")
    expect(existsSync(join(m.ops, "run-slot-6"))).toBe(false)
  })
})
