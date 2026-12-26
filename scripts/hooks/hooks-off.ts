// The owner's dated exception to no-ours-merge's hooks-off refusal: a git commit with its hooks off passes only when today's file in the approvals folder, which the dispatcher alone writes (no-linear-ticket's guard), names an Inbox decision the owner answered with a go, the commit's repository and a prefix of its branch.
import { join } from "node:path"

import { rowOfAnswer } from "../../packages/config/src/inbox"
import { dataDirOf } from "../../packages/env/src/data-dir"
import { git as startGit } from "../../packages/safe-delete/src/git"
import { liveSettings } from "../../packages/settings/src/live"
import { readPolicySync } from "../../packages/settings/src/rendered"

type Environment = Record<string, string | undefined>

// An Inbox item as bun run ask get prints it, the fields the go is read from.
export type Decision = {
  answer?: Record<string, unknown> | null
  preview?: unknown
  status?: unknown
}
// Reads one decision in `ms` at most.
export type ReadDecision = (ref: string, ms: number) => Promise<Decision>

type Exception = { ask: string; branch: string; repo: string }

const MAX_BYTES = 65_536
// Every read the exception makes, git's and the Inbox's, shares one budget that ends before the guards' 13 s deadline (input.ts), so a stalled read refuses with this hook's own reason.
export const BUDGET_MS = 10_000
const GIT_TIMEOUT_MS = 2000
const ASK = /^#?i(\d+)$/
const REPO = /^[\w.-]+\/[\w.-]+$/

export const exceptionPath = (environment: Environment, now: Date): string =>
  join(
    dataDirOf(environment),
    "ticket-approvals",
    `hooks-off-${now.toISOString().slice(0, 10)}.json`,
  )

const git = (folder: string, ...args: string[]): string | undefined => {
  const read = startGit(["-C", folder, ...args], { stderr: "ignore", timeout: GIT_TIMEOUT_MS })
  return read.exitCode === 0 ? read.stdout.trim() : undefined
}

// owner/name from origin's https, ssh or scp-like URL, lowercased.
export const repoOf = (url: string): string | undefined =>
  /[:/]([^/:]+\/[^/]+?)(?:\.git)?\/?$/.exec(url)?.[1]?.toLowerCase()

// A prefix matches the whole branch, or the branch's start up to a - or /, so fix-12 never passes fix-123.
export const branchMatches = (branch: string, prefix: string): boolean =>
  branch === prefix || branch.startsWith(`${prefix}-`) || branch.startsWith(`${prefix}/`)

// One word the shell takes as written: unquoted letters, digits and _@%+=:,./- (never opening with =, which zsh expands to a program's path), single quotes, or double quotes with no $, backtick, \ or !.
const PLAIN_WORD = String.raw`(?!=)(?:[\w@%+=:,./-]|'[^'\n]*'|"[^"$${"`"}\\!\n]*")+`
const PLAIN_LINE = new RegExp(String.raw`^[ \t]*${PLAIN_WORD}(?:[ \t]+${PLAIN_WORD})*[ \t]*$`)

// Pure: whether every word of the line is a plain literal, so nothing on it runs code or names a path the hook cannot read before git starts (a substitution, a glob or its qualifier, a brace, a tilde, a variable, history, an operator).
export const plainLine = (line: string): boolean => PLAIN_LINE.test(line)

// Pure: whether the owner answered the decision with a go: approved, by a plain approve or a pick of a go row.
export function isGo(decision: Decision): boolean {
  const { answer, preview, status } = decision
  if (status !== "approved" || answer?.choice !== "approve") return false
  if (typeof preview !== "object" || preview === null) return false
  const option = typeof answer.option === "number" ? answer.option : undefined
  try {
    return (
      rowOfAnswer(preview as Parameters<typeof rowOfAnswer>[0], { choice: "approve", option })
        ?.go === true
    )
  } catch {
    return false
  }
}

async function readExceptions(
  path: string,
): Promise<{ exceptions?: Exception[]; problem?: string }> {
  const file = Bun.file(path)
  let stats: Awaited<ReturnType<typeof file.stat>>
  try {
    stats = await file.stat()
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT")
      return { problem: "no exception is recorded for today" }
    return { problem: "today's exception file cannot be read" }
  }
  if (!stats.isFile() || stats.size > MAX_BYTES)
    return { problem: "today's exception file is not a small regular file" }
  let parsed: unknown
  try {
    parsed = JSON.parse(await file.text())
  } catch {
    return { problem: "today's exception file is not JSON" }
  }
  const list = (parsed as { exceptions?: unknown } | null)?.exceptions
  const valid = (e: unknown): e is Exception => {
    const { ask, branch, repo } = (e ?? {}) as Record<string, unknown>
    return (
      typeof ask === "string" &&
      ASK.test(ask) &&
      typeof repo === "string" &&
      REPO.test(repo) &&
      typeof branch === "string" &&
      branch !== ""
    )
  }
  if (!Array.isArray(list) || list.length === 0 || !list.every(valid))
    return { problem: `today's exception file holds no "exceptions" list of {ask, branch, repo}` }
  return { exceptions: list }
}

