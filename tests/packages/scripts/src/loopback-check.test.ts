import { describe, expect, test } from "bun:test"

import { listenersOf, stackPids, verdictOf } from "../../../../packages/scripts/src/loopback-check"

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
