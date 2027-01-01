// auto_end.ts: ends a worker, reviewer or tester once its work is done, by SESSIONS.md#end (spawn.sh close, then its roster report), so no finished session sits idle.
// Two callers: ops-tick's auto-end beat every 5 minutes (sweep, over idle_sessions.ts's flags), and pr:merge and the train's land right after a merge (endMerged, over the PR's roster rows).
// Guards: only a worker, reviewer or tester is ever ended, never a manager, the dispatcher, a runner, the optimizer or a probe; it must be not busy for 10+ minutes (a reviewer or tester whose own PRs are all merged or closed once it reads `idle`), and a worker not in `shell`, since its background task is a step of its chore; uncommitted or unpushed work in a worktree it used keeps it open, told to its lead.
// After a close, each worktree the session used is cleaned (cleanWorktree): its dev stack stopped, the worktree moved to the trash, its containers and branch removed, or kept with the reason; a checker's end cleans the other kind's clones of its PR an earlier end kept the same way, once no other live checker row names that PR as its pr, or, until that PR reads merged or closed, in its prs.
// Then its leftovers go to the trash too: its scratch and scratchpad folders, its own settings files and its temp folders. Every move is charged to the ended session under safe-delete's cap of 3 a minute, and a move past the cap is carried to the next auto-end beat, as is a scratch or scratchpad folder a process still uses, for a day.
// Every end and every refusal is one line for its lead, but an idle checker's end is for its live worker; it signals nothing itself but through bun run dev:stop, which signals only the process groups that worktree's stack recorded.

import {
  existsSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
} from "node:fs"
import { appendFile, mkdir } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, dirname, isAbsolute, join, resolve } from "node:path"

import { recordPath } from "../../../api/hono/src/lib/dev/stop"
import { kindOf, managerKindOfName } from "../../../packages/config/src/kinds"
import { configDirOf, dataDir } from "../../../packages/env/src/data-dir"
import {
  ownSettings,
  type Proc,
  SCRATCH_DIRS,
  scratchHolder,
} from "../../../packages/safe-delete/src/index"
import { readSides } from "../../../packages/scripts/src/ops-session-resume/sides"
import {
  freedOf,
  ownPrOf,
  type PrRead,
  type RmDeps,
} from "../../../packages/scripts/src/playground/rm"
import { type Env, GIT_TAKES, lex, marked, parseFlags, run, type Word } from "../../hooks/shell"
import { heldWord, namings, steadyNames } from "../../hooks/steady"
import STATUSES from "../../roster-statuses.json"
import {
  type CollectInput,
  collect,
  liveInput,
  liveSessions,
  onNextBranch,
  type Row,
  sessionPrs,
  workerOf,
} from "./idle_sessions"

export const QUIET_MINUTES = 10

const ENDABLE = new Set(["reviewer", "tester", "worker"])

// A roster status that already reads finished, so the row is left as it is.
const FINISHED = new Set(["closed", "done", "ended", "merged", "parked", "paused"])

export type Target = {
  kind: string | null
  lead?: string
  name: string
  pr?: string
  prs?: string[]
  refs: string[]
  sessionId?: string
  worker?: string
  // the worker has a live session and a roster row that has not finished, so a parked one is not live
  workerLive?: boolean
}

export type Line = { text: string; to: string }

export type EndDeps = {
  // spawn.sh's capacity.jsonl, whose refused worker starts keep a done worker for the next lane
  capacityLog?: string
  carried?: () => Promise<Line[]>
  cleanup?: (target: Target) => Promise<string[]>
  close: (name: string) => Promise<{ ok: boolean; out: string }>
  report: (name: string, text: string) => Promise<void>
  resumeDir?: string
  // the workers' side ops-session-resume last read, which an ended checker resumes on in place of its record's account
  side?: () => Promise<string | undefined>
  unsaved: (target: Target) => Promise<string | null>
}

// The flag that ends a session, or null: a checker that checker-nothing ends is resumed by its worker under the same name on the next push (rounds).
export function endsOn(row: Row): string | null {
  for (const why of row.why) {
    if (/^(?:checker-pr-done|checker-worker-gone|worker-prs-done)\b/.test(why)) return why
    if (why.startsWith("checker-nothing")) return why
  }
  return null
}

// The lead a session's line goes to: its roster lead, else its worker's (resolved by the caller), else the builder seat, or ops for a checker whose worker holds the ops seat.
const leadOf = (lead?: string, worker?: string) =>
  lead ?? (managerKindOfName(worker ?? "") === "ops" ? "ops" : "builder")

// One session ended, its unsaved work checked first; the line for its lead either way, but a checker ended idle tells its worker alone while that worker is live, who resumes it in the folder and by the session id its resume record names, read before the close, on the workers' side while ops-session-resume reads one, else on its record's account.
export async function endOne(target: Target, why: string, deps: EndDeps): Promise<Line[]> {
  const to = leadOf(target.lead, target.worker)
  if (!ENDABLE.has(target.kind ?? ""))
    return [{ text: `Not ended ${target.name} (${why}): a ${target.kind} is never ended`, to }]
  const unsaved = await deps.unsaved(target)
  if (unsaved)
    return [{ text: `Not ended ${target.name} (${why}): ${unsaved}; push it, then close it`, to }]
  const idle = why.startsWith("checker-nothing")
  const record = idle ? await resumeOf(target.name, deps.resumeDir) : null
  const closed = await deps.close(target.name)
  if (!closed.ok)
    return [
      { text: `Not ended ${target.name} (${why}): spawn.sh close refused: ${closed.out}`, to },
    ]
  await deps.report(target.name, `ended automatically: ${why}`)
  const cleaned = deps.cleanup && !idle ? await deps.cleanup(target) : []
  const after = cleaned.length ? `; cleanup: ${cleaned.join("; ")}` : ""
  if (!idle) return [{ text: `Ended ${target.name}: ${why}${after}`, to }]
  const where = deps.resumeDir ? ` at ${join(deps.resumeDir, `${target.name}.sh`)}` : ""
  const missing = !record
    ? ` (no resume record${where}, so fill in its folder and session id)`
    : record.dir
      ? ""
      : ` (its resume record${where} names no folder, so fill in its folder and session id)`
  const { dir = "<dir>", sessionId = "<session id>" } = record ?? {}
  const account = (await deps.side?.()) ?? record?.account
  const text = `Ended ${target.name}: ${why}${after}; resume it on the next push${missing}: "\${PLAYGROUND_REPO:?}/scripts/spawn.sh" resume ${target.name} ${dir} ${sessionId} --force --pr ${target.pr ?? "<PR url>"}${account ? ` --account ${account}` : ""}`
  return [{ text, to: target.worker && target.workerLive ? target.worker : to }]
}

// A worker start refused this recently keeps a done worker, for this long after its last PR closed.
const REFUSED_S = 15 * 60
const KEEP_S = 30 * 60

// A second-precision UTC time, as capacity.jsonl writes its rows' at.
const isoAt = (s: number) => `${new Date(s * 1000).toISOString().slice(0, 19)}Z`

// Pure: whether capacity.jsonl's lines hold a worker start refused at or after since, in epoch seconds.
export const workerRefusedSince = (log: string, since: number): boolean => {
  for (const line of log.split("\n")) {
    let row: { at?: unknown; session?: unknown; verdict?: unknown }
    try {
      row = JSON.parse(line)
    } catch {
      continue
    }
    const { at, session, verdict } = row ?? {}
    if (verdict !== "refused" || typeof at !== "string" || typeof session !== "string") continue
    if (kindOf(session, undefined) === "worker" && Date.parse(at) / 1000 >= since) return true
  }
  return false
}

