import { describe, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir as systemTmp } from "node:os"
import { join } from "node:path"

import type { Run } from "../../../../../../api/hono/src/lib/setup/container"
import { MoveError, moveToLoopback } from "../../../../../../api/hono/src/lib/setup/move"
import {
  type Dump,
  dumpIn,
  fakeDocker,
  HELD,
  isDump,
  NAME,
  noWait,
  PORT,
  PROOF,
  SECRET,
  writes,
} from "./fake-docker"

describe("proveDump, through the move", () => {
  const steps = (calls: string[][]) =>
    calls.map((args) => {
      const [verb, box, sub] = args
      if (isDump(args)) return "dump"
      if (verb === "run") return PROOF.test(args[args.indexOf("--name") + 1]!) ? "run proof" : "run"
      if (verb === "cp") return box!.startsWith("/") ? "copy in" : "copy out"
      if (verb === "exec") return `${PROOF.test(box!) ? "proof" : "live"} ${sub}`
      return PROOF.test(args.at(-1)!) ? `${verb} proof` : verb!
    })

  test("restores the copied dump into a throwaway container of the same image, with no port, before the stop", async () => {
    const dumpDir = mkdtempSync(join(systemTmp(), "move-dump-"))
    const docker = fakeDocker("0.0.0.0")
    await moveToLoopback(NAME, PORT, docker.run, noWait, dumpDir)
    expect(steps(docker.calls).slice(0, docker.calls.findIndex(([v]) => v === "stop") + 1)).toEqual(
      [
        "inspect",
        "inspect",
        "dump",
        "live chmod",
        "copy out",
        "live rm",
        "run proof",
        "proof pg_isready",
        "proof df",
        "copy in",
        "proof pg_restore",
        "proof sh",
        "rm proof",
        "stop",
      ],
    )
    const run = docker.calls.find(([verb]) => verb === "run")!
    const name = run[run.indexOf("--name") + 1]!
    expect(run.at(-1)).toBe("sha256:abc")
    expect(run).not.toContain("-p")
    expect(run).not.toContain("--volumes-from")
    expect(run.join(" ")).toMatch(/POSTGRES_PASSWORD=\S{20,}/)
    expect(run.join(" ")).not.toContain(SECRET)
    expect(docker.calls).toContainEqual(["rm", "-f", "-v", name])
    expect(docker.calls.find(([verb, , sub]) => verb === "exec" && sub === "pg_restore")).toContain(
      "--exit-on-error",
    )
  })

  test("a write the live database takes after the dump refuses nothing, since its counts are the dump's own snapshot", async () => {
    const dumpDir = mkdtempSync(join(systemTmp(), "move-dump-"))
    const docker = fakeDocker("0.0.0.0")
    const lines = await moveToLoopback(NAME, PORT, docker.run, noWait, dumpDir)
    expect(lines[0]).toContain(`Moved the database ${NAME}`)
    const script = docker.calls.find(isDump)![4]!
    expect(script).toContain("pg_export_snapshot()")
    expect(script).toContain("--snapshot=")
  })

  const full = {
    code: 1,
    stderr:
      'pg_restore: error: could not execute query: ERROR:  could not extend file "base/5/16384": No space left on device\nHINT:  Check free disk space.\n',
    stdout: "",
  }
  test.each<{
    dump?: Dump
    fail?: Record<string, number>
    limitMs?: number
    on?: (args: string[]) => ReturnType<Run> | undefined
    said: string
    way: string
  }>([
    { fail: { run: 1 }, said: "docker run: run broke", way: "the throwaway does not start" },
    {
      fail: { pg_isready: 1 },
      said: "Postgres in the throwaway container did not answer in 30 seconds",
      way: "the throwaway never answers",
    },
    { fail: { df: 1 }, said: "reading the free disk space: df broke", way: "the disk is unread" },
    {
      dump: { freeKb: 1024 ** 2 },
      said: "the restore needs 3.0 GB of free disk space, and Docker has 1.0 GB",
      way: "the disk has too little room",
    },
    { fail: { cp: 2 }, said: "copying it in: cp broke", way: "the copy into the throwaway fails" },
    { fail: { pg_restore: 1 }, said: "the restore: pg_restore broke", way: "the restore fails" },
    {
      on: (args) => (args[2] === "pg_restore" ? Promise.resolve(full) : undefined),
      said: "the restore: Docker's disk is full",
      way: "the disk fills during the restore",
    },
    { fail: { census: 1 }, said: "reading the restore: census broke", way: "the check fails" },
    {
      dump: { restored: HELD.filter((line) => !line.includes("inbox_item")) },
      said: "public.inbox_item is missing from the restore",
      way: "a table is missing",
    },
    {
      dump: { restored: [...HELD, "table public.stray"] },
      said: "public.stray is in the restore alone",
      way: "a table is extra",
    },
    {
      dump: { restored: HELD.map((line) => line.replace("session 40", "session 39")) },
      said: "public.session has 39 rows in the restore, not 40",
      way: "a count differs",
    },
    {
      limitMs: 20,
      on: (args) => (args[2] === "pg_restore" ? new Promise(() => {}) : undefined),
      said: "it took longer than its limit of 0.02 seconds",
      way: "the restore hangs",
    },
  ])(
    "refuses the move when $way, the live container untouched and the throwaway removed",
    async ({ dump, fail, limitMs, on, said }) => {
      const dumpDir = mkdtempSync(join(systemTmp(), "move-dump-"))
      const docker = fakeDocker("0.0.0.0", fail, dump)
      const before = structuredClone(docker.boxes.get(NAME)!)
      const run: Run = async (args) => {
        const answer = on?.(args)
        if (!answer) return docker.run(args)
        docker.calls.push(args)
        return answer
      }
      const failure = await moveToLoopback(
        NAME,
        PORT,
        run,
        noWait,
        dumpDir,
        "postgres",
        "postgres",
        limitMs,
      ).catch((error) => error)
      expect(failure).toBeInstanceOf(MoveError)
      expect(failure.message).toBe(
        `proving the dump of ${NAME} failed: ${said}, so ${NAME} is left running, untouched`,
      )
      // no call but a read, a dump step or the proof's own run, copy and removal
      const run1 = docker.calls.find(([verb]) => verb === "run")!
      const proof = run1[run1.indexOf("--name") + 1]!
      expect(proof).toMatch(PROOF)
      expect(new Set(writes(docker.calls).map(([verb]) => verb))).toEqual(
        new Set(["cp", "rm", "run"]),
      )
      expect(docker.calls.filter(([verb]) => verb === "rm")).toEqual([["rm", "-f", "-v", proof]])
      expect([...docker.boxes.entries()]).toEqual([[NAME, before]])
      // a dump that is not proved is no backup, and each roll would leave one more
      expect(dumpIn(dumpDir)).toBe("")
    },
  )

  test("reads no system schema on either side, since a temporary table of a live client is in no dump", async () => {
    const docker = fakeDocker("0.0.0.0")
    await moveToLoopback(
      NAME,
      PORT,
      docker.run,
      noWait,
      mkdtempSync(join(systemTmp(), "move-dump-")),
    )
    const scripts = docker.calls.filter(([verb, , sub]) => verb === "exec" && sub === "sh")
    expect(scripts).toHaveLength(2)
    for (const [, , , , script] of scripts)
      expect(
        script!.match(
          /FROM pg_tables WHERE schemaname <> 'information_schema' AND schemaname !~ '\^pg_'/g,
        ),
      ).toHaveLength(2)
  })

  test("a throwaway that cannot be removed is named with the line that removes it, on a pass", async () => {
    const docker = fakeDocker("0.0.0.0", { rm: 1 })
    const lines = await moveToLoopback(
      NAME,
      PORT,
      docker.run,
      noWait,
      mkdtempSync(join(systemTmp(), "move-dump-")),
    )
    const left = [...docker.boxes.keys()].find((name) => PROOF.test(name))!
    expect(lines).toContain(`remove the throwaway copy with: docker rm -f -v ${left}`)
  })

  test("on a refusal that line and the reason both survive the roll, which keeps 300 characters", async () => {
    const restored = HELD.map((line) => line.replace("session 40", "session 39"))
    const docker = fakeDocker("0.0.0.0", { rm: 1 }, { restored })
    const failure = await moveToLoopback(
      NAME,
      PORT,
      docker.run,
      noWait,
      mkdtempSync(join(systemTmp(), "move-dump-")),
    ).catch((error) => error)
    const left = [...docker.boxes.keys()].find((name) => PROOF.test(name))!
    expect(failure).toBeInstanceOf(MoveError)
    // what scripts/ops/dashboard/supervisor.sh and dashboard-db.ts put before it
    const kept = `database move: dashboard-db: ${failure.message}`.slice(0, 300)
    expect(kept).toContain(`docker rm -f -v ${left}; `)
    expect(kept).toContain("public.session has 39 rows in the restore, not 40")
    expect(docker.calls.some(([verb]) => verb === "stop")).toBe(false)
  })
})
