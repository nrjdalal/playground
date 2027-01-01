import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { tunnelOrigin } from "../../../../../packages/config/src/tunnel"
import {
  configOf,
  dashboardEnvText,
  keep,
  nextWait,
  portsOf,
  tunnelArgv,
  type Child,
  type KeepOptions,
} from "../../../../../packages/scripts/src/ops-mac-tunnel/tunnel"
import { type Context, opsDown } from "../../../../../packages/scripts/src/ops-sweep/sweep"

const scratch = mkdtempSync(join(tmpdir(), "ops-mac-tunnel-"))
afterAll(() => rmSync(scratch, { force: true, recursive: true }))

const CONFIG = { api: 14000, host: "spark.playground.localhost", target: "mac", web: 13000 }

// the API port the web's build bakes with a name set and no port
const clientApiPort = (): string => {
  const dist = join(import.meta.dir, "../../../../../packages/env/dist/web-next.mjs")
  const read = Bun.spawnSync(
    [
      process.execPath,
      "--no-env-file",
      "-e",
      `process.stdout.write((await import(${JSON.stringify(dist)})).env.NEXT_PUBLIC_PLAYGROUND_TUNNEL_API_PORT)`,
    ],
    {
      cwd: scratch,
      env: {
        NEXT_PUBLIC_API_URL: "http://127.0.0.1:4000",
        NEXT_PUBLIC_APP_URL: "http://127.0.0.1:3000",
        NODE_ENV: "local",
        PATH: process.env.PATH ?? "",
        PLAYGROUND_TUNNEL_HOST: "far.localhost",
      },
    },
  )
  return read.stdout.toString()
}

const routes = (web: number, api: number) =>
  JSON.stringify([
    { hostname: "dashboard.playground.localhost", port: web },
    { hostname: "dashboard.api.playground.localhost", port: api },
  ])

describe("ops-mac-tunnel: argv", () => {
  test("both forwards bind loopback at both ends, with the keepalives and one fixed command", () => {
    const argv = tunnelArgv(CONFIG, { api: 4086, web: 33065 })
    expect(argv.join(" ")).toBe(
      "-T -v -o BatchMode=yes -o ConnectTimeout=10 -o ControlMaster=no -o ControlPath=none" +
        " -o ExitOnForwardFailure=yes -o RemoteCommand=none -o ServerAliveCountMax=3" +
        " -o ServerAliveInterval=15" +
        " -R 127.0.0.1:13000:127.0.0.1:33065 -R 127.0.0.1:14000:127.0.0.1:4086 mac" +
        " sh -c 'while sleep 15 && echo; do :; done'",
    )
  })

  test("the far command prints bytes and ends once its reader goes away", async () => {
    const command = tunnelArgv(CONFIG, { api: 4086, web: 33065 }).at(-1)!
    // SIGPIPE is ignored, so the failed write alone has to end it
    const script = `trap '' PIPE; exec ${command.replace("sleep 15", "sleep 0.1")}`
    const far = Bun.spawn(["sh", "-c", script], { stderr: "ignore", stdout: "pipe" })
    try {
      const reader = far.stdout.getReader()
      expect(new TextDecoder().decode((await reader.read()).value)).toStartWith("\n")
      await reader.cancel()
      expect(await Promise.race([far.exited.then(() => "ended"), Bun.sleep(3_000)])).toBe("ended")
    } finally {
      far.kill()
    }
  })
})

