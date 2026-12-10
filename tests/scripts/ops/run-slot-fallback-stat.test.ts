import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { WAITING, machine } from "./run-slot-fake"

setDefaultTimeout(60_000)

// ordered_waiters pairs each ticket with its mtime from one stat over the whole queue, and re-stats a ticket that line misses alone; a stat stub that drops the older waiter's line from the whole-queue call stands in for a ticket arriving between the two reads (#2508)
describe("the waiter walk's fallback re-stat", () => {
  test("reads the mtime alone, so the walk finishes in order with no error", async () => {
    const m = machine({ idle: 30 })
    const stubs = join(m.root, "stat-stub")
    mkdirSync(stubs)
    writeFileSync(
      join(stubs, "stat"),
      `#!/bin/bash\nif [ $# -gt 3 ]; then ${Bun.which("stat")} "$@" | grep -v -- '-worker-o$'; else exec ${Bun.which("stat")} "$@"; fi\n`,
    )
    chmodSync(join(stubs, "stat"), 0o755)
    const path = `${stubs}:${m.env().PATH}`
    m.hold("run-slot", 1, "small")
    const older = m.start("worker-o", { PATH: path, RUN_SLOT_SIZE: "small" })
    expect(await older.saw(WAITING)).toBe(true)
    const later = m.start("worker-p", { PATH: path, RUN_SLOT_SIZE: "small" })
    expect(await later.saw(WAITING)).toBe(true)
    m.release("run-slot")
    expect(await older.ran()).toBe(true)
    expect(await later.ran()).toBe(true)
    const starts = readFileSync(join(m.ops, "run-slot.runs.log"), "utf8")
      .split("\n")
      .filter((l) => l.split(" ")[1] === "start")
      .map((l) => l.split(" ")[2])
    expect(starts).toEqual(["worker-o", "worker-p"])
    for (const w of [older, later]) expect(w.stderr()).not.toContain("unbound variable")
  })

  // PG-3434: a ticket the queue's ls missed and its stat caught shifted the paired lines, so the walk named the later waiter twice and its queued-behind line's arithmetic ended its wait loop with 143; a stat stub that adds a line for a ticket ls never listed stands in for one arriving between the two reads
  test("a ticket only the stat reads leaves each waiter named once, so the later one waits in its place", async () => {
    const m = machine({ idle: 30 })
    const stubs = join(m.root, "stat-stub")
    mkdirSync(stubs)
    writeFileSync(
      join(stubs, "stat"),
      `#!/bin/bash\ncase "$#:$3" in [4-9]:*/run-slot.waiters/*) echo "$(date +%s) ${join(m.ops, "run-slot.waiters")}/0-${process.pid}-worker-late" ;; esac\nexec ${Bun.which("stat")} "$@"\n`,
    )
    chmodSync(join(stubs, "stat"), 0o755)
    const path = `${stubs}:${m.env().PATH}`
    m.hold("run-slot", 1, "small")
    const older = m.start("worker-o", { PATH: path, RUN_SLOT_SIZE: "small" })
    expect(await older.saw(WAITING)).toBe(true)
    const later = m.start("worker-p", { PATH: path, RUN_SLOT_SIZE: "small" })
    expect(await later.saw(/^run-slot\.sh: queued behind 1 waiter\(s\)/gm)).toBe(true)
    expect(later.stderr()).not.toContain("syntax error")
    m.release("run-slot")
    expect(await older.ran()).toBe(true)
    expect(await later.ran()).toBe(true)
  })
})
