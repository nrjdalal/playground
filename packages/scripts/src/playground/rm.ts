import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs"
import { homedir, hostname } from "node:os"
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path"

import { targetWords } from "@packages/config/delete-targets"
import { dispatcherOf, managerOf } from "@packages/config/kinds"
import { cloneOf } from "@packages/config/org"
import { dataDir } from "@packages/env/data-dir"
import {
  bareWorktree,
  bytesOf,
  type Clone,
  deleteWeights,
  isAgentBrowser,
  isWeights,
  linkPlaces,
  listTrash,
  type Proc,
  quarantine,
  removeReplay,
  replayPlace,
  restore,
  type Roots,
  type Refusal,
  type WorktreeGit,
  worktreeRepo,
} from "@packages/safe-delete"

import STATUSES from "../../../../scripts/roster-statuses.json"
import { ghRead, isUnreachable, type Unreachable } from "../gh-read"
import { dropPaths, peerArgv, readRecord } from "../machine-record/record"
import { mainCheckout } from "../main-checkout"
import { lsofName } from "../ops-tick/orphans"
import { peersOf } from "../ops-tick/peers"
import {
  type Approval,
  APPROVALS,
  approvalPicks,
  approvalsOf,
  CARD_ID,
  type CardPick,
  type CardState,
  listOf,
} from "../ops-tick/unused-card"
import { cardRefusals, type InboxItem, readItem, runPlayground } from "../pr-merge/inbox-card"
import { sessionName } from "../trash"
import { liveBranch } from "./probe"
import { removeSet, shardSet, type Sized } from "./shards"
import { takeLock } from "./spawn"

// The most playground rm --wait waits in all, for the lock and the cap together.
export const WAIT_MAX_MS = 5 * 60_000

export const RM_USAGE =
  'usage: playground rm <path> [[--card <id>] [--peer <machine>] | --wait] [--reason "<why>"] | --approve <id> <path> [--peer <machine>] [--keep] | --worktree <path> [--peer <machine> | --wait] [--discard] [--pr <url>] [--reason "<why>"] | --stray <path> [--reason "<why>"] | --list | --restore <id>'

export type RmArgs =
  | { approve: string; keep: boolean; path: string; peer?: string }
  | { list: true }
  | { restore: string }
  | {
      card?: string
      discard: boolean
      path: string
      peer?: string
      pr?: string
      reason: string
      stray?: true
      wait?: true
      worktree: boolean
    }

// playground rm's words: one path with an optional --card and --peer, --worktree's with an optional --peer, --discard and --pr, or --stray's, each with an optional --reason; an optional --wait on a path or a worktree that takes no --card or --peer; --approve's list id and path with an optional --peer and --keep; --list or --restore <id> alone.
export const rmArgs = (words: string[]): RmArgs | { error: string } => {
  if (words[0] === "--approve") {
    const [, approve, path, ...rest] = words
    let keep = false
    let peer: string | undefined
    for (let i = 0; i < rest.length; i++)
      if (rest[i] === "--keep" && !keep) keep = true
      else if (rest[i] === "--peer" && rest[i + 1] !== undefined && peer === undefined)
        peer = rest[++i]!
      else return { error: RM_USAGE }
    return approve === undefined ||
      path === undefined ||
      approve.startsWith("--") ||
      path.startsWith("--")
      ? { error: RM_USAGE }
      : { approve, keep, path, ...(peer === undefined ? {} : { peer }) }
  }
  const stray = words[0] === "--stray"
  if (stray) {
    const rest = words.slice(2)
    const reasoned = rest.length === 2 && rest[0] === "--reason"
    return words.length >= 2 && !words[1]!.startsWith("--") && (rest.length === 0 || reasoned)
      ? {
          discard: false,
          path: words[1]!,
          reason: reasoned ? rest[1]! : "playground rm",
          stray: true,
          worktree: false,
        }
      : { error: RM_USAGE }
  }
  if (words.length === 1 && words[0] === "--list") return { list: true }
  if (words.length === 2 && words[0] === "--restore") return { restore: words[1]! }
  let path: string | undefined
  let reason = "playground rm"
  let reasonGiven = false
  let worktree = false
  let discard = false
  let pr: string | undefined
  let card: string | undefined
  let peer: string | undefined
  let wait = false
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!
    if (word === "--reason" && words[i + 1] !== undefined) {
      reason = words[++i]!
      reasonGiven = true
    } else if (word === "--card" && words[i + 1] !== undefined && card === undefined)
      card = words[++i]!
    else if (word === "--peer" && words[i + 1] !== undefined && peer === undefined)
      peer = words[++i]!
    else if (word === "--discard" && !discard) discard = true
    else if (word === "--wait" && !wait) wait = true
    else if (word === "--pr" && words[i + 1] !== undefined && pr === undefined) pr = words[++i]!
    else if (word === "--worktree" && words[i + 1] !== undefined && path === undefined) {
      worktree = true
      path = words[++i]!
    } else if (!word.startsWith("--") && path === undefined) path = word
    else return { error: RM_USAGE }
  }
  return path === undefined ||
    (discard && !worktree) ||
    (pr !== undefined && !worktree) ||
    (card !== undefined && worktree) ||
    (wait && (card !== undefined || peer !== undefined)) ||
    (peer !== undefined && card !== undefined && reasonGiven)
    ? { error: RM_USAGE }
    : {
        ...(card === undefined ? {} : { card }),
        discard,
        path,
        ...(peer === undefined ? {} : { peer }),
        ...(pr === undefined ? {} : { pr }),
        reason,
        ...(wait ? { wait } : {}),
        worktree,
      }
}

export type PrState = "CLOSED" | "MERGED" | "OPEN"
export type Pr = { head: string; number: number; state: PrState }
// A worktree's PR read: its PR, "none" when gh answers with no PR, unreachable when ghRead skips or stops gh, null when no PR of its own reads.
export type PrRead = Pr | "none" | Unreachable | null
// A worktree's PR once it reads MERGED or CLOSED, as the hold check's freed: its head beside its number and state, or undefined while it reads OPEN or GitHub cannot read it. The hold check frees a row naming the worktree by its branch or by this PR's number only when the PR's head is the worktree's HEAD; commits past it keep the hold, named with them.
export const freedOf = (
  pr: PrRead,
): { head: string; number: number; state: "CLOSED" | "MERGED" } | undefined =>
  pr && pr !== "none" && !isUnreachable(pr) && pr.state !== "OPEN"
    ? { head: pr.head, number: pr.number, state: pr.state }
    : undefined