describe("ops-mac-tunnel: config", () => {
  test("the tunnel's name is the Dashboard's .env's alone, since its sign-in follows that", () => {
    const env = { PLAYGROUND_TUNNEL_HOST: "shell.example", PLAYGROUND_TUNNEL_TARGET: "you@b" }
    expect(configOf("", env)).toEqual({ api: 14000, host: undefined, target: "you@b", web: 13000 })
    expect(configOf("PLAYGROUND_TUNNEL_HOST=far.localhost", env).host).toBe("far.localhost")
  })

  test("the two ports are the Dashboard's .env's alone, since it trusts the web one", () => {
    const env = { PLAYGROUND_TUNNEL_API_PORT: "14005", PLAYGROUND_TUNNEL_WEB_PORT: "13005" }
    expect(configOf("", env)).toMatchObject({ api: 14000, web: 13000 })
    const own = "PLAYGROUND_TUNNEL_API_PORT=14001\nPLAYGROUND_TUNNEL_WEB_PORT=13001"
    expect(configOf(own, env)).toMatchObject({ api: 14001, web: 13001 })
  })
})

describe("ops-mac-tunnel: the ports with none set", () => {
  test("the forwards open the ports the trusted origin and the web's client name", () => {
    const argv = tunnelArgv(configOf("PLAYGROUND_TUNNEL_HOST=far.localhost", {}), {
      api: 1,
      web: 2,
    })
    expect(argv.filter((_, i) => argv[i - 1] === "-R")).toEqual([
      `127.0.0.1:${new URL(tunnelOrigin("far.localhost", undefined)!).port}:127.0.0.1:2`,
      `127.0.0.1:${clientApiPort()}:127.0.0.1:1`,
    ])
  })
})

describe("ops-mac-tunnel: the Dashboard's .env", () => {
  const checkoutWith = (name: string, env: string) => {
    const dir = join(scratch, name)
    mkdirSync(dir)
    writeFileSync(join(dir, ".env"), env)
    return dir
  }

  test("reads the Dashboard checkout's .env", async () => {
    const dashboard = checkoutWith("dashboard", "PLAYGROUND_TUNNEL_HOST=far.localhost\n")
    expect(await dashboardEnvText("/repo", () => dashboard)).toContain("far.localhost")
  })

  test("finds no checkout or throws: no text, so the job's own .env names no tunnel and no ssh starts", async () => {
    const own = checkoutWith("own", "PLAYGROUND_TUNNEL_HOST=own.localhost\n")
    for (const lookup of [
      () => null,
      () => {
        throw new Error("git failed")
      },
    ]) {
      const text = await dashboardEnvText(own, lookup)
      expect(text).toBe("")
      const job = run({ config: async () => configOf(text, {}) })
      await until(() => job.result().startsWith("down: set PLAYGROUND_TUNNEL_HOST"))
      expect(job.ssh.starts).toEqual([])
      await job.end()
    }
  })
})

describe("ops-mac-tunnel: backoff", () => {
  test("doubles from 2 s and stops at 30 s, so a woken machine is reached inside a minute", () => {
    const waits = [2_000]
    for (let i = 0; i < 6; i++) waits.push(nextWait(waits.at(-1)!))
    expect(waits).toEqual([2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000])
  })
})

describe("ops-mac-tunnel: the live Dashboard's ports", () => {
  test("reads the web and API ports of the branch's hosts", () => {
    expect(portsOf(routes(33065, 4086), "live/dashboard")).toEqual({ api: 4086, web: 33065 })
  })

  test("is null for no file, bad JSON or a host with no route", () => {
    expect(portsOf(null, "live/dashboard")).toBeNull()
    expect(portsOf("nope", "live/dashboard")).toBeNull()
    expect(portsOf(routes(1, 2), "live/other")).toBeNull()
  })

  test("an unprefixed branch reads the bare hosts", () => {
    const bare = JSON.stringify([
      { hostname: "playground.localhost", port: 3 },
      { hostname: "api.playground.localhost", port: 4 },
    ])
    expect(portsOf(bare, "main")).toEqual({ api: 4, web: 3 })
  })
})

