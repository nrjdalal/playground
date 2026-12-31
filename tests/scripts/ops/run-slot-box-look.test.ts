import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { writeFileSync } from "node:fs"
import { join } from "node:path"

import { world } from "./run-slot-box-fake"
import { SCRIPT, stop } from "./run-slot-fake"

// a check waits on a file a run writes, so the timeout only catches a hang
setDefaultTimeout(60_000)

// PG-4274: a run that waits here looks at the runner host again, so a host with room takes it where it waited behind a queue
describe("a waiting run looks at the runner host again", () => {
  test("a place free on a host at an even load takes the run from the queue", async () => {
    const w = world()
    const run = w.start("worker-a")
    expect(await w.until(() => w.calls() !== "")).toBe(true)
    expect(w.calls()).toContain("-- bun test")
    expect(run.stderr()).toContain("since the box has room while this run waits here")
    expect(w.mac()).toBe("")
    await run.p.exited
  })

  test("a host with no free place and a heavier load keeps the run waiting", async () => {
    const w = world(0, "30.00 20 0 4")
    const run = w.start("worker-a")
    expect(await w.until(() => w.looks() >= 2)).toBe(true)
    expect(w.calls()).toBe("")
    await stop(run.p)
  })

  test("a host with a free place but a load over BOX_FLOOR a core keeps it too", async () => {
    const w = world(0, "30.00 20 3 4")
    const run = w.start("worker-a")
    expect(await w.until(() => w.looks() >= 2)).toBe(true)
    expect(w.calls()).toBe("")
    await stop(run.p)
  })

  test("a host with no free place keeps the run, whatever its load", async () => {
    const w = world(0, "1.00 20 0 4")
    const run = w.start("worker-a")
    expect(await w.until(() => w.looks() >= 2)).toBe(true)
    expect(w.calls()).toBe("")
    await stop(run.p)
  })

  test("the load rule takes it with one free place, though the host is at BOX_FLOOR a core", async () => {
    const w = world(0, "16.00 20 1 4")
    const run = w.start("worker-a")
    expect(await w.until(() => w.calls() !== "")).toBe(true)
    await run.p.exited
  })

  test("RUN_SLOT_HERE, runner-host/slot-off and runner-host/off keep it here, with no look", async () => {
    for (const how of ["here", "slot-off", "off"]) {
      const w = world()
      if (how !== "here") writeFileSync(join(w.host, how), "")
      const run = w.start("worker-a", how === "here" ? { RUN_SLOT_HERE: "1" } : {})
      expect(await w.until(() => /waiting|queued/.test(run.stderr()))).toBe(true)
      await Bun.sleep(3_000)
      expect(w.looks()).toBe(0)
      expect(w.calls()).toBe("")
      await stop(run.p)
    }
  })

  test("a head that must stay here does not hold the run behind it, which goes instead", async () => {
    const w = world()
    const head = w.start("worker-a", { RUN_SLOT_HERE: "1" })
    expect(await w.until(() => /waiting|queued/.test(head.stderr()))).toBe(true)
    const next = w.start("worker-b")
    expect(await w.until(() => w.calls() !== "")).toBe(true)
    await next.p.exited
    expect(head.p.exitCode).toBeNull()
    expect(w.mac()).toBe("")
    await stop(head.p)
  })

  test("one look sends one run, so two runs that fit do not both go at once", async () => {
    const w = world()
    const a = w.start("worker-a")
    const b = w.start("worker-b")
    expect(await w.until(() => w.calls() !== "")).toBe(true)
    await Bun.sleep(5_000)
    expect(w.calls().split("\n").filter(Boolean)).toHaveLength(1)
    expect(w.looks()).toBe(1)
    await stop(a.p)
    await stop(b.p)
  })

  test("a host that cannot take it (255) leaves the run its place, and it runs here once a slot frees", async () => {
    const w = world(255)
    const run = w.start("worker-a")
    expect(await w.until(() => w.calls() !== "")).toBe(true)
    expect(await w.until(() => /queued|waiting/.test(run.stderr()))).toBe(true)
    w.m.release("run-slot")
    expect(await run.p.exited).toBe(0)
    expect(w.mac()).toContain("test")
    expect(w.calls().split("\n").filter(Boolean)).toHaveLength(1)
  })

  test("a host that answers no places reads as no room", async () => {
    const w = world(0, null)
    const run = w.start("worker-a")
    expect(await w.until(() => w.looks() >= 2)).toBe(true)
    expect(w.calls()).toBe("")
    await stop(run.p)
  })

  test("a run the host sent back (255) does not stop the run behind it from looking", async () => {
    const w = world(0, "0.50 20 3 4", { RUN_SLOT_BOX_LOOK_YES: "1" }, { firstRc: 255 })
    const a = w.start("worker-a")
    expect(await w.until(() => a.stderr().includes("could not take it"))).toBe(true)
    const b = w.start("worker-b")
    for (let i = 0; i < 200 && w.calls().split("\n").filter(Boolean).length < 2; i++)
      await Bun.sleep(100)
    expect(w.calls().split("\n").filter(Boolean)).toHaveLength(2)
    await stop(a.p)
    await stop(b.p)
  })

  test("with no 255 the second run follows", async () => {
    const w = world(0, "0.50 20 3 4", { RUN_SLOT_BOX_LOOK_YES: "1" })
    const a = w.start("worker-a")
    expect(await w.until(() => w.calls() !== "")).toBe(true)
    const b = w.start("worker-b")
    expect(await w.until(() => w.calls().split("\n").filter(Boolean).length === 2)).toBe(true)
    await a.p.exited
    await b.p.exited
  })

  test("check-types:tests and a whole suite wait here, and hold back no run behind them", async () => {
    for (const cmd of [
      ["bun", "run", "check-types:tests"],
      ["bun", "run", "test"],
      ["bun", "--cwd", ".", "run", "test:file"],
    ]) {
      const w = world()
      const first = w.start("a1-reviewer", {}, SCRIPT, cmd)
      expect(await w.until(() => /waiting|queued/.test(first.stderr()))).toBe(true)
      const next = w.start("b1-worker")
      expect(await w.until(() => w.calls() !== "")).toBe(true)
      expect(w.calls()).toContain("-- bun test")
      expect(first.stderr()).not.toContain("since the box has room")
      await next.p.exited
      await stop(first.p)
    }
  })
})