// What playground rm reads and calls beyond its words, so a test hands it a mkdtemp machine: the running clones, the folders it starts from, the default branch gh names for a worktree's repo, whether a merged PR holds a commit, every process with a working folder, the ops notify line to the dispatcher, the folders read for links into a worktree, a worktree's PR read by its --pr or else its branch (PrRead), and the session's name.
export type RmDeps = {
  // Each Remove approved on a nightly-clean list, read from the approvals file against the list nightly-clean saved or the last list's items it sent to Ops for a peer (listOf), or why none counts; absent where none is read.
  approvals?: (card: string) => Promise<CardPick[] | string>
  clones: () => Clone[]
  data: string
  // The Inbox item a --card names when it is no nightly-clean list, or why it did not read; absent where no Inbox is read.
  decision?: (card: string) => Promise<InboxItem | string>
  defaultBranch: (at: string) => string | null
  home: string
  // The live.branch setting, whose worktree rm never removes; it throws when the policy does not parse.
  liveBranch: () => string
  // this machine's short name, the one a list's item names
  machine?: string
  main: string
  merged: (sha: string, at: string) => boolean | null
  // The head of the PR at url once it reads MERGED, from gh in the worktree, else null.
  mergedHead: (path: string, url: string) => string | null
  notify: (text: string) => void
  // The clock the per-minute cap and --wait read, this machine's when absent.
  now?: () => Date
  // The one ssh to a peer: one command it runs on the named peer, or why the peer cannot be reached.
  peer?: (
    machine: string,
    command: string,
    stdin?: string,
  ) => Promise<{ code: number; out: string }>
  // A peer's <user@host> in the cluster, as a roster row's machine names it, or undefined for a name the cluster does not hold; absent, no peer is known.
  peerTarget?: (machine: string) => Promise<string | undefined>
  places: () => string[]
  prState: (path: string, pr?: string) => Promise<PrRead>
  procs: () => Proc[] | null
  // The roster the hold check reads, <data>/roster.json unless a peer's far end was sent the roster's machine's own.
  roster?: string
  session: () => Promise<string>
  // What --wait sleeps with, Bun.sleep when absent.
  sleep?: (ms: number) => Promise<void>
}

// lsof -F's names for each pid: its "p<pid>" line, then each "n<name>" line under it.
const namesByPid = (out: string): Map<number, string[]> => {
  const names = new Map<number, string[]>()
  let pid = 0
  for (const line of out.split("\n"))
    if (line.startsWith("p")) names.set((pid = Number(line.slice(1))), [])
    else if (line.startsWith("n")) names.get(pid)?.push(lsofName(line.slice(1)))
  return names
}

// Each process lsof gives a working folder, with its parent and command line from ps and its unix socket paths from a second lsof, or none when ps gives no row.
export const processesOf = (cwds: string, ps: string, sockets: string): Proc[] => {
  const rows = new Map<number, { command: string; ppid: number }>()
  for (const line of ps.split("\n")) {
    const row = /^\s*(\d+)\s+(\d+) (.*)$/.exec(line)
    if (row) rows.set(Number(row[1]), { command: row[3]!, ppid: Number(row[2]) })
  }
  if (!rows.size) return []
  const paths = namesByPid(sockets)
  return [...namesByPid(cwds)].flatMap(([pid, [cwd]]) =>
    cwd?.startsWith("/")
      ? [
          {
            command: rows.get(pid)?.command ?? "",
            cwd,
            pid,
            ppid: rows.get(pid)?.ppid,
            sockets: (paths.get(pid) ?? []).filter((p) => p.startsWith("/")),
          },
        ]
      : [],
  )
}

// run-slot's clone holder line, "<who> <pid> <iso>" then a tab, the source checkout, a tab and the destination, as the clone it names while its pid lives; a line with no source names none.
export const clonesOf = (line: string, alive: (pid: number) => boolean): Clone[] => {
  const [head = "", source, destination] = line.trim().split("\t")
  const [who, pidText] = head.split(" ")
  const pid = Number(pidText)
  return who && Number.isInteger(pid) && source && destination && alive(pid)
    ? [{ destination, pid, source, who }]
    : []
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}

// The clone run-slot's clone lane runs now, from its holder record in the data folder's ops folder, or none.
const clones = (data: string) => (): Clone[] => {
  try {
    return clonesOf(readFileSync(join(data, "ops", "run-slot-clone.holder"), "utf8"), alive)
  } catch {
    return []
  }
}

// A list command's output, or null when it did not run, a signal ended it or it failed: any exit but 0, though lsof also exits 1 on a whole list, so its exit 1 is a failure only with an error line.
const output = (argv: string[]): string | null => {
  try {
    const { exitCode, stderr, stdout } = Bun.spawnSync(argv, { stderr: "pipe", stdout: "pipe" })
    const whole =
      exitCode === 0 ||
      (argv[0] === "lsof" && exitCode === 1 && !/^lsof: (?!WARNING)/m.test(stderr.toString()))
    return whole ? stdout.toString() : null
  } catch {
    return null
  }
}

// Every process with a working folder, as lsof and ps list them, an agent-browser one with its sockets, or null when either cannot be read whole or lists none.
export const processes = (): Proc[] | null => {
  const cwds = output(["lsof", "-d", "cwd", "-Fpn"])
  const ps = output(["ps", "-axwwo", "pid=,ppid=,args="])
  if (cwds === null || ps === null) return null
  const browsers = processesOf(cwds, ps, "").filter((p) => isAgentBrowser(p.command))
  const sockets = browsers.length
    ? output(["lsof", "-a", "-U", "-p", browsers.map((p) => p.pid).join(","), "-Fpn"])
    : null
  const procs = processesOf(cwds, ps, sockets ?? "")
  return procs.length ? procs : null
}

