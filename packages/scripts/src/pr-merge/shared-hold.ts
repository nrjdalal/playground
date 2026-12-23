// A hold every install reads: the repository's Actions variable HOLD_PR_<n> on GitHub, one per held PR of factory.repo so two machines never write over each other's, its value the time alone, since the repository is public; the reason stays in the setting machine's held-prs.json, whose line is marked shared.
import { dropOwnHold, ownHold, writeOwnHold } from "./held"
import type { Run, RunResult } from "./merge"

const nameOf = (n: number) => `HOLD_PR_${n}`
const pathOf = (repo: string, name: string) => `repos/${repo}/actions/variables/${name}`
const variable = (repo: string, n: number) => pathOf(repo, nameOf(n))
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

// The one record of a hold on every PR but the ones it names, `<until> <n> <n>`, apart from each HOLD_PR_<n> so neither lift touches the other.
const ALL_BUT = "HOLD_ALL_BUT"

// Pure: the record's end and the numbers it lets through, or null when it is not one.
const allButOf = (value: string): { but: number[]; until: number } | null => {
  const [end = "", ...words] = value.split(" ")
  const until = Date.parse(end)
  if (Number.isNaN(until) || new Date(until).toISOString() !== end) return null
  if (!words.length || !words.every((word) => /^[1-9]\d*$/.test(word))) return null
  return { but: words.map(Number), until }
}

// pr:merge's read: why the record holds this PR at `now`, or null when it is not set, has ended or names the PR; a read or a value that fails holds every PR, a named one too.
export async function allButHold(
  run: Run,
  repo: string,
  n: number,
  now: number,
): Promise<string | null> {
  const read = await run(["api", pathOf(repo, ALL_BUT), "--jq", ".value"])
  if (notFound(read)) return null
  if (read.code !== 0) return `the hold ${ALL_BUT} on GitHub does not read: ${why(read)}`
  const value = read.stdout.trim()
  const record = allButOf(value)
  if (!record)
    return `the hold ${ALL_BUT} on GitHub does not read: ${value.slice(0, 200) || "no value"}`
  if (now >= record.until || record.but.includes(n)) return null
  return `every PR but ${record.but.map((m) => `#${m}`).join(", ")} is held until ${new Date(record.until).toISOString()} (${ALL_BUT} on GitHub)`
}

// Sets the record, over a standing one.
export async function holdAllBut(
  run: Run,
  repo: string,
  but: number[],
  until: number,
): Promise<Done> {
  const end = new Date(until).toISOString()
  const fields = ["-f", `name=${ALL_BUT}`, "-f", `value=${[end, ...but].join(" ")}`]
  let set = await run(["api", "-X", "PATCH", pathOf(repo, ALL_BUT), ...fields])
  if (notFound(set))
    set = await run(["api", "-X", "POST", `repos/${repo}/actions/variables`, ...fields])
  return set.code === 0
    ? {
        kind: "held",
        line: `every PR of ${repo} but ${but.join(" ")} is held on every machine until ${end}; to lift it: bun run pr:hold --all-but --lift`,
      }
    : {
        kind: "failed",
        line: `GitHub refused ${ALL_BUT} (${why(set)}), so this hold is not set, and a standing one, if any, holds as before; it needs admin rights on ${repo}`,
      }
}

export async function liftAllBut(run: Run, repo: string): Promise<Done> {
  const deleted = await run(["api", "-X", "DELETE", pathOf(repo, ALL_BUT)])
  if (notFound(deleted)) return { kind: "none", line: "no hold on every PR stands on GitHub" }
  return deleted.code === 0
    ? { kind: "lifted", line: "the hold on every PR is lifted; each PR's own hold stands" }
    : {
        kind: "failed",
        line: `the hold on every PR stands: GitHub refused the lift (${why(deleted)})`,
      }
}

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
