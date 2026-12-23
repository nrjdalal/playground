import { join } from "node:path"

import type { RecordEntry } from "../local-model/model"
import { peerOf } from "../local-model/peer"
import { PORTS, TUNNEL_PORTS } from "../local-model/state"
import { beat, CYCLE_SECONDS } from "../ops-tick/tick"

// ops-model-tunnel: holds one ssh from this machine's loopback to the peer's model servers, each port in PORTS forwarded to its own in TUNNEL_PORTS here, bound to 127.0.0.1 at both ends, so this machine's sessions and the Dashboard's chat reach the peer's model and nothing else on the network does. Nothing of it runs on the peer.
export const JOB = "ops-model-tunnel"

// [port on this machine, port on the peer]
export const FORWARDS = PORTS.map((port, at) => [TUNNEL_PORTS[at]!, port] as const)

// Pure: ssh's argv: no remote command, the key alone and no prompt, every forward on loopback at both ends; a forward that cannot bind ends ssh, so the job says why. -F none keeps the user's own ssh config out of it.
export const tunnelArgv = (key: string, target: string): string[] => [
  "-N",
  "-F",
  "none",
  "-i",
  key,
  ...["BatchMode=yes", "ConnectTimeout=10", "ExitOnForwardFailure=yes", "IdentitiesOnly=yes"]
    .concat(["ServerAliveCountMax=3", "ServerAliveInterval=15"])
    .flatMap((option) => ["-o", option]),
  ...FORWARDS.flatMap(([here, there]) => ["-L", `127.0.0.1:${here}:127.0.0.1:${there}`]),
  target,
]

export type Child = {
  exited: Promise<number>
  kill: () => void
  pid: number
  stderr: Promise<string>
}

// The ssh a stop left up: its pid, its ps start stamp and its argv, written by the job that started it.
export type Held = { argv: string[]; pid: number; started: string }

// How the job holds an ssh across its own restart; look is ps's start stamp and command of a pid, null when none runs.
export type Link = {
  clear: () => Promise<void>
  // ends a held ssh once ps still proves it the record's, and waits for it to go
  end: (held: Held) => Promise<void>
  follow: (held: Held) => Child
  look: (pid: number) => Promise<{ command: string; started: string } | null>
  read: () => Promise<Held | null>
  write: (held: Held) => Promise<void>
}

// A stop leaves ssh up only for a TERM while jobs.json still has the job on: ops-restart re-renders it first and sends TERM, while a switched-off or removed job, or an interrupt or hangup, ends the link.
export const leaves = async (data: string, signal: string | undefined): Promise<boolean> => {
  if (signal !== "SIGTERM") return false
  try {
    const list = (await Bun.file(join(data, "ops", "jobs.json")).json()) as {
      jobs?: { disabled?: boolean; name?: string }[]
    }
    return list.jobs?.some((job) => job.name === JOB && !job.disabled) ?? false
  } catch {
    return false
  }
}

// Pure: whether ps still shows the record's process, with the same start stamp and the same argv, so a name, a pattern or a reused pid proves nothing.
export const proves = (seen: Awaited<ReturnType<Link["look"]>>, held: Held): boolean =>
  seen !== null && seen.started === held.started && seen.command === held.argv.join(" ")

// The held ssh when ps proves it the job's own, else null: the one the new job may take over or end.
export const proven = async (link: Link, held: Held | null): Promise<Held | null> =>
  held && proves(await link.look(held.pid), held) ? held : null

export type KeepOptions = {
  data: string
  envText: () => Promise<string>
  // runs tick every ms until the returned stop is called
  every: (ms: number, tick: () => unknown) => () => void
  home: string
  // true when a stop of the job leaves its ssh up
  leave: () => Promise<boolean>
  // the ssh a stop left up
  link: Link
  // localModels.machine, read again on each start
  machine: () => string
  record: (entries: RecordEntry[]) => Promise<void>
  signal: AbortSignal
  spawn: (argv: string[]) => Child
  ssh: string | null
  wait: (ms: number) => Promise<void>
}

