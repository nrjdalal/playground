// playground ci-wait <pr> [--repo <owner/name>]: one wait on a PR's CI for every session, so none writes its own loop, which once read a required check GitHub had not yet created as done. It waits until each check the base branch's required status checks rule or protection names has concluded, or, with no such list, each of pr:merge's REQUIRED_CHECKS whose workflow the repo has (active with its file on the PR's base, or a run at the head), naming each check it skips (1 when the repo has none of them); on a repo other than the factory's own, whose jobs carry other names, it waits on the newest run that was not skipped of each of OTHER_WORKFLOWS the repo has, beside each of those checks that stands at the head; either way each check is the one its workflow's newest run at the head holds, and that run has finished. It then prints each conclusion and exits 0 when all passed, 1 when any did not, 1 at once on a PR GitHub reads as conflicting with its base (it starts no pull_request run on one), and 2 on a PR or repo GitHub does not know; it reads over REST every POLL_SECONDS (the github rule), waits out a rate limit's reset, and waits afresh on a head that moves.
import { GH_LONG_MS, ghCall } from "../gh-read"
import { PASSED, REQUIRED_CHECKS, REQUIRED_WORKFLOWS } from "../pr-merge/gates"

export const POLL_SECONDS = 300

// The workflows that a pull request runs on a ZeroStarter project, waited on by their runs on any repo but the factory's own, since a job's name moves with its shards and a workflow's does not.
export const OTHER_WORKFLOWS = ["auto-check-build", "auto-e2e", "auto-test", "cli-check"]

const USAGE = "usage: playground ci-wait <pr> [--repo <owner/name>]"

export type CiWaitDeps = {
  err: (line: string) => void
  gh: (args: string[]) => { code: number | null; stderr: string; stdout: string }
  now: () => number
  out: (line: string) => void
  repo: () => Promise<string>
  sleep: (seconds: number) => Promise<void>
}

// gh on this machine, skipped while the gh sign-in probe's result names why, so a waiter polls a broken gh no more than that probe does, and stopped at the long cap, since it reads pages.
export const machineGh: CiWaitDeps["gh"] = (args) => {
  const { code, stderr, stdout } = ghCall(args, { timeoutMs: GH_LONG_MS })
  return { code, stderr, stdout: stdout.toString() }
}

type Run = { conclusion: string | null; id: number; name: string; status: string; suite?: number }
type Workflow = { name: string; path: string; state: string }
type WorkflowRun = {
  conclusion: string | null
  id: number
  name: string
  started: string
  status: string
  suite: number
  workflow: number
}

// a rerun keeps its run's id and takes a new start time, so the start orders the runs, the id breaking a tie
const newestStarted = (runs: WorkflowRun[]) =>
  runs.reduce<WorkflowRun | undefined>(
    (held, run) =>
      held && (held.started > run.started || (held.started === run.started && held.id > run.id))
        ? held
        : run,
    undefined,
  )

// The newest run of the check's own workflow, found by the check suite both share, else by the name a required check's workflow has, with that run's own check of this name, undefined when it holds none yet, or ever.
const latestRun = (runs: WorkflowRun[], name: string, checks: Run[], flow?: string) => {
  const [check] = newestRequired(checks, [name])
  const own = check && runs.find((run) => run.suite === check.suite)
  const run = newestStarted(
    runs.filter((other) => (own ? other.workflow === own.workflow : other.name === flow)),
  )
  const held = own
    ? newestRequired(
        checks.filter((c) => c.suite === run!.suite),
        [name],
      )[0]
    : check
  return { check: held, run }
}

// gh api -i's answer: its headers, then its body after the first blank line.
const split = (text: string): [Record<string, string>, string] => {
  const [head = "", body = ""] = text.replace(/\r\n/g, "\n").split("\n\n", 2)
  const headers: Record<string, string> = {}
  for (const line of head.split("\n").slice(1)) {
    const i = line.indexOf(":")
    if (i >= 0) headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim()
  }
  return [headers, body]
}

// A read that no wait can mend: a PR or repo GitHub does not know (404), or a login it refuses (401).
class Unreadable extends Error {}