// Whether deps' capacity.jsonl holds a worker start refused in the REFUSED_S before now; an unreadable log holds none.
const refusing = async (deps: EndDeps, now: number): Promise<boolean> =>
  !!deps.capacityLog &&
  workerRefusedSince(
    await Bun.file(deps.capacityLog)
      .text()
      .catch(() => ""),
    now - REFUSED_S,
  )

// ops-tick's sweep: first each cleanup move an earlier end carried past the cap, then every session idle_sessions.ts flags with a flag that ends it; a worker whose PR closed last unmerged is kept instead, one line asking its lead to reassign or end it, and so is a worker whose PRs are done while capacity.jsonl holds a worker start refused in the last 15 minutes, for 30 minutes after its last PR closed, so the next lane finds it live while the gate refuses a fresh start.
export async function sweep(input: CollectInput, deps: EndDeps): Promise<Line[]> {
  const out: Line[] = deps.carried ? await deps.carried() : []
  for (const row of await collect(input)) {
    const kept = row.why.find((w) => w.startsWith("worker-pr-closed"))
    if (kept) {
      out.push({
        text: `Kept ${row.name}: ${kept}; reassign it or end it`,
        to: leadOf(row.lead, row.worker),
      })
      continue
    }
    const why = endsOn(row)
    if (!why) continue
    // A pr-done end names the PR that decided it: a merge with its sha, a close by number alone.
    const mark = /^(?:checker-pr-done|worker-prs-done)\b/.test(why)
      ? row.sha
        ? `, #${row.donePr} merged as ${row.sha.slice(0, 7)}`
        : why.endsWith("(closed)") && row.donePr
          ? `, #${row.donePr} closed`
          : ""
      : ""
    const done = Date.parse(row.doneAt ?? "") / 1000
    if (
      why.startsWith("worker-prs-done") &&
      input.now - done < KEEP_S &&
      (await refusing(deps, input.now))
    ) {
      out.push({
        text: `Kept ${row.name}: ${why}${mark}; spawn.sh refuses worker starts, so it waits for the next lane until ${isoAt(done + KEEP_S)}; reassign it or end it`,
        to: leadOf(row.lead, row.worker),
      })
      continue
    }
    const worker = row.worker ?? ""
    const workerLive = !!input.sessions[worker] && !FINISHED.has(input.roster[worker]?.status ?? "")
    out.push(...(await endOne({ ...row, workerLive }, `${why}${mark}`, deps)))
  }
  return out
}

// Right after a merge: the PR's worker, reviewer and tester by their roster pr. A worker the roster gave a next task holds no pr of this PR (assign clears it), a live worker whose row names another, unmerged branch stays as in the sweep, and a checker whose worker's row names another PR is left to the sweep, which ends it once its own PRs are all merged or closed, so neither is ended here, nor is one with another of its PRs open, which the sweep then judges, nor one whose roster prs list holds a PR or issue not merged or closed. One with no live session has its row ended; a busy one, one quiet under 10 minutes, a worker in `shell` or a worker while capacity.jsonl holds a worker start refused in the last 15 minutes is left to the sweep, which keeps the last.
export async function endMerged(
  url: string,
  sha: string,
  input: CollectInput,
  deps: EndDeps,
): Promise<Line[]> {
  const pr = await input.prState(url)
  const why = `#${/\/pull\/(\d+)/.exec(url)?.[1]} merged as ${sha.slice(0, 7)}`
  const out: Line[] = []
  for (const r of Object.values(input.roster)) {
    const name = r.name
    if (!name || r.pr !== url || FINISHED.has(r.status ?? "")) continue
    const kind = kindOf(name, r.kind)
    if (!ENDABLE.has(kind ?? "")) continue
    const worker = kind === "worker" ? undefined : workerOf(name, r.worker)
    const next = worker ? input.roster[worker]?.pr : undefined
    if (next && next !== url) continue
    const lead = r.lead ?? (worker ? input.roster[worker]?.lead : undefined)
    const queued = await Promise.all(
      (r.prs ?? []).filter((u) => u !== url).map((u) => input.prState(u)),
    )
    if (queued.some((s) => s === null || (s.state !== "merged" && s.state !== "closed"))) continue
    const d = input.sessions[name]
    if (!d) {
      await deps.report(name, `ended automatically: ${why}, with no live session`)
      out.push({
        text: `Ended ${name}'s row: ${why}, with no live session`,
        to: leadOf(lead, worker),
      })
      continue
    }
    const quiet = (input.now - (d.statusUpdatedAt || d.updatedAt || input.now * 1000) / 1000) / 60
    if (d.status === "busy" || !(quiet >= QUIET_MINUTES)) continue
    if (kind === "worker" && (d.status === "shell" || (await refusing(deps, input.now)))) continue
    if (kind === "worker" && (await onNextBranch(input, name, pr?.ref))) continue
    const others = (await sessionPrs(input, name, worker, d.sessionId)).filter((u) => u !== url)
    const states = await Promise.all(others.map((u) => input.prState(u)))
    // A failed read (null) holds too, as collect holds on it: a rate limit is no proof a PR closed.
    if (states.some((s) => s === null || s.state === "open")) continue
    const target = {
      kind,
      lead,
      name,
      pr: url,
      prs: kind === "worker" ? undefined : r.prs,
      refs: pr?.ref ? [pr.ref] : [],
      sessionId: d.sessionId,
      worker,
    }
    out.push(...(await endOne(target, why, deps)))
  }
  return out
}

const NOT_ENDED = /^Not ended (\S+) \(.*?\): ([\s\S]*)$/

// The lines to send, given how often each session's Not ended reason has been said within a day, counted in path: the first two go as they are, the third as one fault with the count, later ones not at all; every other line passes, and an Ended one clears its session's counts.
export async function faulted(said: Line[], path: string, now: number): Promise<Line[]> {
  const kept: Record<string, { at: number; n: number }> = await Bun.file(path)
    .json()
    .catch(() => ({}))
  for (const [key, { at }] of Object.entries(kept)) if (now - at >= 24 * 60 * 60) delete kept[key]
  const out: Line[] = []
  for (const line of said) {
    const ended = /^Ended (\S+?)(?:'s row)?: /.exec(line.text)?.[1]
    for (const key of Object.keys(kept)) if (key.startsWith(`${ended}: `)) delete kept[key]
    const [, name, reason] = NOT_ENDED.exec(line.text) ?? []
    if (!name) {
      out.push(line)
      continue
    }
    const key = `${name}: ${reason}`
    const n = (kept[key]?.n ?? 0) + 1
    kept[key] = { at: now, n }
    if (n < 3) out.push(line)
    else if (n === 3) out.push({ ...line, text: `Fault, 3 tries with one reason: ${line.text}` })
  }
  await mkdir(dirname(path), { recursive: true })
  await Bun.write(path, JSON.stringify(kept))
  return out
}

export const notEnded = (line: Line) => NOT_ENDED.test(line.text)

// The wiring below is the only code that touches the machine.

const REPO = join(import.meta.dir, "..", "..", "..")

const runIn = async (argv: string[]): Promise<{ code: number; out: string }> => {
  const proc = Bun.spawn(argv, { stderr: "pipe", stdout: "pipe", timeout: 120_000 })
  const [out, err] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ])
  return { code: await proc.exited, out: `${out}${err}`.trim() }
}