// a fake ssh: each start is recorded, and the test ends it
const fake = () => {
  const starts: {
    argv: string[]
    exit: (code: number, stderr?: string[]) => void
    line: (text: string) => void
  }[] = []
  const spawn = (argv: string[], line: (text: string) => void): Child => {
    let done: (code: number) => void = () => {}
    const exited = new Promise<number>((resolve) => (done = resolve))
    starts.push({
      argv,
      exit: (code, stderr = []) => {
        stderr.forEach(line)
        done(code)
      },
      line,
    })
    return { exited, kill: () => done(143) }
  }
  return { spawn, starts }
}

const until = async (ready: () => boolean) => {
  for (let i = 0; i < 5_000 && !ready(); i++) await Bun.sleep(2)
  expect(ready()).toBe(true)
}

const run = (over: Partial<KeepOptions> = {}) => {
  const data = over.data ?? mkdtempSync(join(scratch, "data-"))
  const stop = new AbortController()
  const ssh = fake()
  const waits: number[] = []
  let text: string | null = routes(33065, 4086)
  const done = keep({
    config: async () => CONFIG,
    data,
    routes: async () => portsOf(text, "live/dashboard"),
    signal: stop.signal,
    spawn: ssh.spawn,
    ssh: "/usr/bin/ssh",
    tickMs: 2,
    wait: async (ms) => void waits.push(ms),
    ...over,
  })
  const beat = (): { lastBeatAt?: string; lastResult?: string; settlingSince?: string } => {
    try {
      return JSON.parse(readFileSync(join(data, "ops", "ops-mac-tunnel.json"), "utf8"))
    } catch {
      return {}
    }
  }
  const result = (): string => beat().lastResult ?? ""
  return {
    beat,
    beatAt: () => beat().lastBeatAt,
    end: () => (stop.abort(), done),
    result,
    routes: (next: string | null) => (text = next),
    ssh,
    waits,
  }
}

const OK = (port: number) =>
  `debug1: remote forward success for: listen 127.0.0.1:${port}, connect x`

