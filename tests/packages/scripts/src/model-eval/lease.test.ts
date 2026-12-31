import { expect, test } from "bun:test"

import { type Lease, list } from "../../../../../packages/scripts/src/leases/table"
import type { Ran } from "../../../../../packages/scripts/src/model-eval/gate"
import {
  giveBack,
  holding,
  leaseArgv,
  type LeaseDeps,
  resourcesOf,
  servedOf,
  takeAll,
} from "../../../../../packages/scripts/src/model-eval/lease"
import { NOW, tableLeases } from "./lease-table"

// The resources a give back released, one per call, or none when it named no holder's rows.
const released = (calls: string[][]): (string | undefined)[][] =>
  calls
    .filter((argv) => argv.includes("release"))
    .map((argv) => argv.slice(argv.indexOf("--holder") + 2))

// The table's rows at the fake's own clock, so a renewal and a give back are read off the file.
const rowsOf = async (path: string): Promise<Lease[]> => list(path, NOW)

// The fake table as deps, its calls recorded, and <answer> a test's own answer for a call it cares about.
const deps = (
  fail: string | null,
  calls: string[][],
  answer: (argv: string[]) => Ran | undefined = () => undefined,
) => ({
  holder: "model-eval:m",
  kept: [],
  minutes: 240,
  now: () => NOW.getTime(),
  reason: "a model-eval run",
  run: async (argv: string[]): Promise<Ran> => {
    calls.push(argv)
    const given = answer(argv)
    if (given) return given
    const bad = fail !== null && argv.includes(fail)
    return { code: bad ? 1 : 0, out: bad ? `${fail} is held: someone` : "" }
  },
})

const row = (over: Partial<Lease>): Lease => ({
  from: "2026-12-22T08:00:00.000Z",
  holder: "model-eval:old",
  mode: "exclusive",
  reason: "a served model-eval container",
  resource: "gpu:peer",
  until: "2027-01-01T00:00:00.000Z",
  ...over,
})

test("an eval takes its box's cpu and gpu and the server's model, and gives all back", async () => {
  const calls: string[][] = []
  const { clash, taken } = await takeAll(deps(null, calls), resourcesOf("peer", "8000"))
  expect(clash).toBeNull()
  expect(taken).toEqual(["cpu:peer", "gpu:peer", "model:peer:8000"])
  expect(
    calls.filter((argv) => argv.includes("take")).map((argv) => argv[argv.indexOf("take") + 1]),
  ).toEqual(["cpu:peer", "gpu:peer", "model:peer:8000"])
  await giveBack(deps(null, calls), taken)
  expect(released(calls)).toEqual([["cpu:peer"], ["gpu:peer"], ["model:peer:8000"]])
})

test("a clash on the second resource gives back the first and names the holder", async () => {
  const calls: string[][] = []
  const { clash, taken } = await takeAll(
    deps("model:peer:8000", calls),
    resourcesOf("peer", "8000"),
  )
  expect(clash).toBe("model:peer:8000 is held: someone")
  expect(taken).toEqual([])
  expect(released(calls)).toEqual([["cpu:peer"], ["gpu:peer"], ["model:peer:8000"]])
})

test("a take that fails with no word names the resource, so no caller reads it as a success", async () => {
  const calls: string[][] = []
  const got = await takeAll(
    deps(null, calls, (argv) => (argv.includes("take") ? { code: 1, out: "" } : undefined)),
    resourcesOf("peer", "8000"),
  )
  expect(got).toEqual({ clash: "cpu:peer could not be taken", taken: [] })
  expect(released(calls)).toEqual([["cpu:peer"]])
})

test("a lease table that will not list refuses in its own words", async () => {
  const calls: string[][] = []
  const got = await takeAll(
    deps(null, calls, () => ({ code: 1, out: "leases.json is no list of leases" })),
    resourcesOf("peer", "8000"),
  )
  expect(got).toEqual({ clash: "the lease table would not list", taken: [] })
  expect(calls.length).toBe(1)
})