// gh's stdout in the worktree, trimmed, through ghRead, or null when gh cannot answer, a skipped or stopped read included.
const ghOut = (args: string[], at: string): string | null => {
  const run = ghRead(args, { cwd: at })
  return "code" in run && run.code === 0 ? run.out.trim() : null
}

// Whether a merged PR holds the commit, from GitHub's REST list of the commit's PRs in the worktree's own repository, or null when gh cannot answer.
const merged = (sha: string, at: string): boolean | null => {
  const out = ghOut(
    ["api", `repos/{owner}/{repo}/commits/${sha}/pulls`, "--jq", "any(.[]; .merged_at != null)"],
    at,
  )
  return out === "true" || out === "false" ? out === "true" : null
}

// The default branch gh names for the worktree's repository, or null when gh cannot answer.
const defaultBranch = (at: string): string | null =>
  ghOut(["repo", "view", "--json", "defaultBranchRef", "--jq", ".defaultBranchRef.name"], at) ||
  null

// Pure: a worktree's PR state, counted only when exactly one PR answers, since a branch name used twice can find another's, that PR is this worktree's own (its branch is the worktree's, or its head is HEAD, so a stacked child does not pass under its parent's PR), and its head is HEAD or an ancestor of it; "none" when gh's list is empty; else null.
export const prStateOf = (
  prs: { headRefName: string; headRefOid: string; number: number; state: PrState }[] | null,
  at: { branch: string | null; head: string },
  holds: (sha: string) => boolean,
): Pr | "none" | null => {
  if (prs?.length === 0) return "none"
  const only = prs?.length === 1 ? prs[0]! : null
  if (!only || (only.headRefName !== at.branch && only.headRefOid !== at.head)) return null
  return only.headRefOid === at.head || holds(only.headRefOid)
    ? { head: only.headRefOid, number: only.number, state: only.state }
    : null
}

// The head of the PR at url once it reads MERGED, from gh in the worktree through ghRead, by the URL so it answers for that PR's own repo; null while it reads open or closed, or when gh cannot answer, a skipped or stopped read included.
const mergedHead = (path: string, url: string): string | null =>
  ghOut(
    [
      "pr",
      "view",
      url,
      "--json",
      "state,headRefOid",
      "--jq",
      'if .state == "MERGED" then .headRefOid else "" end',
    ],
    path,
  ) || null

// The worktree's own PR number as a holder field, from rm's prState answer, none when it names no PR or gh was unreachable.
export const ownPrOf = (own: PrRead | undefined): { ownPr?: number } =>
  own && own !== "none" && !isUnreachable(own) ? { ownPr: own.number } : {}

// A worktree's PR state from gh in it through ghRead, the --pr URL's else its branch's, by prStateOf, unreachable when ghRead skips or stops gh, or null when gh or git cannot answer.
const prState = async (path: string, pr?: string): Promise<PrRead> => {
  const gh = (args: string[]): unknown => {
    try {
      const run = ghRead(args, { cwd: path })
      if (isUnreachable(run)) return run
      return run.code === 0 ? JSON.parse(run.out) : null
    } catch {
      return null
    }
  }
  const head = gitIn(path, "rev-parse", "HEAD")
  if (!head.ok) return null
  const named = gitIn(path, "symbolic-ref", "--quiet", "--short", "HEAD")
  const branch = named.ok ? named.out : null
  if (!pr && !branch) return null
  const fields = ["--json", "headRefName,headRefOid,number,state"]
  const list = pr
    ? gh(["pr", "view", pr, ...fields, "--jq", "[.]"])
    : gh(["pr", "list", "--head", branch!, "--state", "all", "--limit", "2", ...fields])
  if (isUnreachable(list)) return list
  const states = new Set(["CLOSED", "MERGED", "OPEN"])
  const prs =
    Array.isArray(list) && list.every((p) => states.has(p?.state) && Number.isInteger(p?.number))
      ? list
      : null
  return prStateOf(
    prs,
    { branch, head: head.out },
    (sha) => gitIn(path, "merge-base", "--is-ancestor", sha, "HEAD").ok,
  )
}

// This machine's: run-slot's running clone, HOME, the data folder, the main checkout, gh for a repo's default branch and a merged PR, notify.sh to the dispatcher, linkPlaces' temp and scratchpad folders, lsof and ps, and the Claude Code registry's name for this session, else "shell".
export const rmDeps = (repo: string): RmDeps => ({
  clones: clones(dataDir()),
  data: dataDir(),
  defaultBranch,
  home: homedir(),
  liveBranch,
  main: mainCheckout(repo),
  merged,
  mergedHead,
  notify: (text) =>
    void Bun.spawnSync(["bash", join(repo, "scripts", "ops", "notify.sh"), "safe-delete", text], {
      env: { ...process.env, NOTIFY_TO: "dispatcher" },
      stderr: "ignore",
      stdout: "ignore",
    }),
  // The one ssh to a peer: shape sshArgs's argv, run it with stdin when given, and return its code with its stdout and stderr, where the far end prints a refusal, or why the peer cannot be reached.
  peer: async (machine, command, stdin) => {
    const home = homedir()
    const cluster = await peersOf(repo, home)
    if ("why" in cluster) return { code: 1, out: cluster.why }
    const peer = cluster.peers.find((p) => p.name === machine)
    if (!peer) return { code: 1, out: `no peer ${machine} in the cluster` }
    const clone = cloneOf(repo, home)
    if (clone === null) return { code: 1, out: `this checkout is not a plain path under ${home}` }
    const argv = peerArgv(cluster.key, peer.target, clone, command)
    const ran = await Bun.spawn(argv, {
      stdin: stdin === undefined ? "ignore" : new Blob([stdin]),
      stderr: "pipe",
      stdout: "pipe",
    })
    const [stdout, stderr] = await Promise.all([
      new Response(ran.stdout).text(),
      new Response(ran.stderr).text(),
      ran.exited,
    ])
    return { code: ran.exitCode ?? 1, out: `${stdout}${stderr}` }
  },
  peerTarget: async (machine) => {
    const cluster = await peersOf(repo, homedir())
    return "why" in cluster ? undefined : cluster.peers.find((p) => p.name === machine)?.target
  },
  places: linkPlaces,
  prState,
  procs: processes,
  session: sessionName,
  // the list's approved Removes, counted only against the list as nightly-clean saved it in its state file, tonight's or the last one's items sent to Ops for a peer (listOf)
  approvals: async (id) => {
    try {
      const counted = approvalPicks(
        approvalsOf(
          await Bun.file(join(dataDir(), "ops", "tick", APPROVALS))
            .text()
            .catch(() => ""),
        ),
        listOf(savedLists(dataDir()), id),
        id,
      )
      return typeof counted === "string" ? counted : counted.remove
    } catch (error) {
      return (error as Error).message
    }
  },
  decision: (card) => readItem(runPlayground, card),
  machine: hostname().split(".")[0]!,
})