// One REST read, or null once a failed read has waited out its pause: a spent rate limit until its reset, any other failure a poll; a 404, or a plan that serves no such read, answers `absent` when given, else it or a 401 throws Unreadable, since reading again would wait for good. A paginated read answers one body per page, each after its own headers.
const read = async <T>(
  deps: CiWaitDeps,
  path: string,
  jq: string,
  { absent, paginate = false }: { absent?: T; paginate?: boolean } = {},
): Promise<T | null> => {
  const answer = deps.gh(["api", "-i", path, ...(paginate ? ["--paginate"] : []), "--jq", jq])
  if (answer.code === 0 && paginate)
    return answer.stdout
      .replace(/\r\n/g, "\n")
      .split(/^(?=HTTP\/)/m)
      .map((page) => JSON.parse(split(page)[1])) as T
  if (answer.code === 0) return JSON.parse(split(answer.stdout)[1]) as T
  const status = answer.stdout.split("\n", 1)[0]!.trim()
  const unserved = /^HTTP\/\S+ 403\b/.test(status) && answer.stderr.includes("Upgrade to ")
  if (absent !== undefined && (unserved || /^HTTP\/\S+ 404\b/.test(status))) return absent
  if (/^HTTP\/\S+ 40[14]\b/.test(status)) throw new Unreadable(`gh api ${path}: ${status}`)
  const [headers] = split(answer.stdout)
  const reset = headers["x-ratelimit-reset"] ?? ""
  const pause =
    headers["x-ratelimit-remaining"] === "0" && /^\d+$/.test(reset)
      ? Math.max(Number(reset) - Math.floor(deps.now() / 1000), 0) + 5
      : POLL_SECONDS
  deps.err(`gh api ${path} failed, reading again in ${pause}s: ${answer.stderr.trim()}`)
  await deps.sleep(pause)
  return null
}

// Pure: each required check's newest run by id, matched by its exact name, so a near-twin such as Lint and Build never stands in for Audit, Lint, and Build.
export const newestRequired = (runs: Run[], checks = REQUIRED_CHECKS): (Run | undefined)[] =>
  checks.map((name) =>
    runs
      .filter((run) => run.name === name)
      .reduce<Run | undefined>((held, run) => (held && held.id > run.id ? held : run), undefined),
  )

