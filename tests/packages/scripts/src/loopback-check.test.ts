import { describe, expect, test } from "bun:test"

import {
  listenersFrom,
  listenersOf,
  stackPids,
  verdictOf,
} from "../../../../packages/scripts/src/loopback-check"

// `lsof -nP -a -iTCP -sTCP:LISTEN -p <pids> -Fpn`: a p line per process, then an f and an n line per listening socket.
const lsof = (...rows: [number, string][]) =>
  rows.map(([pid, name]) => `p${pid}\nf22\nn${name}`).join("\n") + "\n"

// #3677: a ZeroStarter tester's stack listened on *:<port> for a whole drive, since the root dev script drops BUN_OPTIONS and next dev ignores portless's HOST.
describe("a listener past loopback stops the drive", () => {
  for (const name of [
    "*:4321",
    "0.0.0.0:4321",
    "10.0.0.7:4321",
    "192.168.1.5:4321",
    "[::]:4321",
    "[fe80::1%en0]:4321",
  ])
    test(`${name} stops it`, () => {
      const verdict = verdictOf(listenersOf(lsof([101, "127.0.0.1:4322"], [102, name])))
      expect(verdict.code).toBe(1)
      expect(verdict.lines.join("\n")).toContain(`pid 102 listens on ${name}`)
    })
})

test("listeners on 127.0.0.1 and [::1] alone pass, each one named", () => {
  const verdict = verdictOf(listenersOf(lsof([101, "127.0.0.1:4321"], [102, "[::1]:4322"])))
  expect(verdict.code).toBe(0)
  expect(verdict.lines).toEqual([
    "pid 101 listens on 127.0.0.1:4321",
    "pid 102 listens on [::1]:4322",
  ])
})

test("no listener at all fails apart, so a stack that is not up never passes", () => {
  expect(verdictOf(listenersOf("")).code).toBe(2)
})

describe("the stack's own pids", () => {
  const ps = [
    "  10     1 node portless zerostarter bun run dev:app",
    "  11    10 bun run dev:app",
    "  12    11 node next dev -H 127.0.0.1",
    "  20     1 node portless api.zerostarter bun --hot src/index.ts",
    "  21    20 bun --hot src/index.ts",
    "  30     1 node portless proxy start -p 1391",
    "  40     1 node next dev",
  ].join("\n")

  test("walk every descendant of each route's pid and the proxy, so a grandchild's listener is read", () => {
    const pids = stackPids({ extra: [], proxy: 30, ps, routes: [{ pid: 10 }, { pid: 20 }] })
    expect(pids).toEqual([10, 11, 12, 20, 21, 30])
  })

  test("take a --pid root with its own descendants, and leave every other process out", () => {
    expect(stackPids({ extra: [11], proxy: undefined, ps, routes: [] })).toEqual([11, 12])
  })

  test("drop a root that no longer runs", () => {
    expect(stackPids({ extra: [99], proxy: undefined, ps, routes: [{ pid: 98 }] })).toEqual([])
  })
})

