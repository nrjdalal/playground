import { describe, expect, test } from "bun:test"
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { publishRetry } from "../../../../packages/scripts/src/publish-retry"

const REPO = "acme/app"
const A = "a".repeat(40)
const B = "b".repeat(40)
const NO_MACHINE = "The job was not acquired by Runner of type hosted even after multiple attempts"
const REPLACED = "Canceling since a higher priority waiting request for checks-7 exists"

type Job = { conclusion: string; name: string; notes?: string[]; steps?: number }
type Attempt = { conclusion?: string; event?: string; jobs?: Job[]; status?: string }

const mac = (notes = [NO_MACHINE], steps = 0): Job => ({
  conclusion: "cancelled",
  name: "test (mac)",
  notes,
  steps,
})
const linux: Job = { conclusion: "success", name: "test (linux)", steps: 8 }
const publish: Job = { conclusion: "skipped", name: "publish" }
const dropped: Attempt = { conclusion: "failure", jobs: [mac(), linux, publish] }
const green: Attempt = { conclusion: "success", jobs: [linux] }

// a stand-in for gh: each read of the run answers the next of `reads`, the last one again and again, and each read of the newest commit the next of `tips`; `refs` are the branches and tags GitHub has, and `broken` is a call that fails
const watch = async (
  reads: (Attempt & { attempt: number })[],
  {
    branch = "main",
    broken,
    refs = [`heads/${branch}`],
    tips = [A],
  }: { branch?: string; broken?: string; refs?: string[]; tips?: string[] } = {},
) => {
  const calls: string[] = []
  const out: string[] = []
  const naps: number[] = []
  let now = reads[0]!
  const next = <T>(list: T[]) => (list.length > 1 ? list.shift()! : list[0]!)
  // GitHub's own shapes, the jobs over two pages and each job with GitHub's notice on its slow machines, which is no reason
  const answer = (path: string): unknown => {
    if (path === "actions/runs/5") {
      now = next(reads)
      const { attempt, conclusion = null, event = "push", status = "completed" } = now
      return {
        conclusion,
        event,
        head_branch: branch,
        head_sha: A,
        run_attempt: attempt,
        status,
      }
    }
    if (path === "actions/runs/5/jobs?filter=latest&per_page=100")
      return now.jobs!.map(({ conclusion, name, steps = 0 }, id) => ({
        jobs: [{ conclusion, id, name, steps: Array.from({ length: steps }, () => ({})) }],
      }))
    // every tag that begins with the name, a longer one too
    if (path === `git/matching-refs/tags/${encodeURIComponent(branch)}`)
      return [...refs, `tags/${branch}-old`]
        .filter((ref) => ref.startsWith("tags/"))
        .map((ref) => ({ ref: `refs/${ref}` }))
    if (path === `commits/${encodeURIComponent(`heads/${branch}`)}`) return { sha: next(tips) }
    const job = /^check-runs\/(\d+)\/annotations$/.exec(path)
    if (!job) throw new Error(`an unexpected read: ${path}`)
    const notes = now.jobs![Number(job[1])]!.notes!
    return [
      [{ annotation_level: "notice", message: "Jobs on this machine may wait longer." }],
      notes.map((message, i) => ({ annotation_level: i ? "warning" : "failure", message })),
    ]
  }
  const code = await publishRetry(REPO, "5", {
    gh: (args) => {
      const call = args[0] === "api" ? args[1]!.replace(`repos/${REPO}/`, "") : args.join(" ")
      calls.push(call)
      if (broken && call.startsWith(broken)) return { code: 1, stderr: "HTTP 502", stdout: "" }
      if (call.startsWith("commits/") && !refs.includes(`heads/${branch}`))
        return { code: 1, stderr: "HTTP 422", stdout: "" }
      if (args[0] !== "api") return { code: 0, stderr: "", stdout: "" }
      const all = answer(call)
      // gh gives the first page alone unless both flags ask for a list of all pages
      const paged =
        /\/(jobs|annotations)\b/.test(call) && args.slice(2).join(" ") !== "--paginate --slurp"
      return { code: 0, stderr: "", stdout: JSON.stringify(paged ? (all as unknown[])[0] : all) }
    },
    out: (line) => out.push(line),
    sleep: async (seconds) => {
      naps.push(seconds)
      if (naps.length > 50) throw new Error("it never stops")
    },
  })
  return { calls, code, naps, out: out.join("\n"), starts: calls.filter((c) => c === RERUN).length }
}
const RERUN = `run rerun 5 -R ${REPO} --failed`

