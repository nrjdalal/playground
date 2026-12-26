import { describe, expect, setDefaultTimeout, test } from "bun:test"

import { HOST, machine, shim, stop, waiter, within } from "./run-slot-fake"

// a row waits out one 15 s sleep at the most, so the timeout only catches a hang
setDefaultTimeout(180_000)

type Machine = ReturnType<typeof machine>
const set = (m: Machine, seconds: Record<string, number>) => m.set({ "slots.lookSeconds": seconds })
const slept = (w: ReturnType<typeof waiter>) =>
  [...w.err.matchAll(/^\+0 sleep (\d+)$/gm)].map((l) => Number(l[1]))
const sleeps = async (m: Machine, w: ReturnType<typeof waiter>) => {
  await within(() => slept(w).length > 0, "a sleep", m, { end: Date.now() + 60_000 })
  return slept(w)[0]
}
// runs in line behind two held lanes, each past the backlog line from its start and none with the tests' own poll
const queue = async (seconds: Record<string, number> | undefined, n: number) => {
  const m = machine({ off: ["run-slot.3-off", "run-slot.4-off"] })
  if (seconds) set(m, seconds)
  m.hold("run-slot", 3, "big")
  m.hold("run-slot-2", 3, "big")
  const { path } = shim(m)
  const env = { RUN_SLOT_BACKLOG_WAIT: "0", RUN_SLOT_POLL: "", RUN_SLOT_SIZE: "small" }
  const line: ReturnType<typeof waiter>[] = []
  const first: (number | undefined)[] = []
  for (let i = 0; i < n; i++) {
    line.push(waiter(m, path, `worker-${"abcd"[i]}`, ["touch"], env))
    first.push(await sleeps(m, line[i]!))
  }
  return { end: () => Promise.all(line.map((w) => stop(w.p))), first, line, m }
}

// issue 4668: a freed lane stood open a median 4 s while the runs that waited looked every 15 or 30 s, so a run that had just asked took it and older ones waited 10 minutes beside free lanes
describe("slots.lookSeconds sets the seconds between a run's looks near the front of the queue, by machine", () => {
  test("the first three in line sleep the machine's number, however long they have waited, and the fourth keeps its own", async () => {
    const q = await queue({ [HOST]: 5 }, 4)
    expect(q.first).toEqual([5, 5, 5, 30])
    await q.end()
  })

  test("a number of 15 keeps the second in line at 15 s past the backlog line", async () => {
    const q = await queue({ [HOST]: 15 }, 2)
    expect(q.first).toEqual([15, 15])
    await q.end()
  })

  for (const [label, seconds] of [
    ["no store", undefined],
    ["a number for another machine alone", { "another-box": 5 }],
    ["a number under the setting's floor", { [HOST]: 1 }],
  ] as const)
    test(`${label} leaves 15 s at the head and 30 s behind it past the backlog line`, async () => {
      const q = await queue(seconds, 2)
      expect(q.first).toEqual([15, 30])
      await q.end()
    })

  test("a new number reaches the runs that already wait at their next look, and a freed lane goes to the first within it", async () => {
    const q = await queue({ [HOST]: 3 }, 2)
    expect(q.first).toEqual([3, 3])
    set(q.m, { [HOST]: 4 })
    const [first, behind] = [q.line[0]!, q.line[1]!]
    const changed = (w: typeof first) =>
      within(() => slept(w).includes(4), "a sleep of the new number", q.m, {
        end: Date.now() + 60_000,
      })
    await Promise.all([changed(first), changed(behind)])
    const before = slept(first).length
    q.m.release("run-slot")
    await within(() => first.p.exitCode !== null, "the first run's end", q.m)
    expect(slept(first).length - before).toBeLessThanOrEqual(1)
    await q.end()
  })

  test("a run that moves up into the first three takes the machine's number", async () => {
    const q = await queue({ [HOST]: 3 }, 4)
    expect(q.first[3]).toBe(30)
    await stop(q.line[1]!.p)
    await within(() => slept(q.line[3]!).includes(3), "the fourth's faster sleep", q.m, {
      end: Date.now() + 90_000,
    })
    await q.end()
  })
})
