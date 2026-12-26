import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { writeFileSync } from "node:fs"
import { join } from "node:path"

import { HOST, machine, shim, stop, waiter, within } from "./run-slot-fake"

// a row waits out one 30 s sleep at the most, so the timeout only catches a hang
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
  return { end: () => Promise.all(line.map((w) => stop(w.p))), first, line, m, path }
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

  test("a settings store that cannot be read keeps the number and the lanes a waiting run has", async () => {
    const m = machine()
    m.set({
      "slots.lanes": { [HOST]: 6 },
      "slots.lookSeconds": { [HOST]: 3 },
      "slots.playgroundRuns": 4,
    })
    const lanes = ["run-slot", "run-slot-2", "run-slot-3", "run-slot-4", "run-slot-5", "run-slot-6"]
    for (const lane of lanes) m.hold(lane, 1, "small")
    const env = { RUN_SLOT_BACKLOG_WAIT: "0", RUN_SLOT_POLL: "", RUN_SLOT_SIZE: "small" }
    const run = waiter(m, shim(m).path, "worker-a", ["touch"], env)
    expect(await sleeps(m, run)).toBe(3)
    const from = run.err.length
    writeFileSync(join(m.root, "claude", "playground", "extensions", "policy.json"), "{")
    await within(
      () => /^\+0 look_time$[\s\S]*^\+0 sleep \d+$/m.test(run.err.slice(from)),
      "a look",
      m,
    )
    m.release("run-slot-6")
    await within(() => run.p.exitCode !== null, "the run's end in the sixth lane", m)
    expect(run.err).toContain("worker-a holds run-slot-6")
    expect(new Set(slept(run))).toEqual(new Set([3]))
  })

  test("the oldest run keeps the machine's number behind three that go first", async () => {
    const q = await queue({ [HOST]: 3 }, 0)
    const env = { RUN_SLOT_BACKLOG_WAIT: "0", RUN_SLOT_POLL: "" }
    const { path } = q
    const oldest = waiter(q.m, path, "worker-o", ["touch"], { ...env, RUN_SLOT_SIZE: "medium" })
    expect(await sleeps(q.m, oldest)).toBe(3)
    const line = ["a", "b", "c"].map((id) =>
      waiter(q.m, path, `worker-${id}`, ["touch"], { ...env, RUN_SLOT_SIZE: "small" }),
    )
    await within(
      () => /^\+0 pace far$[\s\S]*^\+0 sleep \d+$/m.test(oldest.err),
      "a look from the fourth place",
      q.m,
      { end: Date.now() + 60_000 },
    )
    expect(new Set(slept(oldest))).toEqual(new Set([3]))
    await Promise.all([oldest, ...line].map((w) => stop(w.p)))
  })

  test("each run of a priority session takes its own place in line, so its third, the fourth there, keeps 30 s", async () => {
    const q = await queue({ [HOST]: 5 }, 1)
    writeFileSync(join(q.m.ops, "run-slot.priority"), "worker-p\n")
    const { path } = q
    const env = { RUN_SLOT_BACKLOG_WAIT: "0", RUN_SLOT_POLL: "", RUN_SLOT_SIZE: "small" }
    const first = waiter(q.m, path, "worker-p", ["touch"], env)
    expect(await sleeps(q.m, first)).toBe(5)
    const second = waiter(q.m, path, "worker-p", ["touch"], env)
    expect(await sleeps(q.m, second)).toBe(5)
    const third = waiter(q.m, path, "worker-p", ["touch"], env)
    expect(await sleeps(q.m, third)).toBe(30)
    await Promise.all([first, second, third].map((w) => stop(w.p)))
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
