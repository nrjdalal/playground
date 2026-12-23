import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"

import { makeScratch, removeScratch } from "@packages/safe-delete"

import { bringingBack, restoreBrings } from "../../../../api/hono/src/lib/dashboard/restoring"
import { type Send, tellPending } from "./brief-refresh"

// The lock one `playground add` holds at a time. Anything else that starts sessions and shares it takes it the same way, a folder holding `pid` renamed into place, so the lock is never seen empty.
export const SPAWN_LOCK = "spawn.lock"

const holder = (lock: string): number | null => {
  try {
    const pid = Number.parseInt(readFileSync(join(lock, "pid"), "utf8"), 10)
    process.kill(pid, 0)
    return pid
  } catch {
    return null
  }
}

// Takes the lock named name (spawn.lock unless given) in the data folder it is given, or names the pid holding it; a lock whose holder has gone is moved aside and removed, so it is taken over. The lock appears with its pid already inside (a scratch folder of this process's own, renamed into place, which fails while a lock holds its pid), so a start never reads a lock taken a moment ago as abandoned.
export const takeLock = (
  dir: string,
  name = SPAWN_LOCK,
): { release: () => void } | { held: number | null } => {
  const lock = join(dir, name)
  mkdirSync(dir, { recursive: true })
  const drop = (path: string) => {
    const refused = removeScratch(path, dir)
    if (refused) console.error(`spawn lock: ${refused}`)
  }
  const mine = makeScratch(`${name}.`, dir)
  writeFileSync(join(mine, "pid"), String(process.pid))
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      renameSync(mine, lock)
      // moved aside before its removal, so the lock is never an empty folder a waiter's rename could land on
      return {
        release: () => {
          const aside = `${lock}.free-${crypto.randomUUID()}`
          renameSync(lock, aside)
          drop(aside)
        },
      }
    } catch {
      const pid = holder(lock)
      if (pid !== null) {
        drop(mine)
        return { held: pid }
      }
      const aside = `${lock}.stale-${crypto.randomUUID()}`
      try {
        renameSync(lock, aside)
        drop(aside)
      } catch {
        // released meanwhile
      }
    }
  }
  drop(mine)
  return { held: null }
}

// Runs spawn.sh with the argv addCommand built, under the lock, trying again every everyMs for up to waitMs while another start holds it (a start holds it until spawn.sh exits, after the session it launched is up and may already run its own add); on a refusal it hands back spawn.sh's own refusal line (else its last stderr line, never a traceback's first) and its exit code.
export const runSpawn = async (
  spawn: string,
  argv: string[],
  dir: string,
  {
    everyMs = 1000,
    sleep = Bun.sleep,
    waitMs = 60_000,
  }: { everyMs?: number; sleep?: (ms: number) => Promise<void>; waitMs?: number } = {},
): Promise<{ code: number; message: string }> => {
  const until = Date.now() + waitMs
  let lock = takeLock(dir)
  while ("held" in lock && lock.held !== null && Date.now() < until) {
    await sleep(everyMs)
    lock = takeLock(dir)
  }
  if ("held" in lock)
    return {
      code: 1,
      message: `another start is running${lock.held ? ` (pid ${lock.held})` : ""}; try again once it ends`,
    }
  try {
    const child = Bun.spawn(["bash", spawn, ...argv], {
      stderr: "pipe",
      stdout: "ignore",
    })
    const [code, errors] = await Promise.all([child.exited, new Response(child.stderr).text()])
    const lines = errors.split("\n").filter((line) => line.trim())
    const refusal =
      lines.find((line) => line.startsWith("spawn.sh refuses ")) ??
      lines.at(-1) ??
      `spawn.sh exited ${code}`
    return { code, message: code === 0 ? "" : refusal }
  } finally {
    lock.release()
  }
}

// Pure: the options playground dispatcher takes, --harness codex (claude-code, the default, adds nothing) and --brief <file> under the data folder, a handoff Switch wrote; else the refusal's words.
export const dispatcherOptions = (
  words: string[],
): { brief?: string; harness?: "codex" } | string => {
  const options: { brief?: string; harness?: "codex" } = {}
  for (let i = 0; i < words.length; i += 2) {
    const [flag, value] = [words[i], words[i + 1]]
    if (flag === "--harness" && (value === "codex" || value === "claude-code")) {
      if (value === "codex") options.harness = value
    } else if (flag === "--brief" && value && !value.startsWith("/") && !value.includes(".."))
      options.brief = value
    else return "usage: playground dispatcher [--harness claude-code|codex] [--brief <file>]"
  }
  return options
}

// What a session's resume record, which spawn.sh writes at every start and resume, says of its last run: the --account it was given, never one the usage gate picked, which a restore picks again too; the account it ran on, none for this machine's own login; and the herdr server whose restore brings it back; null with no record.
const recordOf = (
  data: string,
  name: string,
): { given?: string; ranOn?: string; server: string } | null => {
  try {
    const text = readFileSync(join(data, "resume", `${name}.sh`), "utf8")
    return {
      given: /^exec .* --account (\S+)/m.exec(text)?.[1],
      ranOn: /^# account: (\S+)/m.exec(text)?.[1],
      server: /^# server: (\S+)/m.exec(text)?.[1] ?? "playground",
    }
  } catch {
    return null
  }
}

// playground dispatcher: starts the first dispatcher through spawn.sh's manager mode, its brief copied from the template when missing (playground update then keeps an unedited copy on the template and an edited one as it is, brief-refresh.ts), or the handoff --brief names, on the harness --harness names and the --account its resume record gives, else, when spawn.sh refuses that account, the login a bare start takes, then sends it the template's diff an update held for it; 3 while a session holds its name or its server's restore is bringing it back (a --brief start aside, which follows Switch's own close), 1 with spawn.sh's refusal.
export const startDispatcher = async (o: {
  brief?: string
  data: string
  harness?: "codex"
  // the herdr servers' folder
  herdr?: string
  live: string[]
  name: string
  send?: Send
  spawn: string
  template: string
}): Promise<{ code: 0 | 1 | 3; message: string }> => {
  if (o.live.includes(o.name)) return { code: 3, message: `${o.name} is already running` }
  const record = recordOf(o.data, o.name)
  const herdr = o.herdr ?? join(o.data, "herdr")
  if (record && !o.brief && restoreBrings({ dir: herdr, server: record.server, session: o.name }))
    return { code: 3, message: bringingBack(o.name) }
  const brief = o.brief ?? `brief-${o.name}.md`
  mkdirSync(o.data, { recursive: true })
  if (!o.brief && !existsSync(join(o.data, brief))) copyFileSync(o.template, join(o.data, brief))
  const harness = o.harness ? ["--harness", o.harness] : []
  const argv = ["manager", o.name, brief, ...harness]
  const account = o.harness ? undefined : record?.given
  let result = await runSpawn(o.spawn, account ? [...argv, "--account", account] : argv, o.data)
  let started = `Started ${o.name}`
  const refusal = `spawn.sh refuses ${o.name}: `
  if (account && result.message.startsWith(refusal)) {
    const why = result.message.slice(refusal.length)
    result = await runSpawn(o.spawn, argv, o.data)
    const on = recordOf(o.data, o.name)?.ranOn ?? "this machine's own login"
    started += ` on ${on}, since ${account}, its record's account, was refused: ${why}`
  }
  if (result.code !== 0) return { code: 1, message: result.message }
  // a send that fails leaves the diff held for the next start, never failing this one
  if (o.send) await tellPending(o.data, o.name, o.send).catch(() => false)
  return { code: 0, message: started }
}