const gitIn = (cwd: string, ...args: string[]) => {
  const run = Bun.spawnSync(["git", "-C", cwd, ...args], { stderr: "pipe", stdout: "pipe" })
  return {
    err: run.stderr.toString().trim(),
    ok: run.exitCode === 0,
    out: run.stdout.toString().trim(),
  }
}

// A worktree's git record, read before its move, or undefined when git cannot read it.
export const worktreeGit = (path: string): WorktreeGit | undefined => {
  const sha = gitIn(path, "rev-parse", "HEAD")
  const gitdir = gitIn(path, "rev-parse", "--absolute-git-dir")
  if (!sha.ok || !gitdir.ok) return undefined
  const branch = gitIn(path, "symbolic-ref", "--quiet", "--short", "HEAD")
  return { branch: branch.ok ? branch.out : null, gitdir: gitdir.out, sha: sha.out }
}

// A worktree's own repo, the main checkout or another, whose .git/worktrees/<name> its record folder is.
const repoOf = (git: WorktreeGit): string => dirname(dirname(dirname(git.gitdir)))

// Why a worktree's restore would leave it on another commit or unreadable, or null; a record folder still there is kept as it is.
const relinkRefusal = (main: string, git: WorktreeGit, bundle?: string): string | null => {
  if (existsSync(git.gitdir)) return null
  const at = git.branch
    ? gitIn(main, "rev-parse", "--verify", "--quiet", `refs/heads/${git.branch}`)
    : null
  if (at?.ok && at.out !== git.sha)
    return `the branch ${git.branch} now points at ${at.out}, not ${git.sha}, the commit the worktree held, so the restore leaves both as they are`
  if (at?.ok || gitIn(main, "cat-file", "-e", `${git.sha}^{commit}`).ok) return null
  return `the commit ${git.sha} the worktree held is gone from ${main}, so its restore would leave a folder git cannot read: ${bundle ? `git -C ${main} fetch ${bundle} HEAD brings it back from the bundle --discard kept; ` : ""}${git.branch ? `fetch that commit, run git -C ${main} branch ${git.branch} ${git.sha}, then restore it again` : "fetch that commit, then restore it again"}`
}

// Writes a gone git record back, recreates a gone branch at its commit and rebuilds the index from HEAD, keeping the files: null when done, else the step that failed.
const relink = (path: string, main: string, git: WorktreeGit): string | null => {
  if (existsSync(git.gitdir)) return null
  mkdirSync(git.gitdir, { recursive: true })
  writeFileSync(
    join(git.gitdir, "HEAD"),
    git.branch ? `ref: refs/heads/${git.branch}\n` : `${git.sha}\n`,
  )
  writeFileSync(join(git.gitdir, "commondir"), "../..\n")
  writeFileSync(join(git.gitdir, "gitdir"), `${join(path, ".git")}\n`)
  if (
    git.branch &&
    !gitIn(main, "show-ref", "--verify", "--quiet", `refs/heads/${git.branch}`).ok
  ) {
    const made = gitIn(main, "branch", git.branch, git.sha)
    if (!made.ok) return `git branch ${git.branch} ${git.sha} failed: ${made.err}`
  }
  const reset = gitIn(path, "reset", "-q")
  return reset.ok ? null : `git reset -q failed: ${reset.err}`
}

// playground rm: one quarantine, list or restore against the deps' HOME, main checkout and trash; a protected or tripwire refusal goes to the dispatcher; exit 0 done, 1 refused, 2 a usage error.
export async function runRm(words: string[], deps: RmDeps): Promise<number> {
  const args = rmArgs(words)
  if ("error" in args) {
    console.error(`playground: ${args.error}`)
    return 2
  }
  const roots: Roots = { home: deps.home, main: deps.main, trash: join(deps.data, "trash") }
  if ("list" in args) {
    for (const entry of listTrash(roots.trash))
      console.log(
        `${entry.id}  ${entry.path}  ${entry.files} files, ${entry.size} bytes, by ${entry.session}: ${entry.reason}`,
      )
    return 0
  }
  const kept =
    "restore" in args
      ? listTrash(roots.trash).find((entry) => entry.id === args.restore)
      : undefined
  // a clone's git record is its own .git, which comes back with the folder, told by its shape since git prints it past symlinks; only a linked worktree's .git/worktrees/<name> is relinked
  const keptGit = kept?.git && basename(kept.git.gitdir) !== ".git" ? kept.git : undefined
  const relinkRefused = keptGit && relinkRefusal(repoOf(keptGit), keptGit, kept?.bundle)
  if (relinkRefused) {
    console.error(`playground: ${relinkRefused}`)
    return 1
  }
  if ("restore" in args) {
    const caller = kept?.stray ? await strayCaller(deps, "restored") : null
    if (caller && "refused" in caller) {
      console.error(`playground: ${caller.refused}`)
      return 1
    }
    const done = restore(args.restore, roots)
    if ("refused" in done) {
      if (done.kind !== "refused") deps.notify(`restore: ${done.refused}`)
      console.error(`playground: ${done.refused}`)
      return 1
    }
    const relinked = keptGit ? relink(done.path, repoOf(keptGit), keptGit) : null
    if (relinked) {
      console.error(`playground: restored ${done.path}, but git cannot read it yet: ${relinked}`)
      return 1
    }
    console.log(
      `Restored ${done.path}${kept?.stripped ? ", and a bun install in it rebuilds what the strip removed" : ""}`,
    )
    return 0
  }
  const folders = (await readRecord(deps.data).catch(() => ({ entries: [] }))).entries
    .filter((e) => e.kind === "folder")
    .map((e) => e.path)
  if ("approve" in args) return approveItem(args, deps)
  if (args.stray) return removeStray(args, roots, deps)
  if (args.worktree && args.peer !== undefined)
    return removePeerMove({ ...args, peer: args.peer }, deps)
  if (args.peer !== undefined && args.card === undefined)
    return removePeerScratch(
      { ...args, path: args.path.replace(/\/+$/, ""), peer: args.peer },
      deps,
    )
  if (args.card !== undefined) {
    if (!CARD_ID.test(args.card)) {
      console.error(`playground: ${args.card} is not a card's id`)
      return 2
    }
    return removeApproved(args, args.card, folders, roots, deps)
  }
  if (
    args.worktree &&
    !worktreeRepo(args.path, roots) &&
    replayPlace(args.path, deps.home, folders)
  ) {
    if (args.discard || args.pr !== undefined) {
      console.error(
        `playground: ${args.path} is a replay worktree, which takes neither --discard nor --pr: its work is written to ${args.path}.diff first`,
      )
      return 2
    }
    const done = removeReplay(args.path, { folders, procs: deps.procs() }, roots)
    if ("refused" in done) {
      console.error(`playground: ${done.refused}`)
      return 1
    }
    console.log(`Removed the replay worktree ${args.path}; its work is kept in ${done.diff}`)
    return 0
  }
  const move = args.wait ? removeWaiting : removePath
  const moved = await move(args, await deps.session(), deps, (line) =>
    console.log(`playground: ${line}`),
  )
  if (!moved.ok) {
    console.error(`playground: ${moved.line}`)
    return 1
  }
  console.log(moved.line)
  return 0
}