const git = async (dir: string, args: string[]) => {
  const { code, out } = await runIn(["git", "-C", dir, ...args])
  return code === 0 ? out : null
}

// One shell word as spawn.sh's printf %q writes it, an escaped space included.
const WORD = String.raw`(?:\\.|[^\s\\])+`

// What a session's resume record names, which spawn.sh writes at every herdr start and resume, or null when there is none: its account line, a login the usage gate picked included, else its --account, as no-headless-login reads it, and its exec line's folder and session id, kept quoted.
async function resumeOf(
  name: string,
  resumeDir?: string,
): Promise<{ account?: string; dir?: string; sessionId?: string } | null> {
  if (!resumeDir) return null
  try {
    const record = await Bun.file(join(resumeDir, `${name}.sh`)).text()
    const exec = new RegExp(`^exec ${WORD} resume ${WORD} (${WORD}) (${WORD})`, "m").exec(record)
    return {
      account: /^# account: (\S+)/m.exec(record)?.[1] ?? /--account (\S+)/.exec(record)?.[1],
      dir: exec?.[1],
      sessionId: exec?.[2],
    }
  } catch {
    return null
  }
}

// The folders a session's transcript ran in, or null when it could not be read.
async function cwdsOf(sessionId: string, projectsDir: string): Promise<string[] | null> {
  const cwds = new Set<string>()
  try {
    for (const rel of new Bun.Glob(`*/${sessionId}.jsonl`).scanSync({ cwd: projectsDir })) {
      const text = await Bun.file(join(projectsDir, rel)).text()
      for (const m of text.matchAll(/"cwd":"((?:[^"\\]|\\.)*)"/g)) cwds.add(JSON.parse(`"${m[1]}"`))
    }
  } catch {
    return null
  }
  return [...cwds]
}

// The managers' shared worktree under a main checkout, where spawn.sh's manager mode starts every manager, so what sits there is no single session's work (a test pins it to spawn.sh's line).
export const LEADS_WORKTREE = ".claude/worktrees/leads"

// The worktrees a session used (holding, for the unsaved check, also a folder it ran in that a make call of its own names): each linked worktree its transcript ran in, but the managers' leads worktree and, given the main checkout, a .claude/worktrees folder a checker only ran in (neither its clone of one of its PRs nor one it made), for a worker each worktree on its PRs' branches, and, given the main checkout, a checker's clones of each PR n of that checkout's in its pr or prs, a reviewer's review-<n> and a tester's test-<n> and test-<n>-before, which no cwd names when read from outside (the other kind's clones of its pr are cleanupLive's); null when its transcript cannot be read.
export async function worktreesOf(
  target: Target,
  projectsDir: string,
  main?: string,
  holding = false,
): Promise<string[] | null> {
  const dirs = new Set<string>()
  const cwds = target.sessionId ? await cwdsOf(target.sessionId, projectsDir) : []
  if (!cwds) return null
  const leaves = CLONES[target.kind ?? ""]
  const { made, tried, makes } =
    main && leaves && target.sessionId
      ? await madeBy(target.sessionId, projectsDir)
      : { made: [], tried: [], makes: [] }
  const its = new Set((holding ? [...made, ...tried] : made).map((dir) => realpathSync(dir)))
  const named = (dir: string) => holding && makes.some((command) => namedByMake(dir, command))
  const own = ownUrls(target)
  // a checker whose row names no PR cannot be told its own clone, so every folder it ran in stays
  const names =
    main && leaves && own.length
      ? own.flatMap((url) => {
          const [, repo, n] = PULL.exec(url)!
          return leaves.flatMap((l) => [n!, `${repo}-${n}`].map((id) => l.replace("<n>", id)))
        })
      : null
  for (const cwd of cwds) {
    const top = await git(cwd, ["rev-parse", "--show-toplevel"])
    if (!top) continue
    // The main checkout (its git dir is the common one) is every session's shared folder, so what sits there untracked is not this session's work.
    const [gitDir, commonDir] = (
      (await git(top, ["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"])) ??
      ""
    ).split("\n")
    // The managers' leads worktree is theirs alone, so a session that ran there, a worker resumed from it included, neither waits on its files nor cleans it.
    const leads = !!commonDir && top === join(dirname(commonDir), LEADS_WORKTREE)
    const passed = !!names && inWorktrees(top) && !names.includes(basename(top))
    if ((!gitDir || gitDir !== commonDir) && !leads && !(passed && !its.has(top) && !named(top)))
      dirs.add(top)
    if (target.kind !== "worker" || !target.refs.length) continue
    const list = (await git(top, ["worktree", "list", "--porcelain"])) ?? ""
    for (const block of list.split("\n\n")) {
      const path = /^worktree (.+)$/m.exec(block)?.[1]
      const branch = /^branch refs\/heads\/(.+)$/m.exec(block)?.[1]
      if (path && branch && target.refs.includes(branch)) dirs.add(path)
    }
  }
  if (main && leaves)
    for (const url of own) {
      const n = await ownPr(url, main)
      if (n) for (const clone of clonesAt(leaves, n, main)) dirs.add(clone)
    }
  for (const dir of made) dirs.add(dir)
  return [...dirs]
}

const PULL = /\/([^/]+)\/pull\/(\d+)$/

// The PRs a checker's row serves, its pr and its prs list, an issue's URL or an extension item left out.
const ownUrls = ({ pr, prs }: Pick<Target, "pr" | "prs">): string[] =>
  [...new Set([pr, ...(prs ?? [])])].filter((url): url is string => PULL.test(url ?? ""))

// A Bash call that may make a folder with git: a clone, a worktree add or a worktree move.
const MAKES = /\b(?:clone|worktree)\b/

// Whether one git clone, add or move in a make call names a folder's .claude/worktrees path, however the rest of the path is written.
const namedByMake = (dir: string, command: string) =>
  new RegExp(
    String.raw`\bgit\b(?:\\\n|[^\n;|&])*?\b(?:clone|worktree\s+(?:add|move))\b(?:\\\n|[^\n;|&])*\.claude/worktrees/${basename(dir).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\w-])`,
  ).test(command)

type Part = {
  id?: unknown
  input?: { command?: unknown }
  is_error?: unknown
  name?: unknown
  tool_use_id?: unknown
  type?: unknown
} | null