test("with no peer named a run reaches the table locally, and its reason is one bare argument", () => {
  const argv = leaseArgv(undefined, [
    "take",
    "cpu:peer",
    "--holder",
    "model-eval:m",
    "--reason",
    "a model-eval run",
    "--for",
    "240m",
  ])
  expect(argv[0]).toBe("bun")
  expect(argv[1]).toBe("--no-env-file")
  expect(argv[2]).toContain("leases/cli.ts")
  expect(argv.slice(3)).toEqual([
    "take",
    "cpu:peer",
    "--holder",
    "model-eval:m",
    "--reason",
    "a model-eval run",
    "--for",
    "240m",
  ])
})

test("with a peer named every argument is shell-quoted, so an apostrophe in the reason holds", () => {
  const argv = leaseArgv("me@alpha:/repo", [
    "take",
    "gpu:alpha",
    "--holder",
    "model-eval:m",
    "--reason",
    "a model-eval run",
    "--for",
    "240m",
  ])
  expect(argv.slice(0, 2)).toEqual(["ssh", "me@alpha"])
  expect(argv[2]).toBe(
    "cd /repo && ~/.bun/bin/bun --no-env-file packages/scripts/src/leases/cli.ts 'take' 'gpu:alpha' '--holder' 'model-eval:m' '--reason' 'a model-eval run' '--for' '240m'",
  )
  expect(leaseArgv("me@alpha:/repo", ["--reason", "a's run"]).at(-1)).toBe(
    `cd /repo && ~/.bun/bin/bun --no-env-file packages/scripts/src/leases/cli.ts '--reason' 'a'\\''s run'`,
  )
})

test("the container a serve starts holds the box's gpu and that server's sessions, and no cpu", () => {
  expect(servedOf("peer", "8000")).toEqual(["gpu:peer", "model:peer:8000"])
})

test("a second take renews only the rows that end before its window, and gives back only what it took", async () => {
  const {
    calls,
    deps: lease,
    path,
  } = await tableLeases(
    ["cpu:peer", "gpu:peer", "model:peer:8000"].map((resource) =>
      row({ holder: "model-eval:m", resource }),
    ),
    { holder: "model-eval:m", kept: servedOf("peer", "8000") },
  )
  const got = await takeAll(lease, resourcesOf("peer", "8000"))
  expect(got.clash).toBeNull()
  expect(got.taken).toEqual(["cpu:peer"])
  const held = await rowsOf(path)
  expect(held.filter((each) => each.resource !== "cpu:peer").map((each) => each.until)).toEqual([
    "2027-01-01T00:00:00.000Z",
    "2027-01-01T00:00:00.000Z",
  ])
  await giveBack(lease, got.taken)
  expect(released(calls)).toEqual([["cpu:peer"]])
  expect((await rowsOf(path)).map((each) => each.resource)).toEqual(["gpu:peer", "model:peer:8000"])
})

test("a held row that ends before this window is renewed under the container's own reason, so the run never loses it halfway", async () => {
  const {
    calls,
    deps: lease,
    path,
  } = await tableLeases([row({ holder: "model-eval:m", until: "2026-12-22T08:30:00.000Z" })], {
    holder: "model-eval:m",
    kept: ["gpu:peer"],
    minutes: 720,
  })
  const got = await takeAll(lease, ["gpu:peer"])
  expect(got.clash).toBeNull()
  expect(got.taken).toEqual([])
  expect(calls.filter((argv) => argv.includes("take")).length).toBe(1)
  expect((await rowsOf(path)).map((each) => [each.until, each.reason])).toEqual([
    ["2026-12-22T20:00:00.000Z", "a served model-eval container"],
  ])
  await giveBack(lease, got.taken)
  expect(released(calls)).toEqual([])
})

test("a rerun with no container takes the rows an earlier eval of the holder left, and gives them back", async () => {
  const {
    calls,
    deps: lease,
    path,
  } = await tableLeases(
    ["gpu:peer", "model:peer:8000"].map((resource) =>
      row({ holder: "model-eval:m", reason: "a model-eval run", resource }),
    ),
    { holder: "model-eval:m", kept: servedOf("peer", "8000") },
  )
  const got = await takeAll(lease, resourcesOf("peer", "8000"))
  expect(got.clash).toBeNull()
  expect(got.taken).toEqual(["cpu:peer", "gpu:peer", "model:peer:8000"])
  await giveBack(lease, got.taken)
  expect(released(calls)).toEqual([["cpu:peer"], ["gpu:peer"], ["model:peer:8000"]])
  expect(await rowsOf(path)).toEqual([])
})