// Pure: rm-peer.ts run with words, each single-quoted, since peerArgv hands the command to the peer's shell.
const rmPeerWords = (words: string[]): string =>
  [
    "packages/scripts/src/playground/rm-peer.ts",
    ...words.map((word) => `'${word.replaceAll("'", `'\\''`)}'`),
  ].join(" ")

// Pure: the far end's command for one approved weights path on a peer.
export const rmPeerCommand = (path: string, bytes: number, card: string): string =>
  rmPeerWords([path, String(bytes), card])

// Pure: the far end's command for a peer's worktree or an ended session's scratch folder: the session its move is charged to, then rm's own words.
export const rmPeerMoveCommand = (
  args: { discard: boolean; path: string; pr?: string; reason: string; worktree: boolean },
  session: string,
): string =>
  rmPeerWords([
    "--session",
    session,
    ...(args.worktree ? ["--worktree"] : []),
    args.path,
    ...(args.discard ? ["--discard"] : []),
    ...(args.pr === undefined ? [] : ["--pr", args.pr]),
    "--reason",
    args.reason,
  ])

// A far end's answer: its lines on success; a plain refusal (exit 1) stays quiet, as a local one does, while a protected or tripwire one (exit 3), silence or a failed ssh reaches the dispatcher.
const relayPeer = (
  ran: { code: number; out: string },
  peer: string,
  session: string,
  deps: RmDeps,
): number => {
  if (ran.code === 0) {
    console.log(ran.out.trim())
    return 0
  }
  const said = ran.out.trim().replace(/^playground: /, "")
  const refused = said || "the peer did not answer"
  if (ran.code !== 1 || !said) deps.notify(`${session}: ${refused}`)
  console.error(`playground: ${peer}: ${refused}`)
  return 1
}

type PeerMove = {
  discard: boolean
  path: string
  peer: string
  pr?: string
  reason: string
  worktree: boolean
}

// This machine's roster as its text, or null once told why it cannot be read, so what stays.
const rosterText = (deps: RmDeps, what: string): string | null => {
  try {
    return readFileSync(join(deps.data, "roster.json"), "utf8")
  } catch (error) {
    console.error(
      `playground: the roster cannot be read (${(error as Error).message}), so ${what} is removed`,
    )
    return null
  }
}

// The one move on a peer from the roster's machine, a peer worker's worktree (--worktree --peer) or an ended session's scratch folder (removePeerScratch): this machine's roster, which the peer lacks, goes on the one ssh's stdin, and the far end runs the same checks and move there, its git, processes and trash the peer's own, so its restore stays on the peer.
async function removePeerMove(
  args: PeerMove,
  deps: RmDeps,
  roster = rosterText(deps, "no worktree"),
): Promise<number> {
  if (roster === null) return 1
  if (!deps.peer) {
    console.error(`playground: ${args.path} is on ${args.peer}, not this machine, so it stays`)
    return 1
  }
  const session = await deps.session()
  const ran = await deps.peer(args.peer, rmPeerMoveCommand(args, session), roster)
  return relayPeer(ran, args.peer, session, deps)
}

// playground rm <path> --peer: an ended session's whole scratch/<name>/ or scratchpad/<name>/ on a peer, removed from the roster's machine on the worktree's own route; a session this roster puts on any other machine is refused before the ssh, since its row says nothing of a folder on this peer.
async function removePeerScratch(args: PeerMove, deps: RmDeps): Promise<number> {
  const roster = rosterText(deps, "no folder")
  if (roster === null) return 1
  const name = basename(args.path)
  const target = await deps.peerTarget?.(args.peer)
  let why = target ? null : `no peer ${args.peer} in the cluster`
  if (target)
    try {
      const { agents } = JSON.parse(roster) as { agents: { machine?: string; name?: string }[] }
      const away = agents.find((agent) => agent?.name === name && agent.machine !== target)
      if (away)
        why = `the roster puts ${name} on ${away.machine ?? "this machine"}, not on ${args.peer} (${target})`
    } catch (error) {
      why = `the roster does not parse (${(error as Error).message})`
    }
  if (why) {
    console.error(`playground: ${why}, so ${args.path} stays`)
    return 1
  }
  return removePeerMove(args, deps, roster)
}

// The approved weights one path names, deleted outright and logged in <trash>/deleted.jsonl: the shard set it is, if so, each shard at its own size, else the one path, or why its size changed and it stays.
const approvedWeights = (
  path: string,
  opts: {
    approved: { bytes: number; card: string }
    folders: string[]
    reason: string
    session: string
  },
  roots: Roots,
): { paths: string[]; size: number; shards?: number } | Refusal => {
  const set = shardSet(path)
  if (!set) {
    const done = deleteWeights(path, opts, roots)
    return "refused" in done ? done : { paths: [path], size: done.size }
  }
  const done = removeSet(
    set,
    { bytes: opts.approved.bytes, card: opts.approved.card },
    { folders: opts.folders, reason: opts.reason, session: opts.session },
    roots,
  )
  if ("refused" in done) return done
  return { paths: done.paths, size: done.size, shards: set.length }
}

// Pure: the far end's read-only command for the sizes of one weights path on a peer.
export const rmPeerBytesCommand = (path: string): string => rmPeerWords(["--bytes", path])

// The bytes a path holds now, when the Inbox's delete decision card approves its removal, or why it does not: the owner's Approve on a delete unchanged since (cardRefusals), whose what names the path whole, as <machine>:<path> for a peer's; a path made after the yes is not the one approved. A peer deletes outright, with no trash to bring it back from, so its card must say `cannot be undone` and name every shard of the set the path is one of, and nothing in the path may have changed after the yes; its size, which a decision does not name, is read there first.
async function decisionBytes(
  args: { path: string; peer?: string },
  card: string,
  deps: RmDeps,
): Promise<number | string> {
  const at = `card ${card}`
  const item = deps.decision ? await deps.decision(card) : "no Inbox is read here"
  const refusals = cardRefusals(at, item, {
    typed: "delete",
    unnamed: ({ preview }) => (preview?.what ? [] : [`${at} names nothing in its what`]),
    use: "a removal",
  })
  if (refusals.length || typeof item === "string") return refusals.join("; ")
  const named = targetWords(item.preview!.what!)
  const word = (path: string) => (args.peer === undefined ? path : `${args.peer}:${path}`)
  if (!named.includes(word(args.path))) return `${at} does not name ${word(args.path)} whole`
  const made = lstatSync(args.path, { throwIfNoEntry: false })?.birthtimeMs ?? 0
  let files: Sized[] = [{ bytes: bytesOf(args.path), newest: Math.floor(made), path: args.path }]
  if (args.peer !== undefined) {
    if (!/cannot be undone/i.test(`${item.preview!.what} ${item.preview!.why ?? ""}`))
      return `${args.path} on ${args.peer} is deleted outright, and ${at} does not say \`cannot be undone\`: post a new card that says so`
    if (!deps.peer) return `${args.path} is on ${args.peer}, not this machine`
    const ran = await deps.peer(args.peer, rmPeerBytesCommand(args.path))
    const said = ran.out.trim()
    files = said.split("\n").flatMap((line) => {
      const [, bytes, newest, path] = /^(\d+) (\d+) (\/.+)$/.exec(line) ?? []
      return path ? [{ bytes: Number(bytes), newest: Number(newest), path }] : []
    })
    if (ran.code !== 0 || !files.length)
      return `${args.peer}: ${said.replace(/^playground: /, "") || "the peer did not answer"}`
  }
  const other = files.find((file) => !named.includes(word(file.path)))
  if (other) return `${at} does not name ${word(other.path)}, a shard of the same set`
  const since = Date.parse(item.answer?.at ?? "")
  const newer = files.find((file) => !(file.newest <= since))
  if (newer)
    return args.peer === undefined
      ? `${newer.path} was made after ${at}'s yes: post a new card`
      : `something in ${word(newer.path)} changed after ${at}'s yes: post a new card`
  return files.reduce((sum, file) => sum + file.bytes, 0)
}

