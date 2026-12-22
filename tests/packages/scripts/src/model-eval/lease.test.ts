import { expect, test } from "bun:test"

import {
  giveBack,
  leaseArgv,
  resourcesOf,
  takeAll,
} from "../../../../../packages/scripts/src/model-eval/lease"

const deps = (fail: string | null, calls: string[][]) => ({
  holder: "model-eval:m",
  minutes: 240,
  run: async (argv: string[]) => {
    calls.push(argv)
    const bad = fail !== null && argv.includes(fail)
    return { code: bad ? 1 : 0, out: bad ? `${fail} is held: someone` : "" }
  },
})

test("an eval takes its box's cpu and gpu and the server's model, and gives all back", async () => {
  const calls: string[][] = []
  expect(await takeAll(deps(null, calls), resourcesOf("peer", "8000"))).toBeNull()
  expect(calls.map((argv) => argv[argv.indexOf("take") + 1])).toEqual([
    "cpu:peer",
    "gpu:peer",
    "model:peer:8000",
  ])
  await giveBack(deps(null, calls))
  expect(calls.at(-1)).toContain("release")
})

test("a clash on the second resource gives back the first and names the holder", async () => {
  const calls: string[][] = []
  const said = await takeAll(deps("model:peer:8000", calls), resourcesOf("peer", "8000"))
  expect(said).toBe("model:peer:8000 is held: someone")
  expect(calls.at(-1)).toContain("release")
})

test("a run on the peer reaches the table by ssh when MODEL_EVAL_LEASES_SSH names it", () => {
  expect(leaseArgv("me@alpha:/repo", ["list"])).toEqual([
    "ssh",
    "me@alpha",
    "cd /repo && bun --no-env-file packages/scripts/src/leases/cli.ts list",
  ])
})
