import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { writeFileSync } from "node:fs"
import { join } from "node:path"

import { capacityLog, placing, root, script, spawn } from "./spawn-fake"

// Every case runs spawn.sh, which starts fake processes and waits on them; one took 19.9s on the loaded runner box, so each gets twice that.
setDefaultTimeout(40_000)

// a load over every line the load gate draws, with the CPU idle enough for the rest
const LOADED = { FAKE_CPU_IDLE: "80", FAKE_LOAD1: "40.00", FAKE_LOAD5: "40.00" }

// a session's window as playground priority on writes it, which run-slot.sh window reads
const window = (session: string) => (home: string) =>
  writeFileSync(
    join(home, ".playground", `priority-${session}.json`),
    `${JSON.stringify({ by: "dispatcher", reason: "the owner's ask", session, since: "2026-12-09T21:00:00.000Z" }, null, 2)}\n`,
  )

// focus standing for another session, as playground focus on writes it
const focus = (home: string) =>
  writeFileSync(
    join(home, ".playground", "focus.json"),
    JSON.stringify({ session: "worker-z", until: new Date(Date.now() + 3_600_000).toISOString() }),
  )

const column = (role: string, worker: string, flags: string[] = [], focused = false) =>
  spawn(
    ["column", role, `${role}-${worker}`, worker, "w1:p2", "b.md", "--pr", "1", ...flags],
    [],
    LOADED,
    script,
    undefined,
    (home) => {
      window("worker-brave-otter")(home)
      if (focused) focus(home)
    },
  )

const passedOnWindow = (r: Awaited<ReturnType<typeof spawn>>) => {
  expect(r.err).not.toContain("the load gate holds it")
  expect(r.code).toBe(0)
  expect(capacityLog(r)).toEqual([
    expect.objectContaining({
      readings: expect.objectContaining({
        priority: expect.stringMatching(/\/\.playground\/priority-worker-brave-otter\.json$/),
      }),
      verdict: "pass",
    }),
  ])
  expect(r.roster).toContain("priority=1")
}

const held = (r: Awaited<ReturnType<typeof spawn>>) => {
  expect(r.code).not.toBe(0)
  expect(placing(r)).toEqual([])
  expect(r.err).toContain("the load gate holds it")
}

describe("a worker's window passes the reviewer and tester it starts (#3417)", () => {
  test.each(["reviewer", "tester"])(
    "a %s of a windowed worker passes the load gate with no flag and no window of its own",
    async (role) => passedOnWindow(await column(role, "worker-brave-otter")),
  )

  test.each(["reviewer", "tester"])("a %s of a worker with no window is still held", async (role) =>
    held(await column(role, "worker-calm-heron")),
  )

  // a window ranks work but does not clear focus, which keeps the machine for one urgent thing
  test.each(["reviewer", "tester"])(
    "a %s of a windowed worker is still held by focus for another session",
    async (role) => {
      const r = await column(role, "worker-brave-otter", [], true)
      expect(r.code).not.toBe(0)
      expect(placing(r)).toEqual([])
      expect(r.err).toContain("focus stands for worker-z")
    },
  )

  test("a --priority reviewer of a windowed worker is still held by focus for another session", async () => {
    const r = await column("reviewer", "worker-brave-otter", ["--priority"], true)
    expect(r.code).not.toBe(0)
    expect(placing(r)).toEqual([])
    expect(r.err).toContain("focus stands for worker-z")
  })

  // a worker's window sorts before priority.json, and an id-named one before priority-start.json, so a shared file still wins and passes focus as on canary
  test.each(["priority.json", "priority-start.json"])(
    "a --priority reviewer of a windowed worker passes focus on %s standing beside the window",
    async (file) => {
      const r = await spawn(
        [
          "column",
          "reviewer",
          "9nhxdm-reviewer",
          "9nhxdm-worker",
          "w1:p2",
          "b.md",
          "--pr",
          "1",
          "--priority",
        ],
        [],
        LOADED,
        script,
        undefined,
        (home) => {
          window("9nhxdm-worker")(home)
          writeFileSync(join(home, ".playground", file), "{}")
          focus(home)
        },
      )
      expect(r.err).not.toContain("focus stands for")
      expect(r.code).toBe(0)
      expect(capacityLog(r)).toEqual([
        expect.objectContaining({
          readings: expect.objectContaining({
            priority: expect.stringMatching(
              new RegExp(`/\\.playground/${file.replaceAll(".", "\\.")}$`),
            ),
          }),
          verdict: "pass",
        }),
      ])
    },
  )

  test("a --priority reviewer of a windowed worker passes on its worker's window", async () =>
    passedOnWindow(await column("reviewer", "worker-brave-otter", ["--priority"])))

  test("a resumed checker whose roster row names a windowed worker passes, and one naming another worker is held", async () => {
    const ROSTER_JSON = JSON.stringify({
      agents: [
        { kind: "reviewer", name: "k3m9px-reviewer", worker: "worker-brave-otter" },
        { kind: "tester", name: "b7c8dq-tester", worker: "worker-calm-heron" },
        { kind: "worker", name: "worker-brave-otter", status: "working" },
        { kind: "worker", name: "worker-calm-heron", status: "working" },
      ],
    })
    const resume = (name: string) =>
      spawn(
        ["resume", name, root, "a7e37f18-1fa1-4cb2-a26e-4ff414fd4b27", "--pr", "1"],
        [],
        { ...LOADED, ROSTER_JSON },
        script,
        { name, backend: "claude" },
        window("worker-brave-otter"),
      )
    passedOnWindow(await resume("k3m9px-reviewer"))
    held(await resume("b7c8dq-tester"))
  })
})
