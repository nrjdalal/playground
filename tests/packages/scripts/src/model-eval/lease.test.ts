import { expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  type Lease,
  list,
  release,
  RESOURCE,
  take,
} from "../../../../../packages/scripts/src/leases/table"
import type { Ran } from "../../../../../packages/scripts/src/model-eval/gate"
import {
  giveBack,
  leaseArgv,
  resourcesOf,
  servedOf,
  takeAll,
} from "../../../../../packages/scripts/src/model-eval/lease"

// The resources a give back released, one per call, or none when it named no holder's rows.
const released = (calls: string[][]): (string | undefined)[][] =>
  calls
    .filter((argv) => argv.includes("release"))
    .map((argv) => argv.slice(argv.indexOf("--holder") + 2))

const NOW = new Date("2026-12-22T08:00:00Z")

const deps = (fail: string | null, calls: string[][]) => ({
  holder: "model-eval:m",
  minutes: 240,
  run: async (argv: string[]): Promise<Ran> => {
    calls.push(argv)
    const bad = fail !== null && argv.includes(fail)
    return { code: bad ? 1 : 0, out: bad ? `${fail} is held: someone` : "" }
  },
})

const row = (over: Partial<Lease>): Lease => ({
  from: NOW.toISOString(),
  holder: "model-eval:old",
  mode: "exclusive",
  reason: "a served model-eval container",
  resource: "gpu:peer",
  until: "2027-01-01T00:00:00.000Z",
  ...over,
})

// A run fake over the real table at <path>, so a clash and its end time are the real take's own.
const tableDeps = (path: string, holder: string, calls: string[][]) => ({
  holder,
  minutes: 720,
  run: async (argv: string[]): Promise<Ran> => {
    calls.push(argv)
    const command = argv.find((each) => ["list", "release", "take"].includes(each)) ?? ""
    if (command === "list") {
      const rows = await list(path, NOW)
      return {
        code: 0,
        out: rows
          .map(
            (each) =>
              `${each.resource} ${each.holder} ${each.mode} until ${each.until} ${each.reason}`,
          )
          .join("\n"),
      }
    }
    const holder = argv[argv.indexOf("--holder") + 1]!
    if (command === "release") {
      const [resource] = argv.slice(argv.indexOf("--holder") + 2)
      return {
        code: 0,
        out: `${await release(path, holder, resource && RESOURCE.test(resource) ? resource : undefined, NOW)} released`,
      }
    }
    const resource = argv[argv.indexOf(command) + 1]!
    const minutes = Number(argv[argv.indexOf("--for") + 1]!.replace("m", ""))
    const got = await take(
      path,
      { holder, minutes, mode: "exclusive", reason: "a model-eval run", resource },
      NOW,
    )
    if (!got.ok)
      return {
        code: 1,
        out: got.held
          .map(
            (each) =>
              `${resource} is held: ${each.holder} (${each.mode}, until ${each.until}, ${each.reason})`,
          )
          .join("; "),
      }
    return { code: 0, out: `${got.lease.resource} ${got.lease.holder} ${got.lease.until}` }
  },
})

const table = async (rows: Lease[]): Promise<{ calls: string[][]; path: string }> => {
  const dir = mkdtempSync(join(tmpdir(), "model-eval-lease-"))
  const path = join(dir, "leases.json")
  await Bun.write(path, JSON.stringify(rows, null, 2))
  return { calls: [], path }
}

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
  expect(released(calls)).toEqual([["cpu:peer"], ["gpu:peer"]])
})

test("a run on the peer reaches the table by ssh when MODEL_EVAL_LEASES_SSH names it", () => {
  expect(leaseArgv("me@alpha:/repo", ["list"])).toEqual([
    "ssh",
    "me@alpha",
    "cd /repo && bun --no-env-file packages/scripts/src/leases/cli.ts list",
  ])
})

test("the container a serve starts holds the box's gpu and that server's sessions, and no cpu", () => {
  expect(servedOf("peer", "8000")).toEqual(["gpu:peer", "model:peer:8000"])
})

test("a second take skips each resource its own holder already holds, and gives back only the rest", async () => {
  const { calls, path } = await table([
    row({ resource: "gpu:peer", holder: "model-eval:m" }),
    row({ resource: "model:peer:8000", holder: "model-eval:m" }),
  ])
  const got = await takeAll(tableDeps(path, "model-eval:m", calls), resourcesOf("peer", "8000"))
  expect(got.clash).toBeNull()
  expect(got.taken).toEqual(["cpu:peer"])
  await giveBack(tableDeps(path, "model-eval:m", calls), got.taken)
  expect(released(calls)).toEqual([["cpu:peer"]])
})

test("a give back with nothing taken runs nothing, and one with no resource named releases the holder's whole set", async () => {
  const calls: string[][] = []
  await giveBack(deps(null, calls), [])
  expect(calls.length).toBe(0)
  await giveBack(deps(null, calls))
  expect(released(calls)).toEqual([[]])
})

test("a row another holder left stands, so the resource clashes and names the holder and its end", async () => {
  const { calls, path } = await table([row({})])
  const got = await takeAll(tableDeps(path, "model-eval:new", calls), servedOf("peer", "8000"))
  expect(got.taken).toEqual([])
  expect(got.clash).toContain("model-eval:old")
  expect(got.clash).toContain("until 2027-01-01T00:00:00.000Z")
})

test("a row a forgotten start left ends at its end time, so its resource clashes no more", async () => {
  const { calls, path } = await table([row({ until: "2026-12-22T07:00:00.000Z" })])
  const got = await takeAll(tableDeps(path, "model-eval:new", calls), servedOf("peer", "8000"))
  expect(got.clash).toBeNull()
  expect(got.taken).toEqual(["gpu:peer", "model:peer:8000"])
})
