import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { peerOf } from "../../../../../packages/scripts/src/local-model/peer"
import {
  FORWARDS,
  type Held,
  JOB,
  keep,
  leaves,
  type Link,
  tunnelArgv,
} from "../../../../../packages/scripts/src/ops-model-tunnel/tunnel"
import { CYCLE_SECONDS } from "../../../../../packages/scripts/src/ops-tick/tick"

const noLink: Link = {
  clear: async () => {},
  end: async () => {},
  follow: () => {
    throw new Error("no held ssh")
  },
  look: async () => null,
  read: async () => null,
  write: async () => {},
}

const ENV = "PLAYGROUND_PEERS=spark-test=me@spark-test\nPLAYGROUND_PEER_KEY=/home/me/.ssh/k\n"

describe("ops-model-tunnel (PG-2543)", () => {
  test("ssh holds the forwards alone: no remote command, no prompt, the key alone", () => {
    expect(tunnelArgv("/home/me/.ssh/k", "me@spark-test")).toEqual([
      "-N",
      "-F",
      "none",
      "-i",
      "/home/me/.ssh/k",
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=10",
      "-o",
      "ExitOnForwardFailure=yes",
      "-o",
      "IdentitiesOnly=yes",
      "-o",
      "ServerAliveCountMax=3",
      "-o",
      "ServerAliveInterval=15",
      "-L",
      "127.0.0.1:18000:127.0.0.1:8000",
      "-L",
      "127.0.0.1:18001:127.0.0.1:8001",
      "me@spark-test",
    ])
  })

  test("every forward binds 127.0.0.1 on this machine, so no other machine on the network reaches the model server", () => {
    const argv = tunnelArgv("/k", "me@spark-test")
    const binds = argv.filter((_, i) => argv[i - 1] === "-L")
    expect(binds).toHaveLength(FORWARDS.length)
    for (const bind of binds) expect(bind).toMatch(/^127\.0\.0\.1:\d+:127\.0\.0\.1:\d+$/)
    expect(argv).not.toContain("-g")
    expect(argv.join(" ")).not.toMatch(/GatewayPorts|0\.0\.0\.0|\*:/)
    expect(FORWARDS).toEqual([
      [18000, 8000],
      [18001, 8001],
    ])
  })

  test("the peer is the one localModels.machine names, or the only one PLAYGROUND_PEERS names", () => {
    expect(peerOf(ENV, "/home/me", "")).toEqual({
      key: "/home/me/.ssh/k",
      name: "spark-test",
      target: "me@spark-test",
    })
    expect(peerOf(ENV, "/home/me", "spark-test")).toMatchObject({ target: "me@spark-test" })
    expect(peerOf(ENV, "/home/me", "spark-other")).toEqual({
      why: "PLAYGROUND_PEERS names no spark-other",
    })
    expect(peerOf(`${ENV}PLAYGROUND_PEERS=a=me@a,b=me@b\n`, "/home/me", "")).toEqual({
      why: "PLAYGROUND_PEERS names more than one machine: set localModels.machine to one",
    })
    expect(peerOf("", "/home/me", "")).toEqual({
      why: "PLAYGROUND_PEERS names no machine: set localModels.machine and PLAYGROUND_PEERS",
    })
  })

  test("beats up each cycle while ssh holds, so the sweep never reads a held tunnel as stale, and stops beating once ssh exits", async () => {
    const data = mkdtempSync(join(tmpdir(), "model-tunnel-"))
    const path = join(data, "ops", `${JOB}.json`)
    const stop = new AbortController()
    let drop = (_code: number) => {}
    const timers: { cleared: boolean; ms: number; tick: () => unknown }[] = []
    const kept = keep({
      data,
      envText: async () => ENV,
      every: (ms, tick) => {
        const timer = { cleared: false, ms, tick }
        timers.push(timer)
        return () => void (timer.cleared = true)
      },
      home: "/home/me",
      leave: async () => false,
      link: noLink,
      machine: () => "",
      record: async () => {},
      signal: stop.signal,
      spawn: () => ({
        exited: new Promise<number>((done) => (drop = done)),
        kill: () => drop(143),
        pid: 1,
        stderr: Promise.resolve(""),
      }),
      ssh: "/usr/bin/ssh",
      wait: async () => void stop.abort(),
    })
    for (let tries = 0; !timers.length && tries < 200; tries++) await Bun.sleep(1)
    expect(timers).toHaveLength(1)
    const [timer] = timers
    expect(timer!.ms).toBe(CYCLE_SECONDS * 1000)
    // three cycles of a link that holds: each one writes the up line again
    for (let cycle = 0; cycle < 3; cycle++) {
      await Bun.write(path, `${JSON.stringify({ lastResult: "stale" })}\n`)
      await timer!.tick()
      expect((await Bun.file(path).json()).lastResult).toBe(
        "up: 127.0.0.1:18000 to spark-test:8000, 127.0.0.1:18001 to spark-test:8001",
      )
    }
    drop(255)
    await kept
    expect(timer!.cleared).toBe(true)
    expect(timers).toHaveLength(1)
  })

  test("starts ssh again after it drops, records its heartbeat once, and stops by its own handle", async () => {
    const data = mkdtempSync(join(tmpdir(), "model-tunnel-"))
    const started: string[][] = []
    const recorded: string[] = []
    const stop = new AbortController()
    const waits: number[] = []
    let killed = 0
    await keep({
      data,
      envText: async () => ENV,
      every: () => () => {},
      home: "/home/me",
      leave: async () => false,
      link: noLink,
      machine: () => "",
      record: async (entries) => void recorded.push(...entries.map((entry) => entry.path)),
      signal: stop.signal,
      spawn: (argv) => {
        started.push(argv)
        // the first ssh drops at once; the second holds until the signal
        const exited =
          started.length === 1
            ? Promise.resolve(255)
            : new Promise<number>((done) =>
                stop.signal.addEventListener("abort", () => done(143), { once: true }),
              )
        if (started.length === 2) queueMicrotask(() => stop.abort())
        return {
          exited,
          kill: () => void killed++,
          pid: 1,
          stderr: Promise.resolve(started.length === 1 ? "Connection refused\n" : ""),
        }
      },
      ssh: "/usr/bin/ssh",
      wait: async (ms) => void waits.push(ms),
    })
    expect(started).toHaveLength(2)
    expect(started[0]).toEqual(["/usr/bin/ssh", ...tunnelArgv("/home/me/.ssh/k", "me@spark-test")])
    expect(waits).toEqual([2_000])
    expect(killed).toBe(1)
    expect(recorded).toEqual([join(data, "ops", `${JOB}.json`)])
    const beat = await Bun.file(join(data, "ops", `${JOB}.json`)).json()
    expect(beat.job).toBe(JOB)
  })
})