// playground rm --card: the path removed only as an approved Remove on that nightly-clean list names it, on this machine at the size it listed, or as an approved delete decision in the Inbox names it (decisionBytes): the list's weights deleted outright (deleteWeights), anything else, an ended session's folder and a decision's weights included, moved to the trash whole at any size (quarantine's approved), and its machine record entry dropped once it is gone.
async function removeApproved(
  args: { path: string; peer?: string; reason: string },
  card: string,
  folders: string[],
  roots: Roots,
  deps: RmDeps,
): Promise<number> {
  const picks = deps.approvals ? await deps.approvals(card) : "no approvals are read here"
  const decided = typeof picks === "string"
  let bytes: number | undefined
  if (typeof picks === "string") {
    const found = await decisionBytes(args, card, deps)
    if (typeof found === "string") {
      console.error(`playground: ${args.path} stays: ${picks}, and ${found}`)
      return 1
    }
    bytes = found
  } else {
    const machine = args.peer ?? deps.machine
    bytes = picks.find((p) => p.path === args.path && p.machine === machine)?.bytes
  }
  if (bytes === undefined) {
    console.error(
      `playground: card ${card} holds no approved Remove for ${args.path} on ${args.peer ?? deps.machine ?? "this machine"}, so it stays`,
    )
    return 1
  }
  // A peer's pick: one narrow ssh to that peer, whose far end re-checks the path and deletes it there; nothing on this machine is touched, its own copy at the same path and its record included.
  const session = await deps.session()
  if (args.peer !== undefined) {
    if (!deps.peer) {
      console.error(`playground: ${args.path} is on ${args.peer}, not this machine, so it stays`)
      return 1
    }
    if (decided)
      console.log(
        `playground: deleting ${args.path} on ${args.peer} outright (${bytes} bytes), which cannot be undone`,
      )
    const ran = await deps.peer(args.peer, rmPeerCommand(args.path, bytes, card))
    return relayPeer(ran, args.peer, session, deps)
  }
  const approved = { bytes, card }
  let line: string
  let drop: string[]
  if (!decided && isWeights(args.path, deps.home, folders)) {
    const done = approvedWeights(
      args.path,
      { approved, folders, reason: args.reason, session },
      roots,
    )
    if ("refused" in done) {
      if (done.kind !== "refused") deps.notify(`${session}: ${done.refused}`)
      console.error(`playground: ${done.refused}`)
      return 1
    }
    line = done.shards
      ? `Deleted the ${done.shards} shards outright (${done.size} bytes), as card ${card} approved on this machine; ${join(roots.trash, "deleted.jsonl")} logs it`
      : `Deleted ${args.path} outright (${done.size} bytes), as card ${card} approved; ${join(roots.trash, "deleted.jsonl")} logs it`
    drop = done.paths
  } else {
    const done = quarantine(
      args.path,
      {
        approved,
        ended: { live: STATUSES.live, roster: deps.roster ?? join(deps.data, "roster.json") },
        procs: deps.procs,
        reason: args.reason,
        session,
      },
      roots,
    )
    if ("refused" in done) {
      if (done.kind !== "refused") deps.notify(`${session}: ${done.refused}`)
      console.error(`playground: ${done.refused}`)
      return 1
    }
    line = `Moved to the trash as ${done.id} (${done.files} files), as card ${card} approved; playground rm --restore ${done.id} brings it back, and its disk space comes back once the trash lets it go, after 7 days or sooner while the disk has under 50 GB free${done.stripped ? "; a bun install in it rebuilds what the strip removed" : ""}`
    drop = [args.path]
  }
  const dropped = await dropPaths(deps.data, drop).catch(() => [])
  const suffix = dropped.length
    ? `its machine record ${drop.length > 1 ? "entries are" : "entry is"} dropped`
    : ""
  console.log(suffix ? `${line}; ${suffix}` : line)
  return 0
}

