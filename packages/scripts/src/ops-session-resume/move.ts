import { appendFile, mkdir, readdir, stat, unlink } from "node:fs/promises"
import { join } from "node:path"

import {
  factoryRoleOf,
  type HostedMove,
  hostedMovePath,
  managerOf,
  placedKindOf,
  SDK_PROBE,
} from "@packages/config/kinds"
import { sessionStateDir } from "@packages/config/session-state"
import { dataDirOf } from "@packages/env/data-dir"
import {
  accountKey,
  accountSettings,
  accountsOf,
  readPin,
  readPolicy,
  ruleSettings,
  type Settings,
} from "@packages/settings"

import { ownerTime } from "../../../../api/hono/src/lib/dashboard/ask-clock"
import { loadNames } from "../../../../scripts/hooks/role"
import { writeAtomic } from "../write-atomic"
import { type LiveSession, opsDirOf, records, rosterAgents } from "./resume"
import { readSides, sidesPath } from "./sides"

// The account move (issue 3468): when a usage limit holds an account, every factory session on it moves to the next account in usage.accounts' order with room, by spawn.sh close and its resume record's resume on that account, so no session waits for a reset another account could spare. A pinned kind (usage.pinnedKinds, the dispatcher by default) sits on the account the other sessions do not use while that one has room and answers a call, or on the start policy's account (usage.startPolicy) while one stands, moving there only off a held account, and the Assistant, run on the owner's own pick, gets one Inbox decision instead.

// A hold that lifts sooner than this moves nothing: the carry-on line at its reset costs less than a close and a resume.
export const MOVE_MIN_MS = 10 * 60_000

// The job's own start file, which spawn.sh's --priority reads (a JSON object with no session key passes any start, so any --priority start passes on it while it stands), standing only while a pass resumes, so no start after the pass passes a gate on it.
export const PRIORITY_MOVE = "priority-move.json"

// One live session: the account it runs on, whether it is a composer session, moved by the owner's Inbox button alone, and whether its kind is one usage.pinnedKinds names.
export type Mover = { account: string; composer: boolean; name: string; pinned?: boolean }
// One piece of evidence that a usage limit holds an account, on the account it was read on: when the limit lifts, or null while that is unknown (ops-unstick's limit screen names no reset).
export type Hold = { account: string; until: string | null }
// One account in usage.accounts' order: whether a start fits on it now, and while its reading holds it at a limit, when that lifts.
export type Room = { email: string; fullUntil?: string; room: boolean }
export type Move = { from: string; name: string; to: string }
// Each composer ask the pass posted, keyed `<name> ask <from>` as the ledger keys it: its Inbox id, when it posted, and once the owner answered it, the status the answer left.
export type Asked = Record<string, { answered?: string; at: string; id: string }>
export type MovePlan = {
  asks: Move[]
  checks: Move[]
  moves: Move[]
  sides: { dispatcher?: string; workers?: string }
  waits: { account: string; names: string[]; until: string | null }[]
}
export type Run = (argv: string[], stdin?: string) => Promise<{ code: number; out: string }>

