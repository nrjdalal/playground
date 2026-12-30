// publish-retry.ts <owner/repo> <run id>: watches one GitHub Actions run until it ends, and starts its failed jobs again while the only reason is that GitHub had no machine for them. Exit 0 when the run is green, 1 when it stops, with the reason, and 2 when GitHub cannot be read, a job's note is missing, or a start never shows.
import { machineGh, type CiWaitDeps } from "./playground/ci-wait"
import { PASSED } from "./pr-merge/gates"

const POLL_SECONDS = 60
// how many times one watch starts the run again
const TRIES = 10
// how many reads in a row may still show the attempt before a start
const STALE = 5
// GitHub's words on a job no machine took; a job a newer run replaced is cancelled with 0 steps too, so its note alone tells the two apart
const NO_MACHINE = "not acquired by Runner"
const PAGES = ["--paginate", "--slurp"]

type Run = Record<"head_branch" | "head_sha" | "status", string> & {
  conclusion: string | null
  head_repository: { full_name: string } | null
  repository: { full_name: string }
  run_attempt: number
}
type Job = { conclusion: string | null; id: number; name: string; steps: unknown[] }
type Note = { annotation_level: string; message: string }

export async function publishRetry(
  repo: string,
  id: string,
  { gh, out, sleep }: Pick<CiWaitDeps, "gh" | "out" | "sleep">,
): Promise<number> {
  const call = (...args: string[]) => {
    const { code, stderr, stdout } = gh(args)
    if (code !== 0) throw new Error(`gh ${args.join(" ")} failed: ${stderr.trim()}`)
    return stdout
  }
  const read = <T>(path: string, ...pages: string[]): T =>
    JSON.parse(call("api", `repos/${repo}/${path}`, ...pages))
  const stop = (why: string, code = 1) => {
    out(`stopped: ${why}`)
    return code
  }
  try {
    for (let tries = 0, last = 0, stale = 0; ; await sleep(POLL_SECONDS)) {
      const run = read<Run>(`actions/runs/${id}`)
      if (run.status !== "completed") continue
      // a run just started again can still read as its last attempt
      if (run.run_attempt <= last) {
        if (++stale < STALE) continue
        return stop(`GitHub took the start but still shows attempt ${last}`, 2)
      }
      if (run.conclusion === "success") {
        out(`green on attempt ${run.run_attempt}`)
        return 0
      }
      const path = `actions/runs/${id}/jobs?filter=latest&per_page=100`
      const bad = read<{ jobs: Job[] }[]>(path, ...PAGES)
        .flatMap((page) => page.jobs)
        .filter((job) => !PASSED.has(job.conclusion?.toUpperCase() ?? ""))
      const failed = bad.filter((job) => job.conclusion !== "cancelled")
      if (failed.length)
        return stop(failed.map((job) => `${job.name} ended as ${job.conclusion}`).join(", "))
      if (!bad.length) return stop(`the run ended as ${run.conclusion} with no cancelled job`)
      for (const { id: job, name, steps } of bad) {
        const notes = read<Note[][]>(`check-runs/${job}/annotations`, ...PAGES)
          .flat()
          .flatMap((note) => (note.annotation_level !== "notice" ? [note.message] : []))
        if (!notes.length) throw new Error(`${name} was cancelled with no note that says why`)
        const other = notes.find((note) => !note.includes(NO_MACHINE))
        if (steps.length || other)
          return stop(`${name} was cancelled after ${steps.length} steps: ${other ?? notes[0]}`)
      }
      if (tries === TRIES) return stop(`gave up after ${TRIES} tries`)
      // a fork's branch says nothing about the branch of that name here
      if (run.head_repository?.full_name !== run.repository.full_name)
        return stop(`the run comes from ${run.head_repository?.full_name ?? "a fork that is gone"}`)
      // GitHub answers a bare name with the branch when a tag has it too, so the kind is asked for by name
      const name = run.head_branch
      const kinds = ["heads", "tags"].filter((kind) =>
        read<{ ref: string }[]>(`git/matching-refs/${kind}/${encodeURIComponent(name)}`).some(
          ({ ref }) => ref === `refs/${kind}/${name}`,
        ),
      )
      if (kinds.length !== 1)
        return stop(`${name} is ${kinds.length ? "both a branch and a tag" : "no longer there"}`)
      const { sha } = read<{ sha: string }>(`commits/${kinds[0]}%2F${encodeURIComponent(name)}`)
      if (sha !== run.head_sha)
        return stop(`${name} is at ${sha.slice(0, 7)}, past ${run.head_sha.slice(0, 7)}`)
      call("run", "rerun", id, "-R", repo, "--failed")
      tries++
      last = run.run_attempt
      stale = 0
      out(`no machine on attempt ${last}, started again: ${bad.map((job) => job.name).join(", ")}`)
    }
  } catch (error) {
    return stop((error as Error).message, 2)
  }
}

if (import.meta.main) {
  const [repo = "", id = "", ...rest] = process.argv.slice(2)
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !/^\d+$/.test(id) || rest.length) {
    console.error("usage: publish-retry.ts <owner/repo> <run id>")
    process.exit(2)
  }
  const sleep = (seconds: number) => Bun.sleep(seconds * 1000)
  process.exit(await publishRetry(repo, id, { gh: machineGh, out: console.log, sleep }))
}
