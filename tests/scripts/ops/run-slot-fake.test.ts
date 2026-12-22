import { expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { dirs, within } from "./run-slot-fake"

// an empty ops folder, so a wait that gives up names no waiter and no start line
const emptyOps = () => {
  const dir = mkdtempSync(join(tmpdir(), "run-slot-fake-"))
  dirs.push(dir)
  return dir
}

// the reading that ends the loop is the one the wait returns on, since a predicate that reads true once and false after would fail a wait its own loop already won (issue 4105: the docker gate's ticket, written and dropped between two reads)
test("a wait returns on the one reading that ended its loop", async () => {
  let calls = 0
  await within(
    () => (calls += 1) === 1,
    "the read",
    { ops: emptyOps() },
    { end: Date.now() + 5_000 },
  )
  expect(calls).toBe(1)
})

// a wait that never reads true still gives up at its bound, naming what it waited on
test("a wait that never reads true throws", async () => {
  await expect(
    within(() => false, "the read", { ops: emptyOps() }, { end: Date.now() + 150 }),
  ).rejects.toThrow("the read within")
})

// a process stalled past the bound during the sleep loses the clock, and the event lands meanwhile, so the wait reads after its last sleep too
test("a wait reads after its last sleep, so a stalled process fails no event that landed", async () => {
  let landed = false
  const wait = within(() => landed, "the event", { ops: emptyOps() }, { end: Date.now() + 200 })
  setTimeout(() => {
    landed = true
    Bun.sleepSync(400)
  }, 10)
  await wait
})

// a chain's second wait starts out of the budget its first spent, and still reads its own condition
test("a chained wait already true on entry returns", async () => {
  await within(() => true, "the event", { ops: emptyOps() }, { end: Date.now() })
})