describe("a run GitHub had no machine for", () => {
  test("starts again with its skipped publish job, and ends 0 once it is green", async () => {
    const run = await watch([
      { attempt: 1, status: "in_progress" },
      { attempt: 1, ...dropped },
      { attempt: 2, status: "queued" },
      { attempt: 2, ...green },
    ])
    expect(run.code).toBe(0)
    expect(run.starts).toBe(1)
    expect(run.out).toBe("no machine on attempt 1, started again: test (mac)\ngreen on attempt 2")
  })

  test("asks for the newest commit right before each start, and starts nothing once the branch has moved", async () => {
    const run = await watch(
      [
        { attempt: 1, ...dropped },
        { attempt: 2, ...dropped },
      ],
      { tips: [A, B] },
    )
    expect(run.code).toBe(1)
    expect(run.starts).toBe(1)
    expect(run.out).toContain("stopped: main is at bbbbbbb, past aaaaaaa")
    expect(run.calls[run.calls.indexOf(RERUN) - 1]).toBe("commits/heads%2Fmain")
    expect(run.calls.at(-1)).toBe("commits/heads%2Fmain")
  })

  test("reads a branch with a slash in its name", async () => {
    const run = await watch(
      [
        { attempt: 1, ...dropped },
        { attempt: 2, ...green },
      ],
      { branch: "docs/2.1.0" },
    )
    expect([run.code, run.starts]).toEqual([0, 1])
    expect(run.calls).toContain("git/matching-refs/tags/docs%2F2.1.0")
    expect(run.calls).toContain("commits/heads%2Fdocs%2F2.1.0")
  })

  test("waits a minute between reads, and never starts one attempt twice", async () => {
    const run = await watch([
      { attempt: 1, ...dropped },
      { attempt: 1, ...dropped },
      { attempt: 1, ...dropped },
      { attempt: 2, ...green },
    ])
    expect([run.code, run.starts]).toEqual([0, 1])
    expect(run.naps).toEqual([60, 60, 60])
  })

  test("never judges an attempt older than its last start", async () => {
    const run = await watch([
      { attempt: 1, ...dropped },
      { attempt: 2, ...dropped },
      { attempt: 1, ...dropped },
      { attempt: 3, ...green },
    ])
    expect([run.code, run.starts]).toEqual([0, 2])
  })

  test("stops when GitHub took the start but never shows the next attempt", async () => {
    const run = await watch([{ attempt: 1, ...dropped }])
    expect([run.code, run.starts, run.naps.length]).toEqual([2, 1, 5])
    expect(run.out).toEndWith("stopped: GitHub took the start but still shows attempt 1")
  })

  test("counts the late reads of each start on their own", async () => {
    const late = (attempt: number) => Array.from({ length: 5 }, () => ({ attempt, ...dropped }))
    const run = await watch([...late(1), ...late(2), { attempt: 3, ...green }])
    expect([run.code, run.starts]).toEqual([0, 2])
  })

  test("gives up after 10 tries", async () => {
    const run = await watch(Array.from({ length: 11 }, (_, i) => ({ attempt: i + 1, ...dropped })))
    expect([run.code, run.starts]).toEqual([1, 10])
    expect(run.out).toEndWith("stopped: gave up after 10 tries")
  })
})