// Pure: what a pass does. An account is held while a hold on it, or its reading's full window, lifts MOVE_MIN_MS or more from now, or names no time; free while it has room and is not held. The workers' side is the start policy's account (startPolicy) while its until is ahead and it is listed and not held; else the one the last pass wrote (prior) while it is listed and not held, so one start more on another account flips nothing; else the account most other sessions sit on once each session on a held account moves, a composer session by an ask, to the free workers' side, else the first free account in order; and the pinned side the start policy's account, else the first free account but the workers' side, else the workers' side: a pinned session moves to it, after a live check, when its own account is held or is the workers' side. With no free account, one wait names every session a held account keeps. Accounts compare in any case.
export function movePlan(
  sessions: Mover[],
  accounts: Room[],
  holds: Hold[],
  now: Date,
  prior?: string,
  startPolicy?: { account: string; until: string } | "",
): MovePlan {
  const lc = (account?: string) => account?.toLowerCase()
  const line = now.getTime() + MOVE_MIN_MS
  const held = new Map<string, number>()
  const hold = (account: string, at: number) => {
    if (at >= line) held.set(lc(account)!, Math.max(held.get(lc(account)!) ?? 0, at))
  }
  for (const account of accounts) hold(account.email, Date.parse(account.fullUntil ?? ""))
  for (const h of holds) hold(h.account, h.until === null ? Infinity : Date.parse(h.until))
  const free = accounts.filter((a) => a.room && !held.has(lc(a.email)!)).map((a) => a.email)
  const kept = accounts.find((a) => lc(a.email) === lc(prior) && !held.has(lc(a.email)!))?.email
  const named =
    startPolicy && now.getTime() < Date.parse(startPolicy.until)
      ? accounts.find((a) => lc(a.email) === lc(startPolicy.account) && !held.has(lc(a.email)!))
          ?.email
      : undefined
  const plan: MovePlan = { asks: [], checks: [], moves: [], sides: {}, waits: [] }
  const waiting = new Map<string, string[]>()
  const wait = (session: Mover) =>
    waiting.set(lc(session.account)!, [...(waiting.get(lc(session.account)!) ?? []), session.name])
  const count = new Map<string, number>()
  for (const session of sessions.filter((s) => !s.pinned)) {
    let where = session.account
    if (held.has(lc(session.account)!)) {
      const to = free.find((a) => lc(a) === lc(named ?? kept)) ?? free[0]
      if (!to) wait(session)
      else {
        const move = { from: lc(session.account)!, name: session.name, to }
        if (session.composer) plan.asks.push(move)
        else (plan.moves.push(move), (where = to))
      }
    }
    count.set(lc(where)!, (count.get(lc(where)!) ?? 0) + 1)
  }
  const most = Math.max(0, ...accounts.map((a) => count.get(lc(a.email)!) ?? 0))
  const workers =
    named ??
    kept ??
    (most ? accounts.find((a) => count.get(lc(a.email)!) === most)?.email : undefined)
  const dispatcher =
    named ?? free.find((a) => lc(a) !== lc(workers)) ?? free.find((a) => lc(a) === lc(workers))
  plan.sides = { ...(dispatcher ? { dispatcher } : {}), ...(workers ? { workers } : {}) }
  for (const session of sessions.filter((s) => s.pinned)) {
    const isHeld = held.has(lc(session.account)!)
    if (!isHeld && lc(session.account) !== lc(workers)) continue
    if (!dispatcher) {
      if (isHeld) wait(session)
      continue
    }
    if (lc(dispatcher) !== lc(session.account))
      plan.checks.push({ from: lc(session.account)!, name: session.name, to: dispatcher })
  }
  for (const [account, names] of waiting) {
    const until = held.get(account)!
    plan.waits.push({
      account,
      names,
      until: Number.isFinite(until) ? new Date(until).toISOString() : null,
    })
  }
  return plan
}

// Each pinned move runs only once its new account answers a real 1-token call, so a reading that shows room on an account that still refuses calls keeps the session where it is.
export async function checked(
  checks: Move[],
  answers: (email: string) => Promise<boolean>,
): Promise<{ lines: string[]; moves: Move[] }> {
  const got: { lines: string[]; moves: Move[] } = { lines: [], moves: [] }
  for (const check of checks)
    if (await answers(check.to)) got.moves.push(check)
    else
      got.lines.push(
        `${check.name} stays on ${check.from}: ${check.to} did not answer a 1-token call`,
      )
  return got
}

// Each ask posted minutes or more ago whose card is still open moves anyway, by the same close and resume Approve runs, so a session never waits on an owner who is away; the hosted session (SDK_PROBE) moves on an Approve too, at once, since only the API restarts it; a card answered any other way, Deny included, keeps its own path, its status kept so a later pass reads it no more, and a session with no resume record keeps waiting on its card, since a move would start it with no conversation.
export async function askedMoves(
  asks: Move[],
  asked: Asked,
  now: Date,
  minutes: number,
  resumable: (name: string) => boolean,
  status: (id: string) => Promise<string | undefined>,
): Promise<{ asked: Asked; moves: Move[] }> {
  const got: { asked: Asked; moves: Move[] } = { asked: { ...asked }, moves: [] }
  for (const ask of asks) {
    const key = askKey(ask)
    const posted = got.asked[key]
    if (!posted || posted.answered || !resumable(ask.name)) continue
    const young = now.getTime() - Date.parse(posted.at) < minutes * 60_000
    // the hosted session's card is read before its line, since its Approve moves it at once: only the API can restart it
    if (young && ask.name !== SDK_PROBE) continue
    const state = await status(posted.id)
    if ((state === "open" && !young) || (ask.name === SDK_PROBE && state === "approved"))
      got.moves.push(ask)
    else if (state && state !== "open") got.asked[key] = { ...posted, answered: state }
  }
  return got
}

const askKey = (ask: Move): string => `${ask.name} ask ${ask.from}`

// Pure: whether a pass plans a live session, by its name and roster kind: every factory session but a probe, and the hosted session (SDK_PROBE), which reads as a probe but moves through the API.
export const plannedName = (name: string, kind: unknown): boolean =>
  name === SDK_PROBE || !["", "probe"].includes(factoryRoleOf(name, kind))

