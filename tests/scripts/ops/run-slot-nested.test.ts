import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { join } from "node:path"

import { WAITING, machine, stop } from "./run-slot-fake"

// a check waits on its run's exit or a line it prints, so the timeout only catches a hang
setDefaultTimeout(60_000)

const LANES = ["run-slot", "run-slot-2", "run-slot-3", "run-slot-4"]

// every lane held by this test's own live process, so a run that asks for a lane of its own waits
const full = () => {
  const m = machine()
  for (const lane of LANES) m.hold(lane, 1, "small")
  return m
}

// PG-3403: touched-green takes run-slot for each chunk, so a wrap of it queued each chunk for a second lane while the wrap's lane sat idle (32 minutes, 19 runs waiting)
describe("a run-slot call made inside a lane's run (RUN_SLOT_HELD)", () => {
  test("runs at once in its parent's lane while the parent lives and still holds that lane, with no ticket", async () => {
    const m = full()
    const run = m.start("worker-a", {
      RUN_SLOT_HELD: `${join(m.ops, "run-slot-3")} ${process.pid}`,
    })
    const waited = await run.saw(WAITING)
    if (waited) await stop(run.p)
    expect(waited, run.stderr()).toBe(false)
    expect(await run.ran()).toBe(true)
    expect(m.tickets()).toEqual([])
  })

  test("queues as any run does when the parent's pid has ended", async () => {
    const m = full()
    const gone = Bun.spawn(["true"])
    await gone.exited
    expect(
      await m.waits("worker-a", { RUN_SLOT_HELD: `${join(m.ops, "run-slot-3")} ${gone.pid}` }),
    ).toBe(true)
  })

  test("queues as any run does when the lane's holder line names another run", async () => {
    const m = full()
    expect(
      await m.waits("worker-a", { RUN_SLOT_HELD: `${join(m.ops, "run-slot-3")} ${process.ppid}` }),
    ).toBe(true)
  })
})
