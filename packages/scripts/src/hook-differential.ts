import {
  accessSync,
  constants,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { homedir, loadavg, tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"

import { dataDirOf } from "@packages/env/data-dir"
import { makeScratch, removeScratch, removeStale } from "@packages/safe-delete"
import { liveSettings, readPolicySync } from "@packages/settings"

import { liveCheckout } from "../../../scripts/hooks/no-main-checkout"
import { rosterRole } from "../../../scripts/hooks/role"
import { LOADS, markOf, SKILL, TYPED } from "../../../scripts/hooks/writing-first"
import { clock, MAX_STARTS, noStarts, withGitCount } from "../../safe-delete/src/git"
import {
  makeStandin,
  READS_HEAD_FILES,
  ownEnv,
  standinCall,
  STATES,
  stillGone,
  type Standin,
  type State,
  watched,
} from "./hook-differential-standin"

// Measures a head's hooks against a canary sha, each form or call reaching each hook's check() as data alone and never run, under --role's role and a scratch data folder, a hook canary lacks against an allow-all baseline: `sweep --forms <module>` passes the forms a module exports from the home, the data folder and a worktree, `replay` the last day's Bash calls from this machine's transcripts, `--role session` each under its own session's role and the writing-first marks its own transcript gives it, a call to a factory worktree or a gone folder from a stand-in in each state of its HEAD, `--glm` every Bash call a GLM model made, from every transcript on disk, as a GLM session's; a clean head's result is stored under its key and printed again for a day without a run; started bare it queues itself through run-slot, as commit-slot.ts queues a commit's build.

export type Check = (
  raw: string,
  env: Record<string, string | undefined>,
  main?: string,
) => Promise<string | undefined> | string | undefined
type Form = { command: string; inClass?: boolean }
type Call = { command: string; cwd: string; loaded?: boolean; name?: string; session?: string }
type Env = Record<string, string | undefined>
type Tally = { inClass: number; outClass: number }

const USAGE =
  "usage: bun run hooks:differential <sweep --forms <module> | replay [--hours <n>] [--role session] [--glm]> --canary <sha> --hook <name> [--hook <name> ...] [--role <role>] [--all] [--fresh]\n  --hook guards replays every guard on each call, so run it in a call of its own"

const DAY = 24 * 3600 * 1000

// The hooks whose check() takes the main checkout third: canary's tree is unpacked by git archive and is no checkout of the repository, so on its own default each would read that folder as main, and both sides get the head's main checkout
export const TAKES_MAIN = ["no-main-checkout", "no-unslotted-run"]

// The guards whose GUARDS entry starts a Worker per call only to time it out, judged by the check() that Worker runs, in this thread: a Worker's start costs about 50 ms a call, most of a guards replay's time (issue 3165)
export const IN_THREAD = ["no-extensions-write"]

// The hooks whose check() takes the 5-minute load third, and whose refusal(), the one guards runs, takes it too: each reads the live load by a named import of node:os, which no swap of os.loadavg reaches under Bun, so the differential hands both sides one load (issue 3165)
export const TAKES_LOAD = ["no-glm-heavy-path"]

// The load both sides of the call or form being judged read, set by underOneLoad, else the live one
let pinnedLoad5: number | undefined
const load5 = (): number => pinnedLoad5 ?? loadavg()[1]!

// Both sides of one call or form judged under one 5-minute load, read once, since a hook that reads the live load (no-glm-heavy-path refuses a push above glm.readOnlyLoad5) would otherwise see it cross its limit between the two reads (issue 3165)
async function underOneLoad<T>(run: () => Promise<T>): Promise<T> {
  pinnedLoad5 = loadavg()[1]
  try {
    return await run()
  } finally {
    pinnedLoad5 = undefined
  }
}

// Every file in the hooks' import graph that finds a path from its own copy's folder (import.meta's dir, path or url), and why each reads the same on both sides: canary's copy sits in an unpacked tree that is no checkout of the repository
export const ROOT_READS: Record<string, string> = {
  "packages/scripts/src/main-checkout.ts":
    "pinned: mainCheckout() reads PLAYGROUND_REPO first, which both sides get as the head's main checkout",
  "packages/scripts/src/playground/orgs.ts":
    "unreached: it reads its own folder only where it runs as a program, which no hook does",
  "packages/scripts/src/playground/setting.ts":
    "pinned: no-protected-push's factoryRepo reads its checkout's origin when factory.repo is unset, and canary's tree takes the head main checkout's origin",
  "packages/settings/src/rendered.ts":
    "its own tree: coreDir() is extensions/core, whose lists ship with each version",
  "scripts/hooks/after-compact.ts":
    "unreached: it runs its own checkout's resolver only where PLAYGROUND_SKILLS and CLAUDE_PROJECT_DIR are set, and envOf gives a call neither",
  "scripts/hooks/hooks-off.ts":
    "unreached: it lists worktrees from its own folder only for a hooks-off commit whose origin and branch today's hooks-off file names, and no form the differential passes is one",
  "scripts/hooks/no-chat-question.ts":
    "unreached: its dashboard read runs on a Stop input's last_assistant_message, which no Bash call the differential passes carries, and its PreToolUse path judges AskUserQuestion alone",
  "scripts/hooks/no-extensions-write.ts":
    "its own tree: the worker module it loads is its own code",
  "scripts/hooks/no-main-checkout.ts":
    "pinned: on TAKES_MAIN, so check() takes the head's main checkout",
  "scripts/hooks/no-playground-leak.ts":
    "its own tree: its skill names come from the tracked skill folders, which ship with each version, and from the data folder both sides share",
  "scripts/hooks/no-raw-spawn.ts": "verdict-free: spawn.sh's path is only in the refusal text",
  "scripts/hooks/no-unslotted-run.ts":
    "pinned: on TAKES_MAIN, so check() takes the head's main checkout",
  "scripts/hooks/role.ts":
    "its own tree: setting.ts reads the data folder both sides share, and roster-statuses.json ships with each version",
  "scripts/hooks/session-state.ts":
    "unreached: it exports no check() for the differential to load; its own path only spawns its report",
}

// The run-slot call a bare start becomes, or the argv itself inside a ticket (whose child carries the RUN_SLOT_NICE run-slot exports) or with no executable run-slot.sh
export const routed = ({
  argv,
  cwd,
  env,
  executable,
  home,
}: {
  argv: string[]
  cwd: string
  env: Record<string, string | undefined>
  executable: (path: string) => boolean
  home: string
}): string[] => {
  const runSlot = `${home}/.playground/ops/run-slot.sh`
  if (env.RUN_SLOT_NICE !== undefined || !executable(runSlot)) return argv
  const folder = /\/\.claude\/worktrees\/([^/]+)/.exec(cwd)?.[1] ?? "main"
  return [runSlot, `hooks-${folder.replace(/[^A-Za-z0-9._#-]/g, "-")}`, "--", ...argv]
}

// The folders each sweep form is checked from: the home, the data folder and a worktree
export const cwdsOf = (home: string) => [
  home,
  join(home, ".playground"),
  join(home, "x", ".claude", "worktrees", "y"),
]

// PLAYGROUND_REPO set to the head's main checkout while both sides run, so mainCheckout() on canary's side reads it rather than its own unpacked folder; the caller's value is put back after
async function pinned<T>(repo: string | undefined, run: () => Promise<T>): Promise<T> {
  if (repo === undefined) return run()
  const was = process.env.PLAYGROUND_REPO
  process.env.PLAYGROUND_REPO = repo
  try {
    return await run()
  } finally {
    if (was === undefined) delete process.env.PLAYGROUND_REPO
    else process.env.PLAYGROUND_REPO = was
  }
}

// The most starts of git the head's hooks made in one call or form, printed after the run beside the limit a call is held to
let most = 0
export const mostStarts = (): number => most

// The env a call reaches check() under: the home and PATH alone unless the run gives more (envOf, below); main undefined leaves a hook's own default in place, as a call with no third argument does
const allows = (check: Check, call: Call, env: Env, main?: string, repo?: string) =>
  pinned(repo, async () => {
    const starts = noStarts()
    const raw = JSON.stringify({
      cwd: call.cwd,
      hook_event_name: "PreToolUse",
      ...(call.session === undefined ? {} : { session_id: call.session }),
      tool_input: { command: call.command },
      tool_name: "Bash",
    })
    const reason = await withGitCount({ note: () => {}, starts, until: clock() + DAY }, () =>
      check(raw, env, main),
    )
    most = Math.max(most, starts[0]!)
    return reason === undefined
  })

const bare = (home: string) => (): Env => ({ HOME: home, PATH: process.env.PATH })

// The endpoint spawn.sh's GLM launch points ANTHROPIC_BASE_URL at, which no-glm-heavy-path's onGlm reads as a GLM session
export const GLM_BASE_URL = "https://api.z.ai/api/anthropic"

// Each call's env: the home, PATH and the scratch data folder, with --glm ANTHROPIC_BASE_URL at the GLM endpoint; PLAYGROUND_ROLE set to --role's role, or with --role session to the role the roster gives the call's session by its transcript name, its session named in a scratch registry (CLAUDE_CONFIG_DIR); a name the roster lacks keeps the default, PLAYGROUND_ROLE unset, where a hook places the session by its name itself
export const envOf =
  ({
    config,
    data,
    glm,
    home,
    role,
    roles,
  }: {
    config?: string
    data: string
    glm?: boolean
    home: string
    role?: string
    roles?: Map<string, string>
  }) =>
  (call: Call): Env => {
    const own = role === "session" ? roles?.get(call.name ?? "") || undefined : role
    return {
      ...(glm ? { ANTHROPIC_BASE_URL: GLM_BASE_URL } : {}),
      ...(config === undefined ? {} : { CLAUDE_CONFIG_DIR: config }),
      HOME: home,
      PATH: process.env.PATH,
      PLAYGROUND_DATA_DIR: data,
      ...(own === undefined ? {} : { PLAYGROUND_ROLE: own }),
    }
  }

// The roster the run reads roles from, copied into the scratch folder; every other entry is linked
export const COPIED = ["hook-outside-pr", "roster.json"]

// writing-first's marks, started empty, since today's marks would decide a past call: a replay writes each session's mark as its transcript loads the skill (replay, below)
export const EMPTY = ["writing-first"]

// A data folder of the run's own, so a check()'s write lands there while every read and protected path resolves to the real data folder's entry through its link; ops is a folder of its own whose entries link to the real ones but two: the outbox, started empty, since a line a check() queues there (no-protected-push's to the dispatcher) would reach a live session, and guards-unread.log, left out, since a replayed call would add its row to the live log
export function scratchData(real: string, base = tmpdir()): string {
  const data = mkdtempSync(join(base, "hook-differential-data-"))
  for (const entry of existsSync(real) ? readdirSync(real) : [])
    if (COPIED.includes(entry)) cpSync(join(real, entry), join(data, entry), { recursive: true })
    else if (entry === "ops") {
      mkdirSync(join(data, entry))
      for (const own of readdirSync(join(real, entry)))
        if (own !== "outbox" && own !== "guards-unread.log")
          symlinkSync(join(real, entry, own), join(data, entry, own))
    } else if (!EMPTY.includes(entry)) symlinkSync(join(real, entry), join(data, entry))
  for (const entry of EMPTY) mkdirSync(join(data, entry))
  mkdirSync(join(data, "ops", "outbox"), { recursive: true })
  return data
}

// The config entries a hook reads besides the registry, linked from the real config folder: writing-first's installed skill and plugins
const CONFIG_LINKS = ["plugins", "settings.json", "skills"]

// The role the roster's kind gives each transcript name, from the real data folder, and a scratch registry naming each named session, for --role session
export async function sessionRoles(list: Call[], real: Env, base = tmpdir()) {
  const config = mkdtempSync(join(base, "hook-differential-config-"))
  mkdirSync(join(config, "sessions"))
  const own = real.CLAUDE_CONFIG_DIR || join(real.HOME || homedir(), ".claude")
  for (const entry of CONFIG_LINKS)
    if (existsSync(join(own, entry))) symlinkSync(join(own, entry), join(config, entry))
  const roles = new Map<string, string>()
  for (const { name, session } of list) {
    if (!name) continue
    if (!roles.has(name)) roles.set(name, await rosterRole(name, real))
    if (session)
      writeFileSync(
        join(config, "sessions", `${session}.json`),
        JSON.stringify({ name, sessionId: session }),
      )
  }
  return { config, roles }
}

// Each form from each folder through both hooks: the same, newly allowed and newly refused, each split by the form's class (a form with no class is outside it)
export async function sweep(
  canary: Check,
  head: Check,
  forms: Form[],
  home: string,
  main?: string,
  repo?: string,
  env: (call: Call) => Env = bare(home),
) {
  const counts = {
    cases: 0,
    forms: forms.length,
    "newly allowed": { inClass: 0, outClass: 0 } as Tally,
    "newly refused": { inClass: 0, outClass: 0 } as Tally,
    same: 0,
  }
  const changed: string[] = []
  for (const { command, inClass } of forms)
    for (const cwd of cwdsOf(home)) {
      counts.cases++
      const own = env({ command, cwd })
      const [was, now] = await underOneLoad(async () => [
        await allows(canary, { command, cwd }, own, main, repo),
        await allows(head, { command, cwd }, own, main, repo),
      ])
      if (was === now) {
        counts.same++
        continue
      }
      counts[now ? "newly allowed" : "newly refused"][inClass ? "inClass" : "outClass"]++
      if (!now || !inClass) changed.push(`${now ? "allowed" : "refused"} ${cwd} :: ${command}`)
    }
  return { changed, counts }
}

// A prompt that loads writing-for-agents as writing-first's UserPromptSubmit reads one, or as the transcript records a typed command
const COMMAND = new RegExp(`<command-name>/(?:[\\w./-]+:)?${SKILL}</command-name>`)
const typed = (content: unknown) =>
  (typeof content === "string"
    ? [{ text: content, type: "text" }]
    : Array.isArray(content)
      ? content
      : []
  ).some(
    (part: { text?: unknown; type?: unknown } | null) =>
      part?.type === "text" &&
      typeof part.text === "string" &&
      (TYPED.test(part.text) || COMMAND.test(part.text)),
  )

// Every Bash call of the transcripts under `projects` newer than `since`, a sub-agent's nested ones included, one per folder and command; bySession keeps one per session, load state, folder and command, each with its session, the name its transcript's agent-name lines last gave it, and whether its transcript had loaded writing-for-agents since its last compaction, a load before `since` included; glm keeps only the calls a GLM model made, by each call's own `message.model`, from every transcript whatever its age
export async function calls(
  projects: string,
  since: number,
  bySession = false,
  glm = false,
): Promise<Call[]> {
  const found = new Map<string, Call>()
  const names = new Map<string, string>()
  const from = glm ? 0 : since
  const files = existsSync(projects) ? readdirSync(projects, { recursive: true }) : []
  for (const file of files.map(String).filter((f) => f.endsWith(".jsonl"))) {
    const path = join(projects, file)
    if (statSync(path).mtimeMs < from) continue
    let loaded = false
    for (const line of (await Bun.file(path).text()).split("\n")) {
      const named = bySession && line.includes('"agent-name"')
      const marks = bySession && (line.includes('"compact_boundary"') || line.includes(SKILL))
      if (!line.includes('"Bash"') && !named && !marks) continue
      let entry: {
        agentName?: unknown
        cwd?: unknown
        isCompactSummary?: unknown
        message?: { content?: unknown; model?: unknown }
        sessionId?: unknown
        subtype?: unknown
        timestamp?: string
        type?: unknown
      }
      try {
        entry = JSON.parse(line)
      } catch {
        continue
      }
      const session = typeof entry.sessionId === "string" ? entry.sessionId : undefined
      if (named && entry.type === "agent-name" && session && typeof entry.agentName === "string") {
        names.set(session, entry.agentName)
        continue
      }
      // writing-first's SessionStart clears a session's marks at each compaction
      if (entry.type === "system" && entry.subtype === "compact_boundary") {
        loaded = false
        continue
      }
      // a compaction's summary can quote a typed load, which writing-first cleared at the compaction
      if (entry.type === "user" && entry.isCompactSummary !== true && typed(entry.message?.content))
        loaded = true
      const model = typeof entry.message?.model === "string" ? entry.message.model : ""
      const content = Array.isArray(entry.message?.content) ? entry.message.content : []
      for (const part of content as {
        input?: { command?: unknown; skill?: unknown }
        name?: string
        type?: string
      }[]) {
        if (part?.type !== "tool_use") continue
        if (part.name === "Skill" && typeof part.input?.skill === "string")
          loaded ||= LOADS.test(part.input.skill)
        if (part.name !== "Bash" || typeof part.input?.command !== "string") continue
        if (Date.parse(entry.timestamp ?? "") < from || typeof entry.cwd !== "string") continue
        if (glm && !model.startsWith("glm")) continue
        found.set(
          `${bySession ? `${session}\0${loaded}` : ""}\0${entry.cwd}\0${part.input.command}`,
          {
            command: part.input.command,
            cwd: entry.cwd,
            ...(bySession ? { loaded, session } : {}),
          },
        )
      }
    }
  }
  const list = [...found.values()]
  for (const call of list)
    if (call.session && names.has(call.session)) call.name = names.get(call.session)
  return list
}

// Printed once by a replay that judged a call from the stand-in
export const STANDIN_NOTE =
  "hook-differential: each factory worktree call, and each call to a gone folder, is judged from a stand-in, so check a change to how a guard reads a worktree's own changed or untracked files or its commits, or treats a missing worktree or folder, another way"

// How a replay judges a call that names a factory worktree, there or gone, or goes to a gone folder: the two checks built with the stand-in's main checkout, whether every state is judged whatever the first one ran, the live Dashboard's real checkout when there is one, the main argument a TAKES_MAIN hook gets, and the real main checkout the call names
export type Gone = {
  canary: Check
  everyState: boolean
  head: Check
  live?: string
  main?: string
  real: string
  standin: Standin
}

type View = { call: Call; state?: State }

// Each call from its own folder through both hooks: the same, newly allowed and newly refused; a call that goes to a factory worktree or a gone folder is judged from the stand-in's first state, and in the other states when that ran a program that reads the branch, equal ones once; a difference is judged a second time, and counts only when it comes out the same; the calls made before their transcript's load go first, then each loaded call's session is marked in its scratch data folder as writing-first marks a load, and its calls follow
export async function replay(
  canary: Check,
  head: Check,
  list: Call[],
  home: string,
  main?: string,
  repo?: string,
  env: (call: Call) => Env = bare(home),
  gone?: Gone,
) {
  const counts = {
    calls: 0,
    "did not repeat": 0,
    "from a stand-in": 0,
    merged: 0,
    "newly allowed": 0,
    "newly refused": 0,
    "not judged": 0,
    same: 0,
  }
  const changed: string[] = []
  const unrepeated: string[] = []
  const thrown: string[] = []
  const causes = { "go to a missing folder": 0, threw: 0 }
  const planned: { call: Call; views: View[] }[] = []
  const equal = new Set<string>()
  for (const call of list) {
    const moved: View[] = []
    for (const state of gone ? STATES : []) {
      const { live, real, standin } = gone!
      const to = standinCall(call, { home, live, main: real, standin, state })
      if (to) moved.push({ call: to, state })
    }
    if (moved.length > 0) {
      const { command, cwd } = moved[0]!.call
      const key = JSON.stringify([command, cwd, call.name ?? "", call.loaded ?? false])
      if (equal.has(key)) {
        counts.merged++
        continue
      }
      equal.add(key)
      counts["from a stand-in"]++
    }
    planned.push({ call, views: moved.length > 0 ? moved : [{ call }] })
  }
  counts.calls = planned.length
  const verdicts = ({ call, state }: View) => {
    const own = env(call)
    const [was, now, at, under] = state
      ? [gone!.canary, gone!.head, gone!.main, gone!.standin.main]
      : [canary, head, main, repo]
    return underOneLoad(async () => [
      await allows(was, call, own, at, under),
      await allows(now, call, own, at, under),
    ])
  }
  const judge = async ({ call, views }: (typeof planned)[number]) => {
    const found = { changed: new Map<string, State[]>(), unrepeated: new Map<string, State[]>() }
    const line = (verdict: string, states: State[]) =>
      `${verdict} ${call.cwd}${states.length > 0 ? ` [from a stand-in: ${states.join(", ")}]` : ""} :: ${call.command.slice(0, 300)}`
    let unjudged: keyof typeof causes | undefined
    // whether the other states can answer otherwise than the first, unknown until it is judged
    let others = true
    for (const [i, view] of views.entries()) {
      if (i > 0 && !others) break
      // a guard reads nothing in a missing folder on either side, so equal verdicts there judge nothing
      const missing = stillGone(view.call, home)
      try {
        const { read, value } = await watched(() => verdicts(view))
        if (i === 0) others = gone?.everyState === true || read
        const [was, now] = value
        if (was === now) {
          if (missing) unjudged ??= "go to a missing folder"
          continue
        }
        // a state left unjudged answers as the first one did
        const states = !view.state ? [] : others ? [view.state] : [...STATES]
        const [wasAgain, nowAgain] = await verdicts(view)
        const into = found[was === wasAgain && now === nowAgain ? "changed" : "unrepeated"]
        const verdict = now ? "allowed" : "refused"
        into.set(verdict, [...(into.get(verdict) ?? []), ...states])
      } catch (error) {
        unjudged = "threw"
        const threw = error instanceof Error ? error.message.split("\n")[0] : String(error)
        thrown.push(`${line("not judged", view.state ? [view.state] : [])} (threw: ${threw})`)
      }
    }
    if (found.changed.has("allowed")) counts["newly allowed"]++
    if (found.changed.has("refused")) counts["newly refused"]++
    if (found.unrepeated.size > 0) counts["did not repeat"]++
    if (unjudged) {
      counts["not judged"]++
      causes[unjudged]++
    } else if (found.changed.size === 0) counts.same++
    for (const [verdict, states] of found.changed) changed.push(line(verdict, states))
    for (const [verdict, states] of found.unrepeated) unrepeated.push(line(verdict, states))
  }
  const loaded = planned.filter(({ call }) => call.loaded)
  for (const one of planned) if (!one.call.loaded) await judge(one)
  for (const { call } of loaded) {
    const data = env(call).PLAYGROUND_DATA_DIR
    const mark = data && markOf({ session_id: call.session }, { PLAYGROUND_DATA_DIR: data })
    if (!mark) continue
    mkdirSync(dirname(mark), { recursive: true })
    writeFileSync(mark, "")
  }
  for (const one of loaded) await judge(one)
  return { causes, changed, counts, thrown, unrepeated }
}

const git = (cwd: string, args: string[]) => {
  const run = Bun.spawnSync(["git", ...args], {
    cwd,
    env: ownEnv(),
    stderr: "pipe",
    stdout: "pipe",
  })
  if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr.toString().trim()}`)
  return run.stdout.toString().trim()
}

// canary's whole tree at the sha, installed from its own lockfile with no install scripts in a folder of its own, then renamed to `base/<sha>`, so its hooks load canary's packages, extensions/core and dependencies, never the head's, and two runs against one sha never install into the same folder
export function canaryTree({
  base,
  root,
  run,
  sha,
}: {
  base: string
  root: string
  run: (
    argv: string[],
    cwd: string,
    stdin?: Uint8Array,
  ) => { exitCode: number | null; stdout: Uint8Array }
  sha: string
}): string {
  const dir = join(base, sha)
  if (existsSync(join(dir, ".installed"))) return dir
  mkdirSync(base, { recursive: true })
  const build = mkdtempSync(join(base, `${sha}.`))
  const archive = run(["git", "archive", sha], root)
  if (
    archive.exitCode !== 0 ||
    run(["tar", "-x", "-C", build], build, archive.stdout).exitCode !== 0
  )
    throw new Error(`could not unpack ${sha}`)
  if (run(["bun", "install", "--frozen-lockfile", "--ignore-scripts"], build).exitCode !== 0)
    throw new Error(`could not install ${sha}'s dependencies in ${build}`)
  writeFileSync(join(build, ".installed"), "")
  try {
    renameSync(build, dir)
  } catch (error) {
    if (!existsSync(join(dir, ".installed"))) throw error
  }
  return dir
}

// The error a module throws as a fresh bun process imports it, else undefined: a hook's Worker resolves its packages again at each call, so a package the tree lost after the run loaded it fails there and the hook's onerror allows the call; a process of its own, since Bun keeps a failed resolution for every later Worker in the same process, and it exits once the import ends, since a Worker module's onmessage keeps a process open
const loadError = async (file: string) => {
  const run = Bun.spawn(
    ["bun", "--no-env-file", "-e", `await import(${JSON.stringify(file)}); process.exit()`],
    {
      stderr: "pipe",
      stdout: "ignore",
    },
  )
  const [code, stderr] = await Promise.all([run.exited, new Response(run.stderr).text()])
  return code === 0
    ? undefined
    : (stderr.split("\n").find((line) => line.startsWith("error:")) ?? stderr.trim())
}

// The first of canary's measured hooks and its hooks' Worker modules (scripts/hooks/*-worker.ts) that fails to load, with its error, else undefined
export async function unloaded(tree: string, hooks: string[]): Promise<string | undefined> {
  const dir = join(tree, "scripts/hooks")
  const files = [
    ...hooks.map((hook) => join(dir, `${hook}.ts`)).filter((file) => existsSync(file)),
    ...[...new Bun.Glob("*-worker.ts").scanSync(dir)].map((file) => join(dir, file)),
  ]
  for (const file of files) {
    const error = await loadError(file)
    if (error !== undefined) return `${file}: ${error}`
  }
}

// canary's tree once every module unloaded() checks loads there: macOS's daily temp cleaner empties an installed package by its files' age, leaving canaryTree's .installed, so such a tree is moved aside for the cleaner and built again, and one that still fails throws
export async function loadedTree(build: () => string, hooks: string[]): Promise<string> {
  const tree = build()
  if ((await unloaded(tree, hooks)) === undefined) return tree
  try {
    renameSync(tree, `${tree}.pruned-${Date.now()}`)
  } catch {
    // another run against the sha moved it first
  }
  const again = build()
  const error = await unloaded(again, hooks)
  if (error !== undefined) throw new Error(`canary's tree cannot load ${error}`)
  return again
}

type Guard = { name: string; run: (raw: string, env: Env) => Promise<string | undefined> }

// A hook's check(), but a TAKES_LOAD hook's takes the pinned load, and guards' runs each TAKES_MAIN guard with the head's main checkout, since guards gives them none and each would read its own tree as main, canary's unpacked one on canary's side, each IN_THREAD guard by its check() and each TAKES_LOAD guard by its refusal() with the pinned load; a guards with no GUARDS export keeps its own
export async function checkOf(file: string, hook: string, main: string): Promise<Check> {
  const own = await import(file)
  if (TAKES_LOAD.includes(hook)) return (raw, env) => own.check(raw, env, load5())
  if (hook !== "guards" || !Array.isArray(own.GUARDS)) return own.check
  const guards = await Promise.all(
    (own.GUARDS as Guard[]).map(async (guard) => {
      const inThread = IN_THREAD.includes(guard.name)
      const takesLoad = TAKES_LOAD.includes(guard.name)
      if (!TAKES_MAIN.includes(guard.name) && !inThread && !takesLoad) return guard
      const { check, refusal } = await import(join(dirname(file), `${guard.name}.ts`))
      if (inThread) return { ...guard, run: (raw: string, env: Env) => check(raw, env) }
      if (takesLoad) return { ...guard, run: (raw: string, env: Env) => refusal(raw, env, load5()) }
      return { ...guard, run: (raw: string, env: Env) => check(raw, env, main) }
    }),
  )
  return (raw, env) => own.check(raw, env, guards)
}

const option = (args: string[], name: string) => {
  const at = args.indexOf(name)
  return at === -1 ? undefined : args[at + 1]
}

type Options = {
  all: boolean
  formsAt?: string
  fresh: boolean
  glm: boolean
  hooks: string[]
  hours: number
  mode: "replay" | "sweep"
  ref: string
  role?: string
}

const SHOWN = 20

const STANDIN_PREFIX = "hook-differential-standin-"

// The changed lines a hook prints and stores, each led by the hook's name: the first 20, then one line naming how many more it cut, or every one with --all
export const linesOf = (hook: string, changed: string[], all: boolean): string[] => [
  ...(all ? changed : changed.slice(0, SHOWN)).map((line) => `${hook}: ${line}`),
  ...(!all && changed.length > SHOWN
    ? [`${hook}: ${changed.length - SHOWN} more lines not shown (--all prints them)`]
    : []),
]

export function parse(args: string[]): Options | undefined {
  const [mode] = args
  const ref = option(args, "--canary")
  const hooks = args.flatMap((a, i) => (args[i - 1] === "--hook" ? [a] : []))
  const formsAt = option(args, "--forms")
  const hours = Number(option(args, "--hours") ?? 24)
  const role = option(args, "--role")
  const glm = args.includes("--glm")
  if (
    (mode !== "sweep" && mode !== "replay") ||
    !ref ||
    hooks.length === 0 ||
    (mode === "sweep" && (!formsAt || glm || role === "session")) ||
    !(hours > 0) ||
    (args.includes("--role") && (!role || role.startsWith("-")))
  )
    return undefined
  return {
    all: args.includes("--all"),
    formsAt,
    fresh: args.includes("--fresh"),
    glm,
    hooks,
    hours,
    mode,
    ref,
    role,
  }
}

// The newest mtime of the transcripts under `projects`, so a replay's key moves with each new call
const newest = (projects: string) =>
  existsSync(projects)
    ? Math.max(
        0,
        ...readdirSync(projects, { recursive: true })
          .map(String)
          .filter((f) => f.endsWith(".jsonl"))
          .map((f) => statSync(join(projects, f)).mtimeMs),
      )
    : 0

type Key = { canary: string; head: string; input: string; key: string }

// The head's tree when the worktree has no modified or untracked file
const cleanTree = (root: string) =>
  git(root, ["status", "--porcelain", "--untracked-files=all"]) === ""
    ? git(root, ["rev-parse", "HEAD^{tree}"])
    : undefined

const formsBlob = (root: string, options: Options) =>
  git(root, ["hash-object", resolve(options.formsAt!)])

// A run's key: the head's tree at a clean worktree, the canary sha, the mode with its inputs (the forms module's blob, or the hours and the newest transcript), the sorted hooks, --all, --role and --glm; a worktree with any modified or untracked file has none
export function keyOf({
  canary,
  options,
  projects,
  root,
}: {
  canary: string
  options: Options
  projects: string
  root: string
}): Key | undefined {
  const head = cleanTree(root)
  if (!head) return undefined
  const input =
    options.mode === "sweep" ? formsBlob(root, options) : `${options.hours}:${newest(projects)}`
  const key = new Bun.CryptoHasher("sha256")
    .update(
      JSON.stringify([
        head,
        canary,
        options.mode,
        input,
        options.hooks.toSorted(),
        options.all,
        options.role ?? "",
        options.glm,
      ]),
    )
    .digest("hex")
    .slice(0, 16)
  return { canary, head, input, key }
}

// Whether the worktree is still clean at the key's tree, and a sweep's forms module still the key's blob, so a run whose inputs moved under it stores nothing
export const unmoved = (root: string, found: Key, options: Options) =>
  cleanTree(root) === found.head &&
  (options.mode !== "sweep" || formsBlob(root, options) === found.input)

type Result = { at: string; canary: string; changed: string[]; counts: string[]; head: string }

export const resultPath = (data: string, key: string) =>
  join(data, "hook-differential", "results", `${key}.json`)

// The result stored under the key, while it is under a day old
export async function stored(
  data: string,
  key: string,
  now = Date.now(),
): Promise<Result | undefined> {
  const file = Bun.file(resultPath(data, key))
  if (!(await file.exists())) return undefined
  const result: Result = await file.json()
  return now - Date.parse(result.at) < DAY ? result : undefined
}

export async function store(
  data: string,
  { canary, head, key }: Key,
  result: Pick<Result, "changed" | "counts">,
) {
  await Bun.write(
    resultPath(data, key),
    JSON.stringify({ at: new Date().toISOString(), canary, head, ...result }),
  )
}

const projectsOf = (env: Record<string, string | undefined>, home: string) =>
  join(env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "projects")

const commitOf = (root: string, ref: string) =>
  git(root, ["rev-parse", "--verify", `${ref}^{commit}`])

// The stored result a run with these options would reproduce, printed under its `reused:` line; false when it runs fresh
export async function reuse(args: string[], cwd: string, env: Record<string, string | undefined>) {
  const options = parse(args)
  if (!options || options.fresh) return false
  const home = env.HOME || homedir()
  let found: Key | undefined
  let result: Result | undefined
  try {
    const root = git(cwd, ["rev-parse", "--show-toplevel"])
    const canary = commitOf(root, options.ref)
    found = keyOf({ canary, options, projects: projectsOf(env, home), root })
    result = found && (await stored(dataDirOf(env, home), found.key))
  } catch {
    return false
  }
  if (!found || !result) return false
  console.log(
    `reused: ${found.key} from ${result.at}, head ${result.head}, canary ${result.canary}`,
  )
  for (const line of result.counts) console.log(line)
  for (const line of result.changed) console.error(line)
  return true
}

async function main(args: string[]): Promise<number> {
  const options = parse(args)
  if (!options) {
    console.error(USAGE)
    return 2
  }
  const { formsAt, glm, hooks, hours, mode, ref, role } = options
  const root = git(process.cwd(), ["rev-parse", "--show-toplevel"])
  const missing = hooks.filter((h) => !existsSync(join(root, "scripts/hooks", `${h}.ts`)))
  if (missing.length > 0) {
    console.error(`hook-differential: no hook named ${missing.join(", ")} in scripts/hooks`)
    return 2
  }
  const home = process.env.HOME || homedir()
  const sha = commitOf(root, ref)
  const projects = projectsOf(process.env, home)
  const found = keyOf({ canary: sha, options, projects, root })
  const forms: Form[] = formsAt ? (await import(resolve(formsAt))).forms : []
  if (mode === "sweep" && !Array.isArray(forms)) {
    console.error(`hook-differential: the --forms module exports no forms array\n${USAGE}`)
    return 2
  }
  const before = await loadedTree(
    () =>
      canaryTree({
        base: join(tmpdir(), "hook-differential"),
        root,
        run: (argv, cwd, stdin) =>
          Bun.spawnSync(argv, { cwd, env: ownEnv(), stderr: "inherit", stdin, stdout: "pipe" }),
        sha,
      }),
    hooks,
  )
  const list =
    mode === "replay"
      ? await calls(projects, Date.now() - hours * 3600 * 1000, role === "session", glm)
      : []
  const real = dataDirOf(process.env, home)
  const session =
    role === "session" ? await sessionRoles(list, { ...process.env, HOME: home }) : undefined
  const defaulted = session
    ? {
        "default role": list.filter((c) => !session.roles.get(c.name ?? "")).length,
        marked: list.filter((c) => c.loaded).length,
      }
    : {}
  const headMain = dirname(git(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]))
  // canary's unpacked tree has no git origin, so setting.ts's factoryRepo would read none there and no-protected-push would count every repository as the factory's: the tree takes the head main checkout's origin, so both sides read the same repository
  const origin = Bun.spawnSync(["git", "-C", headMain, "remote", "get-url", "origin"], {
    env: ownEnv(),
    stderr: "ignore",
  })
  if (origin.exitCode === 0) {
    git(before, ["init", "-q"])
    git(before, ["config", "remote.origin.url", origin.stdout.toString().trim()])
  }
  const result = { changed: [] as string[], counts: [] as string[] }
  // a run stopped by a signal leaves its stand-in behind, so the next one removes those past a day old
  if (mode === "replay") removeStale(STANDIN_PREFIX, tmpdir(), DAY, new Date())
  const scratch = mode === "replay" ? makeScratch(STANDIN_PREFIX) : undefined
  try {
    const url = origin.exitCode === 0 ? origin.stdout.toString().trim() : undefined
    const settings = readPolicySync(real).settings ?? { schemaVersion: 1, values: {} }
    const branch = liveSettings.get(settings, "live.branch")
    const dashboard = liveCheckout(headMain, { PLAYGROUND_DATA_DIR: real })
    const standin = scratch
      ? makeStandin({ dir: scratch, live: branch, sha, source: headMain, url })
      : undefined
    for (const hook of hooks) {
      const own = join(before, "scripts/hooks", `${hook}.ts`)
      const absent = !existsSync(own)
      // A hook canary lacks is measured against a baseline that allows every call, so each refusal it makes counts as newly refused
      const checks = async (main: string): Promise<[Check, Check]> => [
        absent ? () => undefined : await checkOf(own, hook, main),
        await checkOf(join(root, "scripts/hooks", `${hook}.ts`), hook, main),
      ]
      const mainOf = (at: string) => (TAKES_MAIN.includes(hook) ? at : undefined)
      const [canary, head] = await checks(headMain)
      // a scratch data folder per hook, so the marks one hook's replay writes never reach the next's
      const env = envOf({ ...session, data: scratchData(real), glm, home, role })
      let gone: Gone | undefined
      if (standin) {
        const [was, now] = await checks(standin.main)
        gone = {
          canary: was,
          head: now,
          everyState: READS_HEAD_FILES.includes(hook),
          live: dashboard,
          main: mainOf(standin.main),
          real: headMain,
          standin,
        }
      }
      const { causes, changed, counts, thrown, unrepeated } =
        mode === "sweep"
          ? {
              ...(await sweep(canary, head, forms, home, mainOf(headMain), headMain, env)),
              causes: {},
              thrown: [],
              unrepeated: [],
            }
          : await replay(canary, head, list, home, mainOf(headMain), headMain, env, gone)
      const unjudged = Object.entries(causes).map(([cause, n]) => `${n} ${cause}`)
      const noted =
        "from a stand-in" in counts &&
        counts["from a stand-in"] > 0 &&
        !result.changed.includes(STANDIN_NOTE)
      const baseline = absent ? { baseline: "allow-all: canary has no such hook" } : {}
      result.counts.push(
        JSON.stringify({
          hook,
          ...baseline,
          ...(glm ? { glm } : {}),
          ...(role ? { role } : {}),
          ...defaulted,
          ...counts,
        }),
      )
      console.log(result.counts.at(-1))
      for (const line of [
        ...(noted ? [STANDIN_NOTE] : []),
        ...linesOf(hook, changed, options.all),
        ...(unrepeated.length > 0
          ? [`${hook}: differences that did not repeat when judged again:`]
          : []),
        ...linesOf(hook, unrepeated, options.all),
        ...(unjudged.length > 0 ? [`${hook}: not judged, by cause: ${unjudged.join(", ")}`] : []),
        ...linesOf(hook, thrown, options.all),
      ]) {
        result.changed.push(line)
        console.error(line)
      }
    }
  } finally {
    if (scratch) removeScratch(scratch)
  }
  // a tree the temp cleaner emptied mid-run let canary's Worker allow each later call, so the run fails and stores nothing
  const lost = await unloaded(before, hooks)
  if (lost !== undefined) {
    console.error(
      `hook-differential: canary's tree lost a package during the run, so run it again: ${lost}`,
    )
    return 1
  }
  console.error(`hook-differential: at most ${most} starts of git in one call, of ${MAX_STARTS}`)
  if (found && unmoved(root, found, options))
    await store(dataDirOf(process.env, home), found, result)
  return 0
}

if (import.meta.main) {
  if (await reuse(process.argv.slice(2), process.cwd(), process.env)) process.exit(0)
  const home = process.env.HOME || homedir()
  const argv = routed({
    argv: ["bun", import.meta.path, ...process.argv.slice(2)],
    cwd: process.cwd(),
    env: process.env,
    executable: (path) => {
      try {
        accessSync(path, constants.X_OK)
        return true
      } catch {
        return false
      }
    },
    home,
  })
  if (argv[0] === "bun") process.exit(await main(process.argv.slice(2)))
  const room = Bun.spawnSync([argv[0]!, "room"], {
    stderr: "ignore",
    stdout: "pipe",
    timeout: 10_000,
  })
  const waiting =
    (room.exitCode === 0 && /^\d+ \d+ \d+ (\d+)$/.exec(room.stdout.toString().trim())?.[1]) || "?"
  console.error(`hook-differential: queued through run-slot behind ${waiting} waiting`)
  process.exit(await Bun.spawn(argv, { stdio: ["inherit", "inherit", "inherit"] }).exited)
}
