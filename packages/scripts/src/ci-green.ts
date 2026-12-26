// ci-green.ts <pr url>: exit 0 when every required check's newest run at the PR's head has completed and passed, or on a repo other than the factory's own, whose checks carry other names, the newest run that was not skipped of every check there, at least one, else 1, a read gh fails, skips or times out included; run-slot reads it once as a checker's ticket is written, so that checker's run on a PR whose CI is otherwise green ranks finish-first.
import { isUnreachable, ghRead } from "./gh-read"
import { newestRequired } from "./playground/ci-wait"
import { factoryRepoOf } from "./playground/setting"
import { PASSED } from "./pr-merge/gates"

// each gh read's bound, so both reads end inside run-slot's own bound on this script
const TIMEOUT_MS = 2_000

const read = (path: string, jq: string): string | null => {
  const answer = ghRead(["api", path, "--jq", jq], { timeoutMs: TIMEOUT_MS })
  return isUnreachable(answer) || answer.code !== 0 ? null : answer.out.trim()
}

export const ciGreen = async (url: string): Promise<boolean> => {
  const pr = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)$/.exec(url)
  if (!pr) return false
  const head = read(`repos/${pr[1]}/pulls/${pr[2]}`, ".head.sha")
  if (!head) return false
  const runs = read(
    `repos/${pr[1]}/commits/${head}/check-runs?per_page=100`,
    "[.check_runs[] | {conclusion, id, name, status}]",
  )
  if (!runs) return false
  try {
    const all: Parameters<typeof newestRequired>[0] = JSON.parse(runs)
    const own = pr[1]!.toLowerCase() === (await factoryRepoOf()).toLowerCase()
    const ran = own ? all : all.filter((run) => run.conclusion !== "skipped")
    const newest = newestRequired(ran, own ? undefined : [...new Set(ran.map((run) => run.name))])
    return (
      newest.length > 0 &&
      newest.every(
        (run) => run?.status === "completed" && PASSED.has(run.conclusion?.toUpperCase() ?? ""),
      )
    )
  } catch {
    return false
  }
}

if (import.meta.main) process.exit((await ciGreen(process.argv[2] ?? "")) ? 0 : 1)