// Pure: the due moves a pass runs by spawn.sh, and the request its hosted session's move writes in place of a close and a resume, since that session has no resume record: the API restarts it on `to` (moveHosted in sdk.ts). A card the move file already names gets no second request, whether it is open, done or failed, so a failed move is told once and waits on the owner.
export function hostedRequest(
  due: Move[],
  asked: Asked,
  file: HostedMove | null,
  now: Date,
): { moves: Move[]; request: HostedMove | null } {
  const moves = due.filter((move) => move.name !== SDK_PROBE)
  const move = due.find((m) => m.name === SDK_PROBE)
  const id = move && asked[askKey(move)]?.id
  if (!move || !id || file?.id === id) return { moves, request: null }
  const request: HostedMove = { at: now.toISOString(), from: move.from, id, to: move.to }
  return { moves, request: file?.account ? { account: file.account, ...request } : request }
}

// Pure: the ask call that closes a done move's card: an open one is settled, its note saying whether the API moved the session (the file's account is then `to`) or found it no longer on `from`; an Approve, a go, is acked with --no-link and that note, and a card answered any other way, a Deny after the request included, with a bare ack, since settle takes an open card alone.
export const hostedSettle = (
  move: HostedMove & { id: string },
  state: string | undefined,
  minutes: number,
): string[] => {
  const moved = move.to !== undefined && move.account?.toLowerCase() === move.to.toLowerCase()
  const notMoved = `Not moved: ${SDK_PROBE} no longer ran on ${move.from} when its move came due.`
  // an Approve is a go, which ack closes only with where it landed, here no link and the move's note
  if (state === "approved")
    return [
      "ack",
      move.id,
      "--no-link",
      moved ? `Moved to ${move.to} on the Approve, conversation kept.` : notMoved,
    ]
  if (state !== undefined && state !== "open") return ["ack", move.id]
  const note = moved
    ? `No answer in ${minutes} minutes: moved to ${move.to}, conversation kept.`
    : notMoved
  return ["settle", move.id, "--note", note]
}

// A done move's card closed once, whatever the call gives: the file loses its id and the ask is marked answered, so no later pass requests the move again or closes the card twice; failed is the line for Ops when the call failed.
export async function closeHosted(
  move: HostedMove & { id: string },
  asked: Asked,
  minutes: number,
  ask: (...words: string[]) => Promise<{ code: number; out: string }>,
): Promise<{ asked: Asked; failed?: string; file: HostedMove }> {
  const state = askState((await ask("get", move.id)).out)
  const closed = await ask(...hostedSettle(move, state, minutes))
  const key = askKey({ from: move.from ?? "", name: SDK_PROBE, to: move.to ?? "" })
  const next =
    asked[key]?.id === move.id ? { ...asked, [key]: { ...asked[key]!, answered: "closed" } } : asked
  const file: HostedMove = { ...move }
  delete file.id
  if (closed.code === 0) return { asked: next, file }
  return {
    asked: next,
    failed: `Inbox ${move.id} for ${SDK_PROBE}'s move not closed after the move: ${lastLine(closed.out)}`,
    file,
  }
}

// Pure: a card's state from `ask get`'s output, the item's JSON and then any line on stderr: its status, but the answer's choice on a card still open that holds one, since a reply in chat (`re #iN`) leaves it open with choice "replied" and is the owner's answer; undefined when it holds no item.
export const askState = (out: string): string | undefined => {
  try {
    const item = JSON.parse(out.slice(0, out.lastIndexOf("\n}") + 2)) as {
      answer?: { choice?: string } | null
      status?: string
    }
    return item.status === "open" && item.answer?.choice ? item.answer.choice : item.status
  } catch {
    return undefined
  }
}

// Pure: the resume a move runs, from a session's spawn.sh resume record: its exec line, which keeps its model, effort and PRs, with its account swapped for `to` and --priority added; a checker's keeps no model, since spawn.sh runs it on models.checker alone and refuses any other; null for a record with no exec line or an account that is no plain email.
export function resumeCommand(record: string, to: string, checker: boolean): string | null {
  const exec = record.split("\n").find((l) => l.startsWith("exec "))
  if (!exec || !/^[\w.+-]+@[\w.-]+$/.test(to)) return null
  let words = exec.slice("exec ".length).replace(/ --account \S+/g, "")
  if (checker) words = words.replace(/ --model \S+/, "")
  return `${words} --account '${to}' --priority`
}

// The API error a turn ends on when the account's organisation refuses its Claude subscription (a plan past due, or access turned off): it never resets by itself, so the account is held with no end (PG-3980).
export const REFUSED = "oauth_org_not_allowed"

// How long an account a refusal held stays held after the refusal, so a session moved off it is not moved back by the next refusal on its new account.
export const REFUSED_MS = 60 * 60_000