// #3999: on Linux arm64 lsof printed nothing for a listening Next server's pid, while `ss -Hltnp` showed its socket.
describe("on Linux, ss reads the listeners lsof misses", () => {
  const ssLine = (address: string, pid: number) =>
    `LISTEN 0      511        ${address} 0.0.0.0:* users:(("next-server (v1",pid=${pid},fd=22))  `
  const ss = [
    ssLine("127.0.0.1:4321", 102),
    `LISTEN 0      511            [::1]:4322    [::]:* users:(("node-MainThread",pid=103,fd=22),("node",pid=104,fd=22))`,
    ssLine("*:4323", 999),
    `LISTEN 0      4096       127.0.0.1:32790 0.0.0.0:*`,
  ].join("\n")
  const read = (lsofOut: string, ssOut: string | null, pids: number[]) => {
    let ran = false
    const listeners = listenersFrom({
      lsof: lsofOut,
      pids,
      platform: "linux",
      ss: () => {
        ran = true
        return ssOut
      },
    })
    return { listeners, ran }
  }

  test("lsof and ss each find the same listener, which is named once", () => {
    const { listeners, ran } = read(lsof([102, "127.0.0.1:4321"]), ss, [102])
    expect(ran).toBe(true)
    expect(verdictOf(listeners)).toEqual({ code: 0, lines: ["pid 102 listens on 127.0.0.1:4321"] })
  })

  // #4024: lsof can list one socket of a process and miss a second one of the same process.
  test("lsof lists the web on loopback and misses its second socket on *, which ss shows, so the drive stops", () => {
    const ssOut = [ssLine("127.0.0.1:4000", 12), ssLine("*:4001", 12)].join("\n")
    const verdict = verdictOf(read(lsof([12, "127.0.0.1:4000"]), ssOut, [12]).listeners)
    expect(verdict.code).toBe(1)
    expect(verdict.lines.slice(0, 2)).toEqual([
      "pid 12 listens on 127.0.0.1:4000",
      "pid 12 listens on *:4001",
    ])
  })

  // #4024: a Linux machine with no ss cannot read a process lsof missed, so the check fails closed.
  test("with no ss, a stack process lsof printed nothing for stops the drive, naming ss", () => {
    const verdict = verdictOf(read(lsof([30, "127.0.0.1:1355"]), null, [30, 12]).listeners)
    expect(verdict).toEqual({
      code: 1,
      lines: [
        "ss is not on this machine, so the listeners lsof printed nothing for go unread (pid 12): install ss (iproute2), then run the check again",
      ],
    })
  })

  test("with no ss, a stack whose every process lsof read still passes on lsof alone", () => {
    const verdict = verdictOf(
      read(lsof([30, "127.0.0.1:1355"], [12, "127.0.0.1:4000"]), null, [30, 12]).listeners,
    )
    expect(verdict.code).toBe(0)
  })

  test("lsof prints nothing and ss finds the stack's own listeners on loopback, each one named", () => {
    const { listeners, ran } = read("", ss, [102, 104])
    expect(ran).toBe(true)
    expect(verdictOf(listeners)).toEqual({
      code: 0,
      lines: ["pid 102 listens on 127.0.0.1:4321", "pid 104 listens on [::1]:4322"],
    })
  })

  for (const address of ["*:4323", "0.0.0.0:4323", "[::]:4323", "10.0.0.7:4323"])
    test(`ss finds the stack's listener on ${address}, which stops the drive`, () => {
      const verdict = verdictOf(read("", ssLine(address, 999), [999]).listeners)
      expect(verdict.code).toBe(1)
      expect(verdict.lines[0]).toBe(`pid 999 listens on ${address}`)
    })

  test("lsof lists the proxy on loopback and nothing for the web, and ss shows the web on *, which stops the drive", () => {
    const { listeners, ran } = read(lsof([30, "127.0.0.1:1355"]), ssLine("*:4000", 12), [30, 12])
    expect(ran).toBe(true)
    const verdict = verdictOf(listeners)
    expect(verdict.code).toBe(1)
    expect(verdict.lines.slice(0, 2)).toEqual([
      "pid 30 listens on 127.0.0.1:1355",
      "pid 12 listens on *:4000",
    ])
  })

  test("ss's lines for other processes, and its lines with no process, are left out", () => {
    expect(verdictOf(read("", ss, [555]).listeners).code).toBe(2)
  })

  test("off Linux an empty lsof stays no listener, with no ss read", () => {
    let ran = false
    const listeners = listenersFrom({
      lsof: "",
      pids: [102],
      platform: "darwin",
      ss: () => {
        ran = true
        return ss
      },
    })
    expect(ran).toBe(false)
    expect(verdictOf(listeners).code).toBe(2)
  })
})
