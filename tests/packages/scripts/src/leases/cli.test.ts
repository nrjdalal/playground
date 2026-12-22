import { expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const CLI = join(import.meta.dir, "../../../../../packages/scripts/src/leases/cli.ts")
const file = join(mkdtempSync(join(tmpdir(), "leases-cli-")), "leases.json")
const cli = (...args: string[]) => {
  const r = Bun.spawnSync([process.execPath, "--no-env-file", CLI, "--file", file, ...args], {
    env: { ...process.env, PLAYGROUND_PEERS: "peer=me@10.0.0.2" },
  })
  return { code: r.exitCode, err: r.stderr.toString(), out: r.stdout.toString() }
}

test("take, list, a clash, holds and release through the command line", () => {
  const night = ["--holder", "model-eval:a", "--reason", "eval night", "--for", "2h"]
  expect(cli("take", "gpu:peer", ...night).code).toBe(0)
  expect(cli("take", "cpu", "--host", "10.0.0.2", ...night).out).toContain("cpu:peer model-eval:a")
  const clash = cli("take", "gpu:peer", "--holder", "other", "--reason", "x")
  expect(clash.code).toBe(1)
  expect(clash.err).toContain("gpu:peer is held: model-eval:a (exclusive")
  expect(cli("list").out.split("\n").filter(Boolean)).toHaveLength(2)
  expect(cli("holds", "cpu", "10.0.0.2").out).toMatch(/^peer \S+ model-eval:a\n$/)
  expect(cli("holds", "cpu", "10.0.0.9").code).toBe(1)
  expect(
    cli("take", "model", "--tunnel", "18000", "--shared", "--holder", "w-worker", "--reason", "x")
      .out,
  ).toContain("model:peer:8000 w-worker")
  expect(cli("release", "--holder", "model-eval:a").out).toBe("released 2\n")
  expect(cli("list").out).toContain("model:peer:8000 w-worker shared")
})

test("a command it does not know, and a resource that names no kind, print the usage and exit 2", () => {
  expect(cli("nope").code).toBe(2)
  expect(cli("take", "disk:peer", "--holder", "a", "--reason", "x").code).toBe(2)
})

test("modelHeld counts a table that does not parse as no lease, with one warning", async () => {
  const bad = join(mkdtempSync(join(tmpdir(), "leases-bad-")), "leases.json")
  await Bun.write(bad, "{not json")
  const { modelHeld } = await import("../../../../../packages/scripts/src/leases/cli")
  expect(await modelHeld(bad)).toBe(false)
})

test("modelHeldSince reads the earliest start of the leases that hold the peer's model, else null", async () => {
  const { modelHeldSince } = await import("../../../../../packages/scripts/src/leases/cli")
  const file = join(mkdtempSync(join(tmpdir(), "leases-since-")), "leases.json")
  expect(await modelHeldSince(file)).toBeNull()
  const hour = 3_600_000
  const lease = (over: Record<string, unknown>) => ({
    from: new Date(Date.now() - hour).toISOString(),
    holder: "night",
    mode: "exclusive",
    reason: "eval night",
    resource: "model:a-peer:8000",
    until: new Date(Date.now() + hour).toISOString(),
    ...over,
  })
  const first = new Date(Date.now() - 2 * hour).toISOString()
  const gone = new Date(Date.now() - 3 * hour).toISOString()
  await Bun.write(
    file,
    JSON.stringify([
      lease({ from: gone, mode: "shared" }),
      lease({ from: gone, resource: "gpu:a-peer" }),
      lease({ from: gone, until: first }),
      lease({}),
      lease({ from: first, resource: "model:a-peer:8001" }),
    ]),
  )
  expect(await modelHeldSince(file)).toBe(Date.parse(first))
})
