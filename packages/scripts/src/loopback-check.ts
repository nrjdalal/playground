import { join } from "node:path"
import { parseArgs } from "node:util"

import { readRoutes } from "./health-beat/running"
import { rowsOf } from "./orphan-reapers"

// A ZeroStarter tester's stack listens on 127.0.0.1 alone, read before every drive: lsof on the stack's own pids, with no process signalled.

const USAGE = `Usage: bun packages/scripts/src/loopback-check.ts --state-dir <portless state dir> [--pid <n>]...

Reads every TCP listener of the stack's own processes: each route's pid in <state dir>/routes.json, <state dir>/proxy.pid and each --pid, with all their descendants.

  exit 0  every listener is on 127.0.0.1 or [::1]
  exit 1  a listener is on any other address: stop the drive until the stack binds 127.0.0.1
  exit 2  no listener found, so the stack is not up`

export type Listener = { name: string; pid: number }

// Pure: `lsof -Fpn` output, a p line per process and an n line per socket.
export const listenersOf = (out: string): Listener[] => {
  const listeners: Listener[] = []
  let pid = 0
  for (const line of out.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1))
    else if (line.startsWith("n")) listeners.push({ name: line.slice(1), pid })
  }
  return listeners
}

export const listenersFrom = ({
  lsof,
}: {
  lsof: string
  pids: number[]
  platform: NodeJS.Platform
  ss: () => string
}): Listener[] => listenersOf(lsof)

const LOOPBACK = /^(127\.0\.0\.1|\[::1\]):/

// Pure: 1 on any listener off loopback, 2 when nothing listens, 0 otherwise, each listener named.
export const verdictOf = (listeners: Listener[]): { code: number; lines: string[] } => {
  if (listeners.length === 0) return { code: 2, lines: ["no listener: the stack is not up"] }
  const lines = listeners.map(({ name, pid }) => `pid ${pid} listens on ${name}`)
  const past = listeners.filter(({ name }) => !LOOPBACK.test(name))
  return past.length === 0
    ? { code: 0, lines }
    : {
        code: 1,
        lines: [
          ...lines,
          `${past.length} listener(s) past loopback: stop the drive until the stack binds 127.0.0.1`,
        ],
      }
}

// Pure: each root that still runs and every descendant, from `ps -A -o pid=,ppid=,command=`, in pid order.
export const stackPids = ({
  extra,
  proxy,
  ps,
  routes,
}: {
  extra: number[]
  proxy: number | undefined
  ps: string
  routes: { pid: number }[]
}): number[] => {
  const rows = rowsOf(ps)
  const running = new Set(rows.map((row) => row.pid))
  const tree = new Set(
    [...routes.map((route) => route.pid), ...(proxy === undefined ? [] : [proxy]), ...extra].filter(
      (pid) => running.has(pid),
    ),
  )
  for (let grew = true; grew;) {
    grew = false
    for (const row of rows)
      if (tree.has(row.ppid) && !tree.has(row.pid)) {
        tree.add(row.pid)
        grew = true
      }
  }
  return [...tree].sort((a, b) => a - b)
}

const proxyPid = async (stateDir: string): Promise<number | undefined> => {
  const file = Bun.file(join(stateDir, "proxy.pid"))
  const pid = (await file.exists()) ? Number((await file.text()).trim()) : NaN
  return Number.isInteger(pid) && pid > 0 ? pid : undefined
}

const main = async (argv: string[]): Promise<number> => {
  const { values } = parseArgs({
    args: argv,
    options: {
      help: { short: "h", type: "boolean" },
      pid: { multiple: true, type: "string" },
      "state-dir": { type: "string" },
    },
  })
  const stateDir = values["state-dir"]
  const extra = (values.pid ?? []).map(Number)
  if (
    values.help ||
    (!stateDir && extra.length === 0) ||
    extra.some((pid) => !Number.isInteger(pid))
  ) {
    console.log(USAGE)
    return values.help ? 0 : 2
  }
  console.log(
    `loopback-check: read ${stateDir ? `state dir ${stateDir}` : "no state dir"}${extra.length ? `, --pid ${extra.join(" ")}` : ""}`,
  )
  const pids = stackPids({
    extra,
    proxy: stateDir ? await proxyPid(stateDir) : undefined,
    ps: Bun.spawnSync(["ps", "-A", "-ww", "-o", "pid=,ppid=,command="]).stdout.toString(),
    routes: stateDir ? await readRoutes(stateDir) : [],
  })
  const lsof =
    pids.length === 0
      ? ""
      : Bun.spawnSync([
          "lsof",
          "-nP",
          "-a",
          "-iTCP",
          "-sTCP:LISTEN",
          "-p",
          pids.join(","),
          "-Fpn",
        ]).stdout.toString()
  const { code, lines } = verdictOf(listenersOf(lsof))
  for (const line of lines) console.log(line)
  return code
}

if (import.meta.main) process.exit(await main(Bun.argv.slice(2)))
