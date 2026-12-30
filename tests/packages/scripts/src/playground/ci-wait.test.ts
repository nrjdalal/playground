import { describe, expect, test } from "bun:test"

import {
  machineGh,
  POLL_SECONDS,
  runCiWait,
} from "../../../../../packages/scripts/src/playground/ci-wait"
import { withGhDown } from "../../../../gh-down"

const REPO = "acme/factory"
const A = "a".repeat(40)
const B = "b".repeat(40)
const NOW = Date.parse("2026-11-14T08:00:00Z")

type Reply = {
  body?: unknown
  headers?: Record<string, string>
  pages?: unknown[]
  path: string
  status?: string
  stderr?: string
}

const pr = (sha: string, mergeable: boolean | null = true, state = "open"): Reply => ({
  body: { base: "canary", mergeable, sha, state },
  path: `repos/${REPO}/pulls/7`,
})
const runs = (
  sha: string,
  ...checks: [string, string, string | null, number, number?][]
): Reply => ({
  body: checks.map(([name, status, conclusion, id, suite = -id]) => ({
    conclusion,
    id,
    name,
    status,
    suite,
  })),
  path: `repos/${REPO}/commits/${sha}/check-runs?per_page=100`,
})
const workflows = (sha: string, ...list: [string, string, number, string?, number?][]): Reply => ({
  body: list.map(([name, status, id, started, suite = id]) => ({
    id,
    name,
    started,
    status,
    suite,
    workflow: name,
  })),
  path: `repos/${REPO}/actions/runs?head_sha=${sha}&per_page=100`,
})
// the repo's workflows, read once at the first missing check, a page per list, each page holding the total GitHub counts; a name alone is an active workflow whose file is <name>.yml
type Flow = string | { name: string; state: string }
const LIST = `repos/${REPO}/actions/workflows?per_page=100`
const paged = (total: number, ...pages: Flow[][]): Reply => ({
  pages: pages.map((flows) => ({
    total,
    workflows: flows.map((flow) => ({
      name: typeof flow === "string" ? flow : flow.name,
      path: `.github/workflows/${typeof flow === "string" ? flow : flow.name}.yml`,
      state: typeof flow === "string" ? "active" : flow.state,
    })),
  })),
  path: LIST,
})
const listed = (...flows: Flow[]): Reply => paged(flows.length, flows)
// the workflow files on the PR's base, read after the list when a required check's workflow is listed active
const BASE = `repos/${REPO}/contents/.github/workflows?ref=canary`
const atBase = (...names: string[]): Reply => ({
  body: names.map((name) => `.github/workflows/${name}.yml`),
  path: BASE,
})
const RULES = `repos/${REPO}/rules/branches/canary`
// the required status checks the base branch rule names; a reply list with no such read stands for a repo with no rule
const rules = (...checks: string[]): Reply => ({ body: checks, path: RULES })
const PROTECTED = `repos/${REPO}/branches/canary`
// the checks classic branch protection names; a reply list with no such read stands for an unprotected base
const protection = (...checks: string[]): Reply => ({ body: checks, path: PROTECTED })
const BOTH = ["auto-check-build", "auto-test"]
const limited = (path: string, reset: number): Reply => ({
  headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(reset) },
  path,
})

// A gh that answers each `gh api -i <path>` from the replies in order, refusing a path out of turn; a reply with no body fails as gh does, its headers on stdout.
const fakeGh = (replies: Reply[]) => {
  const left = [...replies]
  return (args: string[]) => {
    // an unlisted read of the rules or of the head's workflow runs answers empty
    const unlisted =
      args[2] === RULES || args[2] === PROTECTED || args[2]!.includes("/actions/runs?")
    if (unlisted && left[0]?.path !== args[2])
      return { code: 0, stderr: "", stdout: "HTTP/2.0 200 OK\n\n[]" }
    const next = left.shift()
    if (!next) throw new Error(`no reply left for ${args.join(" ")}`)
    expect(args.slice(0, 3)).toEqual(["api", "-i", next.path])
    expect(args.includes("--paginate")).toBe(next.path === LIST)
    const headers = Object.entries(next.headers ?? {}).map(([k, v]) => `${k}: ${v}`)
    const head = [`HTTP/2.0 ${next.status ?? "200 OK"}`, ...headers].join("\n")
    if (next.pages)
      return {
        code: 0,
        stderr: "",
        stdout: next.pages.map((page) => `${head}\n\n${JSON.stringify(page)}\n`).join(""),
      }
    if (next.body === undefined)
      return {
        code: 1,
        stderr: next.stderr ?? "gh: API rate limit exceeded",
        stdout: `${head}\n\n{}`,
      }
    return { code: 0, stderr: "", stdout: `${head}\n\n${JSON.stringify(next.body)}` }
  }
}

