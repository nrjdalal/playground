import { join } from "node:path"
import { parseEnv } from "node:util"

import { orgOf, type Org } from "@packages/config/org"

import { prefixOf } from "../../../../api/hono/src/lib/dev/proxy"
import { beat, CYCLE_SECONDS } from "../ops-tick/tick"

// ops-mac-tunnel: holds one reverse ssh from this machine, which runs the Dashboard, to another, so that machine's loopback ports reach the live web and API on this one's loopback. Both ends bind 127.0.0.1, and on the far machine it runs only the two portless aliases once both forwards are up.
export const JOB = "ops-mac-tunnel"

export type Config = Org["tunnel"]
export type Ports = { api: number; web: number }

// The Dashboard checkout's .env text alone, and none when no checkout is found or the lookup throws, so the job's own .env never names the tunnel.
export const dashboardEnvText = async (
  repo: string,
  dashboard: (repo: string) => string | null,
): Promise<string> => {
  let checkout: string | null = null
  try {
    checkout = dashboard(repo)
  } catch {}
  if (!checkout) return ""
  return Bun.file(join(checkout, ".env"))
    .text()
    .catch(() => "")
}

// Pure: the tunnel's config from the live Dashboard checkout's .env text, under this process's own env but for the name: the Dashboard closes its passwordless sign-in from its .env, so a name from anywhere else would open the tunnel while that sign-in is open.
export const configOf = (dashboardEnv: string, env: Record<string, string | undefined>): Config => {
  const file = parseEnv(dashboardEnv)
  return orgOf({ ...file, ...env, PLAYGROUND_TUNNEL_HOST: file.PLAYGROUND_TUNNEL_HOST }).tunnel
}

// Pure: ssh's argv: no remote command and no prompt, both forwards on loopback at both ends, a forward that cannot bind ending ssh, and -v for the line that says each forward took. The user's ssh config applies, so target may be one of its host aliases.
export const tunnelArgv = ({ api, target, web }: Config, local: Ports): string[] => [
  "-N",
  "-v",
  ...["BatchMode=yes", "ConnectTimeout=10", "ControlMaster=no", "ControlPath=none"]
    .concat(["ExitOnForwardFailure=yes", "ServerAliveCountMax=3", "ServerAliveInterval=15"])
    .flatMap((option) => ["-o", option]),
  "-R",
  `127.0.0.1:${web}:127.0.0.1:${local.web}`,
  "-R",
  `127.0.0.1:${api}:127.0.0.1:${local.api}`,
  target,
]

// Pure: each portless alias the far machine needs, as ssh's argv without the ssh path: the tunnel's name to the web forward and api.<name> to the API's, none without a name. Host and target are validated words, so the remote command holds no shell syntax.
export const aliasArgvs = ({ api, host, target, web }: Config): string[][] =>
  host
    ? [
        [host, web],
        [`api.${host}`, api],
      ].map(([name, port]) => [
        ...["BatchMode=yes", "ConnectTimeout=10", "ControlMaster=no", "ControlPath=none"].flatMap(
          (option) => ["-o", option],
        ),
        target,
        "portless",
        "alias",
        String(name),
        String(port),
        "--force",
      ])
    : []

const MIN_WAIT_MS = 2_000
// short of a minute even with ssh's 10 s connect timeout added, so a machine that wakes is reached within 60 s
const MAX_WAIT_MS = 30_000

// Pure: the wait after this one.
export const nextWait = (ms: number): number => Math.min(ms * 2, MAX_WAIT_MS)

// Pure: the live Dashboard's web and API ports from portless's routes.json, under the hosts its branch names; null while either has no route.
export const portsOf = (text: string | null, branch: string): Ports | null => {
  const prefix = prefixOf(branch)
  const lead = prefix ? `${prefix}.` : ""
  try {
    const routes = JSON.parse(text ?? "") as { hostname?: unknown; port?: unknown }[]
    const port = (host: string) => {
      const found = routes.find((route) => route.hostname === host)?.port
      return typeof found === "number" ? found : null
    }
    const web = port(`${lead}playground.localhost`)
    const api = port(`${lead}api.playground.localhost`)
    return web && api ? { api, web } : null
  } catch {
    return null
  }
}

// what -v prints around the cause: its debug lines, and the counts after a closed link
const CHATTER = /^(debug\d:|OpenSSH_|Authenticated to |Transferred: |Bytes per second: )/

// Pure: an error in one line, a refused config value by its key
const whyOf = (error: unknown): string => {
  const issue = (error as { issues?: { message: string; path: unknown[] }[] }).issues?.[0]
  if (issue) return `${issue.path.join(".")}: ${issue.message}`
  return (error instanceof Error ? error.message : String(error)).slice(0, 200)
}

