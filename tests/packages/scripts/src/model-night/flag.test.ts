import { describe, expect, test } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { thisMachine } from "../../../../../packages/scripts/src/local-model/state"
import { holds, reservationOf } from "../../../../../packages/scripts/src/model-night/flag"

const CLI = join(import.meta.dir, "../../../../../packages/scripts/src/model-night/flag.ts")
const NOW = new Date("2026-12-18T20:00:00Z")
const night = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    by: "ops",
    from: "2026-12-18T18:30:00Z",
    machine: "eval-peer",
    reason: "eval night: a model",
    until: "2026-12-19T02:30:00Z",
    ...over,
  })
const PEERS = [{ name: "eval-peer", target: "me@10.0.0.2" }]

describe("reservationOf reads Ops' model-night.json at a time", () => {
  test("inside the window it names the machine and the end", () => {
    expect(reservationOf(night(), NOW)).toEqual({
      machine: "eval-peer",
      until: "2026-12-19T02:30:00Z",
    })
  })

  test("a missing file, a window not yet open and a past until are no reservation", () => {
    expect(reservationOf(null, NOW)).toBeNull()
    expect(reservationOf(night({ from: "2026-12-18T21:00:00Z" }), NOW)).toBeNull()
    expect(reservationOf(night({ until: "2026-12-18T19:00:00Z" }), NOW)).toBeNull()
    expect(reservationOf(night(), new Date("2026-12-19T02:30:00Z"))).toBeNull()
  })

  test.each([
    ["{not json", "is no JSON"],
    ["[]", "is no object"],
    [night({ machine: "" }), "names no machine"],
    [night({ until: "tomorrow" }), "has a from or until that is no date"],
  ])("a file that does not read (%s) warns, and counts as no reservation", (text, warning) => {
    expect(reservationOf(text, NOW)).toEqual({ warning })
  })
})

describe("holds: which machine a standing reservation keeps idle", () => {
  const reserved = { machine: "eval-peer", until: "2026-12-19T02:30:00Z" }

  test("the runner host whose address PLAYGROUND_PEERS gives the reserved machine, and no other", () => {
    expect(holds(reserved, "10.0.0.2", PEERS, "this-box")).toBe(true)
    expect(holds(reserved, "10.0.0.9", PEERS, "this-box")).toBe(false)
  })

  test("a reserved machine PLAYGROUND_PEERS cannot map, or no peers at all, holds every machine but this one", () => {
    expect(holds({ ...reserved, machine: "unmapped-peer" }, "10.0.0.2", PEERS, "this-box")).toBe(
      true,
    )
    expect(holds(reserved, "10.0.0.2", null, "this-box")).toBe(true)
  })

  test("with no address, the tunnel's peer, it holds the reserved machine", () => {
    expect(holds(reserved, null, PEERS, "this-box")).toBe(true)
  })

  test("a reservation of this machine holds neither the runner host nor the tunnel's peer", () => {
    expect(holds(reserved, "10.0.0.2", PEERS, "eval-peer")).toBe(false)
    expect(holds(reserved, null, null, "eval-peer")).toBe(false)
  })
})

describe("bun flag.ts <file> [<host>]", () => {
  const dir = mkdtempSync(join(tmpdir(), "model-night-"))
  const hour = 3_600_000
  const cli = (text: string | null, host?: string) => {
    const path = join(dir, `${Math.random().toString(36).slice(2)}.json`)
    if (text !== null) writeFileSync(path, text)
    const r = Bun.spawnSync(
      [process.execPath, "--no-env-file", CLI, path, ...(host ? [host] : [])],
      {
        env: { ...process.env, PLAYGROUND_PEERS: "eval-peer=me@10.0.0.2" },
      },
    )
    return { code: r.exitCode, err: r.stderr.toString(), out: r.stdout.toString(), path }
  }
  const standing = (machine = "eval-peer") =>
    night({
      from: new Date(Date.now() - hour).toISOString(),
      machine,
      until: new Date(Date.now() + hour).toISOString(),
    })

  test("a standing reservation of the host's machine prints its machine, its until and the file, and exits 0", () => {
    const r = cli(standing(), "10.0.0.2")
    expect(r.code).toBe(0)
    expect(r.out).toMatch(new RegExp(`^eval-peer \\S+Z ${r.path}\\n$`))
  })

  test("another host, no file, or a reservation of this machine exits 1 and prints nothing", () => {
    for (const r of [cli(standing(), "10.0.0.9"), cli(null), cli(standing(thisMachine()))]) {
      expect(r.code).toBe(1)
      expect(r.out + r.err).toBe("")
    }
  })

  test("a file that does not read exits 1 with one warning naming it", () => {
    const r = cli("{not json")
    expect(r.code).toBe(1)
    expect(r.out).toBe("")
    expect(r.err).toBe(`model-night: ${r.path} is no JSON, so it counts as no reservation\n`)
  })
})
