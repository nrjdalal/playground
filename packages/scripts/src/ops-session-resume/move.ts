import { appendFile, mkdir, readdir, unlink } from "node:fs/promises"
import { join } from "node:path"

import { kindOf, managerOf } from "@packages/config/kinds"
import { sessionStateDir } from "@packages/config/session-state"
import { dataDirOf } from "@packages/env/data-dir"
import { accountSettings, accountsOf, readPin, readPolicy } from "@packages/settings"

import { roleOfName } from "../../../../scripts/hooks/role"
import { writeAtomic } from "../write-atomic"
import { type LiveSession, opsDirOf, records, rosterAgents } from "./resume"

// The account move (issue 3468): when a usage limit holds an account, every factory session on it moves to the next account in usage.accounts' order with room, by spawn.sh close and its resume record's resume on that account, so no session waits for a reset another account could spare. The composer sessions run on the owner's own pick, so each gets one Inbox decision instead.

// A hold that lifts sooner than this moves nothing: the carry-on line at its reset costs less than a close and a resume.
export const MOVE_MIN_MS = 10 * 60_000

// The job's own start file, which spawn.sh's --priority reads (a JSON object with no session key passes any start), standing only while a pass resumes, so no other start passes the load gate on it.
export const PRIORITY_MOVE = "priority-move.json"

// One live session: the account it runs on, whether it is a composer session (moved by the owner's Inbox button alone), its usage limit's reset while its newest record reads one, and whether ops-unstick reads its limit screen, which unstick keeps only while its own account has no room and which names no reset.
export type Mover = {
  account: string
  composer: boolean
  limitResetsAt?: string
  name: string
  onScreen?: boolean
}
// One account in usage.accounts' order: whether a start fits on it now, and while its reading holds it at a limit, when that lifts.
export type Room = { email: string; fullUntil?: string; room: boolean }
export type Move = { from: string; name: string; to: string }
export type MovePlan = {
  asks: Move[]
  moves: Move[]
  waits: { account: string; names: string[]; until: string | null }[]
}
export type Run = (argv: string[], stdin?: string) => Promise<{ code: number; out: string }>

// Pure: what a pass does. An account is held while a session on it reads a usage limit, or its reading a full window, that lifts MOVE_MIN_MS or more from now, or a session on it shows the limit screen, whose reset is unknown (until null); every session on a held account moves to the first account in order that has room and is not held, a composer session by an ask, and with none, one wait names them all.
export function movePlan(sessions: Mover[], accounts: Room[], now: Date): MovePlan {
  const line = now.getTime() + MOVE_MIN_MS
  const holds = new Map<string, number>()
  const hold = (account: string, at: number) => {
    if (at >= line) holds.set(account, Math.max(holds.get(account) ?? 0, at))
  }
  for (const account of accounts) hold(account.email, Date.parse(account.fullUntil ?? ""))
  for (const session of sessions)
    hold(session.account, session.onScreen ? Infinity : Date.parse(session.limitResetsAt ?? ""))
  const plan: MovePlan = { asks: [], moves: [], waits: [] }
  for (const [from, until] of holds) {
    const on = sessions.filter((session) => session.account === from)
    if (on.length === 0) continue
    const to = accounts.find((a) => a.email !== from && a.room && !holds.has(a.email))?.email
    if (!to) {
      plan.waits.push({
        account: from,
        names: on.map((s) => s.name),
        until: Number.isFinite(until) ? new Date(until).toISOString() : null,
      })
      continue
    }
    for (const session of on)
      (session.composer ? plan.asks : plan.moves).push({ from, name: session.name, to })
  }
  return plan
}

// Pure: the resume a move runs, from a session's spawn.sh resume record: its exec line, which keeps its model, effort and PRs, with its account swapped for `to` and --priority added; null for a record with no exec line or an account that is no plain email.
export function resumeCommand(record: string, to: string): string | null {
  const exec = record.split("\n").find((l) => l.startsWith("exec "))
  if (!exec || !/^[\w.+-]+@[\w.-]+$/.test(to)) return null
  const words = exec.slice("exec ".length).replace(/ --account \S+/g, "")
  return `${words} --account '${to}' --priority`
}