// Why an untracked stray in the main checkout may not go by --stray, or null: a path written relative, as a symlink or through one (issue 3104), outside the main checkout, the checkout itself, its .git, its worktrees folder or a folder holding it, whatever the ignore rules say, or one git tracks or ignores, a file in it included (issue 3083).
export const strayRefusal = (path: string, main: string): string | null => {
  if (!isAbsolute(path)) return `${path} is not an absolute path`
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (!info) return `no such path ${path}`
  if (info.isSymbolicLink()) return `${path} is a symlink`
  if (realpathSync(dirname(path)) !== dirname(path))
    return `${path} is reached through a symlink, which its restore would refuse`
  const rel = relative(realpathSync(main), join(realpathSync(dirname(path)), basename(path)))
  if (!rel || rel.startsWith("..") || isAbsolute(rel))
    return `${path} is not inside the main checkout ${main}`
  const worktrees = join(".claude", "worktrees")
  const under = (folder: string) => rel === folder || rel.startsWith(folder + sep)
  if (under(".git") || under(worktrees) || worktrees.startsWith(rel + sep))
    return `${path} is git's own folder, the worktrees folder or a folder holding it, never a stray`
  if (gitIn(main, "ls-files", "--", rel).out) return `${path} holds a file git tracks`
  if (gitIn(main, "check-ignore", "-q", "--", rel).ok) return `${path} is one git ignores`
  const ignored = gitIn(
    main,
    "status",
    "--porcelain",
    "--ignored",
    "--untracked-files=all",
    "--",
    rel,
  )
  if (!ignored.ok || ignored.out.split("\n").some((line) => line.startsWith("!!")))
    return `${path} holds a file git ignores`
  return null
}

// The unused lists nightly-clean saved in its state file, under data: tonight's `card`, which --approve reads alone, and `sent`, the last list's items sent to Ops for a peer; it throws when the file does not read.
const savedLists = (data: string): { card?: CardState; sent?: CardState } =>
  JSON.parse(readFileSync(join(data, "ops", "tick", "nightly-clean.json"), "utf8")) as {
    card?: CardState
    sent?: CardState
  }

// playground rm --approve: one item of the saved unused list approved for removal, or with --keep kept, from the roster's ops seat or a seated dispatcher alone, as one line in the approvals file naming who approved it, at the bytes the list holds; the next nightly-clean carries it out under its own checks.
async function approveItem(
  args: { approve: string; keep: boolean; path: string; peer?: string },
  deps: RmDeps,
): Promise<number> {
  const refuse = (why: string) => (console.error(`playground: ${why}`), 1)
  if (!CARD_ID.test(args.approve)) {
    console.error(`playground: ${args.approve} is not a nightly-clean card id`)
    return 2
  }
  const session = await deps.session()
  let agents: unknown
  let list: CardState | undefined
  try {
    agents = (
      JSON.parse(readFileSync(join(deps.data, "roster.json"), "utf8")) as { agents?: unknown }
    ).agents
    list = savedLists(deps.data).card
  } catch (error) {
    return refuse(`${(error as Error).message}, so nothing is approved`)
  }
  const seats = [managerOf(agents, "ops"), dispatcherOf(agents, 1), dispatcherOf(agents, 2)]
  if (!seats.includes(session))
    return refuse(
      `--approve is for ${seats.join(", ")}, the Ops lead and the dispatchers, alone, and this session is ${session}`,
    )
  if (list?.id !== args.approve)
    return refuse(
      `list ${args.approve} is not the list nightly-clean saved, so nothing is approved`,
    )
  const machine = args.peer ?? deps.machine
  const item = list.items.find((i) => i.path === args.path && i.machine === machine)
  if (!item) return refuse(`list ${list.id} names no ${args.path} on ${machine ?? "this machine"}`)
  const line: Approval = {
    at: new Date().toISOString(),
    by: session,
    bytes: item.bytes,
    choice: args.keep ? "keep" : "remove",
    list: list.id,
    machine: item.machine,
    path: item.path,
  }
  mkdirSync(join(deps.data, "ops", "tick"), { recursive: true })
  appendFileSync(join(deps.data, "ops", "tick", APPROVALS), `${JSON.stringify(line)}\n`)
  console.log(
    `${args.keep ? "Kept" : "Approved the removal of"} ${item.path} on ${item.machine} (${item.bytes} bytes) on list ${list.id}, as ${session}; the next nightly-clean carries it out`,
  )
  return 0
}

// The session, when it holds the roster's ops seat, which --stray and a stray's restore take (issue 3083); else the refusal, done naming what no stray is.
const strayCaller = async (
  deps: RmDeps,
  done: string,
): Promise<{ session: string } | { refused: string }> => {
  const session = await deps.session()
  let ops: string
  try {
    ops = managerOf(
      (JSON.parse(readFileSync(join(deps.data, "roster.json"), "utf8")) as { agents?: unknown })
        .agents,
      "ops",
    )
  } catch (error) {
    return {
      refused: `the roster cannot be read (${(error as Error).message}), so no stray is ${done}`,
    }
  }
  return session === ops
    ? { session }
    : {
        refused: `--stray and a stray's restore are for ${ops}, the Ops lead, alone, and this session is ${session}`,
      }
}