const wait = async (
  replies: Reply[],
  words = ["7", "--repo", REPO],
  own: string | Error = REPO,
) => {
  const sleeps: number[] = []
  const lines: string[] = []
  const code = await runCiWait(words, {
    err: (line) => lines.push(`err: ${line}`),
    gh: fakeGh(replies),
    now: () => NOW,
    out: (line) => lines.push(line),
    repo: async () => {
      if (own instanceof Error) throw own
      return own
    },
    sleep: async (seconds) => void sleeps.push(seconds),
  })
  return { code, lines, sleeps }
}

const BUILD = "Audit, Lint, and Build"

describe("playground ci-wait (PG-2113)", () => {
  test("a head whose required check is not yet created keeps waiting, a poll at a time", async () => {
    const { code, lines, sleeps } = await wait([
      pr(A),
      runs(A, [BUILD, "completed", "success", 3]),
      listed(...BOTH),
      atBase(...BOTH),
      workflows(A, ["auto-check-build", "completed", 10], ["auto-test", "queued", 11]),
      pr(A),
      runs(A, [BUILD, "completed", "success", 3], ["test", "completed", "success", 4]),
    ])
    expect(code).toBe(0)
    expect(sleeps).toEqual([POLL_SECONDS])
    expect(lines.slice(-2)).toEqual([`success ${BUILD}`, "success test"])
  })

  test("both required checks completed and passed exits 0 at once, naming each conclusion", async () => {
    const { code, lines, sleeps } = await wait([
      pr(A),
      runs(A, [BUILD, "completed", "success", 3], ["test", "completed", "success", 4]),
    ])
    expect(code).toBe(0)
    expect(sleeps).toEqual([])
    expect(lines).toContain(`success ${BUILD}`)
    expect(lines).toContain("success test")
  })

  test("one failed required check exits 1", async () => {
    const { code, lines } = await wait([
      pr(A),
      runs(A, [BUILD, "completed", "failure", 3], ["test", "completed", "success", 4]),
    ])
    expect(code).toBe(1)
    expect(lines).toContain(`failure ${BUILD}`)
  })

  test("a run still in progress waits, and its newest run by id is the one read", async () => {
    const { code, sleeps } = await wait([
      pr(A),
      runs(
        A,
        [BUILD, "completed", "failure", 3],
        [BUILD, "in_progress", null, 5],
        ["test", "completed", "success", 4],
      ),
      pr(A),
      runs(
        A,
        [BUILD, "completed", "failure", 3],
        [BUILD, "completed", "success", 5],
        ["test", "completed", "success", 4],
      ),
    ])
    expect(code).toBe(0)
    expect(sleeps).toEqual([POLL_SECONDS])
  })

  test("a head that moves restarts the wait on the new head, whose checks alone count", async () => {
    const { code, lines, sleeps } = await wait([
      pr(A),
      runs(A, [BUILD, "in_progress", null, 3], ["test", "in_progress", null, 4]),
      pr(B),
      runs(B),
      listed(...BOTH),
      atBase(...BOTH),
      workflows(B),
      pr(B),
      runs(B, [BUILD, "completed", "failure", 7], ["test", "completed", "success", 8]),
    ])
    expect(code).toBe(1)
    expect(sleeps).toEqual([POLL_SECONDS, POLL_SECONDS])
    expect(lines.some((line) => line.includes(B.slice(0, 7)))).toBe(true)
  })

  test("a near-twin check (Lint and Build) never stands in for the required one", async () => {
    const { code, sleeps } = await wait([
      pr(A),
      runs(A, ["Lint and Build", "completed", "success", 3], ["test", "completed", "success", 4]),
      listed(...BOTH),
      atBase(...BOTH),
      workflows(A, ["auto-check-build", "in_progress", 10], ["auto-test", "completed", 11]),
      pr(A),
      runs(
        A,
        ["Lint and Build", "completed", "success", 3],
        ["test", "completed", "success", 4],
        [BUILD, "completed", "failure", 9],
      ),
    ])
    expect(code).toBe(1)
    expect(sleeps).toEqual([POLL_SECONDS])
  })

  test("a required check whose workflow run finished without creating it exits 1, naming it and the rerun", async () => {
    const { code, lines, sleeps } = await wait([
      pr(A),
      runs(A, ["Lint and Build", "completed", "success", 3], ["test", "completed", "success", 4]),
      listed(...BOTH),
      atBase(...BOTH),
      workflows(A, ["auto-check-build", "completed", 10], ["auto-test", "completed", 11]),
    ])
    expect(code).toBe(1)
    expect(sleeps).toEqual([])
    expect(lines.join("\n")).toContain(`no ${BUILD} check`)
    expect(lines.join("\n")).toContain("gh run rerun 10")
  })

  // PG-3757: ZeroStarter has no auto-test workflow, so a wait on its test check never ended
  test("a repo with no auto-test workflow waits on Audit, Lint, and Build alone, naming the check it skips", async () => {
    const { code, lines, sleeps } = await wait([
      pr(A),
      runs(A, [BUILD, "completed", "success", 3]),
      listed("auto-check-build", "auto-labeler"),
      atBase("auto-check-build", "auto-labeler"),
    ])
    expect(code).toBe(0)
    expect(sleeps).toEqual([])
    expect(lines).toContain(`not waiting on test: ${REPO} has no auto-test workflow`)
    expect(lines.at(-1)).toBe(`success ${BUILD}`)
  })

  test("a repo with both workflows still waits on test, reading its workflows once", async () => {
    const { code, lines, sleeps } = await wait([
      pr(A),
      runs(A, [BUILD, "completed", "success", 3]),
      listed(...BOTH),
      atBase(...BOTH),
      workflows(A, ["auto-check-build", "completed", 10], ["auto-test", "in_progress", 11]),
      pr(A),
      runs(A, [BUILD, "completed", "success", 3]),
      workflows(A, ["auto-check-build", "completed", 10], ["auto-test", "in_progress", 11]),
      pr(A),
      runs(A, [BUILD, "completed", "success", 3], ["test", "completed", "success", 4]),
    ])
    expect(code).toBe(0)
    expect(sleeps).toEqual([POLL_SECONDS, POLL_SECONDS])
    expect(lines.join("\n")).not.toContain("not waiting on")
  })

  // PG-4560: ZeroStarter names its jobs auto-test-result or auto-test-result (1/2), so a wait on a check named test ended red on a green PR
  describe("on a repo other than the factory's own", () => {
    const FOUR = ["auto-check-build", "auto-e2e", "auto-test", "cli-check"]
    type FlowRun = { conclusion?: string | null; id?: number; started?: string; status?: string }
    const flowRuns = (...list: [string, FlowRun?][]): Reply => ({
      body: list.map(([name, over], i) => ({
        conclusion: "success",
        id: i + 1,
        name,
        started: "2026-11-14T07:00:00Z",
        status: "completed",
        suite: over?.id ?? i + 1,
        workflow: name,
        ...over,
      })),
      path: `repos/${REPO}/actions/runs?head_sha=${A}&per_page=100`,
    })
    // one look at the head: its checks, then its runs
    const look = (flow: Reply, ...checks: Parameters<typeof runs>[1][]) => [
      runs(A, ...checks),
      flow,
    ]
    const there = (...replies: Reply[]) => wait(replies, undefined, "acme/other")
    const all: [string][] = FOUR.map((name) => [name])
    const green = flowRuns(...all)

    test("each workflow's run answers for it, whatever its jobs are named", async () => {
      const { code, lines, sleeps } = await there(pr(A), ...look(green))
      expect(code).toBe(0)
      expect(sleeps).toEqual([])
      expect(lines.slice(1)).toEqual(FOUR.map((name) => `success ${name}`))
    })

    test("a run still going, or one GitHub has not created yet, is waited on", async () => {
      const going = flowRuns(
        ["auto-check-build"],
        ["auto-e2e", { conclusion: null, status: "in_progress" }],
        ["auto-test"],
        ["cli-check"],
      )
      const { code, sleeps } = await there(
        pr(A),
        ...look(flowRuns(["auto-check-build"], ["auto-e2e"], ["cli-check"])),
        listed(...FOUR),
        atBase(...FOUR),
        pr(A),
        ...look(going),
        pr(A),
        ...look(green),
      )
      expect(code).toBe(0)
      expect(sleeps).toEqual([POLL_SECONDS, POLL_SECONDS])
    })

    test.each(["failure", "cancelled", null])("a run that ended %p exits 1", async (conclusion) => {
      const red = flowRuns(
        ["auto-check-build"],
        ["auto-e2e"],
        ["auto-test", { conclusion }],
        ["cli-check"],
      )
      expect((await there(pr(A), ...look(red))).code).toBe(1)
    })

    // a repo can run its tests in a workflow with a name of its own, whose red the four workflows' green must not hide
    test.each(["tests", "CI"])(
      "a check named test in a workflow named %s still counts beside the four",
      async (flow) => {
        const beside = (over: FlowRun) => flowRuns(...all, [flow, { id: 9, ...over }])
        const failed = await there(
          pr(A),
          ...look(beside({ conclusion: "failure" }), ["test", "completed", "failure", 50, 9]),
        )
        expect(failed.code).toBe(1)
        expect(failed.lines.at(-1)).toBe("failure test")
        const running = await there(
          pr(A),
          ...look(beside({ conclusion: null, status: "in_progress" }), [
            "test",
            "in_progress",
            null,
            50,
            9,
          ]),
          pr(A),
          ...look(beside({}), ["test", "completed", "success", 50, 9]),
        )
        expect(running.code).toBe(0)
        expect(running.sleeps).toEqual([POLL_SECONDS])
      },
    )

    test("a skipped run never stands in for the one still going beside it", async () => {
      const beside = flowRuns(
        ...all,
        ["auto-test", { conclusion: "skipped", id: 99, started: "2026-11-14T07:30:00Z" }],
        ["auto-test", { conclusion: null, id: 98, status: "in_progress" }],
      )
      const { code, sleeps } = await there(pr(A), ...look(beside), pr(A), ...look(green))
      expect(code).toBe(0)
      expect(sleeps).toEqual([POLL_SECONDS])
    })

    test("a workflow whose every run was skipped is waited on, saying so at each poll", async () => {
      const only = flowRuns(
        ["auto-check-build"],
        ["auto-e2e"],
        ["auto-test", { conclusion: "skipped" }],
        ["cli-check"],
      )
      const { code, lines, sleeps } = await there(
        pr(A),
        ...look(only),
        listed(...FOUR),
        atBase(...FOUR),
        pr(A),
        ...look(green),
      )
      expect(code).toBe(0)
      expect(sleeps).toEqual([POLL_SECONDS])
      expect(lines).toContain("still waiting on auto-test: each of its runs at aaaaaaa was skipped")
    })

    test("a workflow the repo does not have is named and skipped", async () => {
      const two = flowRuns(["auto-check-build"], ["auto-test"])
      const { code, lines } = await there(pr(A), ...look(two), listed(...BOTH), atBase(...BOTH))
      expect(code).toBe(0)
      expect(lines).toContain(`not waiting on auto-e2e: ${REPO} has no auto-e2e workflow`)
      expect(lines).toContain(`not waiting on cli-check: ${REPO} has no cli-check workflow`)
    })

    test("a repo with none of the workflows exits 1, naming each, though another workflow passed there", async () => {
      const { code, lines } = await there(
        pr(A),
        ...look(flowRuns(["their-ci"]), ["test", "completed", "success", 50, 1]),
        listed("their-ci"),
      )
      expect(code).toBe(1)
      expect(lines.slice(1)).toEqual(
        FOUR.map((name) => `not waiting on ${name}: ${REPO} has no ${name} workflow`),
      )
    })

    test("a base that names its required checks is waited on by those checks alone", async () => {
      const { code, lines } = await there(
        pr(A),
        rules("their-check"),
        runs(A, ["their-check", "completed", "success", 3]),
      )
      expect(code).toBe(0)
      expect(lines.slice(1)).toEqual(["success their-check"])
    })

    test("a factory.repo that cannot be read stops the wait, never picking a rule by itself", async () => {
      await expect(wait([], undefined, new Error("factory.repo is unset"))).rejects.toThrow(
        "factory.repo is unset",
      )
    })

    test("the factory's own repo named in another case still waits on pr:merge's checks", async () => {
      const { code, lines } = await wait(
        [pr(A), runs(A, [BUILD, "completed", "success", 3], ["test", "completed", "success", 4])],
        undefined,
        REPO.toUpperCase(),
      )
      expect(code).toBe(0)
      expect(lines.slice(1)).toEqual([`success ${BUILD}`, "success test"])
    })
  })

  test("a workflows list that fails to read skips nothing: an error waits a poll and reads it again, a 404 or 401 exits 2", async () => {
    const waited = await wait([
      pr(A),
      runs(A, [BUILD, "completed", "success", 3]),
      { path: LIST, status: "500 Internal Server Error" },
      pr(A),
      runs(A, [BUILD, "completed", "success", 3], ["test", "completed", "failure", 4]),
    ])
    expect(waited.code).toBe(1)
    expect(waited.sleeps).toEqual([POLL_SECONDS])
    expect(waited.lines.join("\n")).not.toContain("not waiting on")
    expect(waited.lines.at(-1)).toBe("failure test")
    for (const status of ["404 Not Found", "401 Unauthorized"]) {
      const { code, lines } = await wait([
        pr(A),
        runs(A, [BUILD, "completed", "success", 3]),
        { path: LIST, status },
      ])
      expect(code).toBe(2)
      expect(lines.join("\n")).not.toContain("not waiting on")
    }
  })

  test("a workflows list whose auto-test sits on page 2 still waits on test", async () => {
    const { code, lines, sleeps } = await wait([
      pr(A),
      runs(A, [BUILD, "completed", "success", 3]),
      paged(2, ["auto-check-build"], ["auto-test"]),
      atBase(...BOTH),
      workflows(A, ["auto-check-build", "completed", 10], ["auto-test", "in_progress", 11]),
      pr(A),
      runs(A, [BUILD, "completed", "success", 3], ["test", "completed", "success", 4]),
    ])
    expect(code).toBe(0)
    expect(sleeps).toEqual([POLL_SECONDS])
    expect(lines.join("\n")).not.toContain("not waiting on")
  })

  test("a workflows list read only in part, fewer names than its total, skips nothing and reads it again a poll on", async () => {
    const { code, lines, sleeps } = await wait([
      pr(A),
      runs(A, [BUILD, "completed", "success", 3]),
      paged(2, ["auto-check-build"]),
      pr(A),
      runs(A, [BUILD, "completed", "success", 3]),
      listed(...BOTH),
      atBase(...BOTH),
      workflows(A, ["auto-check-build", "completed", 10], ["auto-test", "in_progress", 11]),
      pr(A),
      runs(A, [BUILD, "completed", "success", 3], ["test", "completed", "success", 4]),
    ])
    expect(code).toBe(0)
    expect(sleeps).toEqual([POLL_SECONDS, POLL_SECONDS])
    expect(lines.join("\n")).not.toContain("not waiting on")
    expect(lines.join("\n")).toContain("read 1 of 2 workflows")
  })

  test("a repo with no workflow for any required check exits 1, naming each", async () => {
    const { code, lines } = await wait([pr(A), runs(A), listed("auto-labeler")])
    expect(code).toBe(1)
    expect(lines).toContain(`not waiting on ${BUILD}: ${REPO} has no auto-check-build workflow`)
    expect(lines).toContain(`not waiting on test: ${REPO} has no auto-test workflow`)
  })

  // PG-3768: GitHub's workflows list keeps a disabled workflow and every workflow any branch ran, so a wait on a check only those would run never ended
  test("a required workflow listed as disabled_manually is skipped, naming its state", async () => {
    const { code, lines, sleeps } = await wait([
      pr(A),
      runs(A, [BUILD, "completed", "success", 3]),
      listed("auto-check-build", { name: "auto-test", state: "disabled_manually" }),
      atBase(...BOTH),
    ])
    expect(code).toBe(0)
    expect(sleeps).toEqual([])
    expect(lines).toContain(
      `not waiting on test: ${REPO}'s auto-test workflow is disabled_manually`,
    )
    expect(lines.at(-1)).toBe(`success ${BUILD}`)
  })

  test("a required workflow listed active but with no file on the PR's base is skipped, naming the base", async () => {
    const { code, lines, sleeps } = await wait([
      pr(A),
      runs(A, [BUILD, "completed", "success", 3]),
      listed(...BOTH),
      atBase("auto-check-build"),
    ])
    expect(code).toBe(0)
    expect(sleeps).toEqual([])
    expect(lines).toContain(
      `not waiting on test: ${REPO}'s auto-test workflow has no file on canary`,
    )
    expect(lines.at(-1)).toBe(`success ${BUILD}`)
  })

  // GitHub runs a pull_request workflow from the PR's merge ref, so a PR that adds a required workflow's file runs its check though the base has no such file
  test("a check with a run at the head counts though its workflow has no file on the base, as when the PR adds it", async () => {
    const { code, lines, sleeps } = await wait([
      pr(A),
      runs(A, ["test", "in_progress", null, 4]),
      listed(...BOTH),
      atBase("auto-check-build"),
      workflows(A, ["auto-check-build", "queued", 10], ["auto-test", "in_progress", 11]),
      pr(A),
      runs(A, [BUILD, "completed", "success", 3], ["test", "completed", "failure", 4]),
    ])
    expect(code).toBe(1)
    expect(sleeps).toEqual([POLL_SECONDS])
    expect(lines.join("\n")).not.toContain("not waiting on")
    expect(lines.slice(-2)).toEqual([`success ${BUILD}`, "failure test"])
  })

  test("a base read that fails skips nothing: it waits a poll naming the read, and reads again", async () => {
    const { code, lines, sleeps } = await wait([
      pr(A),
      runs(A, [BUILD, "completed", "success", 3]),
      listed(...BOTH),
      { path: BASE, status: "500 Internal Server Error" },
      pr(A),
      runs(A, [BUILD, "completed", "success", 3]),
      listed(...BOTH),
      atBase(...BOTH),
      workflows(A, ["auto-check-build", "completed", 10], ["auto-test", "in_progress", 11]),
      pr(A),
      runs(A, [BUILD, "completed", "success", 3], ["test", "completed", "success", 4]),
    ])
    expect(code).toBe(0)
    expect(sleeps).toEqual([POLL_SECONDS, POLL_SECONDS])
    expect(lines).toContain(
      `err: gh api ${BASE} failed, reading again in ${POLL_SECONDS}s: gh: API rate limit exceeded`,
    )
    expect(lines.join("\n")).not.toContain("not waiting on")
  })

  // a 404 counts no workflow file, so only a check with a run at the head stays, and with none it ends as a repo with neither does, at 1, never at a green from a check it skipped
  test("a base with no workflows folder (a 404 after the PR read) keeps only a check with a run at the head, exits 1 when none has one, and a 401 exits 2", async () => {
    const ran = await wait([
      pr(A),
      runs(A, [BUILD, "completed", "success", 3]),
      listed(...BOTH),
      { path: BASE, status: "404 Not Found" },
    ])
    expect(ran.code).toBe(0)
    expect(ran.sleeps).toEqual([])
    expect(ran.lines.slice(-2)).toEqual([
      `not waiting on test: ${REPO}'s auto-test workflow has no file on canary`,
      `success ${BUILD}`,
    ])
    const absent = await wait([
      pr(A),
      runs(A),
      listed(...BOTH),
      { path: BASE, status: "404 Not Found" },
    ])
    expect(absent.code).toBe(1)
    expect(absent.sleeps).toEqual([])
    expect(absent.lines.slice(-2)).toEqual([
      `not waiting on ${BUILD}: ${REPO}'s auto-check-build workflow has no file on canary`,
      `not waiting on test: ${REPO}'s auto-test workflow has no file on canary`,
    ])
    const refused = await wait([
      pr(A),
      runs(A),
      listed(...BOTH),
      { path: BASE, status: "401 Unauthorized" },
    ])
    expect(refused.code).toBe(2)
    expect(refused.lines.join("\n")).not.toContain("not waiting on")
  })

  const GUARD = "GitGuardian Security Checks"

  test("a repo whose base rule names no test check waits on the checks it names, and ends when they pass", async () => {
    const { code, lines, sleeps } = await wait([
      pr(A),
      rules(BUILD, GUARD),
      runs(A, [BUILD, "completed", "success", 3]),
      pr(A),
      runs(A, [BUILD, "completed", "success", 3], [GUARD, "completed", "success", 4]),
    ])
    expect(code).toBe(0)
    expect(sleeps).toEqual([POLL_SECONDS])
    expect(lines).toEqual([
      `waiting on ${BUILD} and ${GUARD} at ${A.slice(0, 7)}`,
      `success ${BUILD}`,
      `success ${GUARD}`,
    ])
  })

  test("a repo whose rules GitHub serves no plan for is waited on as one with no rule", async () => {
    const stderr =
      "gh: Upgrade to GitHub Pro or make this repository public to enable this feature."
    const { code, sleeps } = await wait([
      pr(A),
      { path: RULES, status: "403 Forbidden", stderr },
      runs(A, [BUILD, "completed", "success", 3], ["test", "completed", "success", 4]),
    ])
    expect(code).toBe(0)
    expect(sleeps).toEqual([])
  })

  test("a rules read that fails waits a poll and reads them again, never dropping to the default", async () => {
    const { code, sleeps } = await wait([
      pr(A),
      { path: RULES, status: "500 Internal Server Error" },
      pr(A),
      rules(BUILD),
      runs(A, [BUILD, "completed", "failure", 3]),
    ])
    expect(code).toBe(1)
    expect(sleeps).toEqual([POLL_SECONDS])
  })

  // PG-4480: after a close and a reopen the old run's checks stand at the head until the new run creates its own
  test.each([
    ["red", "failure", "success", 0],
    ["green", "success", "failure", 1],
  ])(
    "an old %s check is not the answer while a newer run of its workflow is going",
    async (_, old, later, exit) => {
      const { code, lines, sleeps } = await wait([
        pr(A),
        runs(A, [BUILD, "completed", old, 3], ["test", "completed", "success", 4]),
        workflows(A, ["auto-check-build", "completed", 10], ["auto-check-build", "queued", 20]),
        pr(A),
        runs(
          A,
          [BUILD, "completed", old, 3],
          ["test", "completed", "success", 4],
          [BUILD, "completed", later, 9],
        ),
        workflows(A, ["auto-check-build", "completed", 10], ["auto-check-build", "completed", 20]),
      ])
      expect(code).toBe(exit)
      expect(sleeps).toEqual([POLL_SECONDS])
      expect(lines).toContain(`${later} ${BUILD}`)
      expect(lines).not.toContain(`${old} ${BUILD}`)
    },
  )

  test("a rerun of an older run counts as the newest, by its start time", async () => {
    const { code, sleeps } = await wait([
      pr(A),
      runs(A, [BUILD, "completed", "failure", 3], ["test", "completed", "success", 4]),
      workflows(
        A,
        ["auto-check-build", "in_progress", 10, "2026-11-14T07:50:00Z"],
        ["auto-check-build", "completed", 20, "2026-11-14T07:00:00Z"],
      ),
      pr(A),
      runs(A, [BUILD, "completed", "success", 9], ["test", "completed", "success", 4]),
    ])
    expect(code).toBe(0)
    expect(sleeps).toEqual([POLL_SECONDS])
  })

  test("a base whose checks are named by classic protection alone is waited on by those", async () => {
    const { code, lines } = await wait([
      pr(A),
      rules(),
      protection("ci status"),
      runs(A, ["ci status", "completed", "success", 3]),
    ])
    expect(code).toBe(0)
    expect(lines).toContain("success ci status")
  })

  // the newest run finished without creating its check, so the older run's one is no answer
  test.each(["success", "failure"])(
    "an old %s check beside a newer finished run without one exits 1 naming the rerun",
    async (old) => {
      const { code, lines } = await wait([
        pr(A),
        runs(A, [BUILD, "completed", old, 3, 100], ["test", "completed", "success", 4]),
        workflows(
          A,
          ["auto-check-build", "completed", 10, "2026-11-14T07:00:00Z", 100],
          ["auto-check-build", "completed", 20, "2026-11-14T07:50:00Z", 200],
        ),
      ])
      expect(code).toBe(1)
      expect(lines.join("\n")).toContain("gh run rerun 20")
      expect(lines).not.toContain(`${old} ${BUILD}`)
    },
  )

  test.each([
    ["failure", "success", 0],
    ["success", "failure", 1],
  ])(
    "a rule's check outside our workflows waits past an old %s result while its newer run goes",
    async (old, later, exit) => {
      const flows = (status: string) =>
        workflows(
          A,
          ["their ci", "completed", 10, "2026-11-14T07:00:00Z", 100],
          ["their ci", status, 20, "2026-11-14T07:50:00Z", 200],
        )
      const { code, sleeps } = await wait([
        pr(A),
        rules("ci status"),
        runs(A, ["ci status", "completed", old, 3, 100]),
        flows("in_progress"),
        pr(A),
        runs(A, ["ci status", "completed", old, 3, 100], ["ci status", "completed", later, 9, 200]),
        flows("completed"),
      ])
      expect(code).toBe(exit)
      expect(sleeps).toEqual([POLL_SECONDS])
    },
  )

  // a push run and a pull_request run of one workflow share a head, and the run that started first can create its check last
  test.each([
    ["success", "success", 0],
    ["failure", "success", 1],
  ])(
    "the run that started last answers with its own %s check, though an older run's check has the higher id",
    async (own, older, exit) => {
      const { code, lines, sleeps } = await wait([
        pr(A),
        runs(
          A,
          [BUILD, "completed", own, 3, 200],
          [BUILD, "completed", older, 9, 100],
          ["test", "completed", "success", 4],
        ),
        workflows(
          A,
          ["auto-check-build", "completed", 10, "2026-11-14T07:00:00Z", 100],
          ["auto-check-build", "completed", 20, "2026-11-14T07:50:00Z", 200],
        ),
      ])
      expect(code).toBe(exit)
      expect(sleeps).toEqual([])
      expect(lines).toContain(`${own} ${BUILD}`)
    },
  )

  test("a PR or repo GitHub does not know, or a login it refuses, exits 2 at once rather than waiting for good", async () => {
    for (const status of ["404 Not Found", "401 Unauthorized"]) {
      const { code, lines, sleeps } = await wait([{ path: `repos/${REPO}/pulls/7`, status }])
      expect(code).toBe(2)
      expect(sleeps).toEqual([])
      expect(lines.join("\n")).toContain(status)
    }
  })

  test("a rate limit waits out its reset, then reads again", async () => {
    const { code, sleeps } = await wait([
      limited(`repos/${REPO}/pulls/7`, NOW / 1000 + 60),
      pr(A),
      runs(A, [BUILD, "completed", "success", 3], ["test", "completed", "success", 4]),
    ])
    expect(code).toBe(0)
    expect(sleeps).toEqual([65])
  })

  // PG-2486: GitHub starts no pull_request run on a PR that conflicts with its base, so a wait on its checks never ends
  test("a PR that conflicts with its base exits 1 at once, naming the merge it needs, and reads no check", async () => {
    const { code, lines, sleeps } = await wait([pr(A, false)])
    expect(code).toBe(1)
    expect(sleeps).toEqual([])
    expect(lines).toContain("#7 conflicts with canary: no CI runs until canary is merged in")
  })

  // the fake gh refuses a path out of turn, so a check-runs read before mergeable turns true fails this test
  test("a mergeable state GitHub has not yet worked out waits a poll and reads the PR again, reading checks only once it turns mergeable", async () => {
    const { code, lines, sleeps } = await wait([
      pr(A, null),
      pr(A, true),
      runs(A, [BUILD, "completed", "success", 3], ["test", "completed", "success", 4]),
    ])
    expect(code).toBe(0)
    expect(sleeps).toEqual([POLL_SECONDS])
    expect(lines.join("\n")).not.toContain("conflicts")
  })

  // a merged or closed PR, which REST reads as state closed, reads mergeable null for good, so a wait on it reads its checks as they stand rather than waiting without end
  test("a merged or closed PR whose mergeable reads null reads its checks at once", async () => {
    const { code, sleeps } = await wait([
      pr(A, null, "closed"),
      runs(A, [BUILD, "completed", "success", 3], ["test", "completed", "success", 4]),
    ])
    expect(code).toBe(0)
    expect(sleeps).toEqual([])
  })

  test("a PR that turns conflicting while its checks run stops at the next poll", async () => {
    const { code, lines, sleeps } = await wait([
      pr(A, true),
      runs(A, [BUILD, "in_progress", null, 3], ["test", "in_progress", null, 4]),
      pr(A, false),
    ])
    expect(code).toBe(1)
    expect(sleeps).toEqual([POLL_SECONDS])
    expect(lines.at(-1)).toBe("#7 conflicts with canary: no CI runs until canary is merged in")
  })

  test("a PR number that is not a number, or a repo that is not owner/name, is a usage error", async () => {
    expect((await wait([], ["seven"])).code).toBe(2)
    expect((await wait([], ["7", "--repo", "factory"])).code).toBe(2)
  })

  test("the repo defaults to the factory's own", async () => {
    const { code } = await wait(
      [pr(A), runs(A, [BUILD, "completed", "success", 3], ["test", "completed", "success", 4])],
      ["7"],
    )
    expect(code).toBe(0)
  })
})

// a waiter polls every 5 minutes for each worker, so it skips gh while ops-tick's gh sign-in probe reads failed
test("machineGh answers gh unreachable while the gh sign-in probe reads failed", async () => {
  expect(await withGhDown(() => machineGh(["api", "user"]))).toEqual({
    code: 1,
    stderr: "gh unreachable: gh token invalid",
    stdout: "",
  })
})