export type Child = { exited: Promise<number>; kill: () => void }

export type KeepOptions = {
  // runs ssh with an alias argv, and says why it failed, null when it took
  alias: (argv: string[]) => Promise<string | null>
  // the config, read again on each start
  config: () => Promise<Config>
  data: string
  // the live Dashboard's local ports, else null
  routes: () => Promise<Ports | null>
  signal: AbortSignal
  // starts ssh, handing each stderr line to line
  spawn: (argv: string[], line: (text: string) => void) => Child
  ssh: string | null
  now?: () => number
  // how often the loop looks for a moved port
  tickMs?: number
  wait: (ms: number) => Promise<void>
}

// The job's loop until signal: starts ssh once the live Dashboard has routes, beats up once both forwards took and each cycle after, starts ssh again at once when a port moves, and on a drop beats down with ssh's last word and waits from 2 s doubling to 30 s, from 2 s again once a link held a minute. Its ssh is ended by its own handle.
export const keep = async ({
  alias,
  config,
  data,
  now = Date.now,
  routes,
  signal,
  spawn,
  ssh,
  tickMs = 5_000,
  wait,
}: KeepOptions): Promise<void> => {
  const path = join(data, "ops", `${JOB}.json`)
  const startedAt = new Date()
  let state = "starting"
  let saidAt = 0
  let writes = Promise.resolve()
  const say = (next: string) => {
    state = next
    saidAt = now()
    writes = writes.then(() => beat(path, startedAt, new Date(), next, JOB)).catch(console.error)
    return writes
  }
  // a state that holds beats again each cycle, so the sweep never reads it stale
  const hold = () => now() - saidAt >= CYCLE_SECONDS * 1000 && say(state)
  await say("starting")
  let next = MIN_WAIT_MS
  const retry = async (why: string) => {
    await say(`down: ${why}`)
    await wait(next)
    next = nextWait(next)
  }
  while (!signal.aborted) {
    // a throw here would end the job with no down line, so it is said and tried again
    let read: { config: Config; local: Ports | null }
    try {
      read = { config: await config(), local: await routes() }
    } catch (error) {
      await retry(whyOf(error))
      continue
    }
    const { local } = read
    const { api, host, target, web } = read.config
    // the Dashboard keeps its passwordless sign-in open until it has the tunnel's name, and the far machine would reach it
    const missing = !host
      ? "set PLAYGROUND_TUNNEL_HOST and restart the Dashboard, so it signs in by a one-time link alone"
      : !ssh
        ? "no ssh on PATH"
        : !local
          ? "the live Dashboard has no route in portless yet"
          : null
    if (missing || !local) {
      await retry(missing!)
      continue
    }
    await say("starting")
    let taken = 0
    let upAt = 0
    let last = ""
    const onLine = (text: string) => {
      if (text.includes("remote forward success")) {
        if (++taken === 2) {
          upAt = now()
          void (async () => {
            const up = `up: ${target} holds 127.0.0.1:${web} and 127.0.0.1:${api}`
            await say(up)
            for (const argv of aliasArgvs(read.config)) {
              const why = await alias([ssh!, ...argv]).catch(whyOf)
              if (why)
                return void (
                  code === undefined &&
                  !moved &&
                  !signal.aborted &&
                  say(`${up}; aliases: ${why}`)
                )
            }
          })()
        }
      } else if (text.trim() && !CHATTER.test(text)) last = text.trim().slice(0, 200)
    }
    let child: Child
    try {
      child = spawn([ssh!, ...tunnelArgv(read.config, local)], onLine)
    } catch (error) {
      await retry(whyOf(error))
      continue
    }
    const stop = () => child.kill()
    signal.addEventListener("abort", stop, { once: true })
    if (signal.aborted) stop()
    let code: number | undefined
    let moved = false
    void child.exited.then((exit) => (code = exit))
    while (code === undefined) {
      await Promise.race([child.exited, Bun.sleep(tickMs)])
      await hold()
      // a throw would leave ssh running with no owner, so it reads as no news
      const ports = await routes().catch(() => null)
      // a Dashboard that restarts on the same ports without the name has its passwordless sign-in open again
      const fresh = await config().catch(() => null)
      const gone = fresh !== null && !fresh.host
      if (!moved && (gone || (ports && (ports.api !== local.api || ports.web !== local.web)))) {
        moved = true
        child.kill()
      }
    }
    signal.removeEventListener("abort", stop)
    if (signal.aborted) break
    if (upAt && now() - upAt >= 60_000) next = MIN_WAIT_MS
    if (moved) continue
    await say(
      `down: ssh to ${target} ended ${code}${last ? `: ${last}` : ""}; ssh starts again in ${next / 1000}s`,
    )
    await wait(next)
    next = nextWait(next)
  }
  await writes
}
