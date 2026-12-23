import { afterAll, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { MARKER } from "../../../../../packages/safe-delete/src"
import { GATE_LOCK, withGateLock } from "../../../../../packages/scripts/src/new-user-gate/lock"

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { force: true, recursive: true })
})
// A data folder whose gate lock pid holds, a live one as a gate run still going holds it.
const held = (pid = process.pid): string => {
  const dir = mkdtempSync(join(tmpdir(), "gate-lock-"))
  dirs.push(dir)
  mkdirSync(join(dir, GATE_LOCK))
  writeFileSync(join(dir, GATE_LOCK, "pid"), String(pid))
  writeFileSync(join(dir, GATE_LOCK, MARKER), "")
  return dir
}

describe("withGateLock", () => {
  test("a second gate run waits while the first holds the lock, then runs once the first ends, and lets go after (#3612)", async () => {
    const dir = held()
    const said: string[] = []
    let sleeps = 0
    let ran = 0
    let lockedWhileRunning = false
    const code = await withGateLock(
      dir,
      async () => {
        ran++
        lockedWhileRunning =
          readFileSync(join(dir, GATE_LOCK, "pid"), "utf8") === String(process.pid)
        return 0
      },
      {
        say: (line) => said.push(line),
        // the first run ends during the third wait
        sleep: async () => {
          if (++sleeps === 3) rmSync(join(dir, GATE_LOCK), { force: true, recursive: true })
          expect(ran).toBe(0)
        },
      },
    )
    expect(code).toBe(0)
    expect(sleeps).toBe(3)
    expect(ran).toBe(1)
    expect(lockedWhileRunning).toBe(true)
    expect(said[0]).toBe(
      `gate: another gate run (pid ${process.pid}) holds ${join(dir, GATE_LOCK)}; waiting up to 30 min for it to end`,
    )
    expect(existsSync(join(dir, GATE_LOCK))).toBe(false)
  })

  test("a lock whose holder has gone is taken at once, with no wait (#3612)", async () => {
    const dir = held(4194305)
    let sleeps = 0
    const code = await withGateLock(dir, async () => 0, {
      sleep: async () => {
        sleeps++
      },
    })
    expect(code).toBe(0)
    expect(sleeps).toBe(0)
  })

  test("with no wait, a held lock ends the run at once on the caller's own exit, naming the holder (#4264)", async () => {
    const dir = held()
    const said: string[] = []
    let ran = 0
    const code = await withGateLock(dir, async () => ++ran, {
      busy: 4,
      say: (line) => said.push(line),
      sleep: () => Promise.reject(new Error("it slept")),
      waitMs: 0,
    })
    expect({ code, ran }).toEqual({ code: 4, ran: 0 })
    expect(said).toEqual([
      `gate: another gate run (pid ${process.pid}) holds ${join(dir, GATE_LOCK)}`,
    ])
  })

  test("says it still waits once a minute, not at every check (#3612)", async () => {
    const dir = held()
    const said: string[] = []
    let clock = 0
    let sleeps = 0
    await withGateLock(dir, async () => 0, {
      everyMs: 5_000,
      now: () => clock,
      say: (line) => said.push(line),
      sleep: async (ms) => {
        clock += ms
        // 25 checks, 2 min 5 s of waiting
        if (++sleeps === 25) rmSync(join(dir, GATE_LOCK), { force: true, recursive: true })
      },
    })
    expect(said).toHaveLength(3)
    expect(said[1]).toBe(`gate: still waiting for pid ${process.pid} (1 min)`)
    expect(said[2]).toBe(`gate: still waiting for pid ${process.pid} (2 min)`)
  })

  test("exits 2 with no run once the lock is still held at the end of its wait, and leaves the holder's lock alone (#3612)", async () => {
    const dir = held()
    const said: string[] = []
    let clock = 0
    let ran = 0
    const code = await withGateLock(
      dir,
      async () => {
        ran++
        return 0
      },
      {
        now: () => clock,
        say: (line) => said.push(line),
        sleep: async (ms) => {
          clock += ms
        },
      },
    )
    expect(code).toBe(2)
    expect(ran).toBe(0)
    expect(said.at(-1)).toBe(
      `gate: another gate run (pid ${process.pid}) still holds ${join(dir, GATE_LOCK)} after 30 min; run again once it ends`,
    )
    expect(readFileSync(join(dir, GATE_LOCK, "pid"), "utf8")).toBe(String(process.pid))
  })

  test("lets go of the lock when the run throws", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gate-lock-"))
    dirs.push(dir)
    await expect(
      withGateLock(dir, async () => {
        throw new Error("the box's portless proxy did not start")
      }),
    ).rejects.toThrow("proxy did not start")
    expect(existsSync(join(dir, GATE_LOCK))).toBe(false)
  })
})
