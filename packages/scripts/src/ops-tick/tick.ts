import { readFileSync, realpathSync, statfsSync } from "node:fs"
import { appendFile, mkdir, readdir, stat, unlink } from "node:fs/promises"
import { userInfo } from "node:os"
import { basename, dirname, join } from "node:path"

import {
  dispatcherOf,
  dispatcherSeatOf,
  kindOf,
  isManagerKind,
  managerKindOfName,
  type ManagerKind,
  managerOf,
} from "@packages/config/kinds"
import { purgeTrash, stripTrash } from "@packages/safe-delete"
import {
  accountKey,
  accountSettings,
  accountsOf,
  gateSettings,
  readPolicy,
  readPolicyOrDefaults,
  ruleSettings,
  settingValue,
} from "@packages/settings"

import {
  sweep as autoEndSweep,
  faulted,
  type Line,
  liveDeps,
  notEnded,
} from "../../../../scripts/ops/optimizer/auto_end"
import { liveInput } from "../../../../scripts/ops/optimizer/idle_sessions"
import STATUSES from "../../../../scripts/roster-statuses.json"
import { GH_LOGIN, ghLoginSource } from "../gh-login"
import {
  GH_HANGS,
  GH_TIMEOUT_MS,
  type GhAuth,
  ghDown,
  ghTimedOut,
  KEYRING_LOCKED,
} from "../gh-read"
import { dueLine, lateLine, relayDownLine } from "../must-wake"
import { beat as flowPulse, cycle as flowCycle, readProcs, whoOfRoster } from "../ops-flow/flow"
import { procSource, readBootTime, readSysctl, readUpSince } from "../ops-machine/readings"
import { pending } from "../ops-outbox/drain"
import { focusCard, ownersFocus } from "../playground/focus"
import { lapse } from "../playground/priority"
import { REQUIRED_CHECKS } from "../pr-merge/gates"
import { lockRootOf } from "../pr-merge/merge"
import { ALERT_JOB, waiterLive } from "../stuck-alert"
import { swapBundles, unswapBundles } from "../swap-bundles"
import { writeAtomic } from "../write-atomic"
import { bootCheckPass } from "./boot-check"
import { botRooms } from "./bot-rooms"
import { copyKeeper } from "./copy-keeper"
import { dashboardWatch } from "./dashboard-watch"
import { extLock } from "./ext-lock"
import { ghSpend } from "./gh-spend"
import { guardProbe } from "./guard-probe"
import { hooksPath } from "./hooks-path"
import { machineRecord } from "./machine-record"
import { modelWatch } from "./model-watch"
import { nightlyClean } from "./nightly-clean"
import { prBoard } from "./pr-board"

// ops-tick: runner-steady-tick's timed beats, run as a script with no model call. Each beat runs at its old cron, in machine wall time as CronCreate ran it, runs the same script, and queues what that script prints for the session it went to before, through notify.sh and the ops relay (ADR 0010); a beat whose script prints nothing sends nothing. The Lanes keeper comes in a later change; the 98% move to GLM is retired (Inbox #i827) for the account rotation (`scripts/ops/usage/login-flip.py`).
export const CYCLE_SECONDS = 60

export type Run = (
  argv: string[],
  timeoutMs?: number,
  stdin?: string,
) => Promise<{ code: number; out: string }>
// to is a manager kind (builder, ops, optimizer), dispatcher (the primary) or a session's name, as notify.sh takes it; true once the line is queued. A beat's own send never throws: a failed one is named in the heartbeat's result (guard).
// again: the beat finds this line again by itself until it marks it told, so a failed send of it is never kept to resend.
export type Send = (to: string, text: string, again?: boolean) => Promise<boolean>

export type Context = {
  now: Date
  ops: string
  repo: string
  run: Run
  send: Send
}

export type Beat = {
  // run as cli.ts --once in a process of its own, for a beat whose synchronous reads would stop every other beat
  child?: true
  cron: string
  name: string
  run: (ctx: Context) => Promise<void>
  to: string
}

const fieldOf = (field: string, min: number, max: number): Set<number> | null => {
  const values = new Set<number>()
  for (const part of field.split(",")) {
    const m = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part)
    if (!m) return null
    const from = m[1] === "*" ? min : Number(m[2])
    const to = m[1] === "*" ? max : m[3] !== undefined ? Number(m[3]) : m[4] ? max : from
    const step = m[4] ? Number(m[4]) : 1
    if (from < min || to > max || from > to || step < 1) return null
    for (let n = from; n <= to; n += step) values.add(n)
  }
  return values
}

// Whether a 5-field cron names this minute, read in machine wall time, as CronCreate read the old crons.
export function cronMatches(cron: string, at: Date): boolean {
  const fields = cron.trim().split(/\s+/)
  if (fields.length !== 5) throw new Error(`not a 5-field cron: ${cron}`)
  const sets = fields.map((field, i) =>
    fieldOf(field, [0, 0, 1, 1, 0][i]!, [59, 23, 31, 12, 6][i]!),
  )
  if (sets.some((set) => set === null)) throw new Error(`unreadable cron: ${cron}`)
  const now = [at.getMinutes(), at.getHours(), at.getDate(), at.getMonth() + 1, at.getDay()]
  return sets.every((set, i) => set!.has(now[i]!))
}

// The next minute after from that the cron names, within 8 days.
export function nextDue(cron: string, from: Date): Date {
  const at = new Date(from)
  at.setSeconds(0, 0)
  for (let i = 0; i < 8 * 24 * 60; i++) {
    at.setMinutes(at.getMinutes() + 1)
    if (cronMatches(cron, at)) return new Date(at)
  }
  throw new Error(`no time in 8 days for ${cron}`)
}

const isoSeconds = (at: Date): string => at.toISOString().replace(/\.\d{3}Z$/, "Z")

const lines = (out: string): string[] =>
  out
    .split("\n")
    .map((line) => line.trimEnd())
    .filter(Boolean)

const python = (ctx: Context, path: string, isolated = true, args: string[] = []) =>
  ctx.run(["python3", ...(isolated ? ["-I"] : []), join(ctx.ops, path), ...args])

const readJson = async (path: string): Promise<unknown> => JSON.parse(await Bun.file(path).text())

const fresh = (at: unknown, now: Date, ms: number): boolean =>
  typeof at === "string" && now.getTime() - Date.parse(at) <= ms

// load5 from sysctl's `{ 1m 5m 15m }`, or Linux's /proc/loadavg (readSysctl); a load neither gives throws, since an unread load is never 0.
const load5Of = async (ctx: Context): Promise<number> => {
  const loads = await readSysctl(ctx.run, "vm.loadavg")
  if (loads === null)
    throw new Error(`load5 unread: neither sysctl vm.loadavg nor ${procSource("vm.loadavg")} reads`)
  return Number(loads.replace(/[{}]/g, "").trim().split(/\s+/)[1])
}

// Names the dashboard's paused file over 30 minutes old to ops, once a file; roll-now is left to Update now and `playground update`, so the dashboard's roll holds stand.
const rollGate = async (ctx: Context) => {
  const dashboard = join(ctx.ops, "dashboard")
  const paused = await stat(join(dashboard, "paused")).catch(() => null)
  if (!paused) return
  const age = ctx.now.getTime() - paused.mtimeMs
  const told = join(ctx.ops, "tick", `paused-told-${Math.floor(paused.mtimeMs / 1000)}`)
  if (age <= 30 * 60_000 || (await Bun.file(told).exists())) return
  if (await ctx.send("ops", `ops/dashboard/paused is ${Math.floor(age / 60_000)} min old`, true))
    await Bun.write(told, "")
}

// The four processes using the most CPU, leaving out the scan's own ps and any under 5 s old, each `<command> pid <pid>: <cpu>% CPU`, so a load line names what to look at.
const loadReport = async (ctx: Context): Promise<string[]> =>
  lines((await ctx.run(["ps", "-A", "-o", "etime=,pcpu=,pid=,comm="])).out)
    .map((line) => line.trim().match(/^(\S+)\s+([\d.]+)\s+(\d+)\s+(.+)$/))
    .filter(
      (m): m is RegExpMatchArray =>
        m !== null && !/^00:0[0-4]$/.test(m[1]!) && basename(m[4]!) !== "ps",
    )
    .map(([, , cpu, pid, command]) => ({ command: basename(command!), cpu: Number(cpu), pid }))
    .sort((a, b) => b.cpu - a.cpu)
    .slice(0, 4)
    .map(({ command, cpu, pid }) => `${command} pid ${pid}: ${Math.round(cpu)}% CPU`)

// Posts one Inbox alert update under the ops manager's name with bun run ask, its text the line that links where the owner looks next, and answers its item's id; --silent, so a failure's last line is ask's own, not bun's "error: script ... exited" after it.
const postAlert = async (
  ctx: Context,
  title: string,
  text: string,
): Promise<{ by: string; id: string }> => {
  const roster = (await readJson(join(ctx.ops, "..", "roster.json")).catch(() => null)) as {
    agents?: unknown
  } | null
  const by = managerOf(roster?.agents, "ops")
  const posted = await ctx.run(
    ["bun", "run", "--silent", "--cwd", ctx.repo, "ask", "new"],
    120_000,
    JSON.stringify({ from: by, kind: "update", preview: { outcome: "alert", text }, title }),
  )
  const id = postedId(posted.out)
  if (posted.code !== 0 || !id) throw new Error(`bun run ask new: ${lines(posted.out).at(-1)}`)
  return { by, id }
}

// The item id bun run ask new printed, the one line that is a uuid
const postedId = (out: string): string | undefined =>
  lines(out)
    .map((l) => l.trim())
    .find((l) => /^[0-9a-f-]{36}$/.test(l))

// The poster's own Inbox update resolved with bun run ask resolve, its note saying why; an item already gone or already resolved counts as resolved, and any other failure throws, so the next run tries again.
const resolveOwn = async (ctx: Context, id: string, by: string, note: string) => {
  const done = await ctx.run([
    "bun",
    "run",
    "--silent",
    "--cwd",
    ctx.repo,
    "ask",
    "resolve",
    id,
    "--by",
    by,
    "--note",
    note,
  ])
  if (done.code !== 0 && !/no inbox item|already resolved/.test(done.out))
    throw new Error(`bun run ask resolve ${id}: ${lines(done.out).at(-1)}`)
}

type FocusCardKept = { by: string; id: string; since: string; until: string }