// Pure: the holds a pass reads, each on the account its evidence was read on, so a move's new account is never held by what the session saw before it: a session's usage-limit record on its account now, and its refused record (REFUSED) with no end, each dropped when it predates the session's latest start or resume (its resume record's write), and ops-unstick's limit screen (kind usage-limit; a usage-limit-stuck line shows past its reset, so it holds nothing) on the account unstick read with it.
export function holdsOf(
  limits: { at: string; name: string; resetsAt: string | null }[],
  screens: { account?: string; kind?: string }[],
  accountOf: Map<string, { account: string; resumedAt: number }>,
): Hold[] {
  const holds: Hold[] = []
  for (const limit of limits) {
    const session = accountOf.get(limit.name)
    if (session && Date.parse(limit.at) >= session.resumedAt)
      holds.push({ account: session.account, until: limit.resetsAt })
  }
  for (const screen of screens)
    if (screen.account && screen.kind === "usage-limit")
      holds.push({ account: screen.account, until: null })
  return holds
}

// Each move closes the session, then resumes it on its new account, the job's priority file standing from the first resume until the last has run and lifted at the end of every live pass, so one a killed pass left stands no longer than the next; one line a move, or with dryRun the close and resume lines it would run, with no file written or removed.
export async function runMoves(
  moves: Move[],
  deps: {
    checker: (name: string) => boolean
    data: string
    dryRun: boolean
    marked?: (name: string) => boolean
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
      const resume = resumeCommand(
        await deps.record(move.name).catch(() => ""),
        move.to,
        deps.checker(move.name),
      )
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
      if (resumed.code !== 0) {
        out.push(
          `move of ${move.name} to ${move.to} failed: ${lastLine(resumed.out)}; it is closed, so resume it with: ${resume}`,
        )
        continue
      }
      // spawn.sh's line for a session whose record named a model models.claude no longer lists, so it came back on another
      const fell = resumed.out.split("\n").find((l) => l.includes("models.claude no longer lists"))
      out.push(`moved ${move.name} to ${move.to}${fell ? `; ${fell}` : ""}`)
      // the resume's --priority marks its row, which the sessions gate leaves out of its count, so a row the mark was not on before the move has it cleared
      if (deps.marked?.(move.name)) continue
      const roster = join(deps.repo, "scripts", "roster.ts")
      const cleared = await deps.run(["bun", roster, "set", move.name, "priority="])
      if (cleared.code !== 0)
        out.push(
          `move of ${move.name} to ${move.to} left its row marked priority=1, so the sessions cap leaves it out: ${lastLine(cleared.out)}; clear it with: bun ${roster} set ${move.name} priority=`,
        )
    }
  } finally {
    if (!deps.dryRun) await unlink(priority).catch(() => {})
  }
  return out
}

// Pure: the move lines a pass tells the Builder, each moved line, and a failed or skipped one once a hold, keyed `<name> move <to>` in the ledger as a wait is.
export function movesToTell(
  lines: string[],
  told: Set<string>,
): { keys: string[]; tell: string[] } {
  const keys: string[] = []
  const tell: string[] = []
  for (const line of lines) {
    const missed = /^move of (\S+) to (\S+) /.exec(line)
    const key = missed && `${missed[1]} move ${missed[2]}`
    if (key) keys.push(key)
    if (!key || !told.has(key)) tell.push(line)
  }
  return { keys, tell }
}

// Pure: the waits a pass tells Ops, by their place in the list, once a hold. One hold is one account held for one cause (a limit, or an account gone or refused) until its reset passes; a later reset is a new hold. One that names no reset, as a limit screen's, ends once no pass has read it for MOVE_MIN_MS, and a reset read after it is the same hold's. The keys, `<account> wait <cause> <reset|seen> <when it ends>`, are every hold still standing, so a pass that plans no wait for one keeps it told.
export function waitsToTell(
  waits: { account: string; cause?: "gone" | "refused"; until: string | null }[],
  told: Set<string>,
  now: Date,
): { keys: string[]; tell: number[] } {
  const holds = new Map<string, { end: number; reset: boolean }>()
  for (const key of told) {
    const [account, step, cause, kind, ends] = key.split(" ")
    const end = Date.parse(ends ?? "")
    if (step === "wait" && end > now.getTime())
      holds.set(`${account} wait ${cause}`, { end, reset: kind === "reset" })
  }
  const tell: number[] = []
  for (const [i, wait] of waits.entries()) {
    const id = `${wait.account} wait ${wait.cause ?? "limit"}`
    const prior = holds.get(id)
    const reset = wait.until === null ? undefined : Date.parse(wait.until)
    const later = prior?.reset && reset !== undefined && reset > prior.end
    if (!prior || later) tell.push(i)
    if (prior?.reset && !later) continue
    holds.set(id, { end: reset ?? now.getTime() + MOVE_MIN_MS, reset: reset !== undefined })
  }
  const keys = [...holds].map(
    ([id, { end, reset }]) => `${id} ${reset ? "reset" : "seen"} ${new Date(end).toISOString()}`,
  )
  return { keys, tell }
}

