import { appendFile, mkdir, readdir, stat, unlink } from "node:fs/promises"
import { join } from "node:path"

import { factoryRoleOf, managerOf, placedKindOf } from "@packages/config/kinds"
import { sessionStateDir } from "@packages/config/session-state"
import { dataDirOf } from "@packages/env/data-dir"
import { accountSettings, accountsOf, readPin, readPolicy } from "@packages/settings"

import { loadNames } from "../../../../scripts/hooks/role"
import { writeAtomic } from "../write-atomic"
import { type LiveSession, opsDirOf, records, rosterAgents } from "./resume"

// The account move (issue 3468): when a usage limit holds an account, every factory session on it moves to the next account in usage.accounts' order with room, by spawn.sh close and its resume record's resume on that account, so no session waits for a reset another account could spare. The composer sessions run on the owner's own pick, so each gets one Inbox decision instead.

// A hold that lifts sooner than this moves nothing: the carry-on line at its reset costs less than a close and a resume.
export const MOVE_MIN_MS = 10 * 60_000

// The job's own start file, which spawn.sh's --priority reads (a JSON object with no session key passes any start), standing only while a pass resumes, so no other start passes the load gate on it.
export const PRIORITY_MOVE = "priority-move.json"

// One live session: the account it runs on and whether it is a composer session, moved by the owner's Inbox button alone.
export type Mover = { account: string; composer: boolean; name: string }
// One piece of evidence that a usage limit holds an account, on the account it was read on: when the limit lifts, or null while that is unknown (ops-unstick's limit screen names no reset).
export type Hold = { account: string; until: string | null }
// One account in usage.accounts' order: whether a start fits on it now, and while its reading holds it at a limit, when that lifts.
export type Room = { email: string; fullUntil?: string; room: boolean }
export type Move = { from: string; name: string; to: string }
export type MovePlan = {
  asks: Move[]
  moves: Move[]
  waits: { account: string; names: string[]; until: string | null }[]
}
export type Run = (argv: string[], stdin?: string) => Promise<{ code: number; out: string }>

// Pure: what a pass does. An account is held while a hold on it, or its reading's full window, lifts MOVE_MIN_MS or more from now, or names no time; every session on a held account moves to the first account in order that has room and is not held, a composer session by an ask, and with none, one wait names them all. Accounts compare in any case.
export function movePlan(sessions: Mover[], accounts: Room[], holds: Hold[], now: Date): MovePlan {
  const line = now.getTime() + MOVE_MIN_MS
  const held = new Map<string, number>()
  const hold = (account: string, at: number) => {
    if (at >= line)
      held.set(account.toLowerCase(), Math.max(held.get(account.toLowerCase()) ?? 0, at))
  }
  for (const account of accounts) hold(account.email, Date.parse(account.fullUntil ?? ""))
  for (const h of holds) hold(h.account, h.until === null ? Infinity : Date.parse(h.until))
  const plan: MovePlan = { asks: [], moves: [], waits: [] }
  for (const [from, until] of held) {
    const on = sessions.filter((session) => session.account.toLowerCase() === from)
    if (on.length === 0) continue
    const to = accounts.find((a) => a.room && !held.has(a.email.toLowerCase()))?.email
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

// Pure: the holds a pass reads, each on the account its evidence was read on, so a move's new account is never held by what the session saw before it: a session's usage-limit record on its account now, dropped when it predates the session's latest start or resume (its resume record's write), and ops-unstick's limit screen on the account unstick read with it.
export function holdsOf(
  limits: { at: string; name: string; resetsAt: string }[],
  screens: { account?: string }[],
  accountOf: Map<string, { account: string; resumedAt: number }>,
): Hold[] {
  const holds: Hold[] = []
  for (const limit of limits) {
    const session = accountOf.get(limit.name)
    if (session && Date.parse(limit.at) >= session.resumedAt)
      holds.push({ account: session.account, until: limit.resetsAt })
  }
  for (const screen of screens)
    if (screen.account) holds.push({ account: screen.account, until: null })
  return holds
}

// Each move closes the session, then resumes it on its new account, the job's priority file standing from the first resume until the last has run; one line a move, or with dryRun the close and resume lines it would run, with no file written or removed.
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
  let wrote = false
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
      wrote = true
      const resumed = await deps.run(["bash", "-c", resume])
      out.push(
        resumed.code === 0
          ? `moved ${move.name} to ${move.to}`
          : `move of ${move.name} to ${move.to} failed: ${lastLine(resumed.out)}; it is closed, so resume it with: ${resume}`,
      )
    }
  } finally {
    if (wrote) await unlink(priority).catch(() => {})
  }
  return out
}

