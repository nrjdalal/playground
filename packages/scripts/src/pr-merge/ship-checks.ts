// The ship's full run: both check workflows started on canary's tip by ship:freeze, and read at the exact commit by ship:merge. GitHub leaves a workflow_dispatch run out of a pull request's checks, so both read the workflows' own runs.
import { REQUIRED_CHECKS, REQUIRED_WORKFLOWS } from "./gates"
import type { Run } from "./merge"

// green alone passes; `detail` says why any other state does not.
export type ShipCheck = {
  detail: string
  name: string
  state: "going" | "green" | "missing" | "red" | "unread"
  url?: string
}

type WorkflowRun = {
  conclusion: string | null
  event: string
  head_branch: string | null
  head_sha: string
  html_url: string
  id: number
  path: string
  status: string
}

const fileOf = (name: string) => `${REQUIRED_WORKFLOWS[name]}.yml`

// A GitHub list by its key; a failed read or an answer without that list throws, so it never reads as an empty one.
const listOf = async <T>(run: Run, path: string, key: string): Promise<T[]> => {
  const read = await run(["api", path])
  if (read.code !== 0) throw new Error(read.stderr.trim() || `gh exited ${read.code}`)
  const list = (JSON.parse(read.stdout) as Record<string, unknown> | null)?.[key]
  if (!Array.isArray(list)) throw new Error(`GitHub's answer holds no ${key}`)
  return list as T[]
}

const shipCheck = async (
  run: Run,
  repo: string,
  head: string,
  name: string,
): Promise<ShipCheck> => {
  const file = fileOf(name)
  try {
    const runs = await listOf<WorkflowRun>(
      run,
      `repos/${repo}/actions/workflows/${file}/runs?event=workflow_dispatch&head_sha=${head}&per_page=100`,
      "workflow_runs",
    )
    const newest = runs
      .filter(
        (r) =>
          r.event === "workflow_dispatch" &&
          r.head_branch === "canary" &&
          r.head_sha === head &&
          r.path.split("@")[0] === `.github/workflows/${file}`,
      )
      .sort((a, b) => b.id - a.id)[0]
    if (!newest) return { detail: `${name} has no full run at ${head}`, name, state: "missing" }
    const url = newest.html_url
    if (newest.status !== "completed")
      return { detail: `${name} is ${newest.status}: ${url}`, name, state: "going", url }
    if (newest.conclusion !== "success")
      return { detail: `${name} ended ${newest.conclusion}: ${url}`, name, state: "red", url }
    const jobs = await listOf<{ conclusion: string | null; name: string }>(
      run,
      `repos/${repo}/actions/runs/${newest.id}/jobs?filter=latest&per_page=100`,
      "jobs",
    )
    const job = jobs.find((j) => j.name === name)
    if (job?.conclusion !== "success")
      return {
        detail: `${name} ${job ? `ended ${job.conclusion}` : "has no job"} in a run that passed: ${url}`,
        name,
        state: "red",
        url,
      }
    return { detail: `${name} passed: ${url}`, name, state: "green", url }
  } catch (error) {
    return {
      detail: `${name} is not known, since GitHub's answer did not read (${(error as Error).message}): try again`,
      name,
      state: "unread",
    }
  }
}

// Each required check's newest full run on canary at exactly this commit, so a newer red or running one beats an older green one.
export const shipChecks = (run: Run, repo: string, head: string): Promise<ShipCheck[]> =>
  Promise.all(REQUIRED_CHECKS.map((name) => shipCheck(run, repo, head, name)))

const READS = 12

// ship:freeze's start: each check with no full run going or green at canary's tip gets one, read back at that commit, since GitHub starts it on the tip of that moment; `ok` is false when one did not start there.
export async function startShipChecks(
  run: Run,
  repo: string,
  wait: () => Promise<unknown> = () => Bun.sleep(5_000),
): Promise<{ lines: string[]; ok: boolean }> {
  const tip = await run(["api", `repos/${repo}/branches/canary`, "--jq", ".commit.sha"])
  const head = tip.stdout.trim()
  if (tip.code !== 0 || !/^[0-9a-f]{40}$/.test(head))
    return {
      lines: [
        `canary's tip did not read (${tip.stderr.trim() || `gh exited ${tip.code}`}), so no check run is started: try again`,
      ],
      ok: false,
    }
  const before = await shipChecks(run, repo, head)
  const lines: string[] = []
  let ok = true
  const started: string[] = []
  for (const check of before) {
    if (check.state === "going" || check.state === "green") lines.push(check.detail)
    else if (check.state === "unread") {
      lines.push(check.detail)
      ok = false
    } else {
      const post = await run([
        "api",
        "-X",
        "POST",
        `repos/${repo}/actions/workflows/${fileOf(check.name)}/dispatches`,
        "-f",
        "ref=canary",
      ])
      if (post.code === 0) started.push(check.name)
      else {
        lines.push(
          `${check.name} did not start (${post.stderr.trim() || `gh exited ${post.code}`}): try again`,
        )
        ok = false
      }
    }
  }
  const old = new Map(before.map((check) => [check.name, check.url]))
  let waiting = started
  for (let read = 0; waiting.length > 0 && read < READS; read++) {
    await wait()
    const now = await shipChecks(run, repo, head)
    waiting = waiting.filter((name) => {
      const check = now.find((c) => c.name === name)
      if (!check?.url || check.url === old.get(name)) return true
      lines.push(`started ${check.detail}`)
      return false
    })
  }
  for (const name of waiting) {
    lines.push(
      `${name} started, but no run of it reads at ${head}: canary may have moved, or GitHub's list is late, so read canary's tip and run ship:freeze again`,
    )
    ok = false
  }
  return { lines: [`the checks run on canary at ${head}`, ...lines], ok }
}