// Once focus has ended, by off or at its end, one card names what queued while it stood (focusCard): a line to the dispatcher, or for a focus the owner turned on himself (ownersFocus) an Inbox update under the ops manager's name, kept in tick/focus-cards.json; a card kept at an earlier beat resolves once no ask posted while its focus stood is open and awake, since what it pointed at is answered or put away; a card that fails stays for the next beat, and the first failure throws once the rest are tried and the new card posted.
const focusCardBeat = async (ctx: Context) => {
  const keptPath = join(ctx.ops, "tick", "focus-cards.json")
  const kept = ((await readJson(keptPath).catch(() => [])) ?? []) as FocusCardKept[]
  const left: FocusCardKept[] = []
  let failed: Error | undefined
  for (const card of kept) {
    try {
      if (!(await settleFocusCard(ctx, card))) left.push(card)
    } catch (error) {
      left.push(card)
      failed ??= error as Error
    }
  }
  if (kept.length > 0) await writeAtomic(keptPath, JSON.stringify(left))
  await focusCard(join(ctx.ops, ".."), ctx.now, async (card, focus) => {
    if (!ownersFocus(focus)) {
      if (!(await ctx.send("dispatcher", `${card.title}\n${card.preview.text}`)))
        throw new Error("the focus card did not reach the dispatcher")
      return
    }
    const roster = (await readJson(join(ctx.ops, "..", "roster.json")).catch(() => null)) as {
      agents?: unknown
    } | null
    const by = managerOf(roster?.agents, "ops")
    const posted = await ctx.run(
      ["bun", "run", "--silent", "--cwd", ctx.repo, "ask", "new"],
      120_000,
      JSON.stringify({ from: by, ...card }),
    )
    if (posted.code !== 0) throw new Error(`bun run ask new: ${lines(posted.out).at(-1)}`)
    const id = postedId(posted.out)
    if (id) {
      left.push({ by, id, since: focus.since, until: focus.until })
      await writeAtomic(keptPath, JSON.stringify(left))
    }
  })
  if (failed) throw failed
}

// Each window playground priority opened that has stood LAPSE_HOURS is lifted with a line in ops/priority.log (lapse), and that line goes to ops, so a window nobody lifted stops passing --priority starts by itself.
const priorityLapse = async (ctx: Context) => {
  for (const line of await lapse(join(ctx.ops, ".."), ctx.now)) await ctx.send("ops", line)
}

const RUN_SLOTS = ["run-slot", "run-slot-2", "run-slot-3", "run-slot-4", "run-slot-5", "run-slot-6"]
const HOLD_AFTER_MS = 30 * 60_000

const pidLive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as { code?: string }).code === "EPERM"
  }
}

// A run-slot hold past 30 minutes while a waiter queues is told to ops once per hold: the queue lanes' holder lines (`<who> <pid> <iso> <units> <size>`) give the holder and its start, runs.log's ask line for that who and pid the command (a hold can-take, a reread or the merge train's own mkdir made names none), a dead pid no alert, the queue's live waiter tickets counted by each ticket's pid as run-slot.sh's own queue read prunes the dead ones, and tick/run-slot-hold-told.json holds one `<slot>:<pid>` key per told hold, pruned to the live holds on every pass, a no-waiter one included.
export const runSlotHold = async (ctx: Context) => {
  const toldPath = join(ctx.ops, "tick", "run-slot-hold-told.json")
  const told = ((await readJson(toldPath).catch(() => null)) ?? {}) as Record<string, string>
  const before = JSON.stringify(told)
  let runsLog: string | null = null
  const holds: { heldMs: number; pid: string; since: string; slot: string; who: string }[] = []
  for (const slot of RUN_SLOTS) {
    const line = (
      await Bun.file(join(ctx.ops, `${slot}.holder`))
        .text()
        .catch(() => "")
    ).trim()
    const [who, pid, since] = line.split(/\s+/)
    const heldMs = ctx.now.getTime() - Date.parse(since ?? "")
    if (
      !who ||
      !pid ||
      !Number.isFinite(heldMs) ||
      heldMs <= HOLD_AFTER_MS ||
      !pidLive(Number(pid))
    )
      continue
    holds.push({ heldMs, pid, since: since!, slot, who })
  }
  const live = new Set(holds.map((h) => `${h.slot}:${h.pid}`))
  for (const key of Object.keys(told)) if (!live.has(key)) delete told[key]
  let waiters = 0
  try {
    waiters = (await readdir(join(ctx.ops, "run-slot.waiters"))).filter((t) =>
      pidLive(Number(t.split("-")[1])),
    ).length
  } catch {}
  if (waiters > 0) {
    for (const hold of holds) {
      const key = `${hold.slot}:${hold.pid}`
      if (told[key]) continue
      runsLog ??= await Bun.file(join(ctx.ops, "run-slot.runs.log"))
        .text()
        .catch(() => "")
      const asked = runsLog.split("\n").findLast((l) => l.includes(` ask ${hold.who} ${hold.pid} `))
      const command = asked
        ? asked.replace(/^[^ ]+ ask \S+ \d+ /, "")
        : "command unread from run-slot.runs.log"
      const text = `run-slot: ${hold.who}'s run has held ${hold.slot} for ${Math.floor(hold.heldMs / 60_000)} min while ${waiters} waiter${waiters === 1 ? "" : "s"} queue${waiters === 1 ? "s" : ""}: ${command} (pid ${hold.pid}, since ${hold.since})`
      if (await ctx.send("ops", text, true)) told[key] = text
    }
  }
  if (JSON.stringify(told) !== before) await writeAtomic(toldPath, JSON.stringify(told))
}

// The ops-flow job's cycle, run as a beat of ops-tick while its setting jobs.opsFlow is on (off in a fresh store): a run-slot holder over 15 minutes, or a model slot's over 120, alerts the builder and ops seats once per hold, through the same state and outbox file the old job kept, so the two never alert one hold twice. A slow run holds no other beat, since each beat runs on its own; a line for each alert or failure goes to ops/flow/launchd.log, the file the old job logged to.
export const flowBeat = async (ctx: Context) => {
  const data = dirname(ctx.ops)
  const read = readPolicyOrDefaults(data)
  if (read.refusal !== undefined) return
  const job = settingValue(read.settings, "jobs.opsFlow")?.value as
    | { enabled?: unknown }
    | undefined
  if (job?.enabled !== true) return
  let alerted = 0
  let result: string
  try {
    ;({ alerted, result } = await flowCycle({
      data,
      now: ctx.now,
      procs: await readProcs(),
      whoOf: whoOfRoster,
    }))
  } catch (err) {
    result = err instanceof Error ? err.message : String(err)
  }
  const startedAt = new Date(ctx.now.getTime() - process.uptime() * 1000)
  await flowPulse(join(ctx.ops, "ops-flow.json"), startedAt, ctx.now, result)
  if (alerted || result !== "ok") {
    await mkdir(join(ctx.ops, "flow"), { recursive: true })
    await appendFile(
      join(ctx.ops, "flow", "launchd.log"),
      `${ctx.now.toISOString()} ${result}, ${alerted} queued\n`,
    )
  }
  if (result !== "ok") throw new Error(`ops-flow: ${result}`)
}

