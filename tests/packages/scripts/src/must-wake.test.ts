import { describe, expect, test } from "bun:test"
import { join } from "node:path"

import {
  dueLine,
  lateLine,
  MUST_WAKE,
  mustWake,
  peerDownLine,
  quietRefusal,
  relayDownLine,
} from "../../../../packages/scripts/src/must-wake"

const root = join(import.meta.dir, "../../../..")
const source = (path: string) => Bun.file(join(root, path)).text()

describe("the must-wake list (PG-4173)", () => {
  test("a pattern that matches a due-ship line is refused, naming the line", () => {
    const line = quietRefusal(/is due to ship/)
    expect(line).toContain(dueLine(1, "3 user-facing merges have landed"))
  })

  test("a pattern that matches an owner's line, a late ship, a stuck session, a brake or a down peer is refused", () => {
    for (const pattern of [
      /\[ops-wa\]/,
      /an hour after/,
      /is stuck on a/,
      /memory brake/,
      /: down: /,
    ]) {
      expect(quietRefusal(pattern)).toBeDefined()
    }
    expect(quietRefusal(/./)).toBeDefined()
  })

  test("a pattern that matches none is allowed", () => {
    expect(quietRefusal(/carried|restarted/)).toBeUndefined()
  })

  test("each example matches its own test, so a line reworded in its builder stays on the list", () => {
    for (const e of MUST_WAKE) {
      const file = `ops-${e.job ?? "tick"}.jsonl`
      expect(mustWake(file, e.example)).toBe(true)
    }
    expect(mustWake("ops-tick.jsonl", lateLine(2, "2026-01-01T00:00:00Z"))).toBe(true)
    expect(mustWake("ops-tick.jsonl", relayDownLine(false, 0, "x"))).toBe(true)
    expect(mustWake("ops-tick.jsonl", peerDownLine("mac", "no ssh on PATH; it retries"))).toBe(true)
    expect(mustWake("ops-sweep.jsonl", "a cleanup carried")).toBe(false)
  })

  test("every queue the list names returns each of its lines, and a pattern on its example is refused", () => {
    for (const e of MUST_WAKE.filter((x) => x.job)) {
      expect(mustWake(`ops-${e.job}.jsonl`, e.example)).toBe(true)
      expect(quietRefusal(new RegExp(e.example.slice(0, 20).replace(/[^\w ]/g, ".")))).toBeDefined()
    }
    for (const job of ["stuck", "unstick", "wa", "dm-watch", "ship", "mem-brake", "stuck-alert"])
      expect(mustWake(`ops-${job}.jsonl`, "any other words")).toBe(true)
    expect(mustWake("ops-up.jsonl", "ops-sweep was started again by up.py")).toBe(false)
  })

  test("a job that is down is refused to quiet, and a routine restart stays quiet", () => {
    for (const pattern of [
      /ops-down/,
      /unhealthy/,
      /not answered/,
      /cannot start it/,
      /supervisor exited/,
    ])
      expect(quietRefusal(pattern)).toBeDefined()
    expect(quietRefusal(/started again/)).toBeUndefined()
  })

  test("a job that herdr cannot start, a dead loop's live pid, a down runner, a failed timer or an unreadable beat, timer list or roster is refused to quiet", () => {
    for (const pattern of [
      /in herdr/,
      /still alive/,
      /down:[a-z0-9-]+-runner/,
      /beat-unreadable/,
      /timer unit/,
      /timers-unreadable/,
      /roster-unreadable/,
    ])
      expect(quietRefusal(pattern)).toBeDefined()
    expect(quietRefusal(/started ops-\w+ in herdr/)).toBeUndefined()
  })

  test("each writer builds its line from the list's function, or still holds the words the list matches", async () => {
    const tick = await source("packages/scripts/src/ops-tick/tick.ts")
    for (const call of ["dueLine(open.number", "lateLine(open.number", "relayDownLine("])
      expect(tick).toContain(call)
    expect(await source("packages/scripts/src/ops-peer-relay/relay.ts")).toContain("peerDownLine(")
    expect(await source("scripts/ops/run-slot.sh")).toContain('notify.sh" mem-brake')
    expect(await source("packages/scripts/src/pr-merge/merge.ts")).toContain('sendAs("ops-ship")')
    expect(await source("scripts/ops/dashboard/supervisor.sh")).toContain("DOWN dev")
    expect(await source("scripts/ops/dashboard/run.sh")).toContain("supervisor exited")
    expect(await source("scripts/ops/dashboard/run.sh")).toContain('notify.sh" stuck')
    expect(await source("scripts/ops/unstick/run.py")).toContain("is still idle after")
    expect(await source("scripts/ops/up.py")).toContain("has been unhealthy")
    expect(await source("scripts/ops/up.py")).toContain("is down, and herdr cannot start it")
    expect(await source("scripts/ops/up.py")).toContain("could not start {job['name']} in herdr")
    expect(await source("scripts/ops/up.py")).toContain(
      "is still alive; not starting a second copy",
    )
    expect(await source("packages/scripts/src/ops-sweep/sweep.ts")).toContain("`down:${name}`")
    expect(await source("packages/scripts/src/ops-sweep/sweep.ts")).toContain(
      "ops-beat-unreadable:",
    )
    expect(await source("packages/scripts/src/ops-sweep/sweep.ts")).toContain("ops-down:")
    expect(await source("packages/scripts/src/ops-sweep/sweep.ts")).toContain("timers-unreadable (")
    expect(await source("packages/scripts/src/ops-sweep/sweep.ts")).toContain("roster-unreadable:")
    expect(await source("packages/scripts/src/ops-sweep/sweep.ts")).toContain(
      "User timer unit ${unit.Id} failed",
    )
    expect(await source("packages/scripts/src/ops-sweep/sweep.ts")).toContain("ops-stale:")
    expect(await source("packages/scripts/src/ops-sweep/sweep.ts")).toContain("ops-failing:")
    expect(await source("packages/scripts/src/ops-tick/dashboard-watch.ts")).toContain(
      "has not answered for",
    )
  })
})
