import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  aliasArgvs,
  configOf,
  dashboardEnvText,
  keep,
  nextWait,
  portsOf,
  tunnelArgv,
  type Child,
  type KeepOptions,
} from "../../../../../packages/scripts/src/ops-mac-tunnel/tunnel"

const scratch = mkdtempSync(join(tmpdir(), "ops-mac-tunnel-"))
afterAll(() => rmSync(scratch, { force: true, recursive: true }))

const CONFIG = { api: 14000, host: "spark.playground.localhost", target: "mac", web: 13000 }

const routes = (web: number, api: number) =>
  JSON.stringify([
    { hostname: "dashboard.playground.localhost", port: web },
    { hostname: "dashboard.api.playground.localhost", port: api },
  ])

describe("ops-mac-tunnel: argv", () => {
  test("both forwards bind loopback at both ends, with the keepalives", () => {
    const argv = tunnelArgv(CONFIG, { api: 4086, web: 33065 })
    expect(argv.join(" ")).toBe(
      "-N -v -o BatchMode=yes -o ConnectTimeout=10 -o ControlMaster=no -o ControlPath=none" +
        " -o ExitOnForwardFailure=yes -o ServerAliveCountMax=3 -o ServerAliveInterval=15" +
        " -R 127.0.0.1:13000:127.0.0.1:33065 -R 127.0.0.1:14000:127.0.0.1:4086 mac",
    )
  })
})

describe("ops-mac-tunnel: aliases", () => {
  test("two portless aliases on the target, fixed argv with the tunnel's ports", () => {
    expect(aliasArgvs(CONFIG).map((argv) => argv.join(" "))).toEqual([
      "-o BatchMode=yes -o ConnectTimeout=10 -o ControlMaster=no -o ControlPath=none mac" +
        " portless alias spark.playground.localhost 13000 --force",
      "-o BatchMode=yes -o ConnectTimeout=10 -o ControlMaster=no -o ControlPath=none mac" +
        " portless alias api.spark.playground.localhost 14000 --force",
    ])
  })

  test("none without a tunnel name", () => {
    expect(aliasArgvs({ ...CONFIG, host: undefined })).toEqual([])
  })
})

describe("ops-mac-tunnel: config", () => {
  test("the tunnel's name is the Dashboard's .env's alone, since its sign-in follows that", () => {
    const env = { PLAYGROUND_TUNNEL_HOST: "shell.example", PLAYGROUND_TUNNEL_TARGET: "you@b" }
    expect(configOf("", env)).toEqual({ api: 14000, host: undefined, target: "you@b", web: 13000 })
    expect(configOf("PLAYGROUND_TUNNEL_HOST=far.localhost", env).host).toBe("far.localhost")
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
  const data = mkdtempSync(join(scratch, "data-"))
  const stop = new AbortController()
  const ssh = fake()
  const waits: number[] = []
  let text: string | null = routes(33065, 4086)
  const done = keep({
    alias: async () => null,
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
  const beat = (): { lastBeatAt?: string; lastResult?: string } => {
    try {
      return JSON.parse(readFileSync(join(data, "ops", "ops-mac-tunnel.json"), "utf8"))
    } catch {
      return {}
    }
  }
  const result = (): string => beat().lastResult ?? ""
  return {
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

describe("ops-mac-tunnel: the aliases once up", () => {
  const upWith = async (alias: KeepOptions["alias"]) => {
    const job = run({ alias })
    await until(() => job.ssh.starts.length === 1)
    job.ssh.starts[0]!.line(OK(13000))
    job.ssh.starts[0]!.line(OK(14000))
    return job
  }

  test("registers both once both forwards took, then reads up", async () => {
    const calls: string[][] = []
    const job = await upWith(async (argv) => (calls.push(argv), null))
    await until(() => calls.length === 2)
    expect(job.result()).toStartWith("up:")
    expect(calls.map((argv) => argv.join(" "))).toEqual(
      aliasArgvs(CONFIG).map((argv) => ["/usr/bin/ssh", ...argv].join(" ")),
    )
    await job.end()
  })

  test("a refused alias is one status line and the tunnel stays up", async () => {
    const job = await upWith(async () => "portless: not found")
    await until(() => job.result().includes("aliases"))
    expect(job.result()).toContain("up: mac holds 127.0.0.1:13000 and 127.0.0.1:14000")
    expect(job.result()).toContain("portless: not found")
    expect(job.ssh.starts).toHaveLength(1)
    await job.end()
  })

  test("a refusal that lands after the tunnel dropped leaves the down line as it is", async () => {
    let refuse: (why: string | null) => void = () => {}
    let release: () => void = () => {}
    const job = run({
      alias: () => new Promise((resolve) => (refuse = resolve)),
      wait: () => new Promise<void>((resolve) => (release = resolve)),
    })
    await until(() => job.ssh.starts.length === 1)
    job.ssh.starts[0]!.line(OK(13000))
    job.ssh.starts[0]!.line(OK(14000))
    await until(() => job.result().startsWith("up:"))
    job.ssh.starts[0]!.exit(255, ["Connection reset"])
    await until(() => job.result().startsWith("down:"))
    refuse("portless: not found")
    await Bun.sleep(30)
    expect(job.result()).toStartWith("down:")
    const ended = job.end()
    release()
    await ended
  })

  test("none are registered without a tunnel name", async () => {
    const calls: string[][] = []
    const job = run({
      alias: async (argv) => (calls.push(argv), null),
      config: async () => ({ ...CONFIG, host: undefined }),
    })
    await until(() => job.result().startsWith("down:"))
    expect(calls).toEqual([])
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

  test("names the reason in the line while it waits", async () => {
    let release: (() => void) | undefined
    const job = run({ wait: () => new Promise<void>((r) => (release = r)) })
    await until(() => job.ssh.starts.length === 1)
    job.ssh.starts[0]!.exit(255, ["ssh: connect to host mac port 22: Connection timed out"])
    await until(() => release !== undefined && job.result().startsWith("down: "))
    expect(job.result()).toBe(
      "down: ssh to mac ended 255: ssh: connect to host mac port 22: Connection timed out; ssh starts again in 2s",
    )
    const done = job.end()
    release!()
    await done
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