// The folders a session's own Bash calls made with git clone, worktree add or worktree move (made, a call whose result reads as an error aside; tried, what only such a call names; makes, every such call's command), that sit directly in a .claude/worktrees folder, the leads worktree aside, and still exist, the last made first, so a worktree goes before the clone it hangs off; a folder it only entered or read, or a clone's or a move's source, is none of them.
async function madeBy(
  sessionId: string,
  projectsDir: string,
): Promise<{ made: string[]; tried: string[]; makes: string[] }> {
  const made: string[] = []
  const tried: string[] = []
  const makes: string[] = []
  for (const rel of new Bun.Glob(`*/${sessionId}.jsonl`).scanSync({ cwd: projectsDir })) {
    const text = await Bun.file(join(projectsDir, rel))
      .text()
      .catch(() => "")
    const calls: { command: string; cwd?: string; id: unknown }[] = []
    const failed = new Set<unknown>()
    for (const line of text.split("\n")) {
      const use = line.includes('"tool_use"') && MAKES.test(line)
      if (!use && !(line.includes('"tool_result"') && line.includes('"is_error":true'))) continue
      let entry: { cwd?: unknown; message?: { content?: Part[] } }
      try {
        entry = JSON.parse(line)
      } catch {
        continue
      }
      const cwd = typeof entry.cwd === "string" ? entry.cwd : undefined
      for (const part of Array.isArray(entry.message?.content) ? entry.message.content : []) {
        if (part?.type === "tool_result" && part.is_error === true) failed.add(part.tool_use_id)
        if (
          part?.type === "tool_use" &&
          part.name === "Bash" &&
          typeof part.input?.command === "string"
        )
          calls.push({ command: part.input.command, cwd, id: part.id })
      }
    }
    for (const call of calls) {
      makes.push(call.command)
      const dirs = await gitMade(call.command, call.cwd).catch(() => [])
      ;(failed.has(call.id) ? tried : made).push(...dirs)
    }
  }
  const standing = (dirs: string[]) =>
    [...new Set(dirs.toReversed())].filter(
      (dir) => inWorktrees(dir) && basename(dir) !== basename(LEADS_WORKTREE) && existsSync(dir),
    )
  return { made: standing(made), tried: standing(tried), makes }
}

// Whether a folder sits directly in a .claude/worktrees folder, any checkout's.
const inWorktrees = (dir: string) =>
  basename(dirname(dir)) === "worktrees" && basename(dirname(dirname(dir))) === ".claude"

// git's global options and those of clone and worktree add that take the next word as their value (git clone --help, git worktree --help), so no value reads as an operand.
const MAKE_TAKES = new Set([
  ...GIT_TAKES,
  "--branch",
  "--bundle-uri",
  "--config",
  "--depth",
  "--filter",
  "--jobs",
  "--origin",
  "--reason",
  "--reference",
  "--reference-if-able",
  "--revision",
  "--separate-git-dir",
  "--server-option",
  "--shallow-exclude",
  "--shallow-since",
  "--template",
  "--upload-pack",
  "-B",
  "-b",
  "-j",
  "-o",
  "-u",
])

// The folder each git clone, worktree add and worktree move one command runs makes: clone's directory, else its repository's last part, worktree add's path and worktree move's new path, resolved against the folder it ran in and its -C, as the hooks' shell reader reads them, a variable set once on the line read through its value; one it cannot read is none.
async function gitMade(command: string, cwd: string | undefined): Promise<string[]> {
  const out: string[] = []
  const lexed = lex(command)
  const steadyAt = steadyNames(namings(command), lexed.commands)
  const env: Env = {
    cwd,
    cwdSure: cwd,
    files: new Map(),
    hold: (word, cmd, here) => heldWord(word, here, steadyAt(cmd)),
    known: {},
    process: { HOME: homedir() },
    vars: new Map(),
  }
  await run(lexed, env, async (cmd, { args, name }, here) => {
    if (name !== "git") return
    const valueOf = (w: Word) => heldWord(w, here, steadyAt(cmd))?.value ?? w.value
    const { flags, positionals } = parseFlags(args, MAKE_TAKES)
    const [sub, verb, ...rest] = positionals.map(valueOf)
    const repo = sub === "clone" ? verb : undefined
    const target =
      sub === "clone"
        ? (rest[0] ?? (repo && !marked(repo) ? basename(repo).replace(/\.git$/, "") : undefined))
        : sub === "worktree" && verb === "add"
          ? rest[0]
          : sub === "worktree" && verb === "move"
            ? rest[1]
            : undefined
    const dirs = flags.filter((f) => f.name === "-C").map((f) => (f.value ? valueOf(f.value) : ""))
    // a relative path reads only against the folder the reader proved the shell is in
    const base = dirs.some(marked) ? undefined : here.cwdSure
    if (target && !marked(target) && (isAbsolute(target) || base))
      out.push(resolve(base ?? "/", ...dirs, target))
    return undefined
  }).catch(() => undefined)
  return out
}

// A checker's clones of its PR n in .claude/worktrees: code-review-loop's for a reviewer, new-tester.md's for a tester.
const CLONES: Record<string, string[]> = {
  reviewer: ["review-<n>"],
  tester: ["test-<n>", "test-<n>-before"],
}

// The clones of PR n in <main>/.claude/worktrees that exist, one per leaf.
const clonesAt = (leaves: string[], n: string, main: string): string[] =>
  leaves
    .map((leaf) => join(main, ".claude", "worktrees", leaf.replace("<n>", n)))
    .filter(existsSync)

// A checker's PR n and the other checker kinds' clones of it that exist, which an earlier end kept while this checker held them; none for a worker or another repo's PR.
async function otherClones(
  target: Target,
  main: string,
): Promise<{ clones: string[]; n: string; pr: string } | null> {
  const n = CLONES[target.kind ?? ""] ? await ownPr(target.pr, main) : undefined
  if (!n || !target.pr) return null
  const leaves = Object.entries(CLONES).flatMap(([kind, l]) => (kind === target.kind ? [] : l))
  return { clones: clonesAt(leaves, n, main), n, pr: target.pr }
}

// Pure: the live reviewer and tester rows a roster's text has on a PR, as their pr, or, while prsToo, in their prs list, by name; null when the text holds no agents list.
export const checkersOf = (text: string, pr: string, prsToo = true): string[] | null => {
  try {
    const { agents } = JSON.parse(text) as { agents: unknown }
    if (!Array.isArray(agents)) return null
    return agents.flatMap(
      (a: { kind?: unknown; name?: unknown; pr?: unknown; prs?: unknown; status?: unknown }) =>
        a &&
        typeof a.name === "string" &&
        (a.pr === pr || (prsToo && Array.isArray(a.prs) && a.prs.includes(pr))) &&
        STATUSES.live.includes(String(a.status)) &&
        CLONES[kindOf(a.name, a.kind) ?? ""]
          ? [a.name]
          : [],
    )
  } catch {
    return null
  }
}

// Pure: whether a roster's text has a session's row as ended or done, so a carried leftover may still go; a resumed, parked or paused one, no row and a text that does not read are none.
export const endedRow = (text: string, name: string): boolean => {
  try {
    const { agents } = JSON.parse(text) as { agents: { name?: unknown; status?: unknown }[] }
    return ["done", "ended"].includes(String(agents.find((a) => a?.name === name)?.status))
  } catch {
    return false
  }
}

// The number of a PR on the main checkout's own origin repository, else undefined.
async function ownPr(pr: string | undefined, main: string): Promise<string | undefined> {
  const origin = await git(main, ["config", "--get", "remote.origin.url"])
  const repo = /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/.exec(origin ?? "")?.[1]
  const prefix = `https://github.com/${repo}/pull/`
  return repo && pr?.startsWith(prefix) ? /^\d+$/.exec(pr.slice(prefix.length))?.[0] : undefined
}

// Whether a folder reads finished by its own branch or by any of the PRs a session serves.
async function finishedByAny(
  done: Pick<CleanupDeps, "finished">,
  dir: string,
  urls: string[],
): Promise<boolean> {
  for (const url of urls.length ? urls : [undefined]) if (await done.finished(dir, url)) return true
  return false
}