const lastLine = (text: string): string => text.trim().split("\n").at(-1) ?? "no output"

// spawn.sh close refuses the caller's own pane by HERDR_PANE_ID, which the launchd job has none of; it is dropped all the same, so a run from a pane, which could close itself, behaves as the job does.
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
  // a name places by the roster's kind first, else by sessions.names, which the hooks load the same way
  await loadNames()
  const limited = (await records(sessionStateDir(data))).filter(
    (r) => r.state === "usage-limit" && r.resetsAt,
  )
  // the limit screens ops-unstick reads, from its state.json while under 3 minutes old, each with the account unstick read it on
  const screens: { account?: string }[] = []
  try {
    const state = JSON.parse(await read(join(ops, "unstick", "state.json"))) as {
      blocked?: Record<string, { account?: string; kind?: string }>
      writtenAt?: string
    }
    if (now.getTime() - Date.parse(state.writtenAt ?? "") < 3 * 60_000)
      screens.push(
        ...Object.values(state.blocked ?? {}).filter((b) => b.kind?.startsWith("usage-limit")),
      )
  } catch {}
  const sessions: Mover[] = []
  const accountOf = new Map<string, { account: string; resumedAt: number }>()
  const limits: { at: string; name: string; resetsAt: string }[] = []
  for (const [sessionId, session] of await options.live()) {
    const { name } = session
    const kind = agents.find((a) => a?.name === name)?.kind
    if (["", "probe"].includes(factoryRoleOf(name, kind))) continue
    const pin = readPin(await read(join(data, "backends", name)))
    if (pin && (pin.harness !== "claude-code" || pin.backend !== "claude")) continue
    const path = join(data, "resume", `${name}.sh`)
    const record = await read(path)
    const account = RECORD_ACCOUNT.map((r) => r.exec(record)?.[1]).find(Boolean) ?? fallback ?? ""
    if (!account) continue
    accountOf.set(name, { account, resumedAt: (await stat(path).catch(() => null))?.mtimeMs ?? 0 })
    for (const r of limited)
      if (r.sessionId === sessionId) limits.push({ at: r.at, name, resetsAt: r.resetsAt! })
    sessions.push({
      account,
      composer: COMPOSER_KINDS.has(placedKindOf(name, kind) ?? "") || !/^exec /m.test(record),
      name,
    })
  }
  const plan = movePlan(
    sessions,
    roomOf(rows, readings, now),
    holdsOf(limits, screens, accountOf),
    now,
  )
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
    // a post that fails is told to Ops once a hold, as a posted one is asked once
    if (posted.code !== 0)
      await queue(
        managerOf(agents, "ops"),
        `Inbox ask for ${ask.name}'s move not posted: ${lastLine(posted.out)}`,
      )
  }
  await writeAtomic(ledgerPath, `${JSON.stringify([...keep])}\n`)
  return lines
}

// The one Inbox decision for a composer session: Approve goes to Ops, which runs the same close and resume on the account with room; checked names what depends on the session.
export const askCard = (ops: string, ask: Move, line: string) => ({
  from: ops,
  kind: "decision",
  preview: {
    checked: `${ask.name}'s conversation and its background tasks; the resume keeps the conversation`,
    deny: "Leave it on its reset",
    options: [{ label: `Move ${ask.name} to ${ask.to}` }],
    text: `${line}.\n\n- 🔁 Approve: Ops closes ${ask.name} and resumes it on ${ask.to}, its conversation kept.\n- ⏳ Deny: it waits for its reset.`,
    type: "ask",
  },
  title: `Move ${ask.name} to ${ask.to}?`,
})
