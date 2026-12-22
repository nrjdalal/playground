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

test("modelHeldPorts names the ports of the exclusive leases that hold the peer's model now", async () => {
  const { modelHeldPorts } = await import("../../../../../packages/scripts/src/leases/cli")
  const file = join(mkdtempSync(join(tmpdir(), "leases-ports-")), "leases.json")
  expect(await modelHeldPorts(file)).toEqual([])
  const at = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString()
  const lease = (resource: string, over: Record<string, unknown> = {}) => ({
    from: at(-2),
    holder: "night",
    mode: "exclusive",
    reason: "eval night",
    resource,
    until: at(1),
    ...over,
  })
  await Bun.write(
    file,
    JSON.stringify([
      lease("model:a-peer:8000"),
      lease("model:a-peer:8001", { mode: "shared" }),
      lease("model:a-peer:8001", { until: at(-1) }),
      lease("gpu:a-peer"),
    ]),
  )
  expect(await modelHeldPorts(file)).toEqual([8000])
})