// playground rm --stray: Ops' one way to move an untracked stray in the main checkout to the trash, a file or a folder git neither tracks nor ignores, through quarantine's checks and caps; every other caller, and plain playground rm for Ops too, keeps the main checkout's refusal (issue 3083).
async function removeStray(
  args: { path: string; reason: string },
  roots: Roots,
  deps: RmDeps,
): Promise<number> {
  const caller = await strayCaller(deps, "removed")
  const why = "refused" in caller ? caller.refused : strayRefusal(args.path, deps.main)
  if (why || "refused" in caller) {
    console.error(`playground: ${why}`)
    return 1
  }
  const { session } = caller
  const done = quarantine(args.path, { reason: args.reason, session, stray: true }, roots)
  if ("refused" in done) {
    if (done.kind !== "refused") deps.notify(`${session}: ${done.refused}`)
    console.error(`playground: ${done.refused}`)
    return 1
  }
  console.log(
    `Moved to the trash as ${done.id} (${done.files} files); playground rm --restore ${done.id} brings it back`,
  )
  return 0
}

// playground rm --wait: removePath again and again, each try the whole removal with its every check, until it moves the path or refuses it for anything but the per-minute cap, whose wait it says and sleeps; one waiting call of the session's tries at a time, under a lock held for the try alone, so of two that wake at one free slot the second counts the first's move; past WAIT_MAX_MS it refuses as a call without --wait does.
async function removeWaiting(
  args: Parameters<typeof removePath>[0],
  session: string,
  deps: RmDeps,
  note: (line: string) => void,
): ReturnType<typeof removePath> {
  const now = () => (deps.now?.() ?? new Date()).getTime()
  const sleep = deps.sleep ?? Bun.sleep
  const until = now() + WAIT_MAX_MS
  for (;;) {
    const lock = takeLock(join(deps.data, "trash"), `.wait-${session}.lock`)
    if ("held" in lock) {
      if (now() >= until)
        return { line: `another playground rm --wait of ${session} is still running`, ok: false }
      await sleep(250)
      continue
    }
    let moved: Awaited<ReturnType<typeof removePath>>
    try {
      moved = await removePath(args, session, deps, note)
    } finally {
      lock.release()
    }
    if (moved.waitMs === undefined || now() + moved.waitMs > until) return moved
    note(`waiting ${Math.ceil(moved.waitMs / 1000)} s for the per-minute cap`)
    await sleep(moved.waitMs)
  }
}

// One move into the trash charged to session, the name whose per-minute cap it spends: playground rm's with the session's own name, and auto-end's with the ended session's, so the holder checks, the cap and the move live here alone; a protected or tripwire refusal goes to the dispatcher.
export async function removePath(
  args: {
    discard: boolean
    path: string
    pr?: string
    reason: string
    wait?: true
    worktree: boolean
  },
  session: string,
  deps: RmDeps,
  note: (line: string) => void,
): Promise<{ line: string; ok: boolean; protected?: true; waitMs?: number }> {
  const roots: Roots = { home: deps.home, main: deps.main, trash: join(deps.data, "trash") }
  const roster = deps.roster ?? join(deps.data, "roster.json")
  // git and gh asked in a bare folder answer for the main checkout around it, so neither is asked there
  const read = args.worktree && !bareWorktree(args.path, deps.main)
  const git = read ? worktreeGit(args.path) : undefined
  const repo = args.worktree ? worktreeRepo(args.path, roots) : null
  // a MERGED or CLOSED PR frees its worktree from a roster row naming its branch; an unreadable one keeps the row's hold; on gh's clean answer of no PR alone, another repo's worktree may go once archiveUnlanded, with every remote read, archives its commits no remote holds
  const own = read ? await deps.prState(args.path, args.pr) : undefined
  if (isUnreachable(own))
    return {
      line: `gh unreachable: can't check the branch's PR; retry once gh answers (${own.unreachable})`,
      ok: false,
    }
  const freed = own === undefined ? undefined : freedOf(own)
  let dashboardBranch: string | undefined
  if (args.worktree)
    try {
      dashboardBranch = deps.liveBranch()
    } catch (error) {
      return {
        line: `the live.branch setting cannot be read (${(error as Error).message}), so no worktree is removed`,
        ok: false,
      }
    }
  const done = quarantine(
    args.path,
    {
      ...(git ? { git } : {}),
      ended: { live: STATUSES.live, roster },
      procs: deps.procs,
      reason: args.reason,
      session,
      ...(args.wait ? { waits: true as const } : {}),
      worktree: args.worktree
        ? {
            ...(own === "none" ? { archive: join(deps.data, "scratchpad", "archive") } : {}),
            clones: deps.clones,
            defaultBranch: deps.defaultBranch,
            discard: args.discard,
            ...(freed ? { freed } : {}),
            live: STATUSES.live,
            ...(dashboardBranch ? { liveBranch: dashboardBranch } : {}),
            merged: deps.merged,
            mergedHead: (url: string) => deps.mergedHead(args.path, url),
            note,
            ...ownPrOf(own),
            places: deps.places,
            ...(args.pr ? { pr: args.pr } : {}),
            procs: deps.procs(),
            roster,
          }
        : undefined,
    },
    roots,
    deps.now && { now: deps.now() },
  )
  if ("refused" in done) {
    const { waitMs } = done
    if (done.kind === "refused")
      return { line: done.refused, ok: false, ...(waitMs === undefined ? {} : { waitMs }) }
    deps.notify(`${session}: ${done.refused}`)
    return { line: done.refused, ok: false, protected: true }
  }
  if (repo) Bun.spawnSync(["git", "-C", repo, "worktree", "prune"])
  return {
    line: `Moved to the trash as ${done.id} (${done.files} files); playground rm --restore ${done.id} brings it back${done.stripped ? ", and a bun install in it rebuilds what the strip removed" : ""}${done.stripFailed ? ` (the strip stopped partway: ${done.stripFailed}; the hourly strip takes the rest)` : ""}${done.bundle ? `; its commits no remote holds are kept in ${done.bundle}, which git -C ${repo ?? deps.main} fetch ${done.bundle} HEAD brings back` : ""}`,
    ok: true,
  }
}