// One kept focus card resolved, true, once no ask posted in its window is open and awake (ask open --awake leaves out what the owner archived or put off with Later); false while one is
const settleFocusCard = async (ctx: Context, card: FocusCardKept): Promise<boolean> => {
  const open = await ctx.run([
    "bun",
    "run",
    "--silent",
    "--cwd",
    ctx.repo,
    "ask",
    "open",
    "--awake",
    "--since",
    card.since,
    "--until",
    card.until,
  ])
  if (open.code !== 0) throw new Error(`bun run ask open: ${lines(open.out).at(-1)}`)
  if (lines(open.out).some((line) => /^#i\d+ /.test(line.trim()))) return false
  await resolveOwn(
    ctx,
    card.id,
    card.by,
    "Everything that came in while focus stood is answered or put away",
  )
  return true
}

type WeekAlert = { account: string; by: string; id: string; mark: number }

// An account's week as usage.json reads it: the login's own reading, else its row among the other accounts, undefined when it holds none
const weekOf = (usage: unknown, account: string): number | undefined => {
  const u = usage as {
    account?: string
    accounts?: Record<string, { week?: number }>
    rate_limits?: { seven_day?: { used_percentage?: number } }
  } | null
  const week =
    u?.account === account
      ? u.rate_limits?.seven_day?.used_percentage
      : u?.accounts?.[account]?.week
  return typeof week === "number" ? week : undefined
}

// Each week alert card an earlier tick posted, kept in tick/week-alerts.json, resolves once usage.json reads its account's week back under its mark, which its reset does; one whose resolve fails stays for the next tick, and the first failure throws after the rest are tried.
const settleWeekAlerts = async (ctx: Context) => {
  const path = join(ctx.ops, "tick", "week-alerts.json")
  const alerts = ((await readJson(path).catch(() => [])) ?? []) as WeekAlert[]
  if (alerts.length === 0) return
  const usage = await readJson(join(ctx.ops, "..", "usage.json")).catch(() => null)
  const left: WeekAlert[] = []
  let failed: Error | undefined
  for (const alert of alerts) {
    const week = weekOf(usage, alert.account)
    if (week === undefined || week >= alert.mark) {
      left.push(alert)
      continue
    }
    try {
      await resolveOwn(
        ctx,
        alert.id,
        alert.by,
        `${alert.account}'s week reset: now ${Math.round(week)}%`,
      )
    } catch (error) {
      left.push(alert)
      failed ??= error as Error
    }
  }
  await writeAtomic(path, JSON.stringify(left))
  if (failed) throw failed
}

// Each usage line costs the builder a turn, so the hourly one goes only with news: a week 10 points over the last one sent, a lower one, another account or week, or new words on a line with no week; what went is kept in tick/usage-sent.json.
const usageLine = async (ctx: Context, line: string) => {
  const [, account, used] = /^(\S+): week (\d+(?:\.\d+)?)%/.exec(line) ?? []
  const usage = (await readJson(join(ctx.ops, "..", "usage.json")).catch(() => null)) as {
    rate_limits?: { seven_day?: { resets_at?: number } }
  } | null
  const reset = Math.round((usage?.rate_limits?.seven_day?.resets_at ?? 0) / 3600)
  const next = account ? { of: `${account}:${reset}`, week: Number(used) } : { words: line }
  const path = join(ctx.ops, "tick", "usage-sent.json")
  const last = ((await readJson(path).catch(() => null)) ?? {}) as {
    of?: string
    week?: number
    words?: string
  }
  const quiet = account
    ? last.of === next.of && Number(used) >= last.week! && Number(used) < last.week! + 10
    : last.words === line
  if (quiet || !(await ctx.send("builder", `usage: ${line}`, true))) return
  await writeAtomic(path, JSON.stringify(next))
}

const ROOM_LOAD = 8
const ROOM_STAY_MS = 10 * 60_000
const ROOM_HOLD_MS = 30 * 60_000
const ROOM_GAP_MS = 20 * 60_000

// The load the spawn gate reads and its line for a medium start, the cores less gates.smallReserve, so a line naming room reads the gate's own load line; recent starts count on top; null while either does not read.
const loadGate = async (ctx: Context) => {
  const loads = await readSysctl(ctx.run, "vm.loadavg")
  const cores = Number(await readSysctl(ctx.run, "hw.ncpu"))
  const read = await readPolicy(join(ctx.ops, ".."))
  if (loads === null || !cores || read.refusal !== undefined) return null
  const [load1 = 0, load5 = 0] = loads.replace(/[{}]/g, "").trim().split(/\s+/).map(Number)
  const line = cores * (1 - gateSettings.get(read.settings, "gates.smallReserve"))
  return { line, load: Math.max(load1, load5) }
}

// One line to the builder when load5 has stayed under ROOM_LOAD for 10 minutes and the spawn gate's load line has room for a start, held 30 minutes after a send; tick/room.json keeps when the low load began, its last reading and when the line last went, and a read at or over the mark, or a gap past ROOM_GAP_MS, starts the count again.
const roomLine = async (ctx: Context, load5: number) => {
  const path = join(ctx.ops, "tick", "room.json")
  const state = ((await readJson(path).catch(() => null)) ?? {}) as {
    read?: string
    since?: string
    sent?: string
  }
  const now = ctx.now.getTime()
  const next = { ...state }
  if (load5 >= ROOM_LOAD) {
    delete next.read
    delete next.since
  } else {
    if (!next.read || now - Date.parse(next.read) > ROOM_GAP_MS) delete next.since
    next.read = isoSeconds(ctx.now)
    next.since ??= next.read
    const low = now - Date.parse(next.since)
    const held = next.sent !== undefined && now - Date.parse(next.sent) < ROOM_HOLD_MS
    const gate = low >= ROOM_STAY_MS && !held ? await loadGate(ctx) : null
    const room = gate ? Math.floor(gate.line - gate.load) : 0
    if (gate && room >= 1) {
      const text = `room: load5 ${load5} has stayed under ${ROOM_LOAD} for ${Math.floor(low / 60_000)} minutes, and max(load1, load5) ${gate.load} leaves ${room} under the spawn gate's load line of ${Number(gate.line.toFixed(1))} for a medium start: start ready lanes up to that (recent starts count on top; memory, slots, sessions and usage can still refuse)`
      if (await ctx.send("builder", text, true)) next.sent = isoSeconds(ctx.now)
    }
  }
  if (JSON.stringify(next) === JSON.stringify(state)) return
  await writeAtomic(path, JSON.stringify(next))
}

// The usage marks, the login flip, the load, the train's slot wait and the near-limit marks, each routed as the old tick routed it.
const tick = async (ctx: Context) => {
  const marks = lines((await python(ctx, "usage/week-marks.py", false)).out)
  for (const line of marks.filter((l) => l.includes("ALERT"))) {
    if (/ALERT 9[78]\b/.test(line)) await ctx.send("dispatcher", line)
    await ctx.send("builder", line)
  }
  if (ctx.now.getMinutes() === 3 && marks[0]) await usageLine(ctx, marks[0])
  const flip = (await python(ctx, "usage/login-flip.py")).out.trim()
  if (flip.includes("switch due")) await ctx.send("dispatcher", flip)
  const load5 = await load5Of(ctx).catch((error: Error) => error)
  if (load5 instanceof Error) await ctx.send("builder", load5.message, true)
  else if (load5 > 15) {
    await ctx.send("builder", `load5 ${load5}: ${(await loadReport(ctx)).join(" ")}`, true)
  }
  if (typeof load5 === "number") await roomLine(ctx, load5)
  for (const line of lines((await python(ctx, "usage/near-limit.py")).out))
    await ctx.send(line.includes("ALERT") ? "builder" : "dispatcher", line)
  await switchWatch(ctx)
  await settleWeekAlerts(ctx)
  await staleSweeps(ctx)
  await shipDue(ctx)
  await clockAheadRed(ctx)
}

// The account the switch watch reads, the one the factory moves off at a full week: usage.switchAccount in the data folder's policy, none while it is unset or the policy cannot be read.
export const switchAccount = async (ops: string): Promise<string> => {
  const read = await readPolicy(join(ops, ".."))
  return read.refusal === undefined ? accountSettings.get(read.settings, "usage.switchAccount") : ""
}

// While usage.json reads that account: its week at 98% told to ops, and at 100% ops-unstick's move file written for 4 hours with its text sent to both dispatchers and both leads, each once a week, marked in usage/switch-watch.json once sent (told100 once all are); with no second dispatcher seated, which the move file hands the factory to, no move file is written and the first and both leads are told that ops-session-resume moves each session (its account move), so a failed send goes again on the next tick.
const switchWatch = async (ctx: Context) => {
  const usage = (await readJson(join(ctx.ops, "..", "usage.json")).catch(() => null)) as {
    account?: string
    rate_limits?: { seven_day?: { resets_at?: number; used_percentage?: number } }
  } | null
  const account = await switchAccount(ctx.ops)
  if (!account || usage?.account !== account) return
  const handle = `${account.split("@")[0]}@`
  const week = usage.rate_limits?.seven_day ?? {}
  const used = Number(week.used_percentage ?? 0)
  const resets = Number(week.resets_at ?? 0) * 1000
  const marksPath = join(ctx.ops, "usage", "switch-watch.json")
  const marks = ((await readJson(marksPath).catch(() => ({}))) ?? {}) as Record<string, string>
  const told = (key: string) => {
    const at = Date.parse(`${marks[key]?.slice(0, 16)}Z`)
    return !Number.isNaN(at) && at > resets - 7 * 86_400_000
  }
  const mark = (key: string) => {
    marks[key] = `${isoSeconds(ctx.now).slice(0, 16)}Z`
    return writeAtomic(marksPath, JSON.stringify(marks))
  }
  if (
    used >= 98 &&
    !told("told98") &&
    (await ctx.send(
      "ops",
      `${handle} week at ${Math.round(used)}% (${isoSeconds(ctx.now).slice(11, 16)}Z)`,
      true,
    ))
  )
    await mark("told98")
  if (used >= 100 && !told("told100")) {
    const move = join(ctx.ops, "unstick", "move.json")
    const roster = (await readJson(join(ctx.ops, "..", "roster.json")).catch(() => null)) as {
      agents?: unknown
    } | null
    const [first, second] = [dispatcherOf(roster?.agents, 1), dispatcherSeatOf(roster?.agents, 2)]
    if (second && !told("moved100")) {
      const text = JSON.stringify({
        to: second,
        until: isoSeconds(new Date(ctx.now.getTime() + 4 * 3_600_000)),
      })
      await writeAtomic(move, `${text}\n`)
      await mark("moved100")
    }
    const line = second
      ? `${handle} week at 100%: wrote ${move}: ${(await Bun.file(move).text()).trim()}`
      : `${handle} week at 100%: ops-session-resume moves each session on it once an account has room`
    let all = true
    for (const to of [...(second ? [second] : []), first, "builder", "ops"]) {
      if (told(`told100 ${to}`)) continue
      if (await ctx.send(to, line, true)) await mark(`told100 ${to}`)
      else all = false
    }
    if (all) await mark("told100")
  }
}

// The lead a felled session goes back to, by its kind as ops' sweep reads it: a worker to the live session its row's reportsTo names, a reviewer or tester of ops' own to ops, a worker, reviewer or tester to the builder, a runner to ops, anyone else to the dispatcher.
export function leadOf(name: string, worker: unknown, kind?: unknown, reportsTo?: string): string {
  const k = kindOf(name, kind)
  if (k === "worker" && reportsTo) return reportsTo
  if ((k === "reviewer" || k === "tester") && managerKindOfName(String(worker)) === "ops")
    return "ops"
  if (k === "worker" || k === "reviewer" || k === "tester") return "builder"
  return k === "runner" ? "ops" : "dispatcher"
}

// The session that sends every queued ops line (ADR 0010), so its own resume line could never reach a lead while it is down.
const RELAY = "runner-plain-relay"
// Its brief, the resume's first prompt, since the brief has it start its wait task again, without which it relays nothing.
const RELAY_BRIEF = "brief-runner-plain-relay.md"

// The relay's resume line run here, through spawn.sh's capacity gate, rather than queued for the relay itself; never marked told, since a resume keeps the session id and the same line comes back with the next outage, so a relay still down is tried again at the next sweep; a failure is named to ops, where it waits for the relay like any other line, while relay-watch's late-stop line names the stall to whoever can act on it.
const resumeRelay = async (ctx: Context, line: string): Promise<boolean> => {
  const argv = line.trim().split(/\s+/)
  const { code, out } = await ctx.run(
    argv.includes("--brief") ? argv : [...argv, "--brief", RELAY_BRIEF],
    120_000,
  )
  if (code === 0) {
    await ctx.send("ops", `Resumed ${RELAY}: ${line.trim()}`, true)
    return true
  }
  await ctx.send(
    "ops",
    `Felled ${RELAY}; its resume failed (exit ${code}): ${lines(out).at(-1) ?? ""}`,
    true,
  )
  return false
}

// A session the roster holds finished (roster-statuses.json) or starting is never named as felled, so a status added to that file is held without a second edit.
const HELD = new Set<string>([...(STATUSES.finished as string[]), "starting"])

type Agent = {
  kind?: unknown
  name?: string
  reportsTo?: unknown
  status?: string
  worker?: unknown
}

// Each resume line up.py prints, once a line, to the felled session's lead, with the SendMessage line under it.
const felled = async (ctx: Context, upPy: string, agents: Map<string | undefined, Agent>) => {
  const toldPath = join(ctx.ops, "tick", "sweep-told.txt")
  const told = new Set(
    lines(
      await Bun.file(toldPath)
        .text()
        .catch(() => ""),
    ),
  )
  const out = (await ctx.run(["python3", "-I", upPy, "--sessions"])).out.split("\n")
  const sent: string[] = []
  const down = new Set(out.map((line) => /^\S*spawn\.sh resume (\S+) /.exec(line)?.[1]))
  for (const [i, line] of out.entries()) {
    const name = /^\S*spawn\.sh resume (\S+) /.exec(line)?.[1]
    if (!name) continue
    const agent = agents.get(name)
    if (kindOf(name, agent?.kind) === "probe" || HELD.has(agent?.status ?? "")) continue
    if (name === RELAY) {
      await resumeRelay(ctx, line)
      continue
    }
    if (told.has(line)) continue
    const then = out[i + 1]?.startsWith("  then") ? ` ${out[i + 1]!.trim()}` : ""
    const boss = typeof agent?.reportsTo === "string" ? agent.reportsTo : ""
    const up = STATUSES.live.includes(String(agents.get(boss)?.status)) && !down.has(boss)
    const reportsTo = up ? boss : undefined
    if (
      await ctx.send(
        leadOf(name, agent?.worker, agent?.kind, reportsTo),
        `Felled: ${line.trim()}${then}`,
        true,
      )
    )
      sent.push(line)
  }
  if (!sent.length) return
  await mkdir(join(ctx.ops, "tick"), { recursive: true })
  await appendFile(toldPath, sent.map((line) => `${line}\n`).join(""))
}

// ops-up every 5 minutes, so a job that went down (a reboot, a herdr server that went down) comes back with no hand step, each line it prints told to ops once until it changes.
const up = async (ctx: Context) => {
  const toldPath = join(ctx.ops, "tick", "up-told.txt")
  const told = new Set(
    lines(
      await Bun.file(toldPath)
        .text()
        .catch(() => ""),
    ),
  )
  const said = lines(
    (await ctx.run(["python3", "-I", join(ctx.repo, "scripts", "ops", "up.py")], 600_000)).out,
  )
  for (const line of said) if (!told.has(line)) await ctx.send("ops", line)
  await mkdir(join(ctx.ops, "tick"), { recursive: true })
  await Bun.write(toldPath, said.map((line) => `${line}\n`).join(""))
}

// load5 at 30 or more, told once a crossing and cleared under 22.5.
const highLoad = async (ctx: Context) => {
  const load5 = await load5Of(ctx)
  const toldPath = join(ctx.ops, "tick", "load-told")
  const told = await Bun.file(toldPath).exists()
  if (load5 >= 30 && !told) {
    await mkdir(join(ctx.ops, "tick"), { recursive: true })
    await Bun.write(toldPath, "")
    await ctx.send("dispatcher", `load5 ${load5} (passed 30); lanes drop to 12`)
    await ctx.send("ops", `load5 ${load5}: lanes drop to 12`)
  } else if (load5 < 22.5 && told) await unlink(toldPath)
}

// The sweep, as Ops' tick-loop runs it: felled sessions and high load, each step on its own, so one that fails is named to ops and the rest still run.
const sweep = async (ctx: Context) => {
  const upPy = join(ctx.repo, "scripts", "ops", "up.py")
  const roster = (await readJson(join(ctx.ops, "..", "roster.json")).catch(() => null)) as {
    agents?: Agent[]
  } | null
  const steps: [string, () => Promise<void>][] = [
    ...(roster?.agents
      ? [
          ["felled", () => felled(ctx, upPy, new Map(roster.agents!.map((a) => [a.name, a])))] as [
            string,
            () => Promise<void>,
          ],
        ]
      : []),
    ["load", () => highLoad(ctx)],
  ]
  for (const [name, step] of steps) {
    try {
      await step()
    } catch (err) {
      await ctx.send(
        "ops",
        `ops-tick sweep: ${name} failed: ${err instanceof Error ? err.message : String(err)}`,
      )
    }
  }
}

const liveEnds = async (now: Date, say: (line: Line) => Promise<void>): Promise<Line[]> => {
  const input = await liveInput(1, now.getTime() / 1000)
  return autoEndSweep(input, liveDeps(input.projectsDir ?? "", say))
}

// Ends each worker, reviewer and tester whose work is done (auto_end.ts), one line for each to its lead, or to an idle checker's live worker, told once until it changes, a carried move's as soon as it is made; a session it could not end is told twice for one reason, then once as a fault.
export const autoEnd =
  (ends: (now: Date, say: (line: Line) => Promise<void>) => Promise<Line[]> = liveEnds) =>
  async (ctx: Context) => {
    const toldPath = join(ctx.ops, "tick", "auto-end-told.txt")
    const told = new Set(
      lines(
        await Bun.file(toldPath)
          .text()
          .catch(() => ""),
      ),
    )
    await mkdir(join(ctx.ops, "tick"), { recursive: true })
    const said = await ends(ctx.now, async ({ text, to }) => {
      if (told.has(text)) return
      await ctx.send(to, text)
      told.add(text)
      await appendFile(toldPath, `${text}\n`)
    })
    const counts = join(ctx.ops, "tick", "auto-end-not-ended.json")
    for (const line of await faulted(said, counts, ctx.now.getTime() / 1000))
      if (!told.has(line.text)) await ctx.send(line.to, line.text)
    await Bun.write(
      toldPath,
      said.flatMap((line) => (notEnded(line) ? [] : [`${line.text}\n`])).join(""),
    )
  }

// One GLM credits line in ops/log/glm-credits.log: ops-zai-usage's file while its beat is ok within 15 minutes, else the endpoint read once.
const glmCredits = async (ctx: Context) => {
  const beat = (await readJson(join(ctx.ops, "ops-zai-usage.json")).catch(() => null)) as {
    lastBeatAt?: string
    lastResult?: string
  } | null
  let line: string
  if (beat?.lastResult === "ok" && fresh(beat.lastBeatAt, ctx.now, 15 * 60_000)) {
    const usage = (await readJson(join(ctx.ops, "..", "zai-usage.json")).catch(() => null)) as {
      windows?: unknown
    } | null
    line = `cache ${JSON.stringify(usage?.windows ?? null)}`
  } else {
    line = `fresh ${lines((await python(ctx, "usage/glm-credits.py")).out)[0] ?? ""}`
  }
  await mkdir(join(ctx.ops, "log"), { recursive: true })
  await appendFile(
    join(ctx.ops, "log", "glm-credits.log"),
    `${isoSeconds(ctx.now)} ${line.slice(0, 300)}\n`,
  )
}

// Every Claude row of usage.accounts but the stored login, which ops-usage reads, or a row parked until a time ahead, each read by account-watch.py into usage-<local part>.json, so spawn.sh judges an --account start on a reading under its hour; each line lands in ops/log/account-watch.log, and a read that fails throws, so the beat reads failed. A login whose read fails twice in a row has a file past that hour, which spawn.sh skips, so ops is told once per run of failures, kept in tick/other-logins.json by login until a read passes.
export const otherLogins = async (ctx: Context) => {
  const read = await readPolicy(join(ctx.ops, ".."))
  if (read.refusal !== undefined) throw new Error(`the policy does not read: ${read.refusal}`)
  const stored = (await readJson(join(ctx.ops, "usage", "stored-login.json")).catch(
    () => null,
  )) as {
    account?: unknown
  } | null
  const skip = typeof stored?.account === "string" ? stored.account.toLowerCase() : ""
  const emails = accountsOf(accountSettings.get(read.settings, "usage.accounts"), "claude")
    .filter(
      (row) => !("parkedUntil" in row && Date.parse(String(row.parkedUntil)) > ctx.now.getTime()),
    )
    .map(accountKey)
    .filter((email) => email.includes("@") && email.toLowerCase() !== skip)
  const streakPath = join(ctx.ops, "tick", "other-logins.json")
  const streaks = ((await readJson(streakPath).catch(() => ({}))) ?? {}) as Record<
    string,
    { failed: number; told?: boolean }
  >
  const before = JSON.stringify(streaks)
  const failed: string[] = []
  const log: string[] = []
  for (const email of emails) {
    const { code, out } = await python(ctx, "usage/account-watch.py", true, [email])
    const line = lines(out).at(-1) ?? `${email}: exit ${code}`
    log.push(`${isoSeconds(ctx.now)} ${line.slice(0, 300)}\n`)
    if (!code) {
      delete streaks[email]
      continue
    }
    failed.push(line)
    const streak = (streaks[email] = {
      failed: (streaks[email]?.failed ?? 0) + 1,
      told: streaks[email]?.told,
    })
    if (streak.failed >= 2 && !streak.told) {
      const text = `other-logins: ${email}'s usage read failed ${streak.failed} times in a row, so spawn.sh skips the usage check for --account ${email}: ${line.slice(0, 300)}`
      if (await ctx.send("ops", text, true)) streak.told = true
    }
  }
  for (const email of Object.keys(streaks)) if (!emails.includes(email)) delete streaks[email]
  if (JSON.stringify(streaks) !== before) await writeAtomic(streakPath, JSON.stringify(streaks))
  if (log.length) {
    await mkdir(join(ctx.ops, "log"), { recursive: true })
    await appendFile(join(ctx.ops, "log", "account-watch.log"), log.join(""))
  }
  if (failed.length) throw new Error(failed.join("; "))
}

const freeBytes = (dir: string): number => {
  const fs = statfsSync(dir)
  return fs.bavail * fs.bsize
}

// The trash playground rm fills, beside ops in the data folder, emptied hourly: purgeTrash (@packages/safe-delete) takes each batch over 7 days old, then the oldest while its disk has under 50 GB free, a session's scratchpad kept for its first day, deleting being cheap whatever the load, and stripTrash beside it removes each batch's node_modules folders and web/next/.next, oldest first and paced, which an install or a build rebuilds; one line in ops/log/trash-purge.log, naming once each batch it cannot remove, and each scratchpad batch kept while the disk stays short.
export const trashPurge =
  (
    trash?: string,
    free = freeBytes,
    sleep: (ms: number) => Promise<void> = (ms) => Bun.sleep(ms),
  ) =>
  async (ctx: Context) => {
    const root = trash ?? join(dirname(ctx.ops), "trash")
    const { held, removed, skipped, stuck } = purgeTrash(root, {
      free: () => free(root),
      now: ctx.now,
    })
    const strip = await stripTrash(root, { sleep })
    const line = `removed ${removed.length}${removed.length ? ` (${removed.join(", ")})` : ""}${skipped.length ? `, skipped ${skipped.join(", ")}` : ""}${stuck.length ? `, cannot remove ${stuck.join(", ")}` : ""}${held.length ? `, still under 50 GB free with first-day scratchpads kept (${held.join(", ")})` : ""}${strip.folders ? `, stripped ${strip.folders} folders (${strip.batches.join(", ")})` : ""}${strip.failed.length ? `, not finished (${strip.failed.join(", ")})` : ""}`
    await mkdir(join(ctx.ops, "log"), { recursive: true })
    await appendFile(join(ctx.ops, "log", "trash-purge.log"), `${isoSeconds(ctx.now)} ${line}\n`)
  }

const words = (text: string) => async (ctx: Context) => void (await ctx.send("optimizer", text))

// The roster's agents, none while it cannot be read.
const agentsOf = async (ctx: Context): Promise<unknown> =>
  (
    (await readJson(join(ctx.ops, "..", "roster.json")).catch(() => null)) as {
      agents?: unknown
    } | null
  )?.agents

// Pure: the session holding a manager kind's seat (managerOf, as roster.ts who reads it) while its roster row reads a live status, else undefined.
export const liveSeat = (agents: unknown, kind: ManagerKind): string | undefined => {
  const name = managerOf(agents, kind)
  const row = (Array.isArray(agents) ? agents : []).findLast(
    (a: { name?: unknown } | null) => a?.name === name,
  ) as { status?: unknown } | undefined
  return row && STATUSES.live.includes(String(row.status)) ? name : undefined
}

// A beat's send with every line to a manager seat (builder, ops, optimizer, planner) checked first: while the seat has no live session the line goes nowhere, and the dispatcher hears once per outage; tick/seat-down.json keeps each down seat's first beat and its count of beats missed, a beat run counting once a seat, until the seat reads live again (a roster that does not read sends every line as before and leaves the outage as it stands), each read and write chained after the last so beats running at once never lose a count.
let seatChain: Promise<unknown> = Promise.resolve()
export const seated = (ctx: Context): Context => {
  const counted = new Set<string>()
  const check = async (kind: ManagerKind): Promise<boolean> => {
    const path = join(ctx.ops, "tick", "seat-down.json")
    const down = ((await readJson(path).catch(() => null)) ?? {}) as Record<
      string,
      { missed: number; since: string; told?: boolean }
    >
    const agents = await agentsOf(ctx)
    if (agents === undefined) return true
    if (liveSeat(agents, kind)) {
      if (down[kind]) {
        delete down[kind]
        await writeAtomic(path, JSON.stringify(down))
      }
      return true
    }
    const gap = (down[kind] ??= { missed: 0, since: isoSeconds(ctx.now) })
    if (!counted.has(kind)) gap.missed += 1
    counted.add(kind)
    if (!gap.told)
      gap.told = await ctx
        .send(
          "dispatcher",
          `the ${kind} seat has no live session since ${gap.since}; ${gap.missed} beats missed; start it with playground ${kind}`,
          true,
        )
        .catch(() => false)
    await writeAtomic(path, JSON.stringify(down))
    return false
  }
  return {
    ...ctx,
    send: async (to, text, again) => {
      if (!isManagerKind(to)) return ctx.send(to, text, again)
      const live = seatChain.then(() => check(to))
      seatChain = live.catch(() => undefined)
      return (await live) ? ctx.send(to, text, again) : true
    },
  }
}

// A live lead's sweep cursor (sweep/<lead>.json in the data folder) untouched past 45 minutes tells that lead, but not while that lead's own sweep hold stands (leadHold), and 30 minutes after that line, with the file still unwritten, the dispatcher, whose line names the lead by its kind, once each per outage; tick/sweep-stale.json keeps each told lead's file time and when the lead heard, dropped once the file is written again.
const SWEEP_STALE_MS = 45 * 60_000
const SWEEP_ESCALATE_MS = 30 * 60_000
const staleSweeps = async (ctx: Context) => {
  const agents = await agentsOf(ctx)
  const path = join(ctx.ops, "tick", "sweep-stale.json")
  const before = JSON.stringify((await readJson(path).catch(() => null)) ?? {})
  const told = JSON.parse(before) as Record<
    string,
    { dispatcher?: boolean; leadAt?: string; mtime: number }
  >
  for (const kind of ["builder", "ops"] as const) {
    const lead = liveSeat(agents, kind)
    if (!lead) continue
    if (leadHold(ctx, kind)) {
      delete told[lead]
      continue
    }
    const file = await stat(join(ctx.ops, "..", "sweep", `${lead}.json`)).catch(() => null)
    if (!file || told[lead]?.mtime !== file.mtimeMs) delete told[lead]
    if (!file || ctx.now.getTime() - file.mtimeMs <= SWEEP_STALE_MS) continue
    const line = (whose: string) =>
      `${whose} sweep has not run since ${isoSeconds(file.mtime)}; re-create it by SESSIONS.md Keep the sweep running`
    const mark = (told[lead] ??= { mtime: file.mtimeMs })
    if (!mark.leadAt) {
      if (await ctx.send(lead, line("your"), true)) mark.leadAt = isoSeconds(ctx.now)
    } else if (!mark.dispatcher && ctx.now.getTime() - Date.parse(mark.leadAt) >= SWEEP_ESCALATE_MS)
      mark.dispatcher = await ctx.send(
        "dispatcher",
        line(kind === "ops" ? "ops'" : "builder's"),
        true,
      )
  }
  if (JSON.stringify(told) !== before) await writeAtomic(path, JSON.stringify(told))
}

const SHIP_ESCALATE_MS = 60 * 60_000

// A squashed subject the changelog reads as user-facing: a feat( or fix( with its PG scope; a revert counts as none.
const USER_FACING = /^(feat|fix)\(/

type ShipMark = { dispatcher?: boolean; opsAt?: string; pr: number }

const ghJson = async (ctx: Context, path: string): Promise<unknown> => {
  const read = await ctx.run(["gh", "api", path], GH_TIMEOUT_MS)
  if (read.code !== 0) throw new Error(`gh api ${path.split("?")[0]}: ${lines(read.out).at(-1)}`)
  return JSON.parse(read.out)
}

// The checkout's own GitHub repo, or undefined with no such origin and while the sign-in probe reads gh failed, when every repeated gh read skips gh, as LIFECYCLE.md's ops-tick list says.
const readableRepo = async (ctx: Context) => {
  const origin = await ctx.run(["git", "-C", ctx.repo, "remote", "get-url", "origin"])
  const slug = /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?\s*$/.exec(origin.out)?.[1]
  return ghDown(join(ctx.ops, "tick", "gh-auth.json"), ctx.now.getTime()) ? undefined : slug
}

// The newest finished clock-ahead run on canary, read by the one tick in an hour's first quarter, once it did not pass: one line to the builder a run, marked in tick/clock-ahead-red.json.
const clockAheadRed = async (ctx: Context) => {
  if (ctx.now.getMinutes() >= 15) return
  const slug = await readableRepo(ctx)
  if (!slug) return
  const { workflow_runs: [newest] = [] } = (await ghJson(
    ctx,
    `repos/${slug}/actions/workflows/clock-ahead.yml/runs?branch=canary&status=completed&per_page=1`,
  )) as { workflow_runs?: { conclusion: string; html_url: string; id: number }[] }
  if (!newest || newest.conclusion === "success") return
  const path = join(ctx.ops, "tick", "clock-ahead-red.json")
  const told = (await readJson(path).catch(() => null)) as { run?: number } | null
  if (told?.run === newest.id) return
  const text = `the daily clock-ahead run on canary ended ${newest.conclusion}: ${newest.html_url}; its fix comes before other test work`
  if (await ctx.send("builder", text, true))
    await writeAtomic(path, JSON.stringify({ run: newest.id }))
}

// What makes the open ship PR due by the release rule, or undefined while it is not: its required checks green, no merge lock held, and release.merges user-facing merges or release.hours since the first merge after the last ship.
const dueBy = async (
  ctx: Context,
  slug: string,
  head: string,
  lockRoot: string,
): Promise<string | undefined> => {
  if (await stat(join(lockRoot, "merge.lock")).catch(() => null)) return
  const runs =
    (
      (await ghJson(ctx, `repos/${slug}/commits/${head}/check-runs?per_page=100`)) as {
        check_runs?: { conclusion?: string | null; id: number; name: string }[]
      }
    ).check_runs ?? []
  const newest = (name: string) =>
    runs.filter((r) => r.name === name).sort((a, b) => b.id - a.id)[0]
  if (!REQUIRED_CHECKS.every((name) => newest(name)?.conclusion === "success")) return
  const shipped = (
    (await ghJson(
      ctx,
      `repos/${slug}/pulls?base=main&state=closed&sort=updated&direction=desc&per_page=10`,
    )) as { merged_at?: string | null; number: number }[]
  )
    .filter((p) => p.merged_at)
    .sort((a, b) => Date.parse(b.merged_at!) - Date.parse(a.merged_at!))[0]
  const since = shipped ? Date.parse(shipped.merged_at!) : 0
  const merges = (
    (await ghJson(
      ctx,
      `repos/${slug}/commits?sha=canary&per_page=100${shipped ? `&since=${shipped.merged_at}` : ""}`,
    )) as { commit: { committer?: { date?: string }; message: string } }[]
  )
    .map((c) => ({
      at: Date.parse(c.commit.committer?.date ?? ""),
      subject: c.commit.message.split("\n")[0]!,
    }))
    .filter((c) => c.at > since)
  const read = await readPolicy(dirname(ctx.ops))
  const settings = read.settings ?? { schemaVersion: 1 as const, values: {} }
  const wanted = ruleSettings.get(settings, "release.merges")
  const hours = ruleSettings.get(settings, "release.hours")
  const after = shipped ? ` since the last ship (#${shipped.number})` : ""
  const facing = merges.filter((c) => USER_FACING.test(c.subject)).length
  if (facing >= wanted) return `${facing} user-facing merges have landed${after}`
  const first = Math.min(...merges.map((c) => c.at))
  if (merges.length && ctx.now.getTime() - first >= hours * 3_600_000)
    return `${hours} hours of merging have passed${after}`
}

// The open ship PR from canary into main, once the release rule makes it due: one line to ops, then the same line to the dispatcher an hour later while it is still open, once per ship PR, marked in tick/ship-due.json.
export const shipDue = async (ctx: Context, lockRoot = lockRootOf()) => {
  const path = join(ctx.ops, "tick", "ship-due.json")
  const before = JSON.stringify((await readJson(path).catch(() => null)) ?? null)
  let mark = JSON.parse(before) as ShipMark | null
  const slug = await readableRepo(ctx)
  if (!slug) return
  const open = (
    (await ghJson(ctx, `repos/${slug}/pulls?base=main&state=open&per_page=10`)) as {
      head: { ref: string; sha: string }
      number: number
    }[]
  ).find((p) => p.head.ref === "canary")
  if (!open) mark = null
  else {
    if (!mark || mark.pr !== open.number) mark = { pr: open.number }
    if (!mark.opsAt) {
      const why = await dueBy(ctx, slug, open.head.sha, lockRoot)
      if (why && (await ctx.send("ops", dueLine(open.number, why), true)))
        mark.opsAt = isoSeconds(ctx.now)
    } else if (!mark.dispatcher && ctx.now.getTime() - Date.parse(mark.opsAt) >= SHIP_ESCALATE_MS)
      mark.dispatcher = await ctx.send("dispatcher", lateLine(open.number, mark.opsAt), true)
  }
  if (JSON.stringify(mark) !== before) await writeAtomic(path, JSON.stringify(mark))
}

// The local models' keep beat (playground model use): each machine whose localModels.hereModel or localModels.peerModel is set gets that model back once another sits idle, or once it is down, each start setting its container to come back after a reboot, and ops hears when this machine's own server is down, kept or not; loaded only here, since it reads the settings package.
const modelKeep = async (ctx: Context) => {
  const { keepBeat } = await import("../local-model/live")
  for await (const line of keepBeat(dirname(ctx.ops))) await ctx.send("ops", line)
}

// Every worktree of the repo's clone on canary, and the leads worktree on its leads branch, kept at the head of the origin branch each tracks (canary's, and for leads the branch the install cloned, which spawn.sh's cut sets: main on a public install), so every session runs that line rather than the live checkout: a fast-forward after a fetch, never in one holding an open change, an incoming change to bun.lock or a package.json fast-forwarding and installing back to back inside one run-slot slot (a fast-forward whose install then waited 42s for a slot once left a roster.ts run on new code and old node_modules) and owing that install in tick/canary-pull-owed.json until one exits 0, and a pull or install that fails named to ops once a failure, marked by its words in tick/canary-pull-told.json and cleared once that worktree pulls and owes no install.
const canaryPull = async (ctx: Context) => {
  const list = await ctx.run(["git", "-C", ctx.repo, "worktree", "list", "--porcelain"])
  const trees = list.out
    .split("\n\n")
    .filter((block) =>
      block.split("\n").some((line) => /^branch refs\/heads\/(canary|leads)$/.test(line)),
    )
    .map((block) => block.split("\n")[0]!.replace(/^worktree /, ""))
  const toldPath = join(ctx.ops, "tick", "canary-pull-told.json")
  const told = ((await readJson(toldPath).catch(() => null)) ?? {}) as Record<string, string>
  const before = JSON.stringify(told)
  const owedPath = join(ctx.ops, "tick", "canary-pull-owed.json")
  const owed = new Set(((await readJson(owedPath).catch(() => null)) ?? []) as string[])
  const owedBefore = JSON.stringify([...owed])
  for (const tree of trees) {
    if ((await ctx.run(["git", "-C", tree, "status", "--porcelain"])).out.trim()) continue
    const fetch = await ctx.run(["git", "-C", tree, "fetch", "-q"], 120_000)
    let text = ""
    if (fetch.code !== 0)
      text = `canary-pull: ${tree} did not fetch: ${lines(fetch.out).at(-1) ?? `exit ${fetch.code}`}`
    else {
      const sha = async (ref: string) =>
        (await ctx.run(["git", "-C", tree, "rev-parse", ref])).out.trim()
      const [old, up] = [await sha("HEAD"), await sha("@{u}")]
      const incoming = await ctx.run(["git", "-C", tree, "diff", "--name-only", old, up])
      const install = owed.has(tree) || /(^|\/)(bun\.lock|package\.json)$/m.test(incoming.out)
      // a main checkout that follows canary is the one the guards load their bundles from, so its changed bundles are swapped in whole before the fast-forward (swap-bundles.ts), put back if the fast-forward fails; a swap that fails puts back what it wrote, and the pull goes on as before
      const git = (...args: string[]) => ctx.run(["git", "-C", tree, ...args])
      let swapped: string[] = []
      let putBack = { code: 0, out: "" }
      if (
        realpathSync(tree) === realpathSync(ctx.repo) &&
        (await git("merge-base", "--is-ancestor", old, up)).code === 0
      ) {
        const result = await swapBundles(tree, git, up)
        swapped = result.swapped
        putBack = result.putBack ?? putBack
      }
      const step = install
        ? await ctx.run(
            [
              join(ctx.ops, "run-slot.sh"),
              "ops-tick",
              "--",
              "bash",
              "-c",
              'git -C "$2" merge --ff-only -q "$1" && bun install --frozen-lockfile --ignore-scripts --cwd "$2"',
              "canary-pull",
              up,
              tree,
            ],
            30 * 60_000,
          )
        : await ctx.run(["git", "-C", tree, "merge", "--ff-only", "-q", up], 120_000)
      if (step.code !== 0 && swapped.length && (await sha("HEAD")) === old)
        putBack = await unswapBundles(tree, git, swapped)
      const why = lines(step.out).at(-1) ?? `exit ${step.code}`
      if (step.code === 0) {
        if (install) owed.delete(tree)
      } else if (install && ((await sha("HEAD")) !== old || old === up)) {
        owed.add(tree)
        text = `canary-pull: ${tree} did not install: ${why}`
      } else text = `canary-pull: ${tree} did not fast-forward: ${why}`
      if (putBack.code)
        text = `canary-pull: ${tree} could not put HEAD's hook bundles back: ${putBack.out}`
    }
    if (!text) delete told[tree]
    else if (told[tree] !== text && (await ctx.send("ops", text, true))) told[tree] = text
  }
  if (JSON.stringify(told) !== before) await writeAtomic(toldPath, JSON.stringify(told))
  if (JSON.stringify([...owed]) !== owedBefore)
    await writeAtomic(owedPath, JSON.stringify([...owed]))
}

// relay-watch's cycle; the relay is down once an ops line has waited two of them with no cursor of the relay's moving.
const RELAY_CYCLE_MS = 5 * 60_000

// The newest time the relay moved one of its cursors (relay.py, dm-relay.py's two), 0 with none.
const relayMovedAt = async (outbox: string): Promise<number> => {
  const times = await Promise.all(
    ["cursor.json", "dm-cursor.json", "linear-cursor.json"].map(
      async (file) => (await stat(join(outbox, file)).catch(() => null))?.mtimeMs ?? 0,
    ),
  )
  return Math.max(...times)
}

// Whether this machine runs the relay at all, by its roster row or its resume record; with neither, Ops' sweep relays the outbox (playbook SWEEP.md step 2), so the watch judges the sweep and never names the relay.
const hasRelay = async (ctx: Context): Promise<boolean> => {
  if (await Bun.file(join(ctx.ops, "..", "resume", `${RELAY}.sh`)).exists()) return true
  const roster = (await readJson(join(ctx.ops, "..", "roster.json")).catch(() => null)) as {
    agents?: unknown
  } | null
  return Array.isArray(roster?.agents) && roster.agents.some((a: Agent) => a?.name === RELAY)
}

// Ops' sweep runs every 15 minutes (SESSIONS.md, Keep the sweep running), so on a machine with no relay a line may wait two sweeps before it counts as late.
const SWEEP_CYCLE_MS = 15 * 60_000

// When the watch first found no cursor.json, kept in tick/relay-watch-start until one exists: a relay that has never run leaves no cursor for pending() to read, so the lines queued since then are what it judges.
const neverRanSince = async (ctx: Context, outbox: string): Promise<string | undefined> => {
  const path = join(ctx.ops, "tick", "relay-watch-start")
  if (await Bun.file(join(outbox, "cursor.json")).exists()) {
    await unlink(path).catch(() => {})
    return undefined
  }
  const held = (
    await Bun.file(path)
      .text()
      .catch(() => "")
  ).trim()
  if (held) return held
  await writeAtomic(path, ctx.now.toISOString())
  return ctx.now.toISOString()
}

type RelayWatch = {
  at?: string
  by?: string
  id?: string
  pendingSince?: string
  sentAt?: string
  toldDispatcher?: string
}

// unstick.escalateMinutes in the data folder's policy, read at each pass so a change takes the next one, the window ops-session-resume gives a stuck session and the relay watch gives a late stop before the dispatcher hears of it.
export const escalateMs = async (data: string): Promise<number> => {
  const read = await readPolicy(data)
  const settings = read.settings ?? { schemaVersion: 1 as const, values: {} }
  return ruleSettings.get(settings, "unstick.escalateMinutes") * 60_000
}

// The hold-until time a file names: a future ISO time with its zone stands in the file, null when the file is missing, empty, past, unreadable or more than maxMs ahead (when given), so its run goes on as with no file.
const readHoldUntil = (file: string, now: Date, maxMs = Infinity): Date | null => {
  let text: string
  try {
    text = readFileSync(file, "utf8")
  } catch {
    return null
  }
  const at = Date.parse(text.trim())
  return !Number.isNaN(at) && at > now.getTime() && at - now.getTime() <= maxMs
    ? new Date(at)
    : null
}

const SWEEP_HOLD_MAX_MS = 6 * 3_600_000

// The hold a lead sets when it slows or pauses its sweep on purpose: ops/sweep-hold-until for Ops, which the relay watch reads too, and ops/sweep-hold-until-builder for the Builder, each a future ISO time with its zone; a missing, empty, past or unreadable time, or one more than 6 hours ahead, leaves the watch on.
const leadHold = (ctx: Context, kind: "builder" | "ops"): boolean =>
  readHoldUntil(
    join(ctx.ops, kind === "ops" ? "sweep-hold-until" : "sweep-hold-until-builder"),
    ctx.now,
    SWEEP_HOLD_MAX_MS,
  ) !== null

// Ops itself is down when nothing reads its queue: its alerts-wait waiter holds no running pid and handed it no alert within the grace (waiterLive, the liveness the stuck alerts judge a manager by), since a roster status cannot tell a down pane from a live one, live managers reading starting for their whole run; that absence no other check reports, so the watch tells the dispatcher at once for it alone.
const opsLive = async (ctx: Context): Promise<boolean> => {
  const roster = (await readJson(join(ctx.ops, "..", "roster.json")).catch(() => null)) as {
    agents?: unknown
  } | null
  const by = managerOf(roster?.agents, "ops")
  return waiterLive(join(ctx.ops, "outbox"), by, ctx.now)
}

// One line in the managers' waiter queue (ops-stuck-alert.jsonl, stuck-alert's own shape), which each alerts-wait reads within seconds without the relay, the relay's own send of that queue standing as the backstop; the late-stop line rides it because the watch fires while the relay or the sweep that delivers every other queue is the thing that has stalled.
const queueWaiterLine = async (ctx: Context, to: string, text: string) => {
  await mkdir(join(ctx.ops, "outbox"), { recursive: true })
  await appendFile(
    join(ctx.ops, "outbox", `ops-${ALERT_JOB}.jsonl`),
    `${JSON.stringify({ at: isoSeconds(ctx.now), job: ALERT_JOB, text, to })}\n`,
  )
}

// The ops relay's watch: a line pending() reads is timed from the first cycle that reads it, or from ops-session-resume's escalation window after the machine's last boot or wake (readUpSince, since no beat runs while it is off or asleep) when that is later, and once it has waited two cycles of whoever relays (relayDown) with no cursor moved since, the stop goes to the session that can act on it, the way unstick routes a stuck session: one line into the managers' waiter queue for ops (queueWaiterLine, since the stalled relay or sweep that the stop names delivers every other channel), then one for the dispatcher once the escalation window has passed with Ops yet to pick it up, or at once while Ops itself is down (opsLive); it posts nothing to the Inbox, and resolves an Inbox alert an earlier watch left open on its first cycle. The state in tick/relay-watch.json keeps each stop to one line per route, clearing once the cursor moves or nothing waits.
const relayWatch = async (ctx: Context) => {
  const outbox = join(ctx.ops, "outbox")
  const statePath = join(ctx.ops, "tick", "relay-watch.json")
  const state = (await readJson(statePath).catch(() => null)) as RelayWatch | null
  if (state?.id && state.by) {
    await resolveOwn(
      ctx,
      state.id,
      state.by,
      "This alert goes to the dispatcher now, not the Inbox",
    )
    await unlink(statePath)
    return
  }
  if (leadHold(ctx, "ops")) {
    if (state) await unlink(statePath)
    return
  }
  const moved = await relayMovedAt(outbox)
  const start = await neverRanSince(ctx, outbox)
  if ((await pending(outbox, start)).length === 0) {
    if (state) await unlink(statePath)
    return
  }
  const since = Date.parse(state?.pendingSince ?? "")
  if (Number.isNaN(since) || moved > since) {
    await writeAtomic(statePath, JSON.stringify({ pendingSince: ctx.now.toISOString() }))
    return
  }
  const relay = await hasRelay(ctx)
  const escalate = await escalateMs(join(ctx.ops, ".."))
  const from = Math.max(since, (await readUpSince(ctx.run)) + escalate)
  if (ctx.now.getTime() - from < 2 * (relay ? RELAY_CYCLE_MS : SWEEP_CYCLE_MS)) return
  const line = relayDownLine(relay, moved, RELAY)
  const roster = (await readJson(join(ctx.ops, "..", "roster.json")).catch(() => null)) as {
    agents?: unknown
  } | null
  const ask = "Resolve it; post it to the owner's Inbox only if you cannot."
  if (!(await opsLive(ctx))) {
    if (!state?.toldDispatcher) {
      await queueWaiterLine(ctx, dispatcherOf(roster?.agents, 1), `${line} Ops is down. ${ask}`)
      await writeAtomic(
        statePath,
        JSON.stringify({ ...state, toldDispatcher: ctx.now.toISOString() }),
      )
    }
    return
  }
  if (!state?.sentAt) {
    await queueWaiterLine(ctx, managerOf(roster?.agents, "ops"), line)
    await writeAtomic(statePath, JSON.stringify({ ...state, sentAt: ctx.now.toISOString() }))
    return
  }
  if (!state.toldDispatcher && ctx.now.getTime() - Date.parse(state.sentAt) >= escalate) {
    await queueWaiterLine(
      ctx,
      dispatcherOf(roster?.agents, 1),
      `${line} Ops has not picked it up. ${ask}`,
    )
    await writeAtomic(
      statePath,
      JSON.stringify({ ...state, toldDispatcher: ctx.now.toISOString() }),
    )
  }
}

export const TOKEN_INVALID = "gh token invalid"
export const GH_OFFLINE = "GitHub unreachable (network)"
// How long the network stays down before its Inbox alert, since a short drop needs no person.
export const GH_OFFLINE_WAIT_MS = 30 * 60_000
export const KEYRING_WAITS = `${KEYRING_LOCKED}: no desktop session, so gh waits for the keyring to open, a desktop session, a boot, or 6 hours`
const BOOT_MS = 10 * 60_000
const HOUR_MS = 60 * 60_000
const KEYRING_PROBE_MS = 6 * HOUR_MS

// Whether the owner is signed in at the desktop: loginctl lists a session of this user's on a seat, else, with no loginctl (macOS), who lists this user on the console or a display; true when neither reads, so an unread desktop never blames the keyring.
const desktopUp = async (ctx: Context): Promise<boolean> => {
  const me = userInfo().username
  const sessions = await ctx.run(["loginctl", "list-sessions", "-o", "json"]).catch(() => null)
  if (sessions?.code === 0)
    try {
      const list = JSON.parse(sessions.out) as { seat?: unknown; user?: unknown }[]
      return list.some((s) => s.user === me && typeof s.seat === "string" && s.seat !== "")
    } catch {
      // not loginctl's JSON: who reads it instead
    }
  const who = await ctx.run(["who"]).catch(() => null)
  if (who?.code !== 0) return true
  return lines(who.out).some((line) => {
    const [user, tty = ""] = line.split(/\s+/)
    return user === me && /^(?:console|seat\d+|:\d+)$/.test(tty)
  })
}

// Whether the login keyring reads open, asked on the user's bus by its address, since the job may hold no session variables: a call, as get-property starts the keyring service even under --auto-start=no; false when nothing answers (no such service, macOS).
const keyringOpen = async (ctx: Context): Promise<boolean> => {
  const read = await ctx
    .run(
      [
        "busctl",
        `--address=unix:path=/run/user/${userInfo().uid}/bus`,
        "--auto-start=no",
        "call",
        "org.freedesktop.secrets",
        "/org/freedesktop/secrets/collection/login",
        "org.freedesktop.DBus.Properties",
        "Get",
        "ss",
        "org.freedesktop.Secret.Collection",
        "Locked",
      ],
      5000,
    )
    .catch(() => null)
  return read?.code === 0 && read.out.trim() === "v b false"
}

// Whether gh keeps its login in its own file, so no keyring holds it back; false when gh gives no answer, and off Linux, where GH_LOGIN would reach the Keychain.
const loginInFile = async (ctx: Context, platform: NodeJS.Platform): Promise<boolean> => {
  if (platform !== "linux") return false
  const read = await ctx.run(GH_LOGIN, 5000).catch(() => null)
  return ghLoginSource(read?.out ?? "")?.startsWith("/") ?? false
}

// Whether a HEAD of https://github.com fails within 5 s: github.com, not api.github.com, since the API's 60 token-free calls an hour are every other token-free read's on the machine; false when curl cannot run (126, 127 or a throw), so a missing curl never blames the network.
const githubDown = async (ctx: Context): Promise<boolean> => {
  const reach = await ctx
    .run(["curl", "-sS", "-I", "-o", "/dev/null", "--max-time", "5", "https://github.com"], 6000)
    .catch(() => null)
  return reach !== null && ![0, 126, 127].includes(reach.code)
}

// One probe of gh's active sign-in, since gh fails for any other account whose token a locked keyring keeps: null when it reads, else why not. Any failure is the network's when githubDown says so, since gh calls the token invalid for most failed reads and names the cause on an Error line only from 2.104.0 on. Past timeoutMs gh hangs, a plain timeout when gh's login lies in its own file, else the keyring's; a failure whose Error line names a dial is the network's too, since api.github.com alone can be down or the network back by the HEAD, and a failure whose account line names the keyring as its store ("default" when the keyring gave no token, as a locked one gives none) with no desktop session up and no keyring that reads open is the locked keyring's. ctx.run is async, so a hang holds no other beat.
const ghProbe = async (
  ctx: Context,
  timeoutMs: number,
  platform: NodeJS.Platform,
): Promise<string | null> => {
  const start = performance.now()
  const probe = await ctx
    .run(["gh", "auth", "status", "--active", "-h", "github.com"], timeoutMs)
    .catch(() => ({ code: 1, out: "" }))
  if (performance.now() - start >= timeoutMs) {
    if (await githubDown(ctx)) return GH_OFFLINE
    return (await loginInFile(ctx, platform)) ? ghTimedOut(timeoutMs) : GH_HANGS
  }
  if (probe.code === 0) return null
  if (/- Error: .*\bdial tcp\b/.test(probe.out) || (await githubDown(ctx))) return GH_OFFLINE
  return /account \S+ \((?:default|keyring)\)/.test(probe.out) &&
    !(await desktopUp(ctx)) &&
    !(await keyringOpen(ctx))
    ? KEYRING_LOCKED
    : TOKEN_INVALID
}

// gh-auth: probes gh's sign-in each minute for BOOT_MS after boot or wake and while it fails, else hourly, its last result in tick/gh-auth.json, which ghRead reads so no caller floods a broken gh. While its last probe read the locked keyring (KEYRING_LOCKED or GH_HANGS) and no desktop session is up, it starts no gh that reaches the keyring, since each such start leaks fds in the keyring daemon until gh hangs: it rewrites the result as KEYRING_WAITS with a fresh at, so ghDown stays fresh and the alert stays open (or is posted, when its first post failed), and probes again once the keyring reads open, on Linux gh's login lies in its own file, or a desktop session is up, on the first beat after a boot or wake, or KEYRING_PROBE_MS after its last probe. A last probe that read GH_OFFLINE holds gh back the same way, as a dropped network hides a locked keyring, rewritten as GH_OFFLINE and only while githubDown still says so; where gh can read its login it is probed each minute, since the HEAD can fail alone. The first failure sends one line to Ops' waiter queue and posts one Inbox alert naming the fix, a dropped network's alert only once it has lasted GH_OFFLINE_WAIT_MS since its first probe or the last boot or wake; it stays quiet while gh keeps failing, and once gh reads again says so to Ops and resolves the alert.
export const ghAuth =
  (timeoutMs = GH_TIMEOUT_MS, platform: NodeJS.Platform = process.platform) =>
  async (ctx: Context) => {
    const path = join(ctx.ops, "tick", "gh-auth.json")
    const last = (await readJson(path).catch(() => null)) as GhAuth | null
    const now = ctx.now.getTime()
    const upSince = await readUpSince(ctx.run)
    const booting = now - upSince < BOOT_MS
    if (last?.ok && !last.id && !booting && now - Date.parse(last.at) < HOUR_MS) return
    const at = ctx.now.toISOString()
    const probed = Date.parse(last?.probed ?? last?.at ?? "")
    const waits =
      last?.ok === false &&
      [GH_HANGS, GH_OFFLINE, KEYRING_LOCKED].some((words) => last.reason?.includes(words)) &&
      probed >= upSince &&
      now - probed < KEYRING_PROBE_MS &&
      !(await desktopUp(ctx)) &&
      !(await keyringOpen(ctx)) &&
      !(await loginInFile(ctx, platform))
    const offline = last?.reason === GH_OFFLINE
    const held = waits && (!offline || (await githubDown(ctx)))
    const reason = !held
      ? await ghProbe(ctx, timeoutMs, platform)
      : offline
        ? GH_OFFLINE
        : KEYRING_WAITS
    const alert = last?.id && last.by ? { by: last.by, id: last.id } : null
    const roster = (await readJson(join(ctx.ops, "..", "roster.json")).catch(() => null)) as {
      agents?: unknown
    } | null
    const ops = managerOf(roster?.agents, "ops")
    if (reason === null) {
      await writeAtomic(path, JSON.stringify({ at, ok: true, ...alert }))
      if (last?.ok === false) await queueWaiterLine(ctx, ops, "gh reads GitHub again")
      if (!alert) return
      await resolveOwn(ctx, alert.id, alert.by, "gh reads GitHub again")
      await writeAtomic(path, JSON.stringify({ at, ok: true }))
      return
    }
    const offlineSince = reason === GH_OFFLINE ? (last?.offlineSince ?? at) : undefined
    const failing: GhAuth = {
      at,
      offlineSince,
      ok: false,
      probed: held ? new Date(probed).toISOString() : at,
      reason,
      ...alert,
    }
    await writeAtomic(path, JSON.stringify(failing))
    if (last?.ok !== false) await queueWaiterLine(ctx, ops, `gh cannot read GitHub: ${reason}`)
    if (alert) return
    if (offlineSince && now - Math.max(Date.parse(offlineSince), upSince) < GH_OFFLINE_WAIT_MS)
      return
    const posted = await postAlert(
      ctx,
      `gh cannot read GitHub: ${reason}`,
      "- 🔑 Every gh read waits until gh reads again, and this clears by itself then.",
    )
    await writeAtomic(path, JSON.stringify({ ...failing, ...posted }))
  }

// boot-check: once per boot, never a wake, inside BOOT_MS (bootCheckPass in boot-check.ts): a merge lock and each run-slot lane taken before the boot let go, git fsck on the shared store, a gate-owned worktree's torn object repaired, and every other break two runs show, with each worktree caught mid-commit, one line to Ops' waiter queue and one line to the dispatcher; a check that never finished inside BOOT_MS is one line to each after it.
export const bootCheck =
  (lockRoot?: string, wait = () => Bun.sleep(30_000)) =>
  async (ctx: Context) => {
    const boot = await readBootTime(ctx.run)
    const roster = (await readJson(join(ctx.ops, "..", "roster.json")).catch(() => null)) as {
      agents?: unknown
    } | null
    const ops = managerOf(roster?.agents, "ops")
    await bootCheckPass(ctx, boot, ctx.now.getTime() - boot < BOOT_MS, {
      alert: (title, text) =>
        queueWaiterLine(ctx, dispatcherOf(roster?.agents, 1), `${title}\n${text}`),
      lockRoot: lockRoot ?? lockRootOf(),
      tell: (text) => queueWaiterLine(ctx, ops, text),
      wait,
    })
  }

// Each beat at its old cron, with the target its output goes to.
export const BEATS: Beat[] = [
  { cron: "*/5 * * * *", name: "roll-gate", run: rollGate, to: "ops" },
  { cron: "*/5 * * * *", name: "up", run: up, to: "ops" },
  { cron: "3,18,33,48 * * * *", name: "tick", run: tick, to: "builder, dispatcher, ops" },
  { cron: "7,37 * * * *", name: "sweep", run: sweep, to: "the session's lead, ops, dispatcher" },
  { cron: "*/5 * * * *", name: "auto-end", run: autoEnd(), to: "the session's lead or worker" },
  { cron: "43 * * * *", name: "glm-credits", run: glmCredits, to: "ops/log/glm-credits.log" },
  {
    cron: "21,51 * * * *",
    name: "other-logins",
    run: otherLogins,
    to: "ops/log/account-watch.log",
  },
  { cron: "7 */2 * * *", name: "optimizer-tick", run: words("optimizer tick"), to: "optimizer" },
  { cron: "13 21 * * *", name: "optimizer-daily", run: words("optimizer daily"), to: "optimizer" },
  {
    child: true,
    cron: "0 3 * * *",
    name: "nightly-clean",
    run: nightlyClean(),
    to: "ops/log/nightly-clean.log and the outbox line to ops",
  },
  { cron: "45 3 * * *", name: "machine-record", run: machineRecord(), to: "ops, a line a finding" },
  {
    cron: "*/5 * * * *",
    name: "model-watch",
    run: modelWatch(),
    to: "the Inbox by bun run ask, the dispatcher a line a newer Claude, ops/log/model-watch.log a skipped read",
  },
  { cron: "17 * * * *", name: "trash-purge", run: trashPurge(), to: "ops/log/trash-purge.log" },
  { cron: "*/5 * * * *", name: "canary-pull", run: canaryPull, to: "ops, once a failed pull" },
  { cron: "*/5 * * * *", name: "model-keep", run: modelKeep, to: "ops" },
  {
    cron: "*/5 * * * *",
    name: "relay-watch",
    run: relayWatch,
    to: "ops, then the dispatcher at unstick's escalation, or the dispatcher at once while Ops is down",
  },
  { cron: "*/10 * * * *", name: "guard-probe", run: guardProbe, to: "ops and the dispatcher" },
  { cron: "*/5 * * * *", name: "ext-lock", run: extLock(), to: "ops/log/ext-lock.log" },
  { cron: "*/5 * * * *", name: "hooks-path", run: hooksPath, to: "ops" },
  {
    cron: "* * * * *",
    name: "focus-card",
    run: focusCardBeat,
    to: "the dispatcher, or the Inbox by bun run ask for the owner's own focus",
  },
  { cron: "*/5 * * * *", name: "priority-lapse", run: priorityLapse, to: "ops" },
  { cron: "* * * * *", name: "flow", run: flowBeat, to: "the builder and ops" },
  { cron: "*/5 * * * *", name: "run-slot-hold", run: runSlotHold, to: "ops" },
  {
    cron: "* * * * *",
    name: "bot-rooms",
    run: botRooms(),
    to: "the dispatcher, a line a new comment in a bot's room; ops, once a room that fails",
  },
  { cron: "* * * * *", name: "gh-auth", run: ghAuth(), to: "ops and the Inbox, once a failure" },
  { cron: "53 * * * *", name: "gh-spend", run: ghSpend(), to: "ops/log/gh-spend.jsonl" },
  {
    cron: "*/5 * * * *",
    name: "pr-board",
    run: prBoard,
    to: "the Inbox card prBoard.card names, ops on a second failure in a row",
  },
  {
    cron: "*/5 * * * *",
    name: "copy-keeper",
    run: copyKeeper,
    to: "ops, once a copy that moved or stays behind",
  },
  {
    cron: "* * * * *",
    name: "boot-check",
    run: bootCheck(),
    to: "ops, and the dispatcher for a break it leaves",
  },
  {
    cron: "* * * * *",
    name: "dashboard-watch",
    run: dashboardWatch,
    to: "ops and a macOS banner",
  },
]

// The minute a beat last started, so a cycle that lands twice in one minute starts it once, and a beat still running is not started again.
const minuteOf = (at: Date): string => `${at.toDateString()} ${at.getHours()}:${at.getMinutes()}`

const isoMinute = (at: Date): string => `${at.toISOString().slice(0, 16)}:00Z`

// Where a job keeps each daily beat's last start, beside its heartbeat but in a folder of its own, since `<ops>/<job>.json` is the heartbeat every reader looks up.
export const lastRunPath = (ops: string, job: string) => join(ops, "last-run", `${job}.json`)

// The minute a daily cron (one minute and one hour, every day) last named at or before now, in machine wall time as cronMatches reads it; null for every other cron, which never catches up.
export const lastDue = (cron: string, now: Date): Date | null => {
  const m = /^(\d+) (\d+) \* \* \*$/.exec(cron.trim())
  if (!m) return null
  const due = new Date(now)
  due.setHours(Number(m[2]), Number(m[1]), 0, 0)
  if (due > now) due.setDate(due.getDate() - 1)
  return due
}

const readLast = (path?: string): Map<string, string> => {
  if (!path) return new Map()
  try {
    return new Map(Object.entries(JSON.parse(readFileSync(path, "utf8")) as Record<string, string>))
  } catch {
    return new Map()
  }
}

// last holds each daily beat's last start as an ISO minute, read from path at the start and written there once a cycle that starts one, each write chained after the last on kept, so a daily beat whose minute passed while the job was down or the Mac slept runs once at the next tick; with no path it lives in memory alone.
export type Runner = {
  failures: Map<string, string>
  held: Map<string, string>
  kept: Promise<void>
  last: Map<string, string>
  log: (line: string) => void
  path?: string
  running: Set<string>
  started: Map<string, string>
  unsent: Map<string, Unsent[]>
}
export const runner = ({
  log = console.log,
  path,
}: { log?: (line: string) => void; path?: string } = {}): Runner => ({
  failures: new Map(),
  held: new Map(),
  kept: Promise.resolve(),
  last: readLast(path),
  log,
  path,
  running: new Set(),
  started: new Map(),
  unsent: new Map(),
})

// A daily beat's missed minute: its last due minute, when its kept last start is older and that minute is not now; never for a beat with no kept start, so a first start runs nothing.
const missedOf = (b: Beat, state: Runner, now: Date): Date | null => {
  const kept = state.last.get(b.name)
  const due = lastDue(b.cron, now)
  if (!kept || !due || cronMatches(b.cron, now)) return null
  return Date.parse(kept) < due.getTime() ? due : null
}

export type Unsent = { text: string; to: string }
// The line --once --relay prints a child's lines on, for the job to send
export const CHILD_LINES = "ops-tick: lines "
type ChildLine = Unsent & { again?: boolean }

// The beat's context with a send that never throws: a failed send is named in failed and reads false, so the beat goes on and nothing it marks as told is lost, and is kept in unsent for the beat's next run unless the beat finds it again itself (again), so a line whose words change each run goes out once, as it reads then; each line is tried once a run, so a line still failing stays one copy in unsent.
export const guard = (ctx: Context, failed: string[], unsent: Unsent[] = []): Context => {
  const tried = new Map<string, Promise<boolean>>()
  const attempt = async (to: string, text: string, again?: boolean) => {
    try {
      return await ctx.send(to, text, again)
    } catch (err) {
      failed.push(`send to ${to} failed: ${err instanceof Error ? err.message : String(err)}`)
      if (!again) unsent.push({ text, to })
      return false
    }
  }
  return {
    ...ctx,
    send: (to, text, again) => {
      const key = `${to}\n${text}`
      const known = tried.get(key)
      if (known) return known
      const result = attempt(to, text, again)
      tried.set(key, result)
      return result
    },
  }
}

// A beat's hold-until skip: <ops>/<beat name>-hold-until holds a future ISO time and while one stands the beat is skipped, not put off, marked as started and a daily beat's last start too, so a lift never runs it late; the sweep beat reads no such file, since ops/sweep-hold-until already holds the sweep watch's quiet. The skip logs one line per hold, and a new time in the file logs again, the last logged hold kept in held.
const beatHold = (b: Beat, ctx: Context, state: Runner, minute: string): boolean => {
  if (b.name === "sweep") return false
  const file = join(ctx.ops, `${b.name}-hold-until`)
  const until = readHoldUntil(file, ctx.now)
  if (!until) return false
  state.started.set(b.name, minute)
  if (lastDue(b.cron, ctx.now)) state.last.set(b.name, isoMinute(ctx.now))
  const iso = until.toISOString()
  if (state.held.get(b.name) !== iso) {
    state.held.set(b.name, iso)
    state.log(`${b.name} held by ${file} until ${iso}; skipped`)
  }
  return true
}

const CHILD_MS = 6 * 3_600_000

// A child beat's run: cli.ts --once --relay in its own process, its lines sent here as any beat's, past the seat check and kept when a send fails.
const runChild = async (name: string, ctx: Context) => {
  const ran = await ctx.run(
    [process.execPath, join(import.meta.dir, "cli.ts"), "--once", name, "--relay"],
    CHILD_MS,
  )
  const said = ran.out.split("\n")
  const lines = said.find((l) => l.startsWith(CHILD_LINES))
  if (lines)
    for (const line of JSON.parse(lines.slice(CHILD_LINES.length)) as ChildLine[])
      await ctx.send(line.to, line.text, line.again)
  if (ran.code === 0) return
  const why = said.findLast((l) => l.startsWith(`ops-tick: ${name} `))
  throw new Error(
    why?.slice(`ops-tick: ${name} `.length) ??
      `the child exited ${ran.code} with no reason, as one stopped at its ${CHILD_MS / 3_600_000} hour limit does`,
  )
}

// One beat run by hand, or for the job that started it (relay), which sends the lines this prints instead: the lines to print and the exit code, a throw named as any failure is.
export const once = async (b: Beat, ctx: Context, relay = false) => {
  const failed: string[] = []
  const lines: ChildLine[] = []
  const send: Context["send"] = async (to, text, again) => {
    lines.push({ again, text, to })
    return true
  }
  try {
    await b.run(guard(relay ? { ...ctx, send } : ctx, failed))
  } catch (err) {
    failed.push(err instanceof Error ? err.message : String(err))
  }
  return {
    code: failed.length ? 1 : 0,
    said: [
      ...(lines.length ? [`${CHILD_LINES}${JSON.stringify(lines)}`] : []),
      `ops-tick: ${b.name} ${failed.length ? failed.join("; ").replace(/\s+/g, " ") : "ran"}`,
    ],
  }
}

// Starts every beat due this minute, and each daily beat whose minute passed unseen (missedOf), each on its own so a slow one holds no other, a child beat in a process of its own so its synchronous reads hold none either; a beat whose hold-until file stands is skipped this minute, not put off; a beat that throws or fails a send is kept by name until it next runs clean.
export function cycle(ctx: Context, state: Runner, beats: Beat[] = BEATS): Promise<void>[] {
  const minute = minuteOf(ctx.now)
  let keeps = false
  const starting = beats.flatMap((b) => {
    const missed = missedOf(b, state, ctx.now)
    const due = cronMatches(b.cron, ctx.now) || missed
    if (!due || state.started.get(b.name) === minute || state.running.has(b.name)) return []
    if (beatHold(b, ctx, state, minute)) {
      if (lastDue(b.cron, ctx.now)) keeps = true
      return []
    }
    return [{ b, missed }]
  })
  // every starting beat's minute is set before the one write, and each write waits for the last and reads last as it then stands, so a later write never loses to an earlier one
  for (const { b } of starting) {
    state.started.set(b.name, minute)
    state.running.add(b.name)
    if (lastDue(b.cron, ctx.now)) {
      state.last.set(b.name, isoMinute(ctx.now))
      keeps = true
    }
  }
  const path = state.path
  if (keeps && path)
    state.kept = state.kept
      .then(() => writeAtomic(path, JSON.stringify(Object.fromEntries(state.last))))
      .catch((err) => state.log(`last-run not kept: ${err instanceof Error ? err.message : err}`))
  const kept = state.kept
  return starting.map(async ({ b, missed }) => {
    await kept
    if (missed)
      state.log(`${b.name} catches up the run it missed at ${missed.toISOString().slice(0, 16)}Z`)
    const failed: string[] = []
    const unsent: Unsent[] = []
    const guarded = guard(seated(ctx), failed, unsent)
    try {
      for (const line of state.unsent.get(b.name) ?? []) await guarded.send(line.to, line.text)
      await (b.child ? runChild(b.name, guarded) : b.run(guarded))
      if (failed.length) state.failures.set(b.name, failed.join("; "))
      else state.failures.delete(b.name)
    } catch (err) {
      state.failures.set(b.name, err instanceof Error ? err.message : String(err))
    } finally {
      state.unsent.set(b.name, unsent)
      state.running.delete(b.name)
    }
  })
}

// The beat's result: ok, or each beat that failed and why.
export const resultOf = (state: Runner): string =>
  state.failures.size
    ? [...state.failures].map(([name, why]) => `${name}: ${why}`).join("; ")
    : "ok"

// The heartbeat api/hono/src/lib/dashboard/ops.ts reads; ops-sweep's opsDown reads extra, a state that passes by itself and since when, and ops-mac-tunnel reads its own at a start.
export const beat = (
  path: string,
  startedAt: Date,
  now: Date,
  lastResult: string,
  job = "ops-tick",
  extra: { settling?: boolean; settlingSince?: string } = {},
) =>
  writeAtomic(
    path,
    `${JSON.stringify({
      cycleSeconds: CYCLE_SECONDS,
      job,
      lastBeatAt: now.toISOString(),
      lastResult,
      pid: process.pid,
      startedAt: startedAt.toISOString(),
      ...extra,
    })}\n`,
  )