export async function ciWait(repo: string, n: string, deps: CiWaitDeps): Promise<number> {
  let head = ""
  // on another repo a workflow's run stands in for a check of the workflow's name
  let byRun = repo.toLowerCase() !== (await deps.repo()).toLowerCase()
  let required = byRun ? OTHER_WORKFLOWS : REQUIRED_CHECKS
  // a pull request from canary skips each workflow that the push to canary already runs on the same head, so a skipped run there answers for nothing
  const notSkipped = <R extends { conclusion: string | null }>(runs: R[]) =>
    byRun ? runs.filter((run) => run.conclusion !== "skipped") : runs
  const flowOf = (name: string) => (byRun ? name : REQUIRED_WORKFLOWS[name])
  let listed = false
  let ruled = false
  for (;;) {
    const pr = await read<{ base: string; mergeable: boolean | null; sha: string; state: string }>(
      deps,
      `repos/${repo}/pulls/${n}`,
      "{base: .base.ref, mergeable, sha: .head.sha, state}",
    )
    if (!pr) continue
    if (pr.mergeable === false) {
      deps.out(`#${n} conflicts with ${pr.base}: no CI runs until ${pr.base} is merged in`)
      return 1
    }
    // GitHub works mergeable out after a read asks for it, so an open PR's null is read again a poll on, before any check counts; a closed or merged PR reads null for good, so its checks are read as they stand
    if (pr.mergeable === null && pr.state === "open") {
      await deps.sleep(POLL_SECONDS)
      continue
    }
    if (!ruled) {
      const named = await read<string[]>(
        deps,
        `repos/${repo}/rules/branches/${encodeURIComponent(pr.base)}`,
        '[.[] | select(.type == "required_status_checks") | .parameters.required_status_checks[].context]',
        { absent: [] },
      )
      if (!named) continue
      // classic branch protection names its checks on the branch, not in the rules
      const guarded = await read<string[]>(
        deps,
        `repos/${repo}/branches/${encodeURIComponent(pr.base)}`,
        "[.protection.required_status_checks.contexts // [] | .[]]",
        { absent: [] },
      )
      if (!guarded) continue
      ruled = true
      // a rule's own list is waited on whole, with no check dropped for a workflow the repo lacks
      if (named.length || guarded.length) {
        required = [...new Set([...named, ...guarded])]
        listed = true
        byRun = false
      }
    }
    if (pr.sha !== head) {
      deps.out(
        `${head ? "head moved: waiting afresh" : "waiting"} on ${required.join(" and ")} at ${pr.sha.slice(0, 7)}`,
      )
      head = pr.sha
    }
    const checks = await read<Run[]>(
      deps,
      `repos/${repo}/commits/${head}/check-runs?per_page=100`,
      "[.check_runs[] | {conclusion, id, name, status, suite: .check_suite.id}]",
    )
    if (!checks) continue
    const headRuns = () =>
      read<WorkflowRun[]>(
        deps,
        `repos/${repo}/actions/runs?head_sha=${head}&per_page=100`,
        "[.workflow_runs[] | {conclusion, id, name, started: .run_started_at, status, suite: .check_suite_id, workflow: .workflow_id}]",
      )
    const flowRuns = byRun ? await headRuns() : []
    if (!flowRuns) continue
    const all: Run[] = byRun
      ? [
          ...flowRuns.filter((run) => OTHER_WORKFLOWS.includes(run.name)),
          ...checks.filter((run) => REQUIRED_CHECKS.includes(run.name)),
        ]
      : checks
    const runs = notSkipped(all)
    // a required check whose workflow the repo cannot run never comes, so the first missing check reads the repo's workflows once, which lists disabled ones and every one any branch ran, then the base's workflow files, and drops each check with no run at the head and no active workflow there; a failed or partial read skips nothing
    if (!listed && newestRequired(runs, required).some((run) => !run)) {
      const path = `repos/${repo}/actions/workflows?per_page=100`
      const pages = await read<{ total: number; workflows: Workflow[] }[]>(
        deps,
        path,
        "{total: .total_count, workflows: [.workflows[] | {name, path, state}]}",
        { paginate: true },
      )
      if (!pages) continue
      const flows = pages.flatMap((page) => page.workflows)
      const total = Math.max(...pages.map((page) => page.total))
      if (flows.length < total) {
        deps.err(
          `gh api ${path} read ${flows.length} of ${total} workflows, reading again in ${POLL_SECONDS}s`,
        )
        await deps.sleep(POLL_SECONDS)
        continue
      }
      const active = (check: string) =>
        flows.filter((flow) => flow.name === flowOf(check) && flow.state === "active")
      // a 404 here, after the PR's own read, is a base with no workflows folder, so no workflow counts
      const files = required.some((check) => active(check).length)
        ? await read<string[]>(
            deps,
            `repos/${repo}/contents/.github/workflows?ref=${encodeURIComponent(pr.base)}`,
            "[.[].path]",
            { absent: [] },
          )
        : []
      if (!files) continue
      listed = true
      // a check with a run at the head always counts, since a PR that adds its workflow's file runs it from the merge ref though the base has no such file
      const runnable = (check: string) =>
        !!newestRequired(runs, [check])[0] ||
        active(check).some((flow) => files.includes(flow.path))
      for (const name of required.filter((check) => !runnable(check))) {
        const workflow = flowOf(name)
        const states = flows.filter((flow) => flow.name === workflow).map((flow) => flow.state)
        deps.out(
          `not waiting on ${name}: ${
            !states.length
              ? `${repo} has no ${workflow} workflow`
              : !active(name).length
                ? `${repo}'s ${workflow} workflow is ${states.join(", ")}`
                : `${repo}'s ${workflow} workflow has no file on ${pr.base}`
          }`,
        )
      }
      required = required.filter(runnable)
      if (!required.length) return 1
    }
    // another repo can run its tests in a workflow of another name, so a required check that stands at the head counts there too
    const names = byRun
      ? [...required, ...REQUIRED_CHECKS.filter((name) => runs.some((run) => run.name === name))]
      : required
    const newest = newestRequired(runs, names)
    const done = newest.every((run) => run?.status === "completed")
    if (done || names.some((name, i) => !newest[i] && flowOf(name))) {
      // after a close and a reopen the old run's checks stand at the head until the new run creates its own, so concluded checks are read beside the head's workflow runs
      const every = byRun ? flowRuns : await headRuns()
      if (!every) continue
      const workflows = notSkipped(every)
      const latest = names.map((name) => latestRun(workflows, name, runs, flowOf(name)))
      for (const [i, { check, run }] of latest.entries()) {
        if (!check && run?.status === "completed") {
          deps.out(
            `no ${names[i]} check at ${head.slice(0, 7)}, though its ${run.name} run finished: GitHub ended it without creating the check; rerun it with \`gh run rerun ${run.id}\``,
          )
          return 1
        }
      }
      if (done && latest.every(({ run }) => !run || run.status === "completed")) {
        for (const { check } of latest) deps.out(`${check!.conclusion} ${check!.name}`)
        return latest.every(({ check }) => PASSED.has(check!.conclusion?.toUpperCase() ?? ""))
          ? 0
          : 1
      }
    }
    for (const [i, name] of names.entries())
      if (byRun && !newest[i] && all.some((run) => run.name === name))
        deps.out(`still waiting on ${name}: each of its runs at ${head.slice(0, 7)} was skipped`)
    await deps.sleep(POLL_SECONDS)
  }
}

// playground ci-wait's words: the PR's number and --repo's owner/name, the factory's own repo when left out; 2 on a usage error.
export async function runCiWait(words: string[], deps: CiWaitDeps): Promise<number> {
  const at = words.indexOf("--repo")
  const repo = at >= 0 ? words[at + 1] : await deps.repo()
  const n = words.filter((_, i) => at < 0 || (i !== at && i !== at + 1))[0]
  if (!n || !/^\d+$/.test(n) || !repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) {
    deps.err(USAGE)
    return 2
  }
  try {
    return await ciWait(repo, n, deps)
  } catch (error) {
    if (!(error instanceof Unreadable)) throw error
    deps.err(error.message)
    return 2
  }
}
