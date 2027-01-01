import { describe, expect, setDefaultTimeout, test } from "bun:test"
import {
  copyFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"

import { world } from "./run-slot-box-fake"
import { SCRIPT, stop } from "./run-slot-fake"

// a check waits on a file a run writes, so the timeout only catches a hang
setDefaultTimeout(60_000)

// PG-4274: a run that waits here looks at the runner host again, so a host with room takes it where it waited behind a queue
describe("a waiting run looks at the runner host again", () => {
  test("a host more loaded a core than this machine, but under BOX_FLOOR, takes it", async () => {
    // 0.50 a core there against 0.25 here
    const w = world(0, "10.00 20 3 4", {}, { load1: 1 })
    const run = w.start("worker-a")
    expect(await w.until(() => w.calls() !== "")).toBe(true)
    await run.p.exited
  })

  test("under the hard stop a host over PEER_LOW keeps the run", async () => {
    const w = world(0, "12.00 20 3 4", {}, { hard: true })
    const run = w.start("worker-a")
    expect(
      await w.until(() => run.stderr().includes("waiting for the hard stop") || w.calls() !== ""),
    ).toBe(true)
    await Bun.sleep(3_000)
    expect(w.calls()).toBe("")
    await stop(run.p)
  })

  test("an exclusive cpu lease on the host keeps it here, with no look", async () => {
    const hour = 3_600_000
    const w = world(
      0,
      "0.50 20 3 4",
      { PLAYGROUND_PEERS: "eval-peer=me@10.0.0.2", RUNNER_HOST: "10.0.0.2" },
      {
        ops: (ops) =>
          writeFileSync(
            join(ops, "leases.json"),
            JSON.stringify([
              {
                from: new Date(Date.now() - hour).toISOString(),
                holder: "model-eval:a-model",
                mode: "exclusive",
                reason: "eval night: a model",
                resource: "cpu:eval-peer",
                until: new Date(Date.now() + hour).toISOString(),
              },
            ]),
          ),
      },
    )
    const run = w.start("worker-a")
    expect(await w.until(() => existsSync(join(w.host, "look")))).toBe(true)
    await Bun.sleep(3_000)
    expect(w.looks()).toBe(0)
    expect(w.calls()).toBe("")
    await stop(run.p)
  })

  // the names of the waiters marked as ones the host takes, and the tickets in the queue with each one's age
  const marks = (w: ReturnType<typeof world>) => {
    const dir = join(w.m.ops, "run-slot.boxable")
    return existsSync(dir) ? readdirSync(dir) : []
  }
  const tickets = (w: ReturnType<typeof world>) => {
    const dir = join(w.m.ops, "run-slot.waiters")
    return readdirSync(dir).map((name) => `${name} ${statSync(join(dir, name)).mtimeMs}`)
  }

  test("the look is the first waiter's in the queue's order, not the first to join", async () => {
    const w = world(0, "30.00 20 0 4")
    const worker = w.start("a1-worker")
    expect(await w.until(() => marks(w).length === 1)).toBe(true)
    const reviewer = w.start("b1-reviewer")
    expect(await w.until(() => marks(w).length === 2)).toBe(true)
    writeFileSync(join(w.host, "places"), "0.50 20 3 4\n")
    expect(await w.until(() => reviewer.stderr().includes("since the box has room"))).toBe(true)
    expect(worker.stderr()).not.toContain("since the box has room")
    await reviewer.p.exited
    await stop(worker.p)
  })

  test("a run the host sends back (255) has the ticket it had, by name and age", async () => {
    const w = world(255, "30.00 20 0 4")
    const run = w.start("worker-a")
    expect(await w.until(() => marks(w).length === 1)).toBe(true)
    const before = tickets(w)
    writeFileSync(join(w.host, "places"), "0.50 20 3 4\n")
    expect(await w.until(() => run.stderr().includes("could not take it"))).toBe(true)
    expect(await w.until(() => tickets(w).length === 1)).toBe(true)
    expect(tickets(w)).toEqual(before)
    await stop(run.p)
  })

  test("after a no the queue waits the no gap, though the yes gap is over", async () => {
    const w = world(0, "30.00 20 0 4", {
      RUN_SLOT_BOX_LOOK_NO: "600",
      RUN_SLOT_BOX_LOOK_YES: "0",
    })
    const a = w.start("worker-a")
    expect(await w.until(() => w.looks() === 1)).toBe(true)
    const b = w.start("worker-b")
    expect(await w.until(() => marks(w).length === 2)).toBe(true)
    await Bun.sleep(3_000)
    expect(w.looks()).toBe(1)
    await stop(a.p)
    await stop(b.p)
  })

  test("a run that has waited less than the look's wait asks no one", async () => {
    const w = world(0, "0.50 20 3 4", { RUN_SLOT_BOX_LOOK_AFTER: "600" })
    const run = w.start("worker-a")
    expect(await w.until(() => /waiting|queued/.test(run.stderr()))).toBe(true)
    await Bun.sleep(3_000)
    expect(w.looks()).toBe(0)
    await stop(run.p)
  })

  test("a waiter killed outright leaves no mark once the queue is walked", async () => {
    const w = world(0, "30.00 20 0 4")
    const killed = w.start("worker-a")
    expect(await w.until(() => marks(w).length === 1)).toBe(true)
    const [gone] = marks(w)
    killed.p.kill("SIGKILL")
    await killed.p.exited
    const next = w.start("worker-b")
    expect(await w.until(() => marks(w).length === 1 && marks(w)[0] !== gone)).toBe(true)
    await stop(next.p)
  })

  test("a waiter that runs a new copy of run-slot.sh leaves no mark of the old one", async () => {
    const w = world(0, "30.00 20 0 4")
    const copy = join(w.m.root, "run-slot.sh")
    copyFileSync(SCRIPT, copy)
    const run = w.start("worker-a", {}, copy)
    expect(await w.until(() => marks(w).length === 1)).toBe(true)
    const [old] = marks(w)
    copyFileSync(SCRIPT, `${copy}.new`)
    // copyFileSync keeps the source's mtime on macOS, so the copy takes the moment it lands
    utimesSync(`${copy}.new`, new Date(), new Date())
    renameSync(`${copy}.new`, copy)
    expect(await w.until(() => marks(w).some((name) => name !== old))).toBe(true)
    expect(marks(w)).toHaveLength(1)
    await stop(run.p)
  })

  test("a lock a live looker holds stays, however old it is", async () => {
    // the first read ages the lock past a minute and stays open while a reviewer's run, which stands ahead, tries to look
    const age = 'touch -h -t 202001010000 "$(dirname "$0")/look.lock"; sleep 8;'
    const w = world(0, "30.00 20 0 4", {}, { during: age })
    const worker = w.start("a1-worker")
    expect(await w.until(() => w.looks() === 1)).toBe(true)
    const reviewer = w.start("b1-reviewer")
    expect(await w.until(() => marks(w).length === 2)).toBe(true)
    await Bun.sleep(4_000)
    expect(w.looks()).toBe(1)
    await stop(worker.p)
    await stop(reviewer.p)
  })

  test("a lock whose looker has ended is cleared and the queue looks", async () => {
    const w = world(0, "30.00 20 0 4")
    const gone = Bun.spawn(["true"])
    await gone.exited
    symlinkSync(String(gone.pid), join(w.host, "look.lock"))
    const run = w.start("worker-a")
    expect(await w.until(() => w.looks() >= 1)).toBe(true)
    await stop(run.p)
  })

  test("the gap after a look counts from the read's end, not its start", async () => {
    const w = world(0, "30.00 20 0 4", {}, { during: "sleep 8;" })
    const started = Math.floor(Date.now() / 1000)
    const run = w.start("worker-a")
    expect(await w.until(() => existsSync(join(w.host, "look")))).toBe(true)
    const [at] = readFileSync(join(w.host, "look"), "utf8").split(" ")
    expect(Number(at) - started).toBeGreaterThanOrEqual(8)
    await stop(run.p)
  })
})