describe("ops-mac-tunnel: what ops-sweep alerts on", () => {
  const FAILING = ["ops-failing:ops-mac-tunnel"]
  // the job on a clock of its own, each wait held until go, and ops-sweep's rule read on the file it wrote
  const timed = (over: Partial<KeepOptions> = {}) => {
    const data = over.data ?? mkdtempSync(join(scratch, "sweep-"))
    const clock = { ms: Date.now() }
    const held: (() => void)[] = []
    const job = run({
      data,
      now: () => clock.ms,
      wait: () => new Promise((done) => held.push(done)),
      ...over,
    })
    // the beat's own time is the real one, so this clock, hours ahead, reads it stale
    const alerts = async () =>
      (
        await opsDown({
          now: () => clock.ms,
          ops: join(data, "ops"),
          run: async () => ({ code: 0, err: "", out: "dashboard/supervisor.sh" }),
        } as unknown as Context)
      ).filter((alert) => !alert.startsWith("ops-stale:"))
    const end = () => {
      const ended = job.end()
      held.forEach((go) => go())
      return ended
    }
    const up = (start: number) => [13000, 14000].forEach((p) => job.ssh.starts[start]!.line(OK(p)))
    return { ...job, alerts, clock, end, held, up }
  }

  test("starting alerts once it is a minute old, not before", async () => {
    const job = timed()
    await until(() => job.ssh.starts.length === 1)
    expect(job.result()).toBe("starting")
    job.clock.ms += 59_000
    expect(await job.alerts()).toEqual([])
    job.clock.ms += 1_000
    expect(await job.alerts()).toEqual(FAILING)
    await job.end()
  })

  // the heartbeat a last process left, its settlingSince the seconds before now, then a new process
  const after = async (last: string | { lastResult: string; settlingSince?: number }) => {
    const data = mkdtempSync(join(scratch, "after-"))
    mkdirSync(join(data, "ops"))
    const text = (seconds?: number) =>
      seconds === undefined ? undefined : new Date(Date.now() - seconds * 1000).toISOString()
    writeFileSync(
      join(data, "ops", "ops-mac-tunnel.json"),
      typeof last === "string"
        ? last
        : JSON.stringify({ ...last, settlingSince: text(last.settlingSince) }),
    )
    const job = timed({ data })
    await until(() => job.ssh.starts.length === 1 && job.result() === "starting")
    const alerts = await job.alerts()
    await job.end()
    return alerts
  }

  test("a process that died before its link held a minute leaves its time to the next, so a crash loop alerts", async () => {
    expect(await after({ lastResult: "starting", settlingSince: 300 })).toEqual(FAILING)
    expect(await after({ lastResult: "up: mac holds x", settlingSince: 300 })).toEqual(FAILING)
    expect(await after({ lastResult: "down: ssh x", settlingSince: 300 })).toEqual(FAILING)
    expect(await after({ lastResult: "starting", settlingSince: 20 })).toEqual([])
  })

  test.each([
    ["a clean stop", { lastResult: "loop exited: TERM" }],
    ["a link that held", { lastResult: "up: mac holds x" }],
    ["a torn heartbeat", "{"],
    ["a heartbeat with no object", "null"],
  ])("a start after %s gets a minute of its own", async (_, last) => {
    expect(await after(last)).toEqual([])
  })

  test("a link up for 20 s keeps the tunnel's time in the heartbeat, and one that held a minute drops it", async () => {
    const job = timed()
    await until(() => job.ssh.starts.length === 1)
    const { settlingSince } = job.beat()
    job.clock.ms += 5_000
    job.up(0)
    await until(() => job.result().startsWith("up: "))
    expect(job.beat()).toMatchObject({ settling: false, settlingSince })
    job.clock.ms += 60_000
    await until(() => job.beat().settlingSince === undefined)
    expect(job.result()).toStartWith("up: ")
    await job.end()
  })

  test("a Dashboard with no route yet alerts once that is a minute old, tries between or not", async () => {
    const job = timed({ routes: async () => null })
    await until(() => job.held.length === 1)
    expect(job.result()).toBe("down: the live Dashboard has no route in portless yet")
    job.clock.ms += 30_000
    job.held[0]!()
    await until(() => job.held.length === 2)
    expect(await job.alerts()).toEqual([])
    job.clock.ms += 30_000
    expect(await job.alerts()).toEqual(FAILING)
    await job.end()
  })

  test("any other down alerts at once", async () => {
    const job = timed()
    await until(() => job.ssh.starts.length === 1)
    job.ssh.starts[0]!.exit(255, ["me@mac: Permission denied (publickey)."])
    await until(() => job.held.length === 1)
    expect(job.result()).toStartWith("down: ssh to mac ended 255")
    expect(await job.alerts()).toEqual(FAILING)
    await job.end()
  })

  const TAKEN = ["Error: remote port forwarding failed for listen port 13000"]

  test("a port the last link still holds gives no alert when it passes in seconds", async () => {
    const job = timed()
    await until(() => job.ssh.starts.length === 1)
    job.up(0)
    await until(() => job.result().startsWith("up: "))
    job.clock.ms += 124_000
    job.ssh.starts[0]!.exit(255, ["Timeout, server mac not responding."])
    await until(() => job.held.length === 1)
    expect(job.result()).toStartWith("waiting: ")
    expect(await job.alerts()).toEqual([])
    job.clock.ms += 5_000
    job.held[0]!()
    await until(() => job.ssh.starts.length === 2)
    job.ssh.starts[1]!.exit(255, TAKEN)
    await until(() => job.held.length === 2)
    expect(job.result()).toStartWith(`down: ssh to mac ended 255: ${TAKEN[0]}`)
    expect(await job.alerts()).toEqual([])
    job.clock.ms += 4_000
    job.held[1]!()
    await until(() => job.ssh.starts.length === 3)
    job.up(2)
    await until(() => job.result().startsWith("up: "))
    expect(await job.alerts()).toEqual([])
    await job.end()
  })

  test("a port that stays taken alerts once that is a minute old, starting between the tries", async () => {
    const job = timed()
    for (let start = 0; start < 3; start++) {
      await until(() => job.ssh.starts.length === start + 1 && job.result() === "starting")
      job.ssh.starts[start]!.exit(255, TAKEN)
      await until(() => job.held.length === start + 1)
      expect(job.result()).toStartWith("down: ")
      job.clock.ms += start < 2 ? 20_000 : 19_000
      expect(await job.alerts()).toEqual([])
      if (start < 2) job.held[start]!()
    }
    job.clock.ms += 1_000
    expect(await job.alerts()).toEqual(FAILING)
    await job.end()
  })

  test("a clock set back while the tunnel starts does not keep it quiet", async () => {
    const job = timed()
    await until(() => job.ssh.starts.length === 1)
    job.clock.ms -= 3_600_000
    expect(await job.alerts()).toEqual(FAILING)
    await job.end()
  })

  test("a tunnel that starts again and again alerts past the minute, a link of a few seconds between or not", async () => {
    const job = timed()
    for (let start = 0; start < 3; start++) {
      await until(() => job.ssh.starts.length === start + 1 && job.result() === "starting")
      expect(await job.alerts()).toEqual([])
      if (start) {
        job.up(start)
        await until(() => job.result().startsWith("up: "))
      }
      job.clock.ms += 20_000
      job.ssh.starts[start]!.exit(255)
      await until(() => job.held.length === start + 1)
      job.held[start]!()
    }
    await until(() => job.ssh.starts.length === 4 && job.result() === "starting")
    expect(await job.alerts()).toEqual(FAILING)
    await job.end()
  })

  test("a machine that slept for hours leaves the next state its own minute", async () => {
    const job = timed()
    await until(() => job.ssh.starts.length === 1)
    job.ssh.starts[0]!.exit(255, ["ssh: connect to host mac port 22: No route to host"])
    await until(() => job.held.length === 1)
    expect(job.result()).toStartWith("waiting: ")
    job.clock.ms += 5 * 3_600_000
    expect(await job.alerts()).toEqual([])
    job.routes(null)
    job.held[0]!()
    await until(() => job.held.length === 2)
    expect(job.result()).toBe("down: the live Dashboard has no route in portless yet")
    job.clock.ms += 30_000
    expect(await job.alerts()).toEqual([])
    job.clock.ms += 30_000
    expect(await job.alerts()).toEqual(FAILING)
    await job.end()
  })

  test("a link that held for hours and is lost gets its own minute", async () => {
    const job = timed()
    await until(() => job.ssh.starts.length === 1)
    job.up(0)
    await until(() => job.result().startsWith("up: "))
    job.clock.ms += 3 * 3_600_000
    job.routes(routes(33066, 4087))
    await until(() => job.ssh.starts.length === 2 && job.result() === "starting")
    expect(await job.alerts()).toEqual([])
    job.clock.ms += 60_000
    expect(await job.alerts()).toEqual(FAILING)
    await job.end()
  })
})

