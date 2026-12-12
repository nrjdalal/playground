import { describe, expect, setDefaultTimeout, test } from "bun:test"
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  renameSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"

import { NOW, SCRIPT, WAITING, machine, within } from "./run-slot-fake"

// a check waits on its run's exit or a line it prints, so the timeout only catches a hang
setDefaultTimeout(60_000)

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
// a medium ticket of a set of `files` files that asked an hour ago, so the queue's walk pins it and names it as the head; its name, for can-take
const aged = (m: ReturnType<typeof loaded>, files: number) => {
  m.ticket((NOW - 3600) * 1e9, "worker-big", `s2 22 2 medium - ${NOW - 3600} ${files}`, 3600)
  return m.tickets().find((t) => t.endsWith("-worker-big"))!
}
// what `run-slot.sh room` prints: "<lanes> <held> <free> <waiters>"
const room = (m: ReturnType<typeof loaded>) =>
  Bun.spawnSync(["bash", SCRIPT, "room"], { cwd: m.root, env: m.env() }).stdout.toString().trim()

describe("a touched set of 100 or more files", () => {
  test("waits while another such set holds a slot and load5 is over the cores", async () => {
    expect(await loaded(18, 150).waits("worker-big", set(120))).toBe(true)
  })

  test("waits at the line: a set of 100 beside a held set of 100", async () => {
    expect(await loaded(18, 100).waits("worker-big", set(100))).toBe(true)
  })

  test("can-take and room read the held ticket closed, as the wait loop holds it", async () => {
    const m = loaded(18, 150)
    expect(await m.canTake("run-slot-2", aged(m, 120))).toBe(false)
    expect(room(m)).toBe("4 1 0 1")
  })

  test("can-take and room read the same ticket open at load5 equal to the cores", async () => {
    const m = loaded(15, 150)
    expect(await m.canTake("run-slot-2", aged(m, 120))).toBe(true)
    expect(room(m)).toBe("4 1 3 1")
  })

  test("can-take asked by a session name reads no set from the caller's RUN_SLOT_FILES", async () => {
    // the held set sits on run-slot-2, so run-slot, which no load5 line closes, is the slot asked for
    const m = machine({ cores: 15, load1: 2, load5: 18 })
    mkdirSync(join(m.ops, "run-slot-2"))
    writeFileSync(
      join(m.ops, "run-slot-2.holder"),
      `worker-held ${process.pid} 2026-12-10T14:09:00Z 2 medium 150\n`,
    )
    expect(await m.canTake("run-slot", "worker-big", set(120))).toBe(true)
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

  test("keeps its count and waits after it rereads a new copy of run-slot.sh", async () => {
    const m = loaded(18, 150)
    const copy = join(m.root, "run-slot.sh")
    copyFileSync(SCRIPT, copy)
    const run = m.start("worker-big", set(120), copy)
    expect(await run.saw(WAITING)).toBe(true)
    const first = m.tickets()
    copyFileSync(SCRIPT, `${copy}.new`)
    // copyFileSync keeps the source's mtime on macOS, so the copy takes the moment it lands, as a pull's write does
    utimesSync(`${copy}.new`, new Date(), new Date())
    renameSync(`${copy}.new`, copy)
    expect(await run.saw(/running the new copy/g)).toBe(true)
    let next = m.tickets().filter((t) => t.endsWith("-worker-big"))
    while (next.length === 0 || next[0] === first[0]) {
      await Bun.sleep(50)
      next = m.tickets().filter((t) => t.endsWith("-worker-big"))
    }
    expect(
      readFileSync(join(m.ops, "run-slot.waiters", next[0]), "utf8")
        .trim()
        .split(" ")[6],
    ).toBe("120")
    expect(await run.waits()).toBe(true)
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

// this test's own process group, which a run-slot.sh it starts stays in, as a chunk a wrapped touched-green starts stays in its lane's .child group
const GROUP = Bun.spawnSync(["ps", "-o", "pgid=", "-p", String(process.pid)])
  .stdout.toString()
  .trim()
// a 15-core machine at load5 18 whose run-slot holds a set of 150 files, and whose run-slot-3 holds this test's own run as the wrap, its command in this test's group
const wrapped = () => {
  const m = loaded(18, 150)
  m.hold("run-slot-3", 2, "medium")
  writeFileSync(join(m.ops, "run-slot-3.child"), `${GROUP}\n`)
  return { ...m, held: `${join(m.ops, "run-slot-3")} ${process.pid}` }
}

// issue 3586: a touched-green wrapped in run-slot made each chunk a nested call, which ran at once in the wrap's lane and so skipped the big-set rule
describe("a touched set inside a wrap's lane (RUN_SLOT_HELD)", () => {
  test("of 100 or more files queues, so it waits while another such set holds a slot over the cores", async () => {
    const m = wrapped()
    expect(await m.waits("worker-big", { ...set(120), RUN_SLOT_HELD: m.held })).toBe(true)
  })

  test("under 100 files still runs at once in the wrap's lane", async () => {
    const m = wrapped()
    const run = m.start("worker-small", { ...set(40), RUN_SLOT_HELD: m.held })
    expect(await run.ran()).toBe(true)
    expect(run.stderr()).toMatch(/^run-slot\.sh: runs at once in /m)
  })
})