const WANT = ["/usr/bin/ssh", ...tunnelArgv("/home/me/.ssh/k", "me@spark-test")]
const HELD: Held = { argv: WANT, pid: 4242, started: "Tue Dec 22 16:00:00 2026" }

// a link over one recorded ssh: look answers for the pids in alive, and the calls are kept
const world = (
  stop: AbortController,
  held: Held | null,
  alive: Record<number, { command: string; started: string }>,
) => {
  const calls: string[] = []
  const link: Link = {
    clear: async () => {
      held = null
      calls.push("clear")
    },
    end: async (h) => {
      calls.push(`end ${h.pid}`)
      delete alive[h.pid]
    },
    follow: (h) => {
      calls.push(`follow ${h.pid}`)
      queueMicrotask(() => stop.abort())
      return {
        exited: new Promise<number>(() => {}),
        kill: () => {
          calls.push("kill held")
          delete alive[h.pid]
        },
        pid: h.pid,
        stderr: Promise.resolve(""),
      }
    },
    look: async (pid) => alive[pid] ?? null,
    read: async () => held,
    write: async (h) => {
      held = h
      calls.push(`write ${h.pid}`)
    },
  }
  return { calls, link }
}

const run = async (opts: {
  alive: Record<number, { command: string; started: string }>
  env?: string
  held: Held | null
  leave?: boolean
  machine?: string
  stopFirst?: boolean
}) => {
  const stop = new AbortController()
  if (opts.stopFirst) stop.abort()
  const alive = { ...opts.alive }
  const { calls, link } = world(stop, opts.held, alive)
  const started: string[][] = []
  await keep({
    data: mkdtempSync(join(tmpdir(), "model-tunnel-")),
    envText: async () => opts.env ?? ENV,
    every: () => () => {},
    home: "/home/me",
    leave: async () => opts.leave ?? false,
    link,
    machine: () => opts.machine ?? "",
    record: async () => {},
    signal: stop.signal,
    spawn: (argv) => {
      started.push(argv)
      calls.push("spawn")
      queueMicrotask(() => stop.abort())
      return {
        exited: new Promise<number>(() => {}),
        kill: () => {
          calls.push("kill")
          delete alive[777]
        },
        pid: 777,
        stderr: Promise.resolve(""),
      }
    },
    ssh: "/usr/bin/ssh",
    wait: async () => void stop.abort(),
  })
  return { calls, started }
}

