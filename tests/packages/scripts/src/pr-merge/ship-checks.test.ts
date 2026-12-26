import { describe, expect, test } from "bun:test"

import type { Run } from "../../../../../packages/scripts/src/pr-merge/merge"
import {
  shipChecks,
  startShipChecks,
} from "../../../../../packages/scripts/src/pr-merge/ship-checks"

const HEAD = "a11fb8850c8304a91ab714b2ff46ad89fe7411a7"
const OTHER = "6d8ab5ace7734a46201c0061cb9e961fbd5f5aa3"
const BUILD = "Audit, Lint, and Build"

const full = (file: string, id = 7) => ({
  conclusion: "success" as string | null,
  event: "workflow_dispatch",
  head_branch: "canary",
  head_sha: HEAD,
  html_url: `https://github.com/run/${file}/${id}`,
  id,
  path: `.github/workflows/${file}`,
  status: "completed",
})
type WorkflowRun = ReturnType<typeof full>
type Options = {
  job?: string
  jobs?: string
  next?: WorkflowRun[]
  post?: number
  runs?: WorkflowRun[] | string
  tip?: string
}

// A gh whose auto-check-build run is green, and whose auto-test runs, and their job, are the case's own; a POST that passes starts `next`.
const github = ({
  job = "success",
  jobs,
  next = [],
  post = 0,
  runs = [full("auto-test.yml")],
  tip = HEAD,
}: Options = {}) => {
  const calls: string[] = []
  let own = runs
  const run: Run = async (args) => {
    const joined = args.join(" ")
    calls.push(joined)
    const ok = (stdout: string) => ({ code: 0, stderr: "", stdout })
    if (joined.includes("/branches/canary")) return ok(`${tip}\n`)
    if (joined.includes("/dispatches")) {
      if (post === 0) own = next
      return { code: post, stderr: post ? "HTTP 403" : "", stdout: "" }
    }
    if (joined.includes("/jobs?"))
      return ok(
        jobs ??
          JSON.stringify({
            jobs: [
              { conclusion: "success", name: BUILD },
              ...(job === "none" ? [] : [{ conclusion: job, name: "test" }]),
            ],
          }),
      )
    if (joined.includes("auto-check-build.yml/runs?"))
      return ok(JSON.stringify({ workflow_runs: [full("auto-check-build.yml")] }))
    if (own === "down") return { code: 1, stderr: "HTTP 502", stdout: "" }
    return ok(typeof own === "string" ? own : JSON.stringify({ workflow_runs: own }))
  }
  return { calls, run }
}
const as = (change: Partial<WorkflowRun>, id = 7) => ({ ...full("auto-test.yml", id), ...change })
const testCheck = async (options: Options) =>
  (await shipChecks(github(options).run, "o/r", HEAD)).find((check) => check.name === "test")!

const CASES: [string, Options, string][] = [
  ["no run", { runs: [] }, "missing"],
  ["a run of another commit", { runs: [as({ head_sha: OTHER })] }, "missing"],
  ["a run on another branch", { runs: [as({ head_branch: "PG-1-a" })] }, "missing"],
  ["a pull request's own run", { runs: [as({ event: "pull_request" })] }, "missing"],
  ["another workflow's run", { runs: [as({ path: ".github/workflows/x.yml" })] }, "missing"],
  ["a queued run", { runs: [as({ conclusion: null, status: "queued" })] }, "going"],
  ["a running run", { runs: [as({ conclusion: null, status: "in_progress" })] }, "going"],
  ["a red run", { runs: [as({ conclusion: "failure" })] }, "red"],
  ["a cancelled run", { runs: [as({ conclusion: "cancelled" })] }, "red"],
  ["a skipped run", { runs: [as({ conclusion: "skipped" })] }, "red"],
  ["a neutral run", { runs: [as({ conclusion: "neutral" })] }, "red"],
  ["a newer red run over a green one", { runs: [as({}), as({ conclusion: "failure" }, 8)] }, "red"],
  [
    "a newer queued run over a green one",
    { runs: [as({}), as({ conclusion: null, status: "queued" }, 8)] },
    "going",
  ],
  ["a green run whose job was skipped", { job: "skipped" }, "red"],
  ["a green run whose job was neutral", { job: "neutral" }, "red"],
  ["a green run with no such job", { job: "none" }, "red"],
  ["a failed read of the runs", { runs: "down" }, "unread"],
  ["an answer that is no JSON", { runs: "<html>" }, "unread"],
  ["an answer with no list of runs", { runs: "{}" }, "unread"],
  ["an answer with no list of jobs", { jobs: "{}" }, "unread"],
]

describe("shipChecks (#4648)", () => {
  test("both workflows' full run on canary at the head, its required job green, is green", async () => {
    expect((await shipChecks(github().run, "o/r", HEAD)).map((c) => [c.name, c.state])).toEqual([
      [BUILD, "green"],
      ["test", "green"],
    ])
  })

  test.each(CASES)("%s is not green", async (_case, options, state) => {
    expect((await testCheck(options)).state as string).toBe(state)
  })

  test("a read that fails says why, and to try again", async () => {
    expect((await testCheck({ runs: "down" })).detail).toBe(
      "test is not known, since GitHub's answer did not read (HTTP 502): try again",
    )
  })
})

describe("startShipChecks (#4648)", () => {
  const start = async (options: Options) => {
    const { calls, run } = github(options)
    const result = await startShipChecks(run, "o/r", async () => {})
    return { ...result, started: calls.filter((call) => call.includes("/dispatches")) }
  }

  test("starts nothing while each full run at canary's tip is going or green", async () => {
    for (const runs of [[as({})], [as({ conclusion: null, status: "in_progress" })]])
      expect(await start({ runs })).toMatchObject({ ok: true, started: [] })
  })

  test("a missing, a red or a cancelled one starts on canary, that workflow alone, and its link is printed", async () => {
    const next = as({ conclusion: null, status: "queued" }, 9)
    for (const runs of [[], [as({ conclusion: "failure" })], [as({ conclusion: "cancelled" })]]) {
      const { lines, ok, started } = await start({ next: [...runs, next], runs })
      expect(started).toEqual([
        "api -X POST repos/o/r/actions/workflows/auto-test.yml/dispatches -f ref=canary",
      ])
      expect(ok).toBe(true)
      expect(lines).toContain("started test is queued: https://github.com/run/auto-test.yml/9")
    }
  })

  test("a run that started on another commit ends not ok, saying canary may have moved or the list is late", async () => {
    const { lines, ok } = await start({ next: [as({ head_sha: OTHER }, 9)], runs: [] })
    expect(ok).toBe(false)
    expect(lines.at(-1)).toContain(
      `no run of it reads at ${HEAD}: canary may have moved, or GitHub's list is late`,
    )
  })

  test("a start GitHub refuses, a failed read and a tip that does not read each end not ok", async () => {
    const refused = await start({ post: 1, runs: [] })
    expect(refused.ok).toBe(false)
    expect(refused.lines.at(-1)).toBe("test did not start (HTTP 403): try again")
    expect(await start({ runs: "down" })).toMatchObject({ ok: false, started: [] })
    expect(await start({ tip: "" })).toMatchObject({ ok: false, started: [] })
  })
})