// Why the work in a worktree the session used is not saved, or null; a clean folder whose commits its own merged PR holds loses nothing, and a Playground worktree whose PR has merged or closed holds no end, since its cleanup discards it.
export async function unsavedLive(
  target: Target,
  projectsDir: string,
  done?: Pick<CleanupDeps, "finished" | "landed" | "main">,
): Promise<string | null> {
  const dirs = await worktreesOf(target, projectsDir, done?.main, true)
  if (!dirs) return `could not check its transcript in ${projectsDir}`
  // A failed read is no proof the work is saved, so it holds the end too.
  for (const dir of dirs) {
    const status = await git(dir, ["status", "--porcelain"])
    if (status === null) return `could not check ${dir}`
    const ahead = status
      ? null
      : await git(dir, ["rev-list", "--count", "HEAD", "--not", "--remotes"])
    if (!status && ahead === null) return `could not check ${dir}`
    const unsaved = status ? "uncommitted work" : Number(ahead) > 0 ? "unpushed commits" : null
    if (!unsaved) continue
    if (!status && (await done?.landed?.(dir))) continue
    const common = await git(dir, ["rev-parse", "--path-format=absolute", "--git-common-dir"])
    const ours =
      done &&
      common &&
      dirname(common) === done.main &&
      dirname(dir) === join(done.main, ".claude", "worktrees")
    if (ours && (await finishedByAny(done, dir, ownUrls(target)))) continue
    return `${unsaved} in ${dir}`
  }
  return null
}

// What one worktree's cleanup reads and runs, so a test hands it fakes: the live reviewer and tester roster rows on a PR, by their pr and, while prsToo, their prs (null when the roster cannot be read), which cleanupLive alone reads, git in a folder, the main checkout, the live dashboard's branch, whether a worktree's PR has merged or closed, the live session or clone holding a worktree, its dev stack's stop, playground rm's move of a worktree with or without --discard, charged to who (else this process's own session name), the containers docker lists and its remove, whether a name is the live dashboard's database, and, for an ended session's leftovers, the folders and files named for it (leftovers), the live process still using one (heldBy), whether its session's row still reads ended and no live session has its name, null when the live ones cannot be read (ended), the move of one of them charged to it (rmOwn), and whether one more move charged to a name fits the per-minute cap (room), and the record of a move held back for the next beat (carry).
export type CleanupDeps = {
  carry?: (item: Carried) => Promise<void>
  checkers?: (pr: string, prsToo: boolean) => Promise<string[] | null>
  containers: () => Promise<string[] | null>
  devStop: (dir: string) => Promise<{ ok: boolean; out: string }>
  ended?: (who: string) => Promise<boolean | null>
  finished: (path: string, pr?: string) => Promise<boolean>
  git: (dir: string, args: string[]) => Promise<string | null>
  held: (path: string, pr?: string) => Promise<string | null>
  heldBy?: (path: string) => string | null
  landed?: (path: string) => Promise<boolean>
  leftovers?: (name: string) => string[]
  live: (container: string) => boolean
  liveBranch: string
  main: string
  removeContainer: (name: string) => Promise<boolean>
  rm: (
    path: string,
    reason: string,
    pr?: string,
    discard?: boolean,
    who?: string,
  ) => Promise<{ ok: boolean; out: string }>
  rmOwn?: (path: string, reason: string, who: string) => Promise<{ ok: boolean; out: string }>
  room?: (who: string) => boolean
}

// A move the per-minute cap, a process using the folder or an unread list of live sessions held back, which the next auto-end beat makes, its line sent to lead, who read the end's own line (ops for an item with none); since is when it was first held for another reason than the cap, in ms.
export type Carried = {
  lead?: string
  path: string
  pr?: string
  reason: string
  since?: number
  who: string
  worktree: boolean
}

// The cap check before a move charged to an ended session: true when it may go now, else the item carried and false.
const roomFor = async (item: Carried, deps: CleanupDeps): Promise<boolean> => {
  if (!deps.room || deps.room(item.who)) return true
  await deps.carry?.(item)
  return false
}

// The deps whose carried moves name the lead their line goes to.
const carryFor = (lead: string, deps: CleanupDeps): CleanupDeps => ({
  ...deps,
  carry: async (item) => deps.carry?.({ ...item, lead }),
})

const carriedLine = ({ path, who }: Carried) =>
  `kept ${path}: carried to the next auto-end beat, since ${who} has made its moves for this minute`

// Pure: the containers a worktree's cleanup may remove, playground-<worktree>-db and -redis as AGENTS.md names a worktree's own, for a folder directly in <main>/.claude/worktrees alone and never the live dashboard's database.
export const containersFor = (
  path: string,
  main: string,
  live: (container: string) => boolean,
): string[] => {
  if (dirname(path) !== join(main, ".claude", "worktrees")) return []
  const name = basename(path).replace(/[^a-zA-Z0-9_.-]/g, "-")
  return [`playground-${name}-db`, `playground-${name}-redis`].filter((c) => !live(c))
}

// One worktree a closed session used, cleaned once its work is saved or, for a Playground worktree, its PR has merged or closed (then through --discard to the trash, whatever it holds), a hold by its PR's number alone from another session of that PR (the merging worker, a sibling checker) not counting, and a commit pushed counts as saved (a PR's head GitHub keeps after its branch is deleted on merge): a Playground worktree's dev stack stopped, the worktree moved to the trash by playground rm (which refuses one a live session or a process holds), then its containers removed by exact name, a checker's plain clone in <main>/.claude/worktrees the same way but never discarded; another repo's worktree, held the same way when it sits in a .claude/worktrees folder, removed by git with no force flag, then pruned; then a linked worktree's branch deleted. The line saying what went, or why it stayed.
export async function cleanWorktree(
  path: string,
  reason: string,
  deps: CleanupDeps,
  { pr, pushed, who }: { pr?: string; pushed?: string; who?: string } = {},
): Promise<string> {
  const [gitDir, commonDir] = (
    (await deps.git(path, [
      "rev-parse",
      "--path-format=absolute",
      "--git-dir",
      "--git-common-dir",
    ])) ?? ""
  ).split("\n")
  // a checker's own git clone directly in <main>/.claude/worktrees goes whole through playground rm, never discarded
  const plain = gitDir === commonDir
  if (
    !gitDir ||
    !commonDir ||
    (plain &&
      (gitDir !== join(path, ".git") || dirname(path) !== join(deps.main, ".claude", "worktrees")))
  )
    return `kept ${path}: not a linked worktree`
  const branch = await deps.git(path, ["symbolic-ref", "--short", "-q", "HEAD"])
  if (branch === deps.liveBranch) return `kept ${path}: the live dashboard's checkout`
  const status = await deps.git(path, ["status", "--porcelain"])
  if (status === null) return `kept ${path}: could not read its git status`
  const ahead = status
    ? null
    : await deps.git(path, [
        "rev-list",
        "--count",
        "HEAD",
        "--not",
        "--remotes",
        ...(pushed ? [pushed] : []),
      ])
  if (!status && ahead === null) return `kept ${path}: could not count its unpushed commits`
  const unsaved = status ? "uncommitted work" : Number(ahead) > 0 ? "unpushed commits" : null
  const repo = plain ? deps.main : dirname(commonDir)
  const discardable = !plain && repo === deps.main
  const discard = unsaved !== null && discardable && (await deps.finished(path, pr))
  if (unsaved && !discard) return `kept ${path}: ${unsaved}`
  const gone: string[] = []
  let listed: string[] | null = []
  const own = repo === deps.main ? containersFor(path, deps.main, deps.live) : []
  if (repo === deps.main && !own.length)
    return `kept ${path}: not a worktree in ${join(deps.main, ".claude", "worktrees")}`
  // safe-delete reads holds on a worktree in a .claude/worktrees folder alone, where a checker makes its clones
  const holder = repo === deps.main || inWorktrees(path) ? await deps.held(path, pr) : null
  if (holder) return `kept ${path}: ${holder}`
  if (repo === deps.main) {
    // a clone with no stack record has no stack to stop, and a reviewer's clone with no node_modules cannot load dev:stop at all
    const stopped = existsSync(recordPath(path)) ? await deps.devStop(path) : { ok: true, out: "" }
    if (!stopped.ok && !stopped.out.includes("no stack is recorded"))
      return `kept ${path}: ${stopped.out}`
    const item = { path, ...(pr ? { pr } : {}), reason, who: who ?? "", worktree: true }
    if (who && !(await roomFor(item, deps))) return carriedLine(item)
    let moved = await deps.rm(path, reason, pr, discard, who)
    // rm's refusal of work landed on neither canary nor a branch origin holds names --discard, which a finished PR's worktree takes
    if (!moved.ok && !discard && discardable && moved.out.includes("--discard removes it anyway"))
      if (await deps.finished(path, pr)) moved = await deps.rm(path, reason, pr, true, who)
    if (!moved.ok) return `kept ${path}: ${moved.out}`
    listed = await deps.containers()
    if (listed)
      for (const name of own)
        if (listed.includes(name) && (await deps.removeContainer(name))) gone.push(name)
  } else {
    if ((await deps.git(repo, ["worktree", "remove", path])) === null)
      return `kept ${path}: git worktree remove refused it`
    await deps.git(repo, ["worktree", "prune"])
  }
  const deleted =
    branch && !plain ? (await deps.git(repo, ["branch", "-D", branch])) !== null : false
  const containers = listed
    ? gone.length
      ? `, containers ${gone.join(", ")}`
      : ""
    : ", its containers kept since docker ps could not list them"
  return `removed ${path}${containers}${deleted ? `, branch ${branch}` : ""}`
}

