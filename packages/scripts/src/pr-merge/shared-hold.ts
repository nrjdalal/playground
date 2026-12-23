// A hold every install reads: the repository's Actions variable HOLD_PR_<n> on GitHub, one per held PR of factory.repo so two machines never write over each other's, its value the time alone, since the repository is public; the reason stays in the setting machine's held-prs.json, whose line is marked shared.
import { dropOwnHold, ownHold, writeOwnHold } from "./held"
import type { Run, RunResult } from "./merge"

const nameOf = (n: number) => `HOLD_PR_${n}`
const variable = (repo: string, n: number) => `repos/${repo}/actions/variables/${nameOf(n)}`
const notFound = (result: RunResult) => result.code !== 0 && /\bHTTP 404\b/.test(result.stderr)
const why = (result: RunResult) => result.stderr.trim() || `gh exited ${result.code}`

type Shared = { error: string } | { since: string } | null

// The PR's variable, null on GitHub's 404 alone, which means it is not set: an account with no rights there reads 403, an error as any other answer is.
const readShared = async (run: Run, repo: string, n: number): Promise<Shared> => {
  const read = await run(["api", variable(repo, n), "--jq", ".value"])
  if (notFound(read)) return null
  return read.code === 0 ? { since: read.stdout.trim() } : { error: why(read) }
}

// pr:merge's read: why the PR is held on every machine, or null when its variable is not set; a read that fails holds it too, and so does a value that is no time.
export async function sharedHold(run: Run, repo: string, n: number): Promise<string | null> {
  const shared = await readShared(run, repo, n)
  if (shared === null) return null
  return "error" in shared
    ? `the hold ${nameOf(n)} on GitHub does not read: ${shared.error}`
    : `held on every machine since ${shared.since || "no time"} (${nameOf(n)} on GitHub), its reason on the machine that set it`
}

export type Target = { n: number; repo: string; shared: boolean }

// Pure: each `<n>`, a PR of factory.repo, or `<owner>/<name>#<n>`, once each; null when a word is neither.
export function targetsOf(words: string[], factory: string): Target[] | null {
  const out = new Map<string, Target>()
  for (const word of words) {
    const [, repo = factory, digits] =
      /^(?:([\w.-]+\/[\w.-]+)#)?([1-9]\d*)$/.exec(word) ?? ([] as string[])
    if (!digits) return null
    const n = Number(digits)
    const shared = repo.toLowerCase() === factory.toLowerCase()
    out.set(keyOf({ n, repo }).toLowerCase(), { n, repo, shared })
  }
  return [...out.values()]
}

export const keyOf = ({ n, repo }: { n: number; repo: string }): string => `${repo}#${n}`

export type Done = { kind: "failed" | "held" | "kept" | "lifted" | "none"; line: string }

// Holds one PR: its local line first, so it holds here even while GitHub does not answer, then, on factory.repo, its variable. A PR held already keeps that hold and its reason; a line written by hand is shared as it stands.
export async function hold(
  run: Run,
  target: Target,
  reason: string,
  { now, path }: { now: number; path: string },
): Promise<Done> {
  const { n, repo, shared } = target
  const key = keyOf(target)
  const own = await ownHold(path, key)
  if (!shared) {
    if (own) return { kind: "kept", line: `${key} is held already: ${own.reason}` }
    await writeOwnHold(path, key, reason, false)
    return { kind: "held", line: `${key} is held on this machine alone, as no PR of factory.repo` }
  }
  const standing = await readShared(run, repo, n)
  if (standing && "since" in standing) {
    if (own && !own.shared) await writeOwnHold(path, key, own.reason, true)
    return {
      kind: "kept",
      line: `${key} is held already, on every machine${own ? `: ${own.reason}` : ""}`,
    }
  }
  // a shared line whose variable is gone was lifted on another machine
  const before = own && (standing || !own.shared) ? own : null
  // unmarked until its variable is known to stand, since a marked line stops counting on a 404
  if (!before || before.shared) await writeOwnHold(path, key, before?.reason ?? reason, false)
  const set = standing
    ? null
    : await run([
        "api",
        "-X",
        "POST",
        `repos/${repo}/actions/variables`,
        "-f",
        `name=${nameOf(n)}`,
        "-f",
        `value=${new Date(now).toISOString()}`,
      ])
  if (set?.code !== 0)
    return {
      kind: "failed",
      line: `${key} is held on this machine, on no other for sure: GitHub refused (${set ? why(set) : standing?.error}); the shared hold needs admin rights on ${repo}`,
    }
  await writeOwnHold(path, key, before?.reason ?? reason, true)
  return before
    ? {
        kind: "kept",
        line: `${key} was held on this machine alone, now on every one: ${before.reason}`,
      }
    : { kind: "held", line: `${key} is held on every machine` }
}

// Lifts one PR's hold: on factory.repo its variable first, so a delete GitHub refuses leaves the hold whole everywhere, then its line here.
export async function lift(run: Run, target: Target, path: string): Promise<Done> {
  const { n, repo, shared } = target
  const key = keyOf(target)
  let found = false
  if (shared) {
    const deleted = await run(["api", "-X", "DELETE", variable(repo, n)])
    if (deleted.code !== 0 && !notFound(deleted))
      return {
        kind: "failed",
        line: `${key} stays held: GitHub refused the lift (${why(deleted)})`,
      }
    found = deleted.code === 0
  }
  const dropped = await dropOwnHold(path, key)
  return found || dropped
    ? { kind: "lifted", line: `${key} is lifted${shared ? " on every machine" : ""}` }
    : { kind: "none", line: `${key} has no hold here${shared ? " or on GitHub" : ""}` }
}