describe("ops-mac-tunnel: the health line", () => {
  test("reads up only once ssh says both forwards took", async () => {
    let open: ((line: string) => void) | undefined
    const spawn = (_argv: string[], line: (text: string) => void): Child => {
      open = line
      let done: (code: number) => void = () => {}
      return { exited: new Promise((r) => (done = r)), kill: () => done(143) }
    }
    const job = run({ spawn })
    // the first beat lands before ssh starts, so wait for ssh too
    await until(() => open !== undefined && job.result() === "starting")
    open!(OK(13000))
    await Bun.sleep(10)
    expect(job.result()).toBe("starting")
    open!(OK(14000))
    await until(() => job.result() === "up: mac holds 127.0.0.1:13000 and 127.0.0.1:14000")
    await job.end()
  })

  test("starts clean over the state an earlier version left, its aliases line gone", async () => {
    const data = mkdtempSync(join(scratch, "old-"))
    const path = join(data, "ops", "ops-mac-tunnel.json")
    mkdirSync(join(data, "ops"))
    writeFileSync(
      path,
      JSON.stringify({ aliases: ["x"], lastResult: "up: mac holds 1 and 2; aliases: not found" }),
    )
    const job = run({ data })
    await until(() => job.ssh.starts.length === 1)
    job.ssh.starts[0]!.line(OK(13000))
    job.ssh.starts[0]!.line(OK(14000))
    await until(() => readFileSync(path, "utf8").includes('"up: '))
    const { aliases, lastResult } = JSON.parse(readFileSync(path, "utf8"))
    expect(aliases).toBeUndefined()
    expect(lastResult).toBe("up: mac holds 127.0.0.1:13000 and 127.0.0.1:14000")
    expect(job.ssh.starts).toHaveLength(1)
    await job.end()
  })

  test("says why ssh ended, past its debug lines, and waits longer each time", async () => {
    const job = run()
    await until(() => job.ssh.starts.length === 1)
    job.ssh.starts[0]!.exit(255, [
      "Error: remote port forwarding failed for listen port 13000",
      "debug1: Exit status -1",
    ])
    await until(() => job.ssh.starts.length === 2)
    job.ssh.starts[1]!.exit(255, ["ssh: connect to host mac port 22: Connection timed out"])
    await until(() => job.ssh.starts.length === 3)
    expect(job.waits).toEqual([2_000, 4_000])
    await job.end()
  })

  test.each([
    ["waiting", "ssh: connect to host mac port 22: Connection timed out"],
    ["waiting", "ssh: connect to host mac port 22: Operation timed out"],
    ["waiting", "ssh: connect to host mac port 22: No route to host"],
    ["waiting", "ssh: connect to host mac port 22: Host is down"],
    ["waiting", "Timeout, server mac not responding."],
    ["waiting", "ssh: Could not resolve hostname mac.local: Name or service not known"],
    [
      "waiting",
      "ssh: Could not resolve hostname mac.local: nodename nor servname provided, or not known",
    ],
    ["down", "ssh: connect to host mac port 22: Connection refused"],
    ["down", "Connection to 192.0.2.1 port 22 timed out"],
    ["down", "ssh: Could not resolve hostname mac.example: Name or service not known"],
    ["down", "you@mac: Permission denied (publickey)."],
    ["down", "Host key verification failed."],
    ["down", "Error: remote port forwarding failed for listen port 13000"],
  ])("PG-4726 the line is %s, with the reason, when ssh ends on %s", async (word, reason) => {
    let release: (() => void) | undefined
    const job = run({ wait: () => new Promise<void>((r) => (release = r)) })
    await until(() => job.ssh.starts.length === 1)
    job.ssh.starts[0]!.exit(255, [`${reason}\r`, "debug1: Exit status -1"])
    await until(() => release !== undefined && job.result() !== "starting")
    expect(job.result()).toBe(`${word}: ssh to mac ended 255: ${reason}; ssh starts again in 2s`)
    const done = job.end()
    release!()
    await done
  })

  test("PG-4726 a waiting line stays up, beating each cycle, through the next two tries, until the link is up", async () => {
    let time = 1
    const job = run({ now: () => time })
    await until(() => job.ssh.starts.length === 1)
    job.ssh.starts[0]!.exit(255, ["ssh: connect to host mac port 22: Connection timed out"])
    await until(() => job.ssh.starts.length === 2)
    const waiting = job.result()
    expect(waiting).toStartWith("waiting: ")
    const first = job.beatAt()
    time += 60_000
    await until(() => job.beatAt() !== first)
    expect(job.result()).toBe(waiting)
    job.ssh.starts[1]!.exit(255, ["ssh: connect to host mac port 22: Connection timed out"])
    await until(() => job.ssh.starts.length === 3)
    expect(job.result()).toBe(waiting.replace("in 2s", "in 4s"))
    job.ssh.starts[2]!.line(OK(13000))
    job.ssh.starts[2]!.line(OK(14000))
    await until(() => job.result().startsWith("up: "))
    job.routes(routes(33065, 4999))
    await until(() => job.ssh.starts.length === 4)
    expect(job.result()).toBe("starting")
    await job.end()
  })

  test("PG-4726 a waiting line falls away once ssh is refused, and the try after says starting", async () => {
    const releases: (() => void)[] = []
    const job = run({ wait: () => new Promise<void>((r) => void releases.push(r)) })
    await until(() => job.ssh.starts.length === 1)
    job.ssh.starts[0]!.exit(255, ["ssh: connect to host mac port 22: Connection timed out"])
    await until(() => releases.length === 1)
    releases[0]!()
    await until(() => job.ssh.starts.length === 2)
    job.ssh.starts[1]!.exit(255, ["ssh: connect to host mac port 22: Connection refused"])
    await until(() => releases.length === 2)
    expect(job.result()).toStartWith("down: ")
    releases[1]!()
    await until(() => job.ssh.starts.length === 3)
    expect(job.result()).toBe("starting")
    await job.end()
  })

  test("is down, starting no ssh, while the live Dashboard has no route", async () => {
    const job = run({ routes: async () => null, wait: () => Bun.sleep(5) })
    await until(() => job.result() === "down: the live Dashboard has no route in portless yet")
    expect(job.ssh.starts).toEqual([])
    await job.end()
  })

  test("a moved port starts ssh again with it, at once", async () => {
    const job = run()
    await until(() => job.ssh.starts.length === 1)
    job.routes(routes(33065, 4999))
    await until(() => job.ssh.starts.length === 2)
    expect(job.ssh.starts[1]!.argv).toContain("127.0.0.1:14000:127.0.0.1:4999")
    expect(job.waits).toEqual([])
    await job.end()
  })

  test("a tunnel name cleared while ssh runs ends it, starts none, and says why", async () => {
    let host: string | undefined = CONFIG.host
    const job = run({ config: async () => ({ ...CONFIG, host }) })
    await until(() => job.ssh.starts.length === 1)
    host = undefined
    await until(() => job.result().startsWith("down: set PLAYGROUND_TUNNEL_HOST"))
    expect(job.ssh.starts).toHaveLength(1)
    await Bun.sleep(30)
    expect(job.ssh.starts).toHaveLength(1)
    await job.end()
  })

  test("a far end that closes is named, not ssh's closing byte counts", async () => {
    let release: (() => void) | undefined
    const job = run({ wait: () => new Promise<void>((r) => (release = r)) })
    await until(() => job.ssh.starts.length === 1)
    job.ssh.starts[0]!.exit(255, [
      'Authenticated to mac ([10.0.0.2]:22) using "publickey".',
      "Connection to mac closed by remote host.",
      "Transferred: sent 3000, received 2000 bytes, in 9.0 seconds",
      "Bytes per second: sent 333.3, received 222.2",
    ])
    await until(() => release !== undefined && job.result().startsWith("down: "))
    expect(job.result()).toContain("Connection to mac closed by remote host.")
    const done = job.end()
    release!()
    await done
  })

  test("an ssh ended by a signal says no reason, not its version banner", async () => {
    let release: (() => void) | undefined
    const job = run({ wait: () => new Promise<void>((r) => (release = r)) })
    await until(() => job.ssh.starts.length === 1)
    job.ssh.starts[0]!.exit(0, ["OpenSSH_9.6p1 Ubuntu-3ubuntu13.20, OpenSSL 3.0.13 30 Jan 2024"])
    await until(() => release !== undefined && job.result().startsWith("down: "))
    expect(job.result()).toBe("down: ssh to mac ended 0; ssh starts again in 2s")
    const done = job.end()
    release!()
    await done
  })

  test("a port read that throws while ssh runs leaves it held, and the end kills it", async () => {
    let calls = 0
    let killed = false
    const job = run({
      routes: async () => {
        if (++calls > 1) throw new Error("policy.json does not parse")
        return { api: 1, web: 2 }
      },
      spawn: () => {
        let done: (code: number) => void = () => {}
        return {
          exited: new Promise((r) => (done = r)),
          kill: () => ((killed = true), done(143)),
        }
      },
    })
    await until(() => calls > 3)
    expect(killed).toBe(false)
    await job.end()
    expect(killed).toBe(true)
  })

  test("a config that does not read is the down line, and starts no ssh", async () => {
    const job = run({
      config: async () => {
        throw new Error("bad PLAYGROUND_TUNNEL_WEB_PORT")
      },
      wait: () => Bun.sleep(5),
    })
    await until(() => job.result() === "down: bad PLAYGROUND_TUNNEL_WEB_PORT")
    expect(job.ssh.starts).toEqual([])
    await job.end()
  })

  test("a link held a minute waits 2 s again after it drops, as after a sleep", async () => {
    let time = 1
    const job = run({ now: () => time })
    await until(() => job.ssh.starts.length === 1)
    job.ssh.starts[0]!.exit(255)
    await until(() => job.ssh.starts.length === 2)
    job.ssh.starts[1]!.exit(255)
    await until(() => job.ssh.starts.length === 3)
    job.ssh.starts[2]!.exit(255)
    await until(() => job.ssh.starts.length === 4)
    expect(job.waits).toEqual([2_000, 4_000, 8_000])
    job.ssh.starts[3]!.line(OK(13000))
    job.ssh.starts[3]!.line(OK(14000))
    time += 61_000
    job.ssh.starts[3]!.exit(255)
    await until(() => job.ssh.starts.length === 5)
    expect(job.waits).toEqual([2_000, 4_000, 8_000, 2_000])
    await job.end()
  })

  test("a line that holds beats again each cycle, so it never reads stale", async () => {
    let time = 1
    const job = run({ now: () => time })
    await until(() => job.ssh.starts.length === 1)
    job.ssh.starts[0]!.line(OK(13000))
    job.ssh.starts[0]!.line(OK(14000))
    await until(() => job.result().startsWith("up: "))
    const first = job.beatAt()
    await Bun.sleep(10)
    expect(job.beatAt()).toBe(first)
    time += 61_000
    await until(() => job.beatAt() !== first)
    expect(job.result()).toStartWith("up: ")
    await job.end()
  })

  test("a refused value is named by its key, and an ssh that will not start is said", async () => {
    const refused = run({
      config: async () => {
        throw Object.assign(new Error("[\n {} ]"), {
          issues: [{ message: "Too small", path: ["tunnel", "web"] }],
        })
      },
      wait: () => Bun.sleep(5),
    })
    await until(() => refused.result() === "down: tunnel.web: Too small")
    await refused.end()
    const gone = run({
      spawn: () => {
        throw new Error("spawn ssh ENOENT")
      },
      wait: () => Bun.sleep(5),
    })
    await until(() => gone.result() === "down: spawn ssh ENOENT")
    await gone.end()
  })

  test("starts no ssh while the Dashboard has no tunnel name, so its open sign-in never crosses", async () => {
    const job = run({
      config: async () => ({ ...CONFIG, host: undefined }),
      wait: () => Bun.sleep(5),
    })
    await until(() => job.result().startsWith("down: set PLAYGROUND_TUNNEL_HOST"))
    expect(job.ssh.starts).toEqual([])
    await job.end()
  })

  test("a route file that stops reading leaves the running ssh alone", async () => {
    const job = run()
    await until(() => job.ssh.starts.length === 1)
    job.routes(null)
    await Bun.sleep(20)
    expect(job.ssh.starts).toHaveLength(1)
    await job.end()
  })
})