// Whether a worktree's PR, as rm's reader returns it (its head beside its number and state, or none), is finished: merged or closed, rm's freed reading.
export const finishedOf = (pr: PrRead): boolean => freedOf(pr) !== undefined

// Whether a worktree's PR is finished, read through the worktree's own HEAD: rm's freed reading, or, for a checker's clone of that PR n, HEAD at or behind the PR's own merged head, as safe-delete's atMergedHead reads it first (its clean-on-base reading lifts a roster hold, never a discard), since rm's reader reads a clone behind the head as no PR of its own, and any other checkout from an older canary sits behind some merged head.
export async function finishedAt(
  path: string,
  pr: string | undefined,
  rm: Pick<RmDeps, "main" | "mergedHead" | "prState">,
): Promise<boolean> {
  if (finishedOf(await rm.prState(path, pr))) return true
  const n = pr ? await ownPr(pr, rm.main) : undefined
  const clone = !!n && clonesAt(Object.values(CLONES).flat(), n, rm.main).includes(path)
  const merged = clone && pr ? rm.mergedHead(path, pr) : null
  return !!merged && (await git(path, ["merge-base", "--is-ancestor", "HEAD", merged])) !== null
}

// Whether the PR of a folder's own branch merged with the folder's HEAD at its merged head; false when GitHub cannot be read or names no PR.
export async function landedAt(path: string, rm: Pick<RmDeps, "prState">): Promise<boolean> {
  const own = await rm.prState(path)
  if (!own || typeof own !== "object" || !("state" in own) || own.state !== "MERGED") return false
  return (await git(path, ["merge-base", "--is-ancestor", "HEAD", own.head])) !== null
}

// Why the cleanup's held check keeps a worktree, with rm's roster, clone and link holders and the worktree's own PR's freed state among them: null when nothing holds it. Its process check reads none, since the stack dev:stop is about to stop, and rm's saved-work checks run after it.
export const cleanupHeld = async (
  path: string,
  pr: string | undefined,
  rm: RmDeps,
): Promise<string | null> => {
  const { worktreeRefusal } = await import("../../../packages/safe-delete/src/index")
  const own = await rm.prState(path, pr)
  return worktreeRefusal(
    path,
    { home: rm.home, main: rm.main, trash: join(rm.data, "trash") },
    {
      clones: rm.clones,
      discard: true,
      freed: freedOf(own),
      live: STATUSES.live,
      merged: () => null,
      mergedHead: (url: string) => rm.mergedHead(path, url),
      ...ownPrOf(own),
      places: rm.places,
      ...(pr ? { pr } : {}),
      procs: [],
      roster: join(rm.data, "roster.json"),
    },
  )
}

// Bun's version footer, the last line a crash under Bun prints, which names no error.
const BUN_FOOTER = /^Bun v\d+\.\d+\.\d+\S* \(.+\)$/

// Pure: the line a kept worktree names from a command's output: dev:stop's own line, else Bun's error: line, else the last line that is neither blank nor Bun's footer, since a kept line once read only "Bun v1.4.4 (Linux arm64)".
export const reasonOf = (out: string): string => {
  const lines = out.split("\n").map((line) => line.trim())
  return (
    lines.find((line) => line.startsWith("dev:stop:")) ??
    lines.find((line) => line.startsWith("error: ")) ??
    lines.findLast((line) => line && !BUN_FOOTER.test(line)) ??
    ""
  )
}

// The names of the live sessions, or null when they cannot be read: of the job's own config folder, and of ~/.claude, where spawn.sh starts a session when the job alone has another; a machine may have no list there.
export const liveNames = async (): Promise<string[] | null> => {
  const own = join(configDirOf(), "sessions")
  const home = join(homedir(), ".claude", "sessions")
  const dirs = existsSync(home) ? new Set([own, home]) : [own]
  const live = await Promise.all([...dirs].map((dir) => liveSessions(dir, true))).catch(() => null)
  return live && live.flatMap((sessions) => Object.keys(sessions))
}