// A command's stdout, killed past `ms` by Bun.spawn's own timer; a timeout or a failed exit throws, naming why.
async function output(command: string[], cwd: string, ms: number): Promise<string> {
  // the checkout's own .env names its database, which a POSTGRES_URL in the session's env would override
  const { POSTGRES_URL: _, ...env } = process.env
  const run = Bun.spawn(command, { cwd, env, stderr: "pipe", stdout: "pipe", timeout: ms })
  const [out, err, code] = await Promise.all([
    new Response(run.stdout).text(),
    new Response(run.stderr).text(),
    run.exited,
  ])
  if (run.signalCode) throw new Error(`timed out after ${Math.ceil(ms / 1000)}s`)
  if (code !== 0) throw new Error(err.trim().split("\n").at(-1) || `exited ${code}`)
  return out
}

// The live dashboard's checkout, the worktree on the branch live.branch names, whose database is the owner's Inbox.
function liveCheckout(environment: Environment): string {
  const read = readPolicySync(dataDirOf(environment))
  const branch = liveSettings.get(read.settings ?? { schemaVersion: 1, values: {} }, "live.branch")
  const listed = git(import.meta.dir, "worktree", "list", "--porcelain") ?? ""
  const block = listed
    .split("\n\n")
    .find((b) => b.split("\n").includes(`branch refs/heads/${branch}`))
  const checkout = block?.match(/^worktree (.+)$/m)?.[1]
  if (!checkout) throw new Error(`no ${branch} checkout in git worktree list`)
  return checkout
}

// The decision as the live dashboard's checkout reads it from the owner's Inbox, bun run ask get without --ack, so the read records nothing; the checkout is found once for every read of the call.
export const liveDecision = (environment: Environment): ReadDecision => {
  let checkout: string | undefined
  return async (ref, ms) => {
    const start = Date.now()
    checkout ??= liveCheckout(environment)
    const out = await output(
      ["bun", join(checkout, "api/hono/src/bin/dashboard-ask.ts"), "get", ref],
      checkout,
      Math.max(ms - (Date.now() - start), 1),
    )
    return JSON.parse(out) as Decision
  }
}

// A read that has not answered in `ms` throws, whatever the reader does.
const within = <T>(read: Promise<T>, ms: number): Promise<T> =>
  Promise.race([
    read,
    new Promise<never>((_, reject) =>
      setTimeout(
        () => reject(new Error(`timed out after ${Math.ceil(ms / 1000)}s`)),
        Math.max(ms, 0),
      ).unref(),
    ),
  ])

// Why today's exception does not pass a hooks-off commit in `folder`, or undefined when it does; every read it cannot make inside `budget` refuses.
export async function exceptionProblem(
  folder: string | undefined,
  environment: Environment,
  now: Date,
  read: ReadDecision,
  budget = BUDGET_MS,
): Promise<string | undefined> {
  const deadline = Date.now() + budget
  const { exceptions, problem } = await readExceptions(exceptionPath(environment, now))
  if (!exceptions) return problem ?? "no exception is recorded for today"
  if (!folder) return "the hook cannot prove which folder the commit runs in"
  const url = git(folder, "remote", "get-url", "origin")
  const repo = url && repoOf(url)
  const branch = git(folder, "symbolic-ref", "--short", "-q", "HEAD")
  if (!repo || !branch) return "the hook cannot read the commit's origin repository and branch"
  const refs = [
    ...new Set(
      exceptions
        .filter((e) => e.repo.toLowerCase() === repo && branchMatches(branch, e.branch))
        .map((e) => `i${ASK.exec(e.ask)?.[1]}`),
    ),
  ]
  if (refs.length === 0) return `today's exceptions name no prefix of ${branch} in ${repo}`
  const left = deadline - Date.now()
  const verdicts = await Promise.all(
    refs.map(async (ref) => {
      try {
        // the read starts after the timer, so finding the live checkout counts against the budget
        const decision = await within(
          Promise.resolve().then(() => read(ref, deadline - Date.now())),
          left,
        )
        return isGo(decision)
          ? undefined
          : `#${ref} is not answered with a go (status ${String(decision.status)})`
      } catch (error) {
        return `#${ref} cannot be read (${error instanceof Error ? error.message : error})`
      }
    }),
  )
  if (verdicts.includes(undefined)) return
  return verdicts.join("; ")
}