// Each move closes the session, then resumes it on its new account, the job's priority file standing from the first resume until the last has run; one line a move, or with dryRun the close and resume lines it would run.
export async function runMoves(
  moves: Move[],
  deps: {
    data: string
    dryRun: boolean
    record: (name: string) => Promise<string>
    repo: string
    run: Run
  },
): Promise<string[]> {
  const out: string[] = []
  const spawn = join(deps.repo, "scripts", "spawn.sh")
  const priority = join(deps.data, PRIORITY_MOVE)
  try {
    for (const move of moves) {
      const resume = resumeCommand(await deps.record(move.name).catch(() => ""), move.to)
      if (!resume) {
        out.push(`move of ${move.name} to ${move.to} skipped: its resume record holds no exec line`)
        continue
      }
      if (deps.dryRun) {
        out.push(`close: ${spawn} close ${move.name}`, `resume: ${resume}`)
        continue
      }
      const closed = await deps.run([spawn, "close", move.name])
      if (closed.code !== 0) {
        out.push(`move of ${move.name} to ${move.to} failed at its close: ${lastLine(closed.out)}`)
        continue
      }
      await writeAtomic(priority, `${JSON.stringify({ job: "ops-session-resume" })}\n`)
      const resumed = await deps.run(["bash", "-c", resume])
      out.push(
        resumed.code === 0
          ? `moved ${move.name} to ${move.to}`
          : `move of ${move.name} to ${move.to} failed: ${lastLine(resumed.out)}; it is closed, so resume it with: ${resume}`,
      )
    }
  } finally {
    await unlink(priority).catch(() => {})
  }
  return out
}

const lastLine = (text: string): string => text.trim().split("\n").at(-1) ?? "no output"

// spawn.sh close refuses the caller's own pane by HERDR_PANE_ID, which a launchd job has none of; it is dropped all the same, so a run from a pane can close any session but the one it runs in.
const spawnRun: Run = async (argv, stdin) => {
  const env = { ...process.env }
  delete env.HERDR_PANE_ID
  const proc = Bun.spawn(argv, {
    env,
    stderr: "pipe",
    stdin: stdin === undefined ? "ignore" : new Blob([stdin]),
    stdout: "pipe",
  })
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { code, out: `${stdout}${stderr}` }
}

type Reading = {
  account?: string
  rate_limits?: Record<string, { resets_at?: number; used_percentage?: number } | undefined>
  storedLogin?: { account?: string }
  writtenAt?: string
}

// Each account's room from its newest usage file (usage.json, usage-<name>.json): room while it was written in the last hour, spawn.sh's line for another login's file, and no window reads 100% before its reset, and none while usage.accounts parks it; fullUntil, the latest reset of a window at 100%.
export function roomOf(
  rows: { email: string; parkedUntil?: string }[],
  readings: Reading[],
  now: Date,
): Room[] {
  return rows.map((row) => {
    const newest = readings
      .filter((r) => r.account?.toLowerCase() === row.email.toLowerCase())
      .toSorted((a, b) => String(b.writtenAt).localeCompare(String(a.writtenAt)))[0]
    const full = Object.values(newest?.rate_limits ?? {})
      .filter((w) => (w?.used_percentage ?? 0) >= 100 && (w?.resets_at ?? 0) * 1000 > now.getTime())
      .map((w) => w!.resets_at! * 1000)
    const fresh = now.getTime() - Date.parse(newest?.writtenAt ?? "") < 60 * 60_000
    const parked = Date.parse(row.parkedUntil ?? "") > now.getTime()
    return {
      email: row.email,
      room: fresh && full.length === 0 && !parked,
      ...(full.length ? { fullUntil: new Date(Math.max(...full)).toISOString() } : {}),
    }
  })
}

