import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { WAITING, machine, within } from "./run-slot-fake"

// a check waits on its run's exit or a line it prints, so the timeout only catches a hang
setDefaultTimeout(60_000)

// PG-3482, 10 Dec 14:09Z: four touched sets of 155 to 192 files started together at load over the cores, and each went red on time bounds after about 1,650 s
// A 15-core machine at load5 `load5` whose run-slot is held by a medium run of a touched set of `files` test files (none for a run that names no set)
const loaded = (load5: number, files?: number) => {
  const m = machine({ cores: 15, load1: 2, load5 })
  mkdirSync(join(m.ops, "run-slot"))
  writeFileSync(
    join(m.ops, "run-slot.holder"),
    `worker-held ${process.pid} 2026-12-10T14:09:00Z 2 medium${files === undefined ? "" : ` ${files}`}\n`,
  )
  // moves the fake load5 from one figure to another, as a load that falls
  const setLoad5 = (from: number, to: number) => {
    for (const bin of ["sysctl", "uptime"]) {
      const path = join(m.bin, bin)
      writeFileSync(path, readFileSync(path, "utf8").split(from.toFixed(2)).join(to.toFixed(2)))
    }
  }
  return { ...m, setLoad5 }
}
const set = (files: number) => ({ RUN_SLOT_FILES: String(files), RUN_SLOT_SIZE: "medium" })

describe("a touched set of 100 or more files", () => {
  test("waits while another such set holds a slot and load5 is over the cores", async () => {
    expect(await loaded(18, 150).waits("worker-big", set(120))).toBe(true)
  })

  test("goes at load5 equal to the cores", async () => {
    expect(await loaded(15, 150).runs("worker-big", set(120))).toBe(true)
  })

  test("goes at load5 under the cores", async () => {
    expect(await loaded(10, 150).runs("worker-big", set(100))).toBe(true)
  })

  test("goes over the cores while the held set is under 100 files", async () => {
    expect(await loaded(18, 99).runs("worker-big", set(120))).toBe(true)
  })

  test("goes over the cores while the holder names no set", async () => {
    expect(await loaded(18).runs("worker-big", set(120))).toBe(true)
  })

  test("goes once load5 falls to the cores", async () => {
    const m = loaded(18, 150)
    const run = m.start("worker-big", set(120))
    expect(await run.saw(WAITING)).toBe(true)
    m.setLoad5(18, 15)
    expect(await run.ran()).toBe(true)
  })

  test("goes once the held set ends", async () => {
    const m = loaded(18, 150)
    const run = m.start("worker-big", set(120))
    expect(await run.saw(WAITING)).toBe(true)
    m.release("run-slot")
    expect(await run.ran()).toBe(true)
  })

  test("that run-slot started itself holds the next one over the cores until it ends", async () => {
    const m = machine({ cores: 15, load1: 2, load5: 18 })
    // the first set's command waits for a go file beside its marker, so it holds its slot until the test lets it end
    const first = m.start("worker-first", set(150), undefined, [
      "sh",
      "-c",
      'while [ ! -e "$1.go" ]; do sleep 0.1; done; touch "$1"',
      "hold",
    ])
    expect(await first.saw(/holds run-slot/g)).toBe(true)
    expect(readFileSync(join(m.ops, "run-slot.holder"), "utf8").trim().split(" ")[5]).toBe("150")
    const next = m.start("worker-next", set(120))
    expect(await next.saw(WAITING)).toBe(true)
    writeFileSync(`${first.marker}.go`, "")
    expect(await first.ran()).toBe(true)
    expect(await next.ran()).toBe(true)
  })
})

describe("a set under 100 files", () => {
  test("goes over the cores beside a held big set", async () => {
    expect(await loaded(18, 150).runs("worker-small", set(99))).toBe(true)
  })

  test("goes at or under the cores beside a held big set", async () => {
    expect(await loaded(15, 150).runs("worker-small", set(40))).toBe(true)
  })

  test("goes past a big set the rule holds in the queue", async () => {
    const m = loaded(18, 150)
    const big = m.start("worker-big", set(120))
    expect(await big.saw(WAITING)).toBe(true)
    const small = m.start("worker-small", set(40))
    await within(
      () => m.tickets().every((t) => !t.endsWith("-worker-small")),
      "the small set took a slot",
      m,
    )
    expect(await small.ran()).toBe(true)
    expect(m.tickets().some((t) => t.endsWith("-worker-big"))).toBe(true)
  })
})