const lastLine = (text: string): string => text.trim().split("\n").at(-1) ?? "no output"

const spawnRun: Run = async (argv, stdin) => {
  const proc = Bun.spawn(argv, {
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

// The live check before a pinned move: one 1-token call as the account's own seat token, the call scripts/ops/usage/run.py's probe makes (PLAYGROUND_PROBE_URL stands in for its endpoint); true only on a 2xx reply. The token goes from the Keychain into the request header and nowhere else.
const answersOf =
  (service: string, model: string) =>
  async (email: string): Promise<boolean> => {
    const proc = Bun.spawn(
      ["security", "find-generic-password", "-s", service, "-a", email, "-w"],
      {
        stderr: "ignore",
        stdout: "pipe",
        timeout: 15_000,
      },
    )
    const token = (await new Response(proc.stdout).text()).trim()
    if ((await proc.exited) !== 0 || !token) return false
    const reply = await fetch(
      process.env.PLAYGROUND_PROBE_URL || "https://api.anthropic.com/v1/messages",
      {
        body: JSON.stringify({
          max_tokens: 1,
          messages: [{ content: "hi", role: "user" }],
          model,
          system: "You are Claude Code, Anthropic's official CLI for Claude.",
        }),
        headers: {
          "anthropic-beta": "oauth-2025-04-20,claude-code-20250219",
          "anthropic-version": "2023-06-01",
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        method: "POST",
        signal: AbortSignal.timeout(30_000),
      },
    ).catch(() => null)
    return reply?.ok ?? false
  }

type Reading = {
  account?: string
  rate_limits?: Record<string, { resets_at?: number; used_percentage?: number } | undefined>
  storedLogin?: { account?: string }
  writtenAt?: string
}

// Each account's room from its newest usage file (usage.json, usage-<name>.json): room while it was written in the last hour, spawn.sh's line for another login's file, and no window reads atPercent or over before its reset, and none while usage.accounts parks it; fullUntil, the latest reset of a window at atPercent or over.
export function roomOf(
  rows: { email: string; parkedUntil?: string }[],
  readings: Reading[],
  now: Date,
  atPercent = 100,
): Room[] {
  return rows.map((row) => {
    const newest = readings
      .filter((r) => r.account?.toLowerCase() === row.email.toLowerCase())
      .toSorted((a, b) => String(b.writtenAt).localeCompare(String(a.writtenAt)))[0]
    const full = Object.values(newest?.rate_limits ?? {})
      .filter(
        (w) => (w?.used_percentage ?? 0) >= atPercent && (w?.resets_at ?? 0) * 1000 > now.getTime(),
      )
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

const RECORD_ACCOUNT = [/^# account: (\S+)/m, / --account (\S+)/]

// Pure: a resume record with the account lines naming an account usage.accounts no longer lists dropped, so its resume picks a held login as a bare start does (PG-3980); null when it names none. `held` holds each row's email or GLM label, lowercased.
export function withoutGone(record: string, held: Set<string>): string | null {
  const named = RECORD_ACCOUNT.map((r) => r.exec(record)?.[1]).filter(
    (account): account is string => !!account && !held.has(account.toLowerCase()),
  )
  if (!named.length) return null
  let text = record
  for (const account of new Set(named))
    text = text
      .split("\n")
      .filter((line) => line !== `# account: ${account}`)
      .join("\n")
      .replaceAll(` --account ${account}`, "")
  return text
}

// Each resume record naming an account usage.accounts no longer lists, nor this machine's own login (`own`), rewritten by withoutGone, but the names in `keep`; nothing while the list holds no Claude row, since a fresh install has nothing to hold against.
async function dropGone(
  dir: string,
  settings: Settings,
  keep: Set<string>,
  own: string | undefined,
): Promise<void> {
  const rows = accountSettings.get(settings, "usage.accounts")
  if (!accountsOf(rows, "claude").length) return
  const held = new Set(rows.map((row) => accountKey(row).toLowerCase()))
  if (own) held.add(own.toLowerCase())
  for (const file of await readdir(dir).catch(() => [] as string[])) {
    if (!file.endsWith(".sh") || keep.has(file.slice(0, -3))) continue
    const path = join(dir, file)
    const text = await Bun.file(path)
      .text()
      .catch(() => "")
    const next = withoutGone(text, held)
    if (next !== null) await writeAtomic(path, next)
  }
}

const COMPOSER_KINDS = new Set(["assistant", "dispatcher"])

// One pass: reads the live sessions, their records, resume records and backend pins, usage.accounts and the usage files, then moves, asks and waits by movePlan. A wait goes to Ops and an ask to the Inbox once a hold, a move's line to the Builder; with dryRun it returns the lines it would run and changes nothing.
export async function moveCycle(options: {
  answers?: (email: string) => Promise<boolean>
  dryRun?: boolean
  live: () => Promise<Map<string, LiveSession>>
  now?: Date
  pane?: string
  repo: string
  run?: Run
}): Promise<string[]> {
  const { now = new Date(), repo } = options
  // the launchd job runs with no HERDR_PANE_ID; a live pass from a pane could close that pane mid-pass, leaving the sessions after it closed
  if (options.pane && !options.dryRun)
    return [
      "account move: a live pass runs only from the launchd job, which has no HERDR_PANE_ID; from a pane, run it with --dry-run",
    ]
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
  if (!rows.length) return []
  const pinnedKinds = accountSettings.get(policy.settings, "usage.pinnedKinds")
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
  // the screens ops-unstick reads, from its state.json while under 3 minutes old, each with the account unstick read it on; holdsOf keeps the usage-limit ones
  const screens: { account?: string; kind?: string }[] = []
  try {
    const state = JSON.parse(await read(join(ops, "unstick", "state.json"))) as {
      blocked?: Record<string, { account?: string; kind?: string }>
      writtenAt?: string
    }
    if (now.getTime() - Date.parse(state.writtenAt ?? "") < 3 * 60_000)
      screens.push(...Object.values(state.blocked ?? {}))
  } catch {}
  const sessions: Mover[] = []
  const resumable = new Set<string>()
  // the hosted session's move file: the account a move put it on, and the request a pass wrote
  const hostedPath = hostedMovePath(data)
  let hosted: HostedMove | null = null
  try {
    hosted = JSON.parse(await read(hostedPath)) as HostedMove
  } catch {}
  const accountOf = new Map<string, { account: string; resumedAt: number }>()
  // the sessions whose record (or the hosted move file) names their account, the only ones a gone account can hold, since a bare one runs on this machine's own login
  const namedAccount = new Set<string>()
  const limits: { at: string; name: string; resetsAt: string }[] = []
  const refusedLimits: { at: string; name: string; resetsAt: null }[] = []
  const refusals = (await records(sessionStateDir(data))).filter(
    (r) => r.state === "failed" && r.reason === REFUSED,
  )
  for (const [sessionId, session] of await options.live()) {
    const { name } = session
    const kind = agents.find((a) => a?.name === name)?.kind
    if (!plannedName(name, kind)) continue
    const pin = readPin(await read(join(data, "backends", name)))
    if (pin && (pin.harness !== "claude-code" || pin.backend !== "claude")) continue
    const path = join(data, "resume", `${name}.sh`)
    const record = await read(path)
    const named =
      name === SDK_PROBE
        ? hosted?.account
        : RECORD_ACCOUNT.map((r) => r.exec(record)?.[1]).find(Boolean)
    const account = named ?? fallback ?? ""
    if (!account) continue
    if (named) namedAccount.add(name)
    accountOf.set(name, { account, resumedAt: (await stat(path).catch(() => null))?.mtimeMs ?? 0 })
    for (const r of limited)
      if (r.sessionId === sessionId) limits.push({ at: r.at, name, resetsAt: r.resetsAt! })
    for (const r of refusals)
      if (r.sessionId === sessionId) refusedLimits.push({ at: r.at, name, resetsAt: null })
    const placed = placedKindOf(name, kind) ?? ""
    const pinned = pinnedKinds.includes(placed)
    if (name === SDK_PROBE || /^exec /m.test(record)) resumable.add(name)
    sessions.push({
      account,
      composer: !pinned && (COMPOSER_KINDS.has(placed) || !/^exec /m.test(record)),
      name,
      pinned,
    })
  }
  // an account usage.accounts no longer lists is gone, so a session on it is held there with no end, and a refused account stays held REFUSED_MS past its refusal (refused.json)
  const listed = new Set(rows.map((row) => row.email.toLowerCase()))
  // this machine's own login (the fallback) is held whether or not a row lists it, as spawn.sh's --account check holds it
  if (fallback) listed.add(fallback.toLowerCase())
  const gone = sessions.filter(
    (s) => namedAccount.has(s.name) && !listed.has(s.account.toLowerCase()),
  )
  const holds = holdsOf(limits, screens, accountOf)
  const refusedPath = join(ops, "session-resume", "refused.json")
  let refused: Record<string, string> = {}
  try {
    refused = JSON.parse((await read(refusedPath)) || "{}") as Record<string, string>
  } catch {}
  for (const hold of holdsOf(refusedLimits, [], accountOf))
    refused[hold.account.toLowerCase()] ??= now.toISOString()
  refused = Object.fromEntries(
    Object.entries(refused).filter(([, at]) => now.getTime() - Date.parse(at) < REFUSED_MS),
  )
  holds.push(
    ...Object.keys(refused).map((account) => ({ account, until: null })),
    ...gone.map((s) => ({ account: s.account, until: null })),
  )
  // one account and nothing on a gone or refused one: there is nowhere to move, as before
  if (rows.length < 2 && !gone.length && !Object.keys(refused).length) {
    if (!options.dryRun) await dropGone(join(data, "resume"), policy.settings, new Set(), fallback)
    return []
  }
  const plan = movePlan(
    sessions,
    roomOf(rows, readings, now, accountSettings.get(policy.settings, "usage.moveAtPercent")),
    holds,
    now,
    (await readSides(ops, now))?.workers,
    accountSettings.get(policy.settings, "usage.startPolicy"),
  )
  // a dry run makes no call, so it prints each pinned move with the check it waits on
  const got = options.dryRun
    ? { lines: [], moves: plan.checks }
    : await checked(
        plan.checks,
        options.answers ??
          answersOf(
            accountSettings.get(policy.settings, "usage.keychainService"),
            accountSettings.get(policy.settings, "models.probe"),
          ),
      )
  const run = options.run ?? spawnRun
  const askCli = (...words: string[]) =>
    run(["bun", "run", "--silent", "--cwd", repo, "ask", ...words])
  const asksPath = join(ops, "session-resume", "asks.json")
  let asked: Asked = {}
  try {
    asked = JSON.parse((await read(asksPath)) || "{}") as Asked
  } catch {}
  const askMinutes = accountSettings.get(policy.settings, "usage.askMoveMinutes")
  // a dry run reads no card, so it moves no ask; get prints the item's JSON on stdout, then any line on stderr
  const due = options.dryRun
    ? { asked, moves: [] }
    : await askedMoves(
        plan.asks,
        asked,
        now,
        askMinutes,
        (name) => resumable.has(name),
        async (id) => askState((await askCli("get", id)).out),
      )
  asked = due.asked
  const split = hostedRequest(due.moves, asked, hosted, now)
  if (split.request) await writeAtomic(hostedPath, `${JSON.stringify(split.request)}\n`)
  const lines = await runMoves([...plan.moves, ...got.moves, ...split.moves], {
    checker: (name) =>
      ["reviewer", "tester"].includes(
        factoryRoleOf(name, agents.find((a) => a?.name === name)?.kind),
      ),
    data,
    dryRun: options.dryRun ?? false,
    marked: (name) => agents.find((a) => a?.name === name)?.priority === "1",
    record: (name) => Bun.file(join(data, "resume", `${name}.sh`)).text(),
    repo,
    run,
  })
  // what holds an account, in the words its ask and its wait say: gone and refused ones never reset
  const goneAccounts = new Set(gone.map((s) => s.account.toLowerCase()))
  const cause = (account: string): "gone" | "refused" | undefined =>
    goneAccounts.has(account.toLowerCase())
      ? "gone"
      : refused[account.toLowerCase()]
        ? "refused"
        : undefined
  const holdWords = {
    gone: "which usage.accounts no longer lists",
    refused: `whose organisation refused its subscription (${REFUSED})`,
  }
  const asks = plan.asks.map((a) => {
    const why = cause(a.from)
    return `${a.name} is on ${a.from}, ${why ? holdWords[why] : "which a usage limit holds"}; ${a.to} has room`
  })
  const waits = plan.waits.map((w) => {
    const why = cause(w.account)
    const head = why
      ? `${w.account}, ${holdWords[why]},`
      : `${w.account} is held ${w.until ? `until ${w.until.replace(/\.\d{3}Z$/, "Z")}` : "by a limit screen"}`
    return `${head} ${why ? "has" : "with"} ${w.names.join(", ")} on it, and no account in usage.accounts has room: ${why ? "each waits for one to have room" : "each waits for its reset"}.`
  })
  if (options.dryRun)
    return [
      ...plan.checks.map((c) => `check: ${c.name} moves to ${c.to} once it answers a 1-token call`),
      ...lines,
      ...asks.map((a) => `ask: ${a}`),
      ...waits.map((w) => `wait: ${w}`),
      `sides: workers ${plan.sides.workers ?? "none"}, pinned ${plan.sides.dispatcher ?? "none"}`,
    ]
  await writeAtomic(sidesPath(ops), `${JSON.stringify({ at: now.toISOString(), ...plan.sides })}\n`)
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
  // a card a move ran past is closed, so it no longer waits on the owner; a settle that fails is told to Ops, since the card then still reads open
  for (const move of due.moves) {
    const done = `moved ${move.name} to ${move.to}`
    if (!lines.some((l) => l === done || l.startsWith(`${done}; `))) continue
    const id = asked[askKey(move)]!.id
    const settled = await askCli(
      "settle",
      id,
      "--note",
      `No answer in ${askMinutes} minutes: moved to ${move.to}, conversation kept.`,
    )
    if (settled.code !== 0)
      await queue(
        managerOf(agents, "ops"),
        `Inbox ${id} for ${move.name}'s move not settled after the move: ${lastLine(settled.out)}`,
      )
  }
  // the hosted session's move: a done one closes its card once, and a failed one is told to Ops once a card
  if (hosted?.id && hosted.done && !options.dryRun) {
    const closed = await closeHosted({ ...hosted, id: hosted.id }, asked, askMinutes, askCli)
    asked = closed.asked
    // a pass that wrote a new request keeps it, so the closed copy of the old file never replaces it
    if (!split.request) await writeAtomic(hostedPath, `${JSON.stringify(closed.file)}\n`)
    if (closed.failed) await queue(managerOf(agents, "ops"), closed.failed)
  }
  if (hosted?.id && hosted.error) {
    const key = `${SDK_PROBE} move ${hosted.id}`
    keep.add(key)
    if (!told.has(key))
      await queue(managerOf(agents, "ops"), `${SDK_PROBE}'s move failed: ${hosted.error}`)
  }
  const missed = movesToTell(lines, told)
  for (const key of missed.keys) keep.add(key)
  for (const line of missed.tell) await queue(managerOf(agents, "builder"), line)
  // a failed check is told to Ops once a target, as a wait is once a hold
  for (const check of plan.checks) {
    const line = got.lines.find((l) => l.startsWith(`${check.name} stays on `))
    if (!line) continue
    const key = `${check.name} check ${check.to}`
    keep.add(key)
    if (!told.has(key)) await queue(managerOf(agents, "ops"), line)
  }
  const held = waitsToTell(
    plan.waits.map((w) => ({ account: w.account, cause: cause(w.account), until: w.until })),
    told,
    now,
  )
  for (const key of held.keys) keep.add(key)
  for (const i of held.tell) await queue(managerOf(agents, "ops"), waits[i]!)
  for (const [i, ask] of plan.asks.entries()) {
    const key = askKey(ask)
    keep.add(key)
    if (told.has(key)) continue
    const posted = await run(
      ["bun", "run", "--silent", "--cwd", repo, "ask", "new"],
      JSON.stringify(
        askCard(
          managerOf(agents, "ops"),
          ask,
          asks[i]!,
          resumable.has(ask.name) ? new Date(now.getTime() + askMinutes * 60_000) : undefined,
          ruleSettings.get(policy.settings, "clock.ownerZone"),
        ),
      ),
    )
    // new prints the item's id alone on its first line, which a later pass reads the answer by
    if (posted.code === 0)
      asked[key] = { at: now.toISOString(), id: posted.out.split("\n")[0]!.trim() }
    // a post that fails is told to Ops once a hold, as a posted one is asked once
    if (posted.code !== 0)
      await queue(
        managerOf(agents, "ops"),
        `Inbox ask for ${ask.name}'s move not posted: ${lastLine(posted.out)}`,
      )
  }
  await writeAtomic(ledgerPath, `${JSON.stringify([...keep])}\n`)
  await writeAtomic(refusedPath, `${JSON.stringify(refused)}\n`)
  // a live session left on a gone account keeps its record, which names where it runs, until a later pass moves it
  const moved = new Set(lines.map((line) => /^moved (\S+) /.exec(line)?.[1]))
  await dropGone(
    join(data, "resume"),
    policy.settings,
    new Set(gone.filter((s) => !moved.has(s.name)).map((s) => s.name)),
    fallback,
  )
  await writeAtomic(
    asksPath,
    `${JSON.stringify(Object.fromEntries(Object.entries(asked).filter(([key]) => keep.has(key))))}\n`,
  )
  return lines
}

// The one Inbox decision for a composer session: Approve goes to Ops, which runs the same close and resume on the account with room, and no answer by moveAt runs it anyway, while the hosted session's Approve and no answer both go to the API's restart, a session with no resume record given no moveAt since it waits on its card; checked names what depends on the session.
export const askCard = (
  ops: string,
  ask: Move,
  line: string,
  moveAt: Date | undefined,
  zone: string,
) => ({
  from: ops,
  kind: "decision",
  preview: {
    checked: `${ask.name}'s conversation and its background tasks; the resume keeps the conversation`,
    deny: "Leave it on its reset",
    options: [{ label: `Move ${ask.name} to ${ask.to}` }],
    text: `${line}.${moveAt ? ` No answer by ${ownerTime(moveAt, zone)} moves it anyway, conversation kept.` : ""}\n\n- 🔁 Approve: ${ask.name === SDK_PROBE ? `the Dashboard restarts ${ask.name} on ${ask.to} at once` : `Ops closes ${ask.name} and resumes it on ${ask.to}`}, its conversation kept.\n- ⏳ Deny: it waits for its reset.`,
    type: "ask",
  },
  title: `Move ${ask.name} to ${ask.to}?`,
})
