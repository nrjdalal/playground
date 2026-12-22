import { describe, expect, test } from "bun:test"
import { join } from "node:path"

import {
  dueLine,
  lateLine,
  MUST_WAKE,
  MUST_WAKE_JOBS,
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

  test("each writer builds its line from the list's function or fills its listed queue", async () => {
    expect(await source("packages/scripts/src/ops-tick/tick.ts")).toContain("dueLine(open.number")
    expect(await source("packages/scripts/src/ops-tick/tick.ts")).toContain("lateLine(open.number")
    expect(await source("packages/scripts/src/ops-tick/tick.ts")).toContain("relayDownLine(")
    expect(await source("packages/scripts/src/ops-peer-relay/relay.ts")).toContain("peerDownLine(")
    expect(await source("scripts/ops/run-slot.sh")).toContain('notify.sh" mem-brake')
    expect(MUST_WAKE_JOBS).toContain("mem-brake")
  })
})