describe("a run that must not start again", () => {
  test.each<[string, Attempt, string]>([
    [
      "a job that really failed, beside a dropped one",
      { conclusion: "failure", jobs: [mac(), { conclusion: "failure", name: "lint" }, publish] },
      "stopped: lint ended as failure",
    ],
    [
      "a job a newer run replaced",
      { conclusion: "cancelled", jobs: [mac([REPLACED]), linux] },
      `stopped: test (mac) was cancelled after 0 steps: ${REPLACED}`,
    ],
    [
      "a job with a second note, of another level, beside the one on machines",
      { conclusion: "cancelled", jobs: [mac([NO_MACHINE, REPLACED]), linux] },
      `stopped: test (mac) was cancelled after 0 steps: ${REPLACED}`,
    ],
    [
      "a replaced job beside a dropped one",
      { conclusion: "cancelled", jobs: [mac(), { ...mac([REPLACED]), name: "test (win)" }] },
      `stopped: test (win) was cancelled after 0 steps: ${REPLACED}`,
    ],
    [
      "a job cancelled in the middle of its steps",
      { conclusion: "cancelled", jobs: [mac([NO_MACHINE], 3), linux] },
      `stopped: test (mac) was cancelled after 3 steps: ${NO_MACHINE}`,
    ],
    [
      "skipped jobs and no cancelled one",
      { conclusion: "failure", jobs: [linux, publish] },
      "stopped: the run ended as failure with no cancelled job",
    ],
    [
      "a run that another run started",
      { ...dropped, event: "workflow_run" },
      "stopped: the run was started by workflow_run, not by a push",
    ],
  ])("%s ends 1 and says why", async (_, attempt, line) => {
    const run = await watch([{ attempt: 1, ...attempt }])
    expect([run.code, run.starts, run.out]).toEqual([1, 0, line])
  })

  test.each([
    ["from a tag", ["tags/v1.2.3"]],
    ["whose name is both a branch and a tag", ["heads/v1.2.3", "tags/v1.2.3"]],
  ])("a run %s ends 1", async (_, refs) => {
    const run = await watch([{ attempt: 1, ...dropped }], { branch: "v1.2.3", refs })
    expect([run.code, run.starts]).toEqual([1, 0])
    expect(run.out).toBe("stopped: v1.2.3 is a tag, and a newer version may be out")
  })

  test("a run whose branch is gone ends 2", async () => {
    const run = await watch([{ attempt: 1, ...dropped }], { refs: [] })
    expect([run.code, run.starts]).toEqual([2, 0])
    expect(run.out).toContain("HTTP 422")
  })

  test("a cancelled job with no note ends 2", async () => {
    const run = await watch([{ attempt: 1, conclusion: "failure", jobs: [mac([]), linux] }])
    expect([run.code, run.starts]).toEqual([2, 0])
    expect(run.out).toBe("stopped: test (mac) was cancelled with no note that says why")
  })

  test.each([
    "actions/runs/5",
    "actions/runs/5/jobs",
    "check-runs/0",
    "git/matching-refs/tags",
    "commits/heads%2Fmain",
  ])("a read of %s that fails ends 2", async (broken) => {
    const run = await watch([{ attempt: 1, ...dropped }], { broken })
    expect([run.code, run.starts]).toEqual([2, 0])
    expect(run.out).toContain("HTTP 502")
  })

  test("a start that GitHub refuses ends 2 and is not tried again", async () => {
    const run = await watch([{ attempt: 1, ...dropped }], { broken: "run rerun" })
    expect([run.code, run.starts]).toEqual([2, 1])
  })
})

const script = join(import.meta.dir, "../../../../packages/scripts/src/publish-retry.ts")

test.each([
  [0, "success", "green on attempt 1"],
  [1, "cancelled", "stopped: the run ended as cancelled with no cancelled job"],
])("the program itself exits %d on a run that ended as %s", (code, conclusion, line) => {
  const dir = mkdtempSync(join(tmpdir(), "publish-retry-"))
  const run = { conclusion, event: "push", run_attempt: 1, status: "completed" }
  writeFileSync(
    join(dir, "gh"),
    `#!/bin/sh\ncase "$*" in *jobs*) echo '[{"jobs":[]}]' ;; *) echo '${JSON.stringify(run)}' ;; esac\n`,
  )
  chmodSync(join(dir, "gh"), 0o755)
  const { exitCode, stdout } = Bun.spawnSync([process.execPath, script, REPO, "5"], {
    env: { HOME: dir, PATH: dir },
  })
  expect([exitCode, stdout.toString()]).toEqual([code, `${line}\n`])
})

test("a repo or a run id that is none gets the usage line", () => {
  for (const words of [
    ["acme", "5"],
    ["acme/app", "main"],
    ["acme/app"],
    ["acme/app", "5", "6"],
    ["acme/app/x", "5"],
    ["acme/app", "5x"],
  ]) {
    const run = Bun.spawnSync([process.execPath, script, ...words], { env: { PATH: "/nowhere" } })
    expect([run.exitCode, run.stderr.toString()]).toEqual([
      2,
      "usage: publish-retry.ts <owner/repo> <run id>\n",
    ])
  }
})
