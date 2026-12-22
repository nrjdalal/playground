import { describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { holding } from "../../../../../packages/scripts/src/leases/cli"
import {
  clashes,
  list,
  release,
  standing,
  take,
  type Lease,
} from "../../../../../packages/scripts/src/leases/table"

const NOW = new Date("2026-12-21T10:00:00Z")
const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000)
const row = (over: Partial<Lease> = {}): Lease => ({
  from: "2026-12-21T09:00:00Z",
  holder: "model-eval:a",
  mode: "exclusive",
  reason: "eval night",
  resource: "gpu:peer",
  until: "2026-12-21T12:00:00Z",
  ...over,
})
const path = () => join(mkdtempSync(join(tmpdir(), "leases-")), "leases.json")
const want = (over: Partial<Parameters<typeof take>[1]> = {}) => ({
  holder: "run-slot:w:1",
  minutes: 60,
  mode: "exclusive" as const,
  reason: "a run",
  resource: "gpu:peer",
  ...over,
})

describe("a lease clash", () => {
  test("an exclusive request clashes with any other holder's lease on the resource, and shared ones share", () => {
    expect(clashes([row({ mode: "shared" })], want(), NOW)).toHaveLength(1)
    expect(clashes([row({ mode: "shared" })], want({ mode: "shared" }), NOW)).toHaveLength(0)
    expect(clashes([row()], want({ mode: "shared" }), NOW)).toHaveLength(1)
  })

  test("another resource, and the holder's own row, never clash", () => {
    expect(clashes([row({ resource: "cpu:peer" })], want(), NOW)).toHaveLength(0)
    expect(clashes([row({ holder: "run-slot:w:1" })], want(), NOW)).toHaveLength(0)
  })

  test("take refuses a clash naming the holder, and takes nothing", async () => {
    const file = path()
    expect((await take(file, want({ holder: "a" }), NOW)).ok).toBe(true)
    const got = await take(file, want({ holder: "b" }), later(5))
    expect(got.ok).toBe(false)
    expect(!got.ok && got.held.map((each) => each.holder)).toEqual(["a"])
    expect(await list(file, later(5))).toHaveLength(1)
  })

  test("the holder's own take renews its row, which keeps its start", async () => {
    const file = path()
    await take(file, want({ holder: "a", minutes: 10 }), NOW)
    await take(file, want({ holder: "a", minutes: 60 }), later(5))
    const rows = await list(file, later(5))
    expect(rows).toHaveLength(1)
    expect(rows[0]!.until).toBe(later(65).toISOString())
    expect(rows[0]!.from).toBe(NOW.toISOString())
  })
})

describe("a lease's expiry", () => {
  test("a row past its until is gone from the standing rows, so a stale lease ends on its own", () => {
    expect(standing([row({ until: "2026-12-21T09:59:59Z" })], NOW)).toEqual([])
  })

  test("a request takes a resource whose holder's lease expired, and the stale row leaves the file", async () => {
    const file = path()
    await take(file, want({ holder: "a", minutes: 10 }), NOW)
    expect((await take(file, want({ holder: "b" }), later(11))).ok).toBe(true)
    const rows = JSON.parse(readFileSync(file, "utf8")) as Lease[]
    expect(rows.map((each) => each.holder)).toEqual(["b"])
  })
})

describe("release", () => {
  test("gives back a holder's rows, one resource or all, and says how many", async () => {
    const file = path()
    await take(file, want({ holder: "a", resource: "gpu:peer" }), NOW)
    await take(file, want({ holder: "a", resource: "model:peer:8000" }), NOW)
    await take(file, want({ holder: "b", mode: "shared", resource: "cpu:peer" }), NOW)
    expect(await release(file, "a", "gpu:peer", NOW)).toBe(1)
    expect(await release(file, "a", undefined, NOW)).toBe(1)
    expect((await list(file, NOW)).map((each) => each.holder)).toEqual(["b"])
    expect(await release(file, "nobody", undefined, NOW)).toBe(0)
  })
})

describe("holding: which exclusive lease keeps a machine's work away", () => {
  const peers = [{ name: "peer", target: "me@10.0.0.2" }]
  const cpu = [row({ resource: "cpu:peer" })]

  test("the cpu lease of the machine the host's address maps to holds it, and no other address", () => {
    expect(holding(cpu, "cpu", "10.0.0.2", peers, "here", NOW)?.holder).toBe("model-eval:a")
    expect(holding(cpu, "cpu", "10.0.0.9", peers, "here", NOW)).toBeNull()
  })

  test("a machine the peers cannot map, or no peers, holds every machine but this one", () => {
    expect(
      holding([row({ resource: "cpu:other" })], "cpu", "10.0.0.2", peers, "here", NOW),
    ).not.toBeNull()
    expect(holding(cpu, "cpu", "10.0.0.2", null, "here", NOW)).not.toBeNull()
  })

  test("a lease of this machine, a shared one, another kind and an expired one hold nothing", () => {
    expect(holding(cpu, "cpu", "10.0.0.2", peers, "peer", NOW)).toBeNull()
    expect(
      holding([row({ mode: "shared", resource: "cpu:peer" })], "cpu", null, peers, "here", NOW),
    ).toBeNull()
    expect(holding([row()], "cpu", null, peers, "here", NOW)).toBeNull()
    expect(
      holding(
        [row({ resource: "cpu:peer", until: "2026-12-21T09:00:00Z" })],
        "cpu",
        null,
        peers,
        "here",
        NOW,
      ),
    ).toBeNull()
  })

  test("an eval night's gpu and model leases leave cpu work flowing", () => {
    const night = [row({ resource: "gpu:peer" }), row({ resource: "model:peer:8000" })]
    expect(holding(night, "cpu", "10.0.0.2", peers, "here", NOW)).toBeNull()
    expect(holding(night, "model", null, peers, "here", NOW)?.resource).toBe("model:peer:8000")
  })
})

test("an eval run's leases keep cpu work off its box, and a night job's own gpu and model leases do not", async () => {
  const { resourcesOf } = await import("../../../../../packages/scripts/src/model-eval/lease")
  const rowsOf = (resources: string[]) => resources.map((resource) => row({ resource }))
  const peers = [{ name: "peer", target: "me@10.0.0.2" }] as never
  const run = rowsOf(resourcesOf("peer", "8000"))
  expect(holding(run, "cpu", "10.0.0.2", peers, "alpha", NOW)?.resource).toBe("cpu:peer")
  const night = rowsOf(resourcesOf("peer", "8000").filter((each) => !each.startsWith("cpu:")))
  expect(holding(night, "cpu", "10.0.0.2", peers, "alpha", NOW)).toBeNull()
})

test("a folder the lock cannot be made in fails the take promptly instead of waiting on it", async () => {
  if (process.getuid?.() === 0) return
  const { chmodSync } = await import("node:fs")
  const dir = mkdtempSync(join(tmpdir(), "leases-ro-"))
  chmodSync(dir, 0o555)
  const started = Date.now()
  const want = {
    holder: "a",
    minutes: 5,
    mode: "exclusive" as const,
    reason: "x",
    resource: "gpu:peer",
  }
  await expect(take(join(dir, "leases.json"), want, NOW)).rejects.toThrow()
  expect(Date.now() - started).toBeLessThan(2000)
  chmodSync(dir, 0o755)
})