// This machine's cleanup deps: git, the main checkout this one belongs to, bun run dev:stop in the worktree, playground rm's PR state, playground rm's move in this process, charged to the name given, else this process's own, with safe-delete's cap read before it, docker ps -a and docker rm -fv, the live dashboard's database name, and an ended session's leftovers.
export async function cleanupDeps(): Promise<CleanupDeps | null> {
  const common = await git(REPO, ["rev-parse", "--path-format=absolute", "--git-common-dir"])
  if (!common) return null
  const { isLiveDatabase, livePair } = await import("../../../api/hono/src/lib/dev/live-dashboard")
  const { removePath, rmDeps } = await import("../../../packages/scripts/src/playground/rm")
  const { movesLeft } = await import("../../../packages/safe-delete/src/index")
  const pair = livePair()
  const rm = rmDeps(REPO)
  const rosterText = () =>
    Bun.file(join(rm.data, "roster.json"))
      .text()
      .catch(() => "")
  // playground rm's own move, in this process and charged to who; a throw's message stands as its line
  const moveOf = async (args: Parameters<typeof removePath>[0], who: string) => {
    try {
      const moved = await removePath(args, who, rm, () => {})
      return { ok: moved.ok, out: moved.line }
    } catch (err) {
      return { ok: false, out: reasonOf(err instanceof Error ? err.message : String(err)) }
    }
  }
  return {
    carry: async (item) => {
      await mkdir(dirname(CARRIED), { recursive: true })
      await appendFile(CARRIED, `${JSON.stringify(item)}\n`)
    },
    checkers: async (pr, prsToo) => checkersOf(await rosterText(), pr, prsToo),
    containers: async () => {
      const { code, out } = await runIn(["docker", "ps", "-a", "--format", "{{.Names}}"])
      return code === 0 ? out.split("\n").filter(Boolean) : null
    },
    devStop: async (dir) => {
      const { code, out } = await runIn(["bun", "run", "--cwd", dir, "dev:stop"])
      return { ok: code === 0, out: reasonOf(out) }
    },
    ended: async (who) => {
      if (!endedRow(await rosterText(), who)) return false
      const live = await liveNames()
      return live && !live.includes(who)
    },
    finished: (path, pr) => finishedAt(path, pr, rm),
    git,
    held: (path, pr) => cleanupHeld(path, pr, rm),
    landed: (path) => landedAt(path, rm),
    heldBy: (path) => {
      const held =
        process.platform === "linux"
          ? procHoldersOf(path)
          : rm
              .procs()
              ?.filter((p) => p.cwd === path || p.cwd.startsWith(`${path}/`))
              .map((p) => ({ command: basename(p.command.split(" ")[0] ?? ""), pid: p.pid }))
      // rm's own check reads the list for a scratch folder alone, and its refusal gives the line there
      if (!held && !inScratch(path)) return "the processes' folders cannot be listed"
      return held?.length
        ? `held by ${held.map((p) => `pid ${p.pid} (${p.command})`).join(", ")}, which still runs in it`
        : scratchUse(path, rm.data, rm.procs)
    },
    leftovers: (name) =>
      leftoversOf(
        name,
        rm.data,
        readdirSync(rm.data),
        readdirSync("/tmp"),
        process.platform,
      ).filter(existsSync),
    live: (container) => isLiveDatabase(container, pair),
    liveBranch: pair.branch,
    main: dirname(common),
    removeContainer: async (name) => (await runIn(["docker", "rm", "-fv", name])).code === 0,
    rm: async (path, reason, pr, discard, who) =>
      moveOf(
        { discard: !!discard, path, ...(pr ? { pr } : {}), reason, worktree: true },
        who ?? (await rm.session()),
      ),
    rmOwn: (path, reason, who) => moveOf({ discard: false, path, reason, worktree: false }, who),
    room: (who) => movesLeft(join(rm.data, "trash"), who) > 0,
  }
}

const inScratch = (path: string) => SCRATCH_DIRS.some((dir) => dir === basename(dirname(path)))

// The process playground rm's own check finds using a path in scratch/ or scratchpad/ (scratchHolder), or null, as for any other path and for a process list that cannot be read, which rm's own refusal names.
export const scratchUse = (
  path: string,
  data: string,
  list: () => Proc[] | null,
): string | null => {
  let procs: Proc[] | null = []
  const used = scratchHolder(path, data, () => (procs = list()))
  return procs ? used : null
}

// Each process but this one whose working folder or an open file sits in path, read from proc's pid folders (Linux's /proc), a pid whose links cannot be read counting as none; [] when path or proc cannot be read.
export const procHoldersOf = (path: string, proc = "/proc"): { command: string; pid: number }[] => {
  let root: string
  let pids: string[]
  try {
    root = realpathSync(path)
    pids = readdirSync(proc).filter((entry) => /^\d+$/.test(entry) && Number(entry) !== process.pid)
  } catch {
    return []
  }
  const inside = (link: string) => link === root || link.startsWith(`${root}/`)
  const read = (at: string, fn: () => string[]) => {
    try {
      return fn()
    } catch {
      return [] as string[]
    }
  }
  return pids.flatMap((pid) => {
    const at = join(proc, pid)
    const links = [
      "cwd",
      ...read(at, () => readdirSync(join(at, "fd")).map((fd) => join("fd", fd))),
    ]
    if (!links.some((link) => read(at, () => [readlinkSync(join(at, link))]).some(inside)))
      return []
    return [
      {
        command: read(at, () => [readFileSync(join(at, "comm"), "utf8").trim()])[0] ?? "",
        pid: Number(pid),
      },
    ]
  })
}

// Pure: the folders and files an ended session leaves, named for it: its scratch and scratchpad folders, each of its own settings files spawn.sh wrote, of the data folder's entries (safe-delete's SESSION_SETTINGS), and on Linux each temp folder spawn.sh made it (/tmp/playground-<name>.XXXXXX, one per start), of tmp's entries; the caller keeps the ones that exist.
export const leftoversOf = (
  name: string,
  data: string,
  entries: string[],
  tmp: string[],
  platform: string,
): string[] => [
  join(data, "scratch", name),
  join(data, "scratchpad", name),
  ...entries
    .filter((entry) => ownSettings(entry, name))
    .sort()
    .map((entry) => join(data, entry)),
  ...(platform === "linux"
    ? tmp
        .filter((entry) => entry.startsWith(`playground-${name}.`))
        .map((entry) => join("/tmp", entry))
    : []),
]

// The record of each move held back, which the next auto-end beat takes.
const CARRIED = join(dataDir(), "ops", "tick", "auto-end-carried.jsonl")

const isCarried = (item: Partial<Carried> | null): item is Carried =>
  [item?.path, item?.reason, item?.who].every((v) => typeof v === "string") &&
  ["number", "undefined"].includes(typeof item?.since)

// Sends a carried move's line at once, so a run that stops or throws later has lost none that went before; the line is returned too, for the beat's list of what it said.
type Say = (line: Line) => Promise<void>

// Drains the record of carried moves: the one a run that died left as <file>.taking, else the one written since, removed only once drained, so a restart loses no folder. A folder it holds twice goes once, by the time it was first held, and each entry that does not read is named to ops. A drain that gives null leaves the record for the next beat.
export async function takeCarried(
  file: string,
  drain: (items: Carried[]) => Promise<Line[] | null>,
  say: Say = async () => {},
): Promise<Line[]> {
  const taking = `${file}.taking`
  if (!existsSync(taking)) {
    if (!existsSync(file)) return []
    renameSync(file, taking)
  }
  const items = new Map<string, Carried>()
  const bad: Line[] = []
  for (const line of (await Bun.file(taking).text()).split("\n").filter(Boolean)) {
    let item: Partial<Carried> | null = null
    try {
      item = JSON.parse(line)
    } catch {}
    if (!isCarried(item)) {
      const text = `Cleanup an earlier end carried: an entry does not read, so nothing tries it again: ${line.slice(0, 1000)}`
      bad.push({ text, to: "ops" })
      await say(bad.at(-1)!)
      continue
    }
    const had = items.get(item.path)?.since
    if (had === undefined || had > (item.since ?? Infinity)) items.set(item.path, item)
  }
  const lines = await drain([...items.values()])
  if (!lines) return []
  await Bun.file(taking).delete()
  return [...bad, ...lines]
}

// The moves an earlier end carried, each whose path is still there made now, or carried again for the same lead, whom its line goes to, since that line alone holds a leftover's restore command; a leftover still in use has none, nor a move whose session is no longer ended, which is dropped for that session's own next end.
export async function drainCarried(
  items: Carried[],
  deps: CleanupDeps,
  exists: (path: string) => boolean = existsSync,
  now = Date.now(),
  say: Say = async () => {},
): Promise<Line[]> {
  const lines: Line[] = []
  for (const item of items.filter((it) => exists(it.path))) {
    const its = item.lead ? carryFor(item.lead, deps) : deps
    let line: string | null
    try {
      line = await (item.worktree ? cleanCarried : cleanLeftover)(item, its, now, true)
    } catch (err) {
      line = `kept ${item.path}: ${err instanceof Error ? err.message : String(err)}`
    }
    if (!line) continue
    lines.push({ text: `Cleanup an earlier end carried: ${line}`, to: item.lead ?? "ops" })
    await say(lines.at(-1)!)
  }
  return lines
}

