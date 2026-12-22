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