test("a take the table wrote and then lost gives its own row back, and leaves another holder's row", async () => {
  const { deps: lease, path } = await tableLeases(
    [row({ holder: "model-eval:old", resource: "model:peer:8000" })],
    { holder: "model-eval:m", minutes: 240 },
  )
  const real = lease.run
  const lost: LeaseDeps = {
    ...lease,
    run: async (argv) => {
      const got = await real(argv)
      return got.code === 0 && argv.includes("gpu:peer") ? { code: 143, out: "" } : got
    },
  }
  const got = await takeAll(lost, resourcesOf("peer", "8000"))
  expect(got.clash).toBe("gpu:peer could not be taken")
  expect((await rowsOf(path)).map((each) => [each.holder, each.resource])).toEqual([
    ["model-eval:old", "model:peer:8000"],
  ])
})

test("a stop that lands during the second take waits for it, so no row of the run stands", async () => {
  const {
    calls,
    deps: lease,
    path,
  } = await tableLeases([], { holder: "model-eval:m", minutes: 240 })
  const real = lease.run
  let open!: () => void
  let reached!: () => void
  const gate = new Promise<void>((resolve) => (open = resolve))
  const atSecond = new Promise<void>((resolve) => (reached = resolve))
  const gated: LeaseDeps = {
    ...lease,
    run: async (argv) => {
      const got = await real(argv)
      if (got.code === 0 && argv.includes("gpu:peer")) {
        reached()
        await gate
      }
      return got
    },
  }
  const held = holding(gated)
  const taking = held.take(resourcesOf("peer", "8000"))
  await atSecond
  const stopped = held.giveBack()
  open()
  expect((await taking).taken).toEqual(["cpu:peer", "gpu:peer", "model:peer:8000"])
  await stopped
  expect(released(calls)).toEqual([["cpu:peer"], ["gpu:peer"], ["model:peer:8000"]])
  expect(await rowsOf(path)).toEqual([])
})

test("a give back with nothing taken runs nothing, and one with no resource named releases the holder's whole set", async () => {
  const calls: string[][] = []
  await giveBack(deps(null, calls), [])
  expect(calls.length).toBe(0)
  await giveBack(deps(null, calls))
  expect(released(calls)).toEqual([[]])
})

test("a give back that fails returns its words, and still releases the rest", async () => {
  const calls: string[][] = []
  const failed = await giveBack(
    deps(null, calls, (argv) =>
      argv.includes("gpu:peer") ? { code: 1, out: "gpu:peer is held: someone" } : undefined,
    ),
    ["cpu:peer", "gpu:peer"],
  )
  expect(failed).toBe("gpu:peer is held: someone")
  expect(released(calls)).toEqual([["cpu:peer"], ["gpu:peer"]])
  expect(await giveBack(deps(null, [], () => ({ code: 1, out: "" })))).toBe(
    "the holder's rows could not be released",
  )
})

test("a row another holder left stands, so the resource clashes and names the holder and its end", async () => {
  const { deps: lease } = await tableLeases([row({})])
  const got = await takeAll(lease, servedOf("peer", "8000"))
  expect(got.taken).toEqual([])
  expect(got.clash).toContain("model-eval:old")
  expect(got.clash).toContain("until 2027-01-01T00:00:00.000Z")
})

test("a row a forgotten start left ends at its end time, so its resource clashes no more", async () => {
  const { deps: lease } = await tableLeases([row({ until: "2026-12-22T07:00:00.000Z" })])
  const got = await takeAll(lease, servedOf("peer", "8000"))
  expect(got.clash).toBeNull()
  expect(got.taken).toEqual(["gpu:peer", "model:peer:8000"])
})
