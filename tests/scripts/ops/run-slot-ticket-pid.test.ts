import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { NOW, SCRIPT, machine } from "./run-slot-fake"

// a check waits on its run's exit or a line it prints, so the timeout only catches a hang
setDefaultTimeout(60_000)

type Machine = ReturnType<typeof machine>

// issue 3682, 13 Dec: a 02:01Z ticket outlived a power loss, its pid 3017 went to a new -zsh at 10:14Z, and the queue read it as alive and waited behind it
const SMALL = { RUN_SLOT_SIZE: "small" }
// an hour back, as the ticket's <ns> prefix holds its write time
const HOUR_AGO = (NOW - 3600) * 1e9
// a pid past every platform's pid range, so no process holds it (.agents/testing.md: an exited child's pid can be reused)
const DEAD = 4194305
// a ticket from pid `pid`, written an hour back, a small worker's run asking since then
const plant = (m: Machine, pid: number, who = "worker-a") => {
  mkdirSync(join(m.ops, "run-slot.waiters"), { recursive: true })
  const name = `${HOUR_AGO}-${pid}-${who}`
  writeFileSync(join(m.ops, "run-slot.waiters", name), `s2 21 1 small - ${NOW - 3600}\n`)
  return name
}
// the age the fake ps gives pid `pid`, as etime prints it
const age = (m: Machine, pid: number, etime: string) =>
  appendFileSync(join(m.root, "ps-etime"), `${pid} ${etime}\n`)
const queued = (m: Machine, name: string) => existsSync(join(m.ops, "run-slot.waiters", name))

describe("a waiter's ticket whose pid runs a process started after the ticket was written counts as dead", () => {
  test("a ticket whose pid's process started 5 s back is passed and removed, and the next waiter starts", async () => {
    const m = machine()
    const name = plant(m, process.pid)
    age(m, process.pid, "00:05")
    const run = m.start("worker-b", SMALL)
    // a run that starts at once never waits, and one held behind the ticket is stopped after three looks, so the row reads red without a hang
    expect(await run.waits()).toBe(false)
    expect(existsSync(run.marker)).toBe(true)
    expect(queued(m, name)).toBe(false)
  })

  test("a ticket whose pid's process started 2 h back, before the ticket, holds its place", async () => {
    const m = machine()
    const name = plant(m, process.pid)
    age(m, process.pid, "02:00:00")
    expect(await m.start("worker-b", SMALL).waits()).toBe(true)
    expect(queued(m, name)).toBe(true)
  })

  test("a ticket whose pid has exited reads dead as before, and the next waiter starts", async () => {
    const m = machine()
    const name = plant(m, DEAD)
    expect(await m.start("worker-b", SMALL).ran()).toBe(true)
    expect(queued(m, name)).toBe(false)
  })

  test("an etime the parser cannot read keeps the ticket, since an unread start time is no proof", async () => {
    const m = machine()
    const name = plant(m, process.pid)
    age(m, process.pid, "soon")
    expect(await m.start("worker-b", SMALL).waits()).toBe(true)
    expect(queued(m, name)).toBe(true)
  })

  test("a refused ps, as Claude Code's sandbox refuses it, keeps the ticket", async () => {
    const m = machine({ sandboxed: true })
    const name = plant(m, process.pid)
    age(m, process.pid, "00:05")
    expect(await m.start("worker-b", SMALL).waits()).toBe(true)
    expect(queued(m, name)).toBe(true)
  })

  test("clear-stale removes and names a ticket whose pid was reused, and keeps one whose process started before it", async () => {
    const m = machine()
    const sleeper = Bun.spawn(["sleep", "60"])
    try {
      const reused = plant(m, process.pid)
      age(m, process.pid, "00:05")
      const kept = plant(m, sleeper.pid, "worker-k")
      age(m, sleeper.pid, "02:00:00")
      const r = Bun.spawnSync(["bash", SCRIPT, "clear-stale"], { cwd: m.root, env: m.env() })
      expect(r.exitCode).toBe(0)
      expect(r.stdout.toString()).toMatch(
        new RegExp(
          `^run-slot\\.waiters/${reused}: cleared a dead ticket \\(pid ${process.pid} runs a process that started \\d+ s after the ticket\\)$`,
          "m",
        ),
      )
      expect(r.stdout.toString()).not.toContain(kept)
      expect(queued(m, reused)).toBe(false)
      expect(queued(m, kept)).toBe(true)
    } finally {
      sleeper.kill()
    }
  })

  test("clear-stale removes and names a ticket whose pid has exited", async () => {
    const m = machine()
    const name = plant(m, DEAD)
    const r = Bun.spawnSync(["bash", SCRIPT, "clear-stale"], { cwd: m.root, env: m.env() })
    expect(r.stdout.toString()).toContain(
      `run-slot.waiters/${name}: cleared a dead ticket (pid ${DEAD} ended)`,
    )
    expect(queued(m, name)).toBe(false)
  })
})
