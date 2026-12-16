import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { SCRIPT, WAITING, dockerMachine, machine, runSlot, stop } from "./run-slot-fake"

// a check waits on its run's exit or a line it prints, so the timeout only catches a hang
setDefaultTimeout(60_000)

const LANES = ["run-slot", "run-slot-2", "run-slot-3", "run-slot-4"]
// a pid past every platform's pid range, so no process holds it
const DEAD = 4194305
// this test's own process group, which a run-slot.sh it starts stays in, as a chunk touched-green starts stays in its lane's .child group
const GROUP = Bun.spawnSync(["ps", "-o", "pgid=", "-p", String(process.pid)])
  .stdout.toString()
  .trim()
// the line the nested pass prints, and the first line any other start prints
const NESTED = /^run-slot\.sh: runs at once in /gm
const DECIDED = /^run-slot\.sh: (runs at once in |\S+ holds |queued behind|waiting for)/gm

// every lane held by this test's own live process, so a run that asks for a lane of its own waits; run-slot-3's .child names `child`, its command's group
const full = (child = GROUP) => {
  const m = machine()
  for (const lane of LANES) m.hold(lane, 1, "small")
  writeFileSync(join(m.ops, "run-slot-3.child"), `${child}\n`)
  return { m, held: (pid: number) => `${join(m.ops, "run-slot-3")} ${pid}` }
}

// PG-3403: touched-green takes run-slot for each chunk, so a wrap of it queued each chunk for a second lane while the wrap's lane sat idle (32 minutes, 19 runs waiting)
describe("a run-slot call made inside a lane's run (RUN_SLOT_HELD)", () => {
  test("runs at once in its parent's lane while the parent lives, still holds that lane and the call sits in its .child group, with no ticket", async () => {
    const { m, held } = full()
    const run = m.start("worker-a", { RUN_SLOT_HELD: held(process.pid) })
    const waited = await run.saw(WAITING)
    if (waited) await stop(run.p)
    expect(waited, run.stderr()).toBe(false)
    expect(await run.ran()).toBe(true)
    expect(run.stderr()).toMatch(NESTED)
    expect(m.tickets()).toEqual([])
  })

  test("queues as any run does when the call sits outside the lane's .child group", async () => {
    const { m, held } = full(String(DEAD))
    expect(await m.waits("worker-a", { RUN_SLOT_HELD: held(process.pid) })).toBe(true)
  })

  test("queues as any run does when the lane's holder line names another run", async () => {
    const { m, held } = full()
    expect(await m.waits("worker-a", { RUN_SLOT_HELD: held(process.ppid) })).toBe(true)
  })

  test("takes no pass when the parent's pid has ended, though the holder line still names it", async () => {
    const { m, held } = full()
    writeFileSync(
      join(m.ops, "run-slot-3.holder"),
      `worker-held ${DEAD} 2026-10-18T19:00:00Z 1 small\n`,
    )
    const run = m.start("worker-a", { RUN_SLOT_HELD: held(DEAD) })
    expect(await run.saw(DECIDED), run.stderr()).toBe(true)
    await stop(run.p)
    expect(run.stderr()).not.toMatch(NESTED)
  })

  // a nested call through run-slot, its stderr read once it ends
  const nested = async (m: ReturnType<typeof machine>, held: string, args: string[]) => {
    const p = runSlot(["bash", SCRIPT, ...args], {
      cwd: m.root,
      env: m.env({ RUN_SLOT_HELD: held }),
      stderr: "pipe",
      ops: m.ops,
    })
    await p.exited
    return new Response(p.stderr).text()
  }

  test("runs a short test run quick_kind names in its parent's lane, past a held quick slot", async () => {
    const { m, held } = full()
    m.hold("run-slot-quick", 1, "small")
    const argv = ["bun", "run", "test:file", "tests/a.test.ts"]
    const kind = runSlot(["bash", SCRIPT, "kind", "--", ...argv], {
      cwd: m.root,
      env: m.env(),
      stdout: "pipe",
      ops: m.ops,
    })
    await kind.exited
    expect((await new Response(kind.stdout).text()).trim()).toBe("quick")
    expect(await nested(m, held(process.pid), ["worker-a", "--", ...argv])).toMatch(NESTED)
  })

  test("leaves a node_modules clone to its own clone lane", async () => {
    const { m, held } = full()
    mkdirSync(join(m.root, "from", "node_modules", "dep"), { recursive: true })
    const err = await nested(m, held(process.pid), [
      "worker-a",
      "--",
      "cp",
      "-R",
      join(m.root, "from", "node_modules"),
      join(m.root, "copy"),
    ])
    expect(err).toMatch(/holds run-slot-clone\n/)
    expect(err).not.toMatch(NESTED)
  })

  test("leaves a docker build to run-slot-docker and its capped builder", async () => {
    const m = dockerMachine()
    m.hold("run-slot-3", 1, "small")
    writeFileSync(join(m.ops, "run-slot-3.child"), `${GROUP}\n`)
    const err = await nested(m, `${join(m.ops, "run-slot-3")} ${process.pid}`, [
      "worker-a",
      "--",
      "docker",
      "compose",
      "build",
      "api",
    ])
    expect(err).not.toMatch(NESTED)
    expect(m.dockerCalls().some((c) => /^BUILDX_BUILDER=\S+ compose build api/.test(c))).toBe(true)
  })

  test("leaves a --model-bound call to its own model lane", async () => {
    const { m, held } = full()
    const err = await nested(m, held(process.pid), [
      "worker-a",
      "--model-bound",
      "--",
      "touch",
      join(m.root, "modelled"),
    ])
    expect(err).toMatch(/holds run-slot-model-1\n/)
    expect(err).not.toMatch(NESTED)
  })
})