const OURS = {
  4242: { command: WANT.join(" "), started: HELD.started },
  777: { command: "x", started: "now" },
}

describe("ops-model-tunnel keeps its ssh across a restart (PG-4225)", () => {
  test("a restart with the same target and forwards takes the held ssh over and starts none", async () => {
    const { calls } = await run({ alive: OURS, held: HELD })
    expect(calls).toContain("follow 4242")
    expect(calls).not.toContain("spawn")
    expect(calls.filter((call) => call.startsWith("end"))).toEqual([])
  })

  test("a restart where the target changed ends the proven ssh and starts a new one", async () => {
    const env = "PLAYGROUND_PEERS=spark-test=me@elsewhere\nPLAYGROUND_PEER_KEY=/home/me/.ssh/k\n"
    const { calls } = await run({ alive: OURS, env, held: HELD })
    expect(calls).toEqual(["end 4242", "spawn", "write 777", "kill", "clear"])
  })

  test("a restart where a forward changed ends the proven ssh and starts a new one", async () => {
    const old = {
      ...HELD,
      argv: [...WANT.slice(0, -3), "-L", "127.0.0.1:19999:127.0.0.1:8000", ...WANT.slice(-1)],
    }
    const alive = {
      4242: { command: old.argv.join(" "), started: old.started },
      777: { command: "x", started: "now" },
    }
    const { calls } = await run({ alive, held: old })
    expect(calls.slice(0, 3)).toEqual(["end 4242", "spawn", "write 777"])
  })

  test("a held ssh that is dead is not signalled, and a new one starts", async () => {
    const { calls } = await run({ alive: { 777: { command: "x", started: "now" } }, held: HELD })
    expect(calls.filter((call) => call.startsWith("end"))).toEqual([])
    expect(calls).toContain("spawn")
  })

  test("a pid that now runs another start or another command is no longer the job's own, and is not signalled", async () => {
    for (const other of [
      { command: WANT.join(" "), started: "Wed Dec 23 01:00:00 2026" },
      { command: "/usr/bin/ssh -N me@somewhere-else", started: HELD.started },
    ]) {
      const { calls } = await run({
        alive: { 4242: other, 777: { command: "x", started: "now" } },
        held: HELD,
      })
      expect(calls.filter((call) => call.startsWith("end"))).toEqual([])
      expect(calls).toContain("spawn")
    }
  })

  test("no record at all starts ssh and touches no process", async () => {
    const { calls } = await run({ alive: OURS, held: null })
    expect(calls.filter((call) => call.startsWith("end"))).toEqual([])
    expect(calls.slice(0, 2)).toEqual(["spawn", "write 777"])
  })

  test("with no peer named, the recorded ssh is ended and its record cleared, and none starts", async () => {
    for (const opts of [{ env: "" }, { machine: "spark-other" }]) {
      const { calls } = await run({ alive: OURS, held: HELD, ...opts })
      expect(calls).toEqual(["end 4242", "clear"])
    }
  })

  test("a stop before the first takeover ends the recorded ssh, unless the stop leaves it up", async () => {
    const ends = await run({ alive: { ...OURS }, held: HELD, stopFirst: true })
    expect(ends.calls).toEqual(["end 4242", "clear"])
    const stays = await run({ alive: { ...OURS }, held: HELD, leave: true, stopFirst: true })
    expect(stays.calls).toEqual([])
  })

  test("a stop stays with the ssh when the stop leaves it up, even with no peer named", async () => {
    const { calls } = await run({
      alive: { ...OURS },
      held: HELD,
      leave: true,
      env: "",
      stopFirst: true,
    })
    expect(calls).toEqual([])
  })

  test("a stop the job leaves up keeps the ssh and its record", async () => {
    const { calls } = await run({ alive: OURS, held: null, leave: true })
    expect(calls).not.toContain("kill")
    expect(calls).not.toContain("clear")
  })

  test("a stop meant to end the link kills ssh and clears its record", async () => {
    const { calls } = await run({ alive: OURS, held: null, leave: false })
    expect(calls).toContain("kill")
    expect(calls.at(-1)).toBe("clear")
  })

  test("the link dying after a takeover ends the wait, and the next pass starts a new ssh", async () => {
    const stop = new AbortController()
    const calls: string[] = []
    let alive = true
    await keep({
      data: mkdtempSync(join(tmpdir(), "model-tunnel-")),
      envText: async () => ENV,
      every: () => () => {},
      home: "/home/me",
      leave: async () => false,
      link: {
        ...noLink,
        follow: () => {
          calls.push("follow")
          const exited = Promise.resolve().then(() => {
            alive = false
            return 255
          })
          return { exited, kill: () => {}, pid: 4242, stderr: Promise.resolve("") }
        },
        look: async (pid) =>
          pid === 4242
            ? alive
              ? { command: WANT.join(" "), started: HELD.started }
              : null
            : { command: "x", started: "now" },
        read: async () => HELD,
      },
      machine: () => "",
      record: async () => {},
      signal: stop.signal,
      spawn: () => {
        calls.push("spawn")
        queueMicrotask(() => stop.abort())
        return {
          exited: new Promise<number>(() => {}),
          kill: () => {},
          pid: 777,
          stderr: Promise.resolve(""),
        }
      },
      ssh: "/usr/bin/ssh",
      wait: async () => void calls.push("wait"),
    })
    expect(calls).toEqual(["follow", "wait", "spawn"])
  })

  test("a port held by an ssh nobody recorded is named, and no process is touched", async () => {
    const stop = new AbortController()
    const data = mkdtempSync(join(tmpdir(), "model-tunnel-"))
    const ended: number[] = []
    let tries = 0
    await keep({
      data,
      envText: async () => ENV,
      every: () => () => {},
      home: "/home/me",
      leave: async () => false,
      link: { ...noLink, end: async (h) => void ended.push(h.pid) },
      machine: () => "",
      record: async () => {},
      signal: stop.signal,
      spawn: () => ({
        exited: Promise.resolve(255),
        kill: () => {},
        pid: 777,
        stderr: Promise.resolve("bind [127.0.0.1]:18001: Address already in use\n"),
      }),
      ssh: "/usr/bin/ssh",
      wait: async () => void (++tries > 0 && stop.abort()),
    })
    const beat = await Bun.file(join(data, "ops", `${JOB}.json`)).json()
    expect(beat.lastResult).toContain(
      "port 18000 or 18001 is held by a process this job cannot prove its own",
    )
    expect(ended).toEqual([])
  })
})

describe("leaves", () => {
  const folder = (jobs: unknown) => {
    const data = mkdtempSync(join(tmpdir(), "model-tunnel-"))
    mkdirSync(join(data, "ops"))
    if (jobs !== undefined) writeFileSync(join(data, "ops", "jobs.json"), JSON.stringify({ jobs }))
    return data
  }

  test("a TERM leaves ssh up only while jobs.json has the job on", async () => {
    expect(await leaves(folder([{ name: JOB }]), "SIGTERM")).toBe(true)
    expect(await leaves(folder([{ disabled: true, name: JOB }]), "SIGTERM")).toBe(false)
    expect(await leaves(folder([{ name: "ops-other" }]), "SIGTERM")).toBe(false)
    expect(await leaves(folder(undefined), "SIGTERM")).toBe(false)
  })

  test("an interrupt, a hangup or no signal ends the link", async () => {
    const data = folder([{ name: JOB }])
    for (const signal of ["SIGINT", "SIGHUP", undefined])
      expect(await leaves(data, signal)).toBe(false)
  })
})