const MIN_WAIT_MS = 2_000
const MAX_WAIT_MS = 60_000

// The job's loop until signal: starts ssh, beats up each cycle while it holds, and on a drop beats down with ssh's last line and starts it again after a wait that doubles from 2 s to 60 s, from 2 s again once a link held a minute. Its heartbeat file goes in the machine record once; on the signal its ssh is ended by its own handle, or by its record when it follows one, unless the stop leaves it up for the next job.
export const keep = async ({
  data,
  envText,
  every,
  home,
  leave,
  link,
  machine,
  record,
  signal,
  spawn,
  ssh,
  wait,
}: KeepOptions): Promise<void> => {
  const path = join(data, "ops", `${JOB}.json`)
  const startedAt = new Date()
  const say = (state: string) => beat(path, startedAt, new Date(), state, JOB)
  await say("starting")
  await record([
    {
      added: startedAt.toISOString(),
      by: JOB,
      kind: "file",
      path,
      undo: `remove ${path}`,
      why: "the model tunnel job's heartbeat",
    },
  ]).catch((error: unknown) => console.error(`${JOB}: not recorded: ${String(error)}`))
  // the recorded ssh, when ps still proves it this job's, ended and its record cleared
  const release = async () => {
    const read = await link.read()
    if (!read) return
    const held = await proven(link, read)
    if (held) await link.end(held)
    await link.clear()
  }
  let next = MIN_WAIT_MS
  let stays: boolean | undefined
  while (!signal.aborted) {
    const peer = peerOf(await envText(), home, machine())
    const missing = "why" in peer ? peer.why : !ssh ? "no ssh on PATH" : null
    if (missing || "why" in peer) {
      await release()
      await say(`down: ${missing}`)
      await wait(MAX_WAIT_MS)
      continue
    }
    const argv = [ssh!, ...tunnelArgv(peer.key, peer.target)]
    const held = await proven(link, await link.read())
    let child: Child
    if (held && held.argv.join(" ") === argv.join(" ")) child = link.follow(held)
    else {
      if (held) await link.end(held)
      child = spawn(argv)
      const seen = await link.look(child.pid)
      if (seen) await link.write({ argv, pid: child.pid, started: seen.started })
    }
    let off = () => {}
    const left = new Promise<null>((done) => {
      const stop = async () => {
        stays ??= await leave()
        if (!stays) child.kill()
        done(null)
      }
      if (signal.aborted) void stop()
      else signal.addEventListener("abort", stop, { once: true })
      off = () => signal.removeEventListener("abort", stop)
    })
    const upAt = Date.now()
    const up = `up: ${FORWARDS.map(([here, there]) => `127.0.0.1:${here} to ${peer.name}:${there}`).join(", ")}`
    await say(up)
    // the sweep reads a heartbeat older than its cycle as stale, so a link that holds beats up each cycle until ssh ends
    const stopBeats = every(CYCLE_SECONDS * 1000, () => say(up))
    const code = await Promise.race([child.exited, left])
    stopBeats()
    off()
    if (signal.aborted) {
      await left
      break
    }
    const last = (await child.stderr).trim().split("\n").at(-1)?.slice(0, 200)
    const busy = /already in use|cannot listen/i.test(last ?? "")
      ? `; port ${FORWARDS.map(([here]) => here).join(" or ")} is held by a process this job cannot prove its own, and it touches none`
      : ""
    await say(`down: ssh to ${peer.name} ended ${code}${last ? `: ${last}` : ""}${busy}`)
    if (Date.now() - upAt >= MAX_WAIT_MS) next = MIN_WAIT_MS
    await wait(next)
    next = Math.min(next * 2, MAX_WAIT_MS)
  }
  stays ??= await leave()
  if (!stays) await release()
}