// After a session closes, each worktree it used, one at a time; then, for a checker, each other checker kind's clone of its PR an earlier end kept, while no other live reviewer or tester row names that PR as its pr, or, until that PR reads merged or closed, in its prs; then its leftovers (its scratch and scratchpad folders, its own settings files and its temp folders). Every move is charged to the session itself, so an end never spends its worker's cap or any other session's, and one past the cap is carried to the next beat.
export const cleanupLive =
  (projectsDir: string, depsOf: () => Promise<CleanupDeps | null> = cleanupDeps) =>
  async (target: Target): Promise<string[]> => {
    const live = await depsOf()
    const deps = live && carryFor(leadOf(target.lead, target.worker), live)
    const dirs = await worktreesOf(target, projectsDir, deps?.main)
    if (!dirs) return [`could not read its transcript in ${projectsDir}, so nothing was cleaned`]
    const leftovers = deps?.leftovers?.(target.name) ?? []
    if (!dirs.length && !leftovers.length && !deps?.checkers) return []
    if (!deps) return ["could not find the main checkout, so nothing was cleaned"]
    const reason = `${target.name} ended`
    const who = target.name
    const lines: string[] = []
    for (const dir of dirs)
      lines.push(await cleanWorktree(dir, reason, deps, { pr: target.pr, who }))
    const { checkers } = deps
    const kept = checkers && (await otherClones(target, deps.main))
    if (checkers && kept?.clones.length) {
      const { clones, n, pr } = kept
      for (const dir of clones) {
        // each clone's own HEAD reads its PR finished, so one clone behind the merged head never holds another
        const done = await deps.finished(dir, target.pr)
        const others = (await checkers(pr, !done))?.filter((name) => name !== target.name)
        lines.push(
          !others
            ? `kept ${dir}: the roster could not be read`
            : others.length
              ? `kept ${dir}: ${others.join(", ")} still checks #${n}`
              : await cleanWorktree(dir, reason, deps, { pr: target.pr, who }),
        )
      }
    }
    for (const path of leftovers) {
      const line = await cleanLeftover({ path, reason, who, worktree: false }, deps, Date.now())
      if (line) lines.push(line)
    }
    return lines
  }

// How long a held folder is tried again at each beat.
const HELD_MS = 24 * 60 * 60 * 1000

const UNREAD = "the live sessions could not be read"

// Carries a held move on with no line, or, a day from its first time, gives the line that ends its tries.
async function carryOn(
  item: Carried,
  held: string,
  deps: CleanupDeps,
  now: number,
): Promise<string | null> {
  const { since = now } = item
  if (now - since >= HELD_MS)
    return `kept ${item.path}: ${held}; carried for a day, so nothing tries it again`
  await deps.carry?.({ ...item, since })
  return null
}

// A carried worktree, cleaned as cleanWorktree does while its session's row still reads ended and no live session has its name, looked at first and again right before the move; else dropped, or carried on while the live sessions cannot be read, as a carried leftover is.
async function cleanCarried(item: Carried, deps: CleanupDeps, now: number): Promise<string | null> {
  const { path, pr, reason, who } = item
  const look = async () => (deps.ended ? await deps.ended(who) : true)
  const ended = await look()
  if (ended === false) return null
  if (ended === null) return carryOn(item, UNREAD, deps, now)
  const rm: CleanupDeps["rm"] = async (...args) =>
    (await look())
      ? deps.rm(...args)
      : { ok: false, out: `${who} did not read ended right before the move` }
  // cleanWorktree's own carry, past the cap, holds no first time
  const carry = async (it: Carried) => deps.carry?.({ ...item, ...it })
  return cleanWorktree(path, reason, { ...deps, carry, rm }, { ...(pr ? { pr } : {}), who })
}

// One leftover of an ended session, moved to the trash charged to it with the command that brings it back, or kept with why: carried to the next beat by the cap, or safe-delete's refusal (a folder over the tripwire among them); null, with no line, for a scratch or scratchpad folder a process uses, carried for a day from the first time, and for a carried one (again) whose session, read last before the move, no longer reads ended or is live, or, carried on the same way, while the live sessions cannot be read.
async function cleanLeftover(
  item: Carried,
  deps: CleanupDeps,
  now: number,
  again = false,
): Promise<string | null> {
  const { path, reason, who } = item
  if (!deps.rmOwn) return `kept ${path}: nothing here moves it`
  const used = deps.heldBy?.(path)
  const ended = again && deps.ended ? await deps.ended(who) : true
  if (ended === false) return null
  if (used && !inScratch(path)) return `kept ${path}: ${used}`
  const held = used ?? (ended ? null : UNREAD)
  if (held) return carryOn(item, held, deps, now)
  if (!(await roomFor(item, deps))) return carriedLine(item)
  const moved = await deps.rmOwn(path, reason, who)
  if (!moved.ok) return `kept ${path}: ${moved.out}`
  const back = /playground rm --restore \S+/.exec(moved.out)?.[0]
  return `removed ${path}${back ? ` (${back} brings it back)` : ""}`
}

// Pure: the roster write that ends a row, its endReason the flag that ended it (the why's first word, a merge's "merged"), so spawn.sh resume brings it back only with --force.
export const reportArgv = (name: string, text: string): string[] => [
  process.execPath,
  join(REPO, "scripts", "roster.ts"),
  "report",
  name,
  text,
  `endReason=${/^ended automatically: ([a-z][a-z-]*)/.exec(text)?.[1] ?? "merged"}`,
  "status=ended",
]

export const liveDeps = (projectsDir: string, say?: Say): EndDeps => ({
  capacityLog: join(dataDir(), "ops", "capacity.jsonl"),
  carried: () =>
    takeCarried(
      CARRIED,
      async (items) => {
        const deps = await cleanupDeps()
        return deps && drainCarried(items, deps, undefined, undefined, say)
      },
      say,
    ),
  cleanup: cleanupLive(projectsDir),
  close: async (name) => {
    const { code, out } = await runIn(["bash", join(REPO, "scripts", "spawn.sh"), "close", name])
    return { ok: code === 0, out: out.split("\n").at(-1) ?? "" }
  },
  report: async (name, text) => void (await runIn(reportArgv(name, text))),
  resumeDir: join(dataDir(), "resume"),
  side: async () => (await readSides(join(dataDir(), "ops")))?.workers,
  unsaved: async (target) => unsavedLive(target, projectsDir, (await cleanupDeps()) ?? undefined),
})

// pr:merge's and the train's end of a merged PR's sessions on the live machine, each line sent to its lead.
export async function endMergedLive(
  url: string,
  sha: string,
  send: (to: string, text: string) => Promise<boolean>,
): Promise<void> {
  const input = await liveInput(1, Date.now() / 1000)
  const said = await endMerged(url, sha, input, liveDeps(input.projectsDir ?? ""))
  const counts = join(dataDir(), "ops", "tick", "auto-end-not-ended.json")
  for (const line of await faulted(said, counts, input.now)) await send(line.to, line.text)
}
