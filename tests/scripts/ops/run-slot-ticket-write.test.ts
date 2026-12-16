import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { machine, stop } from "./run-slot-fake"

// each case starts run-slot.sh RUNS times, so the timeout is the whole loop's
setDefaultTimeout(120_000)

const RUNS = 200
// issue 2910: an echo run-slot.sh takes from its env, which waits 50 ms inside ticket() before it writes, so each ticket's write stays in flight long enough for a reader that lists the queue to catch it
const SLOW_TICKET = {
  "BASH_FUNC_echo%%": '() { [ "${FUNCNAME[1]}" = ticket ] && sleep 0.05; builtin echo "$@"; }',
}
const MEDIUM = { RUN_SLOT_SIZE: "medium" }

// A free machine, where the run takes run-slot at once, or a loaded one: run-slot held, slots 3 and 4 off and load5 18 at a cap of 15, so the run waits in the queue as run-slot-slot2-load.test.ts's new-copy waiter does
const box = (loaded: boolean) => {
  if (!loaded) return machine()
  const m = machine({ load1: 2, load5: 18, off: ["run-slot.3-off", "run-slot.4-off"] })
  m.hold("run-slot", 1, "small")
  writeFileSync(join(m.ops, "run-slot.load5-cap"), "15\n")
  return m
}

// Starts one run and reads its ticket the moment its name shows in the queue, as the queue's readers do: the line read, or null when the run took its slot and left before a read caught the ticket
const firstRead = async (loaded: boolean) => {
  const m = box(loaded)
  const run = m.start("worker-t", { ...SLOW_TICKET, ...(loaded ? MEDIUM : {}) })
  const queue = join(m.ops, "run-slot.waiters")
  let line: string | null = null
  while (line === null && !existsSync(run.marker) && run.p.exitCode === null) {
    for (const name of existsSync(queue) ? readdirSync(queue) : []) {
      try {
        line = readFileSync(join(queue, name), "utf8")
        break
      } catch {}
    }
    if (line === null) await Bun.sleep(1)
  }
  await stop(run.p)
  return line
}

// RUNS runs, AT_ONCE of them side by side, each on a machine of its own: how many reads found the ticket empty, and how many found it at all
const AT_ONCE = 10
const count = async (loaded: boolean) => {
  const lines: (string | null)[] = []
  for (let i = 0; i < RUNS; i += AT_ONCE)
    lines.push(...(await Promise.all(Array.from({ length: AT_ONCE }, () => firstRead(loaded)))))
  const seen = lines.filter((l): l is string => l !== null)
  return { empty: seen.filter((l) => l.trim() === "").length, seen: seen.length }
}

// issue 2910: run-slot.sh wrote a ticket straight to its name in the queue, so a reader that listed the queue mid-write read an empty ticket, which reads as an older copy's, and a loaded batch run's new-copy waiter read no first ask
describe("a waiter's ticket shows in the queue only once its line is written", () => {
  test("on a free machine, where the run takes its slot at once", async () => {
    const { empty, seen } = await count(false)
    expect({ empty, seen: seen > 0 }).toEqual({ empty: 0, seen: true })
  })

  test("on a loaded machine, where the run waits in the queue", async () => {
    const { empty, seen } = await count(true)
    expect({ empty, seen }).toEqual({ empty: 0, seen: RUNS })
  })
})