const COMPOSER_KINDS = new Set(["assistant", "dispatcher"])
const RECORD_ACCOUNT = [/^# account: (\S+)/m, / --account (\S+)/]

// One pass: reads the live sessions, their records, resume records and backend pins, usage.accounts and the usage files, then moves, asks and waits by movePlan. A wait goes to Ops and an ask to the Inbox once a hold, a move's line to the Builder; with dryRun it returns the lines it would run and changes nothing.
export async function moveCycle(options: {
  dryRun?: boolean
  live: () => Promise<Map<string, LiveSession>>
  now?: Date
  repo: string
  run?: Run
}): Promise<string[]> {
  const { now = new Date(), repo } = options
  const data = dataDirOf(process.env)
  const ops = opsDirOf()
  const read = (path: string) =>
    Bun.file(path)
      .text()
      .catch(() => "")
  const policy = await readPolicy(data)
  if (policy.refusal !== undefined) return [`account move: ${policy.refusal}`]
  const rows = accountsOf(accountSettings.get(policy.settings, "usage.accounts"), "claude") as {
    email: string
    parkedUntil?: string
  }[]
  if (rows.length < 2) return []
  const readings: Reading[] = []
  for (const file of await readdir(data).catch(() => [] as string[]))
    if (/^usage(-[\w.+-]+)?\.json$/.test(file)) {
      try {
        readings.push(JSON.parse(await read(join(data, file))) as Reading)
      } catch {}
    }
  // a record naming no account runs on this machine's own login, as ops-unstick's session_account reads it
  let usage: Reading = {}
  try {
    usage = JSON.parse(await read(join(data, "usage.json"))) as Reading
  } catch {}
  const fallback = usage.storedLogin?.account ?? usage.account
  const agents = (await rosterAgents(ops)) ?? []
  const limits = new Map(
    (await records(sessionStateDir(data)))
      .filter((r) => r.state === "usage-limit" && r.resetsAt)
      .map((r) => [r.sessionId, r.resetsAt!]),
  )
  // the sessions ops-unstick reads on the limit screen, from its state.json while under 3 minutes old, as ops-tick's watches read it
  const screen = new Set<string>()
  try {
    const state = JSON.parse(await read(join(ops, "unstick", "state.json"))) as {
      blocked?: Record<string, { kind?: string; name?: string }>
      writtenAt?: string
    }
    if (now.getTime() - Date.parse(state.writtenAt ?? "") < 3 * 60_000)
      for (const b of Object.values(state.blocked ?? {}))
        if (b.kind?.startsWith("usage-limit") && b.name) screen.add(b.name)
  } catch {}
  const sessions: Mover[] = []
  for (const [sessionId, session] of await options.live()) {
    const { name } = session
    if (["", "probe"].includes(roleOfName(name))) continue
    const pin = readPin(await read(join(data, "backends", name)))
    if (pin && (pin.harness !== "claude-code" || pin.backend !== "claude")) continue
    const record = await read(join(data, "resume", `${name}.sh`))
    const account = RECORD_ACCOUNT.map((r) => r.exec(record)?.[1]).find(Boolean) ?? fallback ?? ""
    if (!account) continue
    const kind = kindOf(name, agents.find((a) => a?.name === name)?.kind)
    sessions.push({
      account,
      composer: COMPOSER_KINDS.has(kind ?? "") || !/^exec /m.test(record),
      ...(limits.has(sessionId) ? { limitResetsAt: limits.get(sessionId) } : {}),
      name,
      ...(screen.has(name) ? { onScreen: true } : {}),
    })
  }
  const plan = movePlan(sessions, roomOf(rows, readings, now), now)
  const lines = await runMoves(plan.moves, {
    data,
    dryRun: options.dryRun ?? false,
    record: (name) => Bun.file(join(data, "resume", `${name}.sh`)).text(),
    repo,
    run: options.run ?? spawnRun,
  })
  const asks = plan.asks.map(
    (a) => `${a.name} is on ${a.from}, which a usage limit holds; ${a.to} has room`,
  )
  const waits = plan.waits.map(
    (w) =>
      `${w.account} is held ${w.until ? `until ${w.until.replace(/\.\d{3}Z$/, "Z")}` : "by a limit screen"} with ${w.names.join(", ")} on it, and no account in usage.accounts has room: each waits for its reset.`,
  )
  if (options.dryRun)
    return [...lines, ...asks.map((a) => `ask: ${a}`), ...waits.map((w) => `wait: ${w}`)]
  const ledgerPath = join(ops, "session-resume", "moves.json")
  const told = new Set<string>(JSON.parse((await read(ledgerPath)) || "[]") as string[])
  const keep = new Set<string>()
  const queue = async (to: string, text: string) => {
    await mkdir(join(ops, "outbox"), { recursive: true })
    const at = now.toISOString().replace(/\.\d{3}Z$/, "Z")
    await appendFile(
      join(ops, "outbox", "ops-session-resume.jsonl"),
      `${JSON.stringify({ at, job: "session-resume", text, to })}\n`,
    )
  }
  for (const line of lines) await queue(managerOf(agents, "builder"), line)
  for (const [i, wait] of plan.waits.entries()) {
    const key = `${wait.account} wait ${wait.until}`
    keep.add(key)
    if (!told.has(key)) await queue(managerOf(agents, "ops"), waits[i]!)
  }
  for (const [i, ask] of plan.asks.entries()) {
    const key = `${ask.name} ask ${ask.from}`
    keep.add(key)
    if (told.has(key)) continue
    const posted = await (options.run ?? spawnRun)(
      ["bun", "run", "--silent", "--cwd", repo, "ask", "new"],
      JSON.stringify(askCard(managerOf(agents, "ops"), ask, asks[i]!)),
    )
    if (posted.code !== 0) {
      keep.delete(key)
      await queue(
        managerOf(agents, "ops"),
        `Inbox ask for ${ask.name}'s move not posted: ${lastLine(posted.out)}`,
      )
    }
  }
  await writeAtomic(ledgerPath, `${JSON.stringify([...keep])}\n`)
  return lines
}

// The one Inbox decision for a composer session: Approve goes to Ops, which runs the same close and resume on the account with room.
const askCard = (ops: string, ask: Move, line: string) => ({
  from: ops,
  kind: "decision",
  preview: {
    deny: "Leave it on its reset",
    options: [{ label: `Move ${ask.name} to ${ask.to}` }],
    text: `${line}.\n\n- 🔁 Approve: Ops closes ${ask.name} and resumes it on ${ask.to}, its conversation kept.\n- ⏳ Deny: it waits for its reset.`,
    type: "ask",
  },
  title: `Move ${ask.name} to ${ask.to}?`,
})
