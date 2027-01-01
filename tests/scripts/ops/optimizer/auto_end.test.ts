import { describe, expect, test } from "bun:test"
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"

import { readSides } from "../../../../packages/scripts/src/ops-session-resume/sides"
import type { RmDeps } from "../../../../packages/scripts/src/playground/rm"
import {
  type CleanupDeps,
  checkersOf,
  cleanWorktree,
  cleanupHeld,
  cleanupLive,
  type Carried,
  containersFor,
  drainCarried,
  type EndDeps,
  type Line,
  endedRow,
  endMerged,
  endOne,
  LEADS_WORKTREE,
  reportArgv,
  finishedAt,
  finishedOf,
  landedAt,
  leftoversOf,
  procHoldersOf,
  reasonOf,
  scratchUse,
  sweep,
  takeCarried,
  type Target,
  unsavedLive,
  worktreesOf,
} from "../../../../scripts/ops/optimizer/auto_end"
import type {
  CollectInput,
  PrState,
  RegistryEntry,
} from "../../../../scripts/ops/optimizer/idle_sessions"
import { policyPass } from "../../../packages/scripts/src/ops-session-resume/policy-pass"
import { scratchEnv } from "../../../scratch-env"

const NOW = 1_760_700_000
const URL = "https://github.com/o/r/pull/2110"
const NEXT = "https://github.com/o/r/pull/2111"
const MERGED: PrState = {
  head: "abc1234",
  mergeSha: "daaac8e0000",
  ref: "pg-2099-x",
  state: "merged",
  verdicts: [],
}

const live = (name: string, over: Partial<RegistryEntry> = {}): RegistryEntry => ({
  name,
  pid: 4242,
  sessionId: `sess-${name}`,
  status: "idle",
  statusUpdatedAt: (NOW - 45 * 60) * 1000,
  ...over,
})

// A faked herdr (close), roster (report) and worktree read (unsaved), each call kept.
const fakes = (over: Partial<EndDeps> = {}) => {
  const closed: string[] = []
  const reported: [string, string][] = []
  const checked: Target[] = []
  const deps: EndDeps = {
    close: async (name) => {
      closed.push(name)
      return { ok: true, out: `closed ${name} (pane w1:p2 on factory)` }
    },
    report: async (name, text) => void reported.push([name, text]),
    unsaved: async (target) => {
      checked.push(target)
      return null
    },
    ...over,
  }
  return { checked, closed, deps, reported }
}

const input = (over: Partial<CollectInput> = {}): CollectInput => ({
  hours: 1,
  now: NOW,
  prState: async (url) => (url === URL ? MERGED : null),
  roster: {},
  sessions: {},
  workerPrs: async () => [],
  ...over,
})

// PG-1419: rm's reader returns a PR (its head beside its number and state) or none, and the cleanup's finished reads rm's freed off it
test("finishedOf reads rm's reader shape, a PR beside its head, number and state or none: merged and closed are done, open and none are not", () => {
  expect(finishedOf({ head: "h", number: 7, state: "MERGED" })).toBe(true)
  expect(finishedOf({ head: "h", number: 7, state: "CLOSED" })).toBe(true)
  expect(finishedOf({ head: "h", number: 7, state: "OPEN" })).toBe(false)
  expect(finishedOf(null)).toBe(false)
})

// PG-2144: the roster reader the kept-clone step asks, a reviewer or tester by its row's kind or its name
test("checkersOf names each live reviewer and tester row on the PR alone, by its pr or its prs list, and reads null off a roster with no agents list", () => {
  const pr = "https://github.com/o/r/pull/7"
  const agents = [
    { name: "k3m9px-reviewer", pr, status: "working" },
    { kind: "tester", name: "tester-calm-otter", pr, status: "waiting" },
    { name: "m2xv8k-reviewer", pr: "https://github.com/o/r/pull/6", prs: [pr], status: "working" },
    { name: "q7wz2b-tester", pr, status: "ended" },
    { name: "k3m9px-worker", pr, status: "working" },
    { name: "h8rt4d-reviewer", pr: "https://github.com/o/r/pull/8", status: "working" },
    null,
  ]
  expect(checkersOf(JSON.stringify({ agents }), pr)).toEqual([
    "k3m9px-reviewer",
    "tester-calm-otter",
    "m2xv8k-reviewer",
  ])
  expect(checkersOf("", pr)).toBeNull()
  expect(checkersOf(JSON.stringify({ agents: {} }), pr)).toBeNull()
})

describe("sweep: ops-tick ends what the detector flags", () => {
  test("names the PR that merged last and its merge sha, not an older linked PR", async () => {
    const { deps, reported } = fakes()
    const older: PrState = { ...MERGED, mergeSha: "0ld0000", mergedAt: "2026-10-31T19:00:00Z" }
    const newer: PrState = { ...MERGED, mergeSha: "2ew1111", mergedAt: "2026-11-01T00:10:00Z" }
    const lines = await sweep(
      input({
        linkedPrs: async (sessionId) => (sessionId === "sess-h2wq8n-worker" ? [URL] : []),
        prState: async (url) => (url === URL ? older : url === NEXT ? newer : null),
        roster: { "h2wq8n-worker": { kind: "worker", name: "h2wq8n-worker", pr: NEXT } },
        sessions: { "h2wq8n-worker": live("h2wq8n-worker") },
        workerPrs: async (name) => (name === "h2wq8n-worker" ? [NEXT] : []),
      }),
      deps,
    )
    expect(reported).toEqual([
      ["h2wq8n-worker", "ended automatically: worker-prs-done (merged), #2111 merged as 2ew1111"],
    ])
    expect(lines).toEqual([
      {
        text: "Ended h2wq8n-worker: worker-prs-done (merged), #2111 merged as 2ew1111",
        to: "builder",
      },
    ])
  })

  test("a checker whose PR is done, one whose worker is gone, and a worker whose PRs are merged", async () => {
    const { closed, deps, reported } = fakes()
    const lines = await sweep(
      input({
        roster: {
          "b7k2mq-tester": { kind: "tester", name: "b7k2mq-tester", worker: "gone-worker" },
          "m4tqzr-reviewer": { kind: "reviewer", name: "m4tqzr-reviewer", pr: URL },
          "q6dmtb-worker": { kind: "worker", name: "q6dmtb-worker", pr: URL },
        },
        sessions: {
          "b7k2mq-tester": live("b7k2mq-tester"),
          "m4tqzr-reviewer": live("m4tqzr-reviewer"),
          "m4tqzr-worker": live("m4tqzr-worker", { status: "busy" }),
          "q6dmtb-worker": live("q6dmtb-worker"),
        },
        workerPrs: async (name) =>
          name === "m4tqzr-reviewer" || name === "q6dmtb-worker" ? [URL] : [],
      }),
      deps,
    )
    expect(closed).toEqual(["b7k2mq-tester", "m4tqzr-reviewer", "q6dmtb-worker"])
    expect(reported).toEqual([
      ["b7k2mq-tester", "ended automatically: checker-worker-gone (gone-worker)"],
      ["m4tqzr-reviewer", "ended automatically: checker-pr-done (merged), #2110 merged as daaac8e"],
      ["q6dmtb-worker", "ended automatically: worker-prs-done (merged), #2110 merged as daaac8e"],
    ])
    expect(lines).toEqual([
      { text: "Ended b7k2mq-tester: checker-worker-gone (gone-worker)", to: "builder" },
      {
        text: "Ended m4tqzr-reviewer: checker-pr-done (merged), #2110 merged as daaac8e",
        to: "builder",
      },
      {
        text: "Ended q6dmtb-worker: worker-prs-done (merged), #2110 merged as daaac8e",
        to: "builder",
      },
    ])
  })

  // PG-2120: the sweep's row carries the roster pr, so a checker it ends hands its cleanup the PR its review-<n> clone is found by
  test("a checker the sweep ends hands its cleanup its roster pr", async () => {
    const handed: (string | undefined)[] = []
    const { deps } = fakes({ cleanup: async (target) => (handed.push(target.pr), []) })
    await sweep(
      input({
        roster: { "m4tqzr-reviewer": { kind: "reviewer", name: "m4tqzr-reviewer", pr: URL } },
        sessions: {
          "m4tqzr-reviewer": live("m4tqzr-reviewer"),
          "m4tqzr-worker": live("m4tqzr-worker", { status: "busy" }),
        },
        workerPrs: async (name) => (name === "m4tqzr-reviewer" ? [URL] : []),
      }),
      deps,
    )
    expect(handed).toEqual([URL])
  })

  test("a worker the sweep ends hands its cleanup no pr, so its worktrees keep their own PR's reading", async () => {
    const handed: (string | undefined)[] = []
    const { deps } = fakes({ cleanup: async (target) => (handed.push(target.pr), []) })
    await sweep(
      input({
        roster: { "q6dmtb-worker": { kind: "worker", name: "q6dmtb-worker", pr: URL } },
        sessions: { "q6dmtb-worker": live("q6dmtb-worker") },
        workerPrs: async (name) => (name === "q6dmtb-worker" ? [URL] : []),
      }),
      deps,
    )
    expect(handed).toEqual([undefined])
  })

  test("a reviewer idle 10+ minutes on a scored head ends with its resume named and its worktrees left for that resume; a tester with no PASS does not", async () => {
    const scored: PrState = {
      head: "abc1234567",
      state: "open",
      verdicts: [{ at: "abc1234", gate: "review" }],
    }
    const cleaned: string[] = []
    const { closed, deps } = fakes({
      cleanup: async (target) => (cleaned.push(target.name), [`removed /wt/${target.name}`]),
    })
    const lines = await sweep(
      input({
        prState: async () => scored,
        roster: {
          "k8wjf3-reviewer": { kind: "reviewer", name: "k8wjf3-reviewer", worker: "k8wjf3-worker" },
          "k8wjf3-tester": { kind: "tester", name: "k8wjf3-tester", worker: "k8wjf3-worker" },
        },
        sessions: {
          "k8wjf3-reviewer": live("k8wjf3-reviewer"),
          "k8wjf3-tester": live("k8wjf3-tester"),
          "k8wjf3-worker": live("k8wjf3-worker", { status: "busy" }),
        },
        workerPrs: async (name) => (name === "k8wjf3-worker" ? [] : [NEXT]),
      }),
      deps,
    )
    expect(closed).toEqual(["k8wjf3-reviewer"])
    expect(cleaned).toEqual([])
    const text =
      'Ended k8wjf3-reviewer: checker-nothing (head scored); resume it on the next push (no resume record, so fill in its folder and session id): "${PLAYGROUND_REPO:?}/scripts/spawn.sh" resume k8wjf3-reviewer <dir> <session id> --force --pr <PR url>'
    expect(lines).toEqual([{ text, to: "k8wjf3-worker" }])
  })

  // #4289: the lead has nothing to do on it, since the worker runs the resume
  describe("an idle reviewer's end line goes to its live worker alone, else to the lead", () => {
    const scored: PrState = {
      head: "abc1234567",
      state: "open",
      verdicts: [{ at: "abc1234", gate: "review" }],
    }
    const [reviewer, worker] = ["k8wjf3-reviewer", "k8wjf3-worker"]
    const ended = (over: Parameters<typeof input>[0], deps = fakes().deps) =>
      sweep(
        input({
          prState: async () => scored,
          roster: {
            [reviewer]: { kind: "reviewer", lead: "ops", name: reviewer, worker },
            [worker]: { kind: "worker", name: worker, status: "working" },
          },
          sessions: { [reviewer]: live(reviewer), [worker]: live(worker, { status: "busy" }) },
          workerPrs: async (name) => (name === worker ? [] : [NEXT]),
          ...over,
        }),
        deps,
      )

    test("a live worker gets the one line", async () => {
      expect(await ended({})).toEqual([
        { text: expect.stringMatching(/^Ended k8wjf3-reviewer: checker-nothing/), to: worker },
      ])
    })

    test("a parked worker counts as not live, so the lead gets it", async () => {
      expect(
        await ended({
          roster: {
            [reviewer]: { kind: "reviewer", lead: "ops", name: reviewer, worker },
            [worker]: { kind: "worker", name: worker, status: "parked" },
          },
        }),
      ).toEqual([
        { text: expect.stringMatching(/^Ended k8wjf3-reviewer: checker-nothing/), to: "ops" },
      ])
    })

    test("a worker still coming back has no live session yet, so the lead gets it", async () => {
      expect(
        await ended({ resumable: new Set([worker]), sessions: { [reviewer]: live(reviewer) } }),
      ).toEqual([
        { text: expect.stringMatching(/^Ended k8wjf3-reviewer: checker-nothing/), to: "ops" },
      ])
    })

    test("a tester whose worker has ended leaves the resume to the lead", async () => {
      const tester = "k8wjf3-tester"
      const passed: PrState = {
        ...scored,
        updatedAt: new Date(NOW * 1000).toISOString(),
        verdicts: [{ at: "abc1234", gate: "tester", pass: true }],
      }
      expect(
        await ended({
          prState: async () => passed,
          roster: {
            [tester]: { kind: "tester", lead: "ops", name: tester, prs: [NEXT], worker },
            [worker]: { kind: "worker", name: worker, status: "ended" },
          },
          sessions: { [tester]: live(tester) },
        }),
      ).toEqual([
        {
          text: expect.stringMatching(
            /^Ended k8wjf3-tester: checker-nothing.*resume it on the next push/,
          ),
          to: "ops",
        },
      ])
    })

    test("a reviewer with no worker leaves it to the lead", async () => {
      const target: Target = { kind: "reviewer", lead: "ops", name: reviewer, refs: [] }
      expect(await endOne(target, "checker-nothing (head scored)", fakes().deps)).toEqual([
        { text: expect.stringMatching(/^Ended k8wjf3-reviewer: checker-nothing/), to: "ops" },
      ])
    })

    test("a Not ended line, and the end of a merged PR's reviewer, still go to the lead", async () => {
      const { deps } = fakes({ unsaved: async () => "1 commit unpushed" })
      expect(await ended({}, deps)).toEqual([
        { text: expect.stringMatching(/^Not ended k8wjf3-reviewer/), to: "ops" },
      ])
      const merged: PrState = { ...scored, state: "merged" }
      expect(await ended({ prState: async () => merged })).toEqual([
        { text: expect.stringMatching(/^Ended k8wjf3-reviewer: checker-pr-done/), to: "ops" },
      ])
    })
  })

  // PG-2228: the hint keeps the account the session runs on, read from its resume record before the close, since a resume rewrites it.
  // #3020: and the folder and session id the record's exec line names, so the resume runs where the session ran.
  describe("an idle reviewer's resume hint names the account, folder and session id its resume record holds", () => {
    const NAME = "m4tq7x-reviewer"
    const target: Target = {
      kind: "reviewer",
      name: NAME,
      pr: URL,
      refs: [],
      worker: "m4tq7x-worker",
    }
    const head = "#!/bin/bash\n# server: playground\n"
    const SID = "0b6f2c4e-1d3a-4f5b-8c7d-9e0a1b2c3d4e"
    const exec = `exec /m/scripts/spawn.sh resume ${NAME} /m ${SID}`
    const hint = (account: string, at = `/m ${SID}`, note = "") =>
      `Ended ${NAME}: checker-nothing (head scored); resume it on the next push${note}: "\${PLAYGROUND_REPO:?}/scripts/spawn.sh" resume ${NAME} ${at} --force --pr ${URL}${account}`
    const end = async (record: string | null) => {
      const resumeDir = realpathSync(mkdtempSync(join(tmpdir(), "auto-end-resume-")))
      const path = join(resumeDir, `${NAME}.sh`)
      if (record !== null) writeFileSync(path, record)
      const { deps } = fakes({
        close: async () => (
          writeFileSync(path, `${head}exec /m/scripts/spawn.sh resume ${NAME} /wt 1111\n`),
          { ok: true, out: "" }
        ),
        resumeDir,
      })
      const lines = (await endOne(target, "checker-nothing (head scored)", deps)).map((l) => l.text)
      return { lines, path }
    }

    test("an account line, a gate's pick included, is read before the close rewrites the record", async () => {
      const { lines } = await end(
        `${head}# account: seat-b@example.test\n${exec} --model claude-opus-5-5\n`,
      )
      expect(lines).toEqual([hint(" --account seat-b@example.test")])
    })

    test("a resume line for a reviewer whose record names the first account prints the workers' side ops-session-resume read", async () => {
      const resumeDir = realpathSync(mkdtempSync(join(tmpdir(), "auto-end-resume-")))
      writeFileSync(
        join(resumeDir, `${NAME}.sh`),
        `${head}# account: seat-a@example.test\n${exec}\n`,
      )
      const { deps } = fakes({ resumeDir, side: async () => "seat-b@example.test" })
      const lines = (await endOne(target, "checker-nothing (head scored)", deps)).map((l) => l.text)
      expect(lines).toEqual([hint(" --account seat-b@example.test")])
    })

    // PG-3652: under a start policy the pass writes the policy's account as the workers' side, so the line names it over the side the last pass kept
    test("a resume line under a start policy for the first account names the first, over a kept side on the second", async () => {
      const resumeDir = realpathSync(mkdtempSync(join(tmpdir(), "auto-end-resume-")))
      writeFileSync(
        join(resumeDir, `${NAME}.sh`),
        `${head}# account: seat-b@example.test\n${exec}\n`,
      )
      const { dir } = await policyPass(
        ["seat-a@example.test", "seat-b@example.test"],
        "seat-a@example.test",
        "seat-b@example.test",
      )
      const { deps } = fakes({
        resumeDir,
        side: async () => (await readSides(join(dir, "ops")))?.workers,
      })
      const lines = (await endOne(target, "checker-nothing (head scored)", deps)).map((l) => l.text)
      expect(lines).toEqual([hint(" --account seat-a@example.test")])
    })

    test("with no account line, the exec line's --account, as an own login's record holds it", async () => {
      const { lines } = await end(`${head}${exec} --account seat-c@example.test\n`)
      expect(lines).toEqual([hint(" --account seat-c@example.test")])
    })

    test("a record naming no account keeps its folder and session id, as spawn.sh quoted them", async () => {
      expect((await end(`${head}${exec}\n`)).lines).toEqual([hint("")])
      const spaced = `/m/my\\ repo ${SID}`
      expect(
        (await end(`${head}exec /m/scripts/spawn.sh resume ${NAME} ${spaced} --pr ${URL}\n`)).lines,
      ).toEqual([hint("", spaced)])
    })

    test("with no resume record, the hint keeps its placeholders and names the missing record", async () => {
      const { lines, path } = await end(null)
      const missing = hint(
        "",
        "<dir> <session id>",
        ` (no resume record at ${path}, so fill in its folder and session id)`,
      )
      expect(lines).toEqual([missing])
    })

    test("a record whose exec line names no folder keeps its placeholders and says so", async () => {
      const { lines, path } = await end(`${head}# account: seat-b@example.test\n`)
      const unnamed = hint(
        " --account seat-b@example.test",
        "<dir> <session id>",
        ` (its resume record at ${path} names no folder, so fill in its folder and session id)`,
      )
      expect(lines).toEqual([unnamed])
    })
  })

  test("a line goes to the roster lead, its worker's, or ops for a ops checker; a roster-says flag ends nobody", async () => {
    const { closed, deps } = fakes()
    const lines = await sweep(
      input({
        roster: {
          "h3fnrc-tester": { kind: "tester", name: "h3fnrc-tester", pr: URL, worker: "ops" },
          "w33hrq-reviewer": {
            kind: "reviewer",
            name: "w33hrq-reviewer",
            pr: URL,
            worker: "w33hrq-worker",
          },
          "w33hrq-worker": { kind: "worker", lead: "ops", name: "w33hrq-worker", pr: URL },
          "p8nj8s-worker": { kind: "worker", name: "p8nj8s-worker", status: "paused" },
        },
        sessions: {
          "h3fnrc-tester": live("h3fnrc-tester"),
          ops: live("ops", { status: "busy" }),
          "p8nj8s-worker": live("p8nj8s-worker"),
          "w33hrq-reviewer": live("w33hrq-reviewer"),
          "w33hrq-worker": live("w33hrq-worker"),
        },
        workerPrs: async (name) => (name === "p8nj8s-worker" ? [] : [URL]),
      }),
      deps,
    )
    expect(closed).toEqual(["h3fnrc-tester", "w33hrq-reviewer", "w33hrq-worker"])
    expect(lines.map((l) => l.to)).toEqual(["ops", "ops", "ops"])
  })

  test("a checker of an <id>-ops worker with no roster lead tells ops, not the builder", async () => {
    const { closed, deps } = fakes()
    const lines = await sweep(
      input({
        roster: {
          "r2kq9m-reviewer": {
            kind: "reviewer",
            name: "r2kq9m-reviewer",
            pr: URL,
            worker: "x4m2kq-ops",
          },
        },
        sessions: { "r2kq9m-reviewer": live("r2kq9m-reviewer") },
      }),
      deps,
    )
    expect(closed).toEqual(["r2kq9m-reviewer"])
    expect(lines.map((l) => l.to)).toEqual(["ops"])
  })

  // #1762: a lead closed the worker's PR unmerged and had it rebuild from canary; the older merged PR on its row must not end it, and its lead must hear.
  test("a worker whose PR that closed last closed unmerged is kept, and its lead is asked to reassign or end it", async () => {
    const { closed, deps, reported } = fakes()
    const older: PrState = { ...MERGED, mergedAt: "2026-11-01T00:10:00Z" }
    const unmerged: PrState = {
      closedAt: "2026-11-01T03:00:00Z",
      head: "cl0sed11",
      ref: "pg-2111-z",
      state: "closed",
      verdicts: [],
    }
    const lines = await sweep(
      input({
        prState: async (url) => (url === URL ? older : url === NEXT ? unmerged : null),
        roster: { "v4tql8-worker": { kind: "worker", name: "v4tql8-worker", pr: NEXT } },
        sessions: { "v4tql8-worker": live("v4tql8-worker") },
        workerPrs: async (name) => (name === "v4tql8-worker" ? [URL, NEXT] : []),
      }),
      deps,
    )
    expect([closed, reported]).toEqual([[], []])
    expect(lines).toEqual([
      {
        text: "Kept v4tql8-worker: worker-pr-closed (closed #2111); reassign it or end it",
        to: "builder",
      },
    ])
  })

  test("a worker whose PR that closed last merged is ended, and the line names it, reading merged", async () => {
    const { deps, reported } = fakes()
    const older: PrState = {
      closedAt: "2026-11-01T00:10:00Z",
      head: "cl0sed11",
      ref: "pg-2110-z",
      state: "closed",
      verdicts: [],
    }
    const newer: PrState = { ...MERGED, mergedAt: "2026-11-01T03:00:00Z" }
    const lines = await sweep(
      input({
        prState: async (url) => (url === URL ? older : url === NEXT ? newer : null),
        roster: { "s9bkr5-worker": { kind: "worker", name: "s9bkr5-worker", pr: NEXT } },
        sessions: { "s9bkr5-worker": live("s9bkr5-worker") },
        workerPrs: async (name) => (name === "s9bkr5-worker" ? [URL, NEXT] : []),
      }),
      deps,
    )
    expect(reported).toEqual([
      ["s9bkr5-worker", "ended automatically: worker-prs-done (merged), #2111 merged as daaac8e"],
    ])
    expect(lines).toEqual([
      {
        text: "Ended s9bkr5-worker: worker-prs-done (merged), #2111 merged as daaac8e",
        to: "builder",
      },
    ])
  })

  // #1748 runs live after the next ship: the sweep holds the checker too, not only the detector's list
  test("a checker whose own worker is gone stays while an open PR on its list has a live worker", async () => {
    const { closed, deps } = fakes()
    const lines = await sweep(
      input({
        prState: async (url) =>
          url === NEXT ? { head: "0pen0001", state: "open", verdicts: [] } : null,
        roster: {
          "j4wnc7-reviewer": {
            kind: "reviewer",
            name: "j4wnc7-reviewer",
            prs: [NEXT],
            worker: "g0new0rk-worker",
          },
          "c6xhn2-worker": { kind: "worker", name: "c6xhn2-worker" },
        },
        sessions: {
          "c6xhn2-worker": live("c6xhn2-worker"),
          "j4wnc7-reviewer": live("j4wnc7-reviewer"),
        },
        workerPrs: async (name) => (name === "c6xhn2-worker" ? [NEXT] : []),
      }),
      deps,
    )
    expect([closed, lines]).toEqual([[], []])
  })

  // issue 2030: a worker leaves its checkers to this beat, which holds one idle under 10 minutes and closes it on the first beat past 10
  test("a checker whose worker has ended stays while idle under 10 minutes and closes on the first beat past 10", async () => {
    const roster = {
      "h8tq2m-reviewer": { kind: "reviewer", name: "h8tq2m-reviewer", worker: "h8tq2m-worker" },
    }
    const beat = (minutes: number) => {
      const { closed, deps } = fakes()
      const ran = sweep(
        input({
          roster,
          sessions: {
            "h8tq2m-reviewer": live("h8tq2m-reviewer", {
              statusUpdatedAt: (NOW - minutes * 60) * 1000,
            }),
          },
        }),
        deps,
      )
      return ran.then(() => closed)
    }
    expect(await beat(9)).toEqual([])
    expect(await beat(11)).toEqual(["h8tq2m-reviewer"])
  })

  // GitHub closes a PR's issue a beat after its merge, so the issue never counts as the last close
  test("a merged PR beside the issue it closes, closed a beat later, still ends the worker as merged", async () => {
    const { closed, deps, reported } = fakes()
    const ISSUE = "https://github.com/o/r/issues/2112"
    const lines = await sweep(
      input({
        prState: async (url) =>
          url === NEXT
            ? { ...MERGED, mergedAt: "2026-11-01T03:00:00Z" }
            : url === ISSUE
              ? { closedAt: "2026-11-01T03:00:01Z", head: "", state: "closed", verdicts: [] }
              : null,
        roster: {
          "n8vtrw-worker": { kind: "worker", name: "n8vtrw-worker", pr: NEXT, prs: [NEXT, ISSUE] },
        },
        sessions: { "n8vtrw-worker": live("n8vtrw-worker") },
        workerPrs: async (name) => (name === "n8vtrw-worker" ? [NEXT] : []),
      }),
      deps,
    )
    expect(closed).toEqual(["n8vtrw-worker"])
    expect(reported).toEqual([
      ["n8vtrw-worker", "ended automatically: worker-prs-done (merged), #2111 merged as daaac8e"],
    ])
    expect(lines).toEqual([
      {
        text: "Ended n8vtrw-worker: worker-prs-done (merged), #2111 merged as daaac8e",
        to: "builder",
      },
    ])
  })
})

// PG-3499: while spawn.sh's gate refuses worker starts, a done worker is kept for the next lane, for 30 minutes from its last merge
describe("sweep: a done worker is kept while worker starts are refused", () => {
  const capacity = (rows: (object | string)[]) => {
    const path = join(mkdtempSync(join(tmpdir(), "auto-end-capacity-")), "capacity.jsonl")
    writeFileSync(path, rows.map((r) => (typeof r === "string" ? r : JSON.stringify(r))).join("\n"))
    return path
  }
  const refused = (at: string, session: string) => ({
    at,
    detail: "max(load1, load5) is 30 and 0 started in the last 5 minutes, at or over 24.",
    gate: "load",
    session,
    verdict: "refused",
  })
  const sweepDone = (mergedAt: string, capacityLog: string) => {
    const made = fakes({ capacityLog })
    const lines = sweep(
      input({
        prState: async (url) => (url === URL ? { ...MERGED, mergedAt } : null),
        roster: { "r3fz5k-worker": { kind: "worker", name: "r3fz5k-worker", pr: URL } },
        sessions: { "r3fz5k-worker": live("r3fz5k-worker") },
        workerPrs: async (name) => (name === "r3fz5k-worker" ? [URL] : []),
      }),
      made.deps,
    )
    return { ...made, lines }
  }

  test("kept with the lead's line while a worker start was refused in the last 15 minutes", async () => {
    const log = capacity([
      refused("2025-10-17T11:00:00Z", "b2c3d4-worker"),
      refused("2025-10-17T11:15:00Z", "f5g6h7-worker"),
      { at: "2025-10-17T11:16:00Z", gate: "load", session: "j8k9m2-worker", verdict: "pass" },
    ])
    const { closed, lines, reported } = sweepDone("2025-10-17T11:10:00Z", log)
    expect(await lines).toEqual([
      {
        text: "Kept r3fz5k-worker: worker-prs-done (merged), #2110 merged as daaac8e; spawn.sh refuses worker starts, so it waits for the next lane until 2025-10-17T11:40:00Z; reassign it or end it",
        to: "builder",
      },
    ])
    expect([closed, reported]).toEqual([[], []])
  })

  test("ended when no worker start was refused in the last 15 minutes: an older one, a checker's and a pass keep nothing", async () => {
    const log = capacity([
      refused("2025-10-17T11:04:59Z", "b2c3d4-worker"),
      refused("2025-10-17T11:15:00Z", "k3m9px-reviewer"),
      { at: "2025-10-17T11:16:00Z", gate: "load", session: "j8k9m2-worker", verdict: "pass" },
      "not json",
    ])
    const { closed, lines } = sweepDone("2025-10-17T11:10:00Z", log)
    expect(await lines).toEqual([
      {
        text: "Ended r3fz5k-worker: worker-prs-done (merged), #2110 merged as daaac8e",
        to: "builder",
      },
    ])
    expect(closed).toEqual(["r3fz5k-worker"])
  })

  test("ended once 30 minutes have passed since its last merge, a fresh refusal or not", async () => {
    const log = capacity([refused("2025-10-17T11:15:00Z", "f5g6h7-worker")])
    const { closed, lines } = sweepDone("2025-10-17T10:50:00Z", log)
    expect(await lines).toEqual([
      {
        text: "Ended r3fz5k-worker: worker-prs-done (merged), #2110 merged as daaac8e",
        to: "builder",
      },
    ])
    expect(closed).toEqual(["r3fz5k-worker"])
  })

  test("endMerged leaves the merged PR's worker to the sweep while a worker start was refused, and still ends its reviewer", async () => {
    const roster = {
      "r3fz5k-reviewer": {
        kind: "reviewer",
        name: "r3fz5k-reviewer",
        pr: URL,
        worker: "r3fz5k-worker",
      },
      "r3fz5k-worker": { kind: "worker", name: "r3fz5k-worker", pr: URL },
    }
    const sessions = {
      "r3fz5k-reviewer": live("r3fz5k-reviewer"),
      "r3fz5k-worker": live("r3fz5k-worker"),
    }
    const fresh = fakes({
      capacityLog: capacity([refused("2025-10-17T11:15:00Z", "f5g6h7-worker")]),
    })
    await endMerged(URL, "daaac8e0000", input({ roster, sessions }), fresh.deps)
    expect(fresh.closed).toEqual(["r3fz5k-reviewer"])
    const stale = fakes({
      capacityLog: capacity([refused("2025-10-17T11:04:59Z", "f5g6h7-worker")]),
    })
    await endMerged(URL, "daaac8e0000", input({ roster, sessions }), stale.deps)
    expect(stale.closed).toEqual(["r3fz5k-reviewer", "r3fz5k-worker"])
  })
})

describe("guards", () => {
  test("never a manager, the dispatcher, a runner, the optimizer or a probe, whatever its roster pr", async () => {
    const names = ["builder", "dispatcher", "optimizer", "runner-plain-relay", "z9xq7t-probe"]
    const kinds = ["builder", "dispatcher", "optimizer", "runner", "probe"]
    const { closed, deps, reported } = fakes()
    const lines = await endMerged(
      URL,
      "daaac8e0000",
      input({
        roster: Object.fromEntries(
          names.map((name, i) => [name, { kind: kinds[i], name, pr: URL }]),
        ),
        sessions: Object.fromEntries(names.map((name) => [name, live(name)])),
      }),
      deps,
    )
    expect([lines, closed, reported]).toEqual([[], [], []])
  })

  test("a busy session, or one quiet under 10 minutes, is left for the sweep", async () => {
    const { closed, deps } = fakes()
    const lines = await endMerged(
      URL,
      "daaac8e0000",
      input({
        roster: {
          "2ngpk2-reviewer": { kind: "reviewer", name: "2ngpk2-reviewer", pr: URL },
          "2ngpk2-tester": { kind: "tester", name: "2ngpk2-tester", pr: URL },
        },
        sessions: {
          "2ngpk2-reviewer": live("2ngpk2-reviewer", { status: "busy" }),
          "2ngpk2-tester": live("2ngpk2-tester", { statusUpdatedAt: (NOW - 9 * 60) * 1000 }),
        },
      }),
      deps,
    )
    expect([lines, closed]).toEqual([[], []])
  })

  test("uncommitted or unpushed work keeps a session open and tells its lead", async () => {
    const { checked, closed, deps, reported } = fakes({
      unsaved: async (target) => {
        checked.push(target)
        return "uncommitted work in /wt/pg-2099-x"
      },
    })
    const lines = await endMerged(
      URL,
      "daaac8e0000",
      input({
        roster: { "q6dmtb-worker": { kind: "worker", name: "q6dmtb-worker", pr: URL } },
        sessions: { "q6dmtb-worker": live("q6dmtb-worker") },
      }),
      deps,
    )
    expect(checked.map((t) => [t.name, t.refs])).toEqual([["q6dmtb-worker", ["pg-2099-x"]]])
    expect([closed, reported]).toEqual([[], []])
    expect(lines).toEqual([
      {
        text: "Not ended q6dmtb-worker (#2110 merged as daaac8e): uncommitted work in /wt/pg-2099-x; push it, then close it",
        to: "builder",
      },
    ])
  })

  test("a close spawn.sh refuses ends nothing and tells the lead why", async () => {
    const { deps, reported } = fakes({
      close: async () => ({ ok: false, out: "spawn.sh: no resume record for wwzdhx-reviewer" }),
    })
    const lines = await endMerged(
      URL,
      "daaac8e0000",
      input({
        roster: { "wwzdhx-reviewer": { kind: "reviewer", name: "wwzdhx-reviewer", pr: URL } },
        sessions: { "wwzdhx-reviewer": live("wwzdhx-reviewer") },
      }),
      deps,
    )
    expect(reported).toEqual([])
    expect(lines.map((l) => l.text)).toEqual([
      "Not ended wwzdhx-reviewer (#2110 merged as daaac8e): spawn.sh close refused: spawn.sh: no resume record for wwzdhx-reviewer",
    ])
  })
})

describe("endMerged: right after a merge", () => {
  // issue 4345: the merge's own end reads the row's branch as the sweep does
  test("keeps a live worker on another, unmerged branch, and ends it once that branch is not", async () => {
    const run = async (unmerged: boolean) => {
      const { closed, deps } = fakes()
      await endMerged(
        URL,
        "daaac8e0000",
        input({
          branchUnmerged: async () => unmerged,
          roster: {
            "yrpygg-worker": {
              branch: "pg-2100-next",
              kind: "worker",
              name: "yrpygg-worker",
              pr: URL,
            },
          },
          sessions: { "yrpygg-worker": live("yrpygg-worker") },
        }),
        deps,
      )
      return closed
    }
    expect(await run(true)).toEqual([])
    expect(await run(false)).toEqual(["yrpygg-worker"])
  })

  test("ends the PR's worker, reviewer and tester, each row with the merged sha", async () => {
    const { closed, deps, reported } = fakes()
    const lines = await endMerged(
      URL,
      "daaac8e0000",
      input({
        roster: {
          "yrpygg-reviewer": {
            kind: "reviewer",
            name: "yrpygg-reviewer",
            pr: URL,
            worker: "yrpygg-worker",
          },
          "yrpygg-tester": {
            kind: "tester",
            name: "yrpygg-tester",
            pr: URL,
            worker: "yrpygg-worker",
          },
          "yrpygg-worker": { kind: "worker", name: "yrpygg-worker", pr: URL },
        },
        sessions: {
          "yrpygg-reviewer": live("yrpygg-reviewer"),
          "yrpygg-tester": live("yrpygg-tester", { status: "shell" }),
          "yrpygg-worker": live("yrpygg-worker"),
        },
      }),
      deps,
    )
    expect(closed).toEqual(["yrpygg-reviewer", "yrpygg-tester", "yrpygg-worker"])
    expect(reported.map(([, text]) => text)).toEqual([
      "ended automatically: #2110 merged as daaac8e",
      "ended automatically: #2110 merged as daaac8e",
      "ended automatically: #2110 merged as daaac8e",
    ])
    expect(lines).toHaveLength(3)
  })

  test("a worker in shell, its background task still running, stays; its reviewer in shell is ended", async () => {
    const { closed, deps } = fakes()
    await endMerged(
      URL,
      "daaac8e0000",
      input({
        roster: {
          "b4t5xn-reviewer": {
            kind: "reviewer",
            name: "b4t5xn-reviewer",
            pr: URL,
            worker: "b4t5xn-worker",
          },
          "b4t5xn-worker": { kind: "worker", name: "b4t5xn-worker", pr: URL },
        },
        sessions: {
          "b4t5xn-reviewer": live("b4t5xn-reviewer", { status: "shell" }),
          "b4t5xn-worker": live("b4t5xn-worker", { status: "shell" }),
        },
      }),
      deps,
    )
    expect(closed).toEqual(["b4t5xn-reviewer"])
  })

  test("a worker with a next task, and the checkers of a worker on its next PR, stay", async () => {
    const { closed, deps } = fakes()
    await endMerged(
      URL,
      "daaac8e0000",
      input({
        roster: {
          "fnhq3x-reviewer": {
            kind: "reviewer",
            name: "fnhq3x-reviewer",
            pr: URL,
            worker: "fnhq3x-worker",
          },
          "fnhq3x-worker": { kind: "worker", name: "fnhq3x-worker", pr: NEXT },
          "p2vxnf-worker": { kind: "worker", name: "p2vxnf-worker" },
        },
        sessions: {
          "fnhq3x-reviewer": live("fnhq3x-reviewer"),
          "fnhq3x-worker": live("fnhq3x-worker"),
          "p2vxnf-worker": live("p2vxnf-worker"),
        },
      }),
      deps,
    )
    expect(closed).toEqual([])
  })

  test("a worker and its checker whose other PR is still open stay: the worker's transcript links it", async () => {
    const { closed, deps } = fakes()
    const lines = await endMerged(
      URL,
      "daaac8e0000",
      input({
        linkedPrs: async (sessionId) => (sessionId === "sess-fnhq3x-worker" ? [URL, NEXT] : []),
        prState: async (url) =>
          url === URL
            ? MERGED
            : url === NEXT
              ? { ...MERGED, mergeSha: undefined, state: "open" }
              : null,
        roster: {
          "fnhq3x-reviewer": {
            kind: "reviewer",
            name: "fnhq3x-reviewer",
            pr: URL,
            worker: "fnhq3x-worker",
          },
          "fnhq3x-worker": { kind: "worker", name: "fnhq3x-worker", pr: URL },
        },
        sessions: {
          "fnhq3x-reviewer": live("fnhq3x-reviewer"),
          "fnhq3x-worker": live("fnhq3x-worker"),
        },
      }),
      deps,
    )
    expect(closed).toEqual([])
    expect(lines).toEqual([])
  })

  test("a session whose other PR could not be read stays, as on a rate limit", async () => {
    const { closed, deps } = fakes()
    await endMerged(
      URL,
      "daaac8e0000",
      input({
        linkedPrs: async (sessionId) => (sessionId === "sess-k3m9px-worker" ? [URL, NEXT] : []),
        roster: { "k3m9px-worker": { kind: "worker", name: "k3m9px-worker", pr: URL } },
        sessions: { "k3m9px-worker": live("k3m9px-worker") },
      }),
      deps,
    )
    expect(closed).toEqual([])
  })

  test("a row whose session is gone is ended in the roster alone, and an ended row is left", async () => {
    const { closed, deps, reported } = fakes()
    const lines = await endMerged(
      URL,
      "daaac8e0000",
      input({
        roster: {
          "5j9yqr-reviewer": { kind: "reviewer", name: "5j9yqr-reviewer", pr: URL },
          "5j9yqr-tester": { kind: "tester", name: "5j9yqr-tester", pr: URL, status: "ended" },
        },
      }),
      deps,
    )
    expect(closed).toEqual([])
    expect(reported).toEqual([
      ["5j9yqr-reviewer", "ended automatically: #2110 merged as daaac8e, with no live session"],
    ])
    expect(lines.map((l) => l.text)).toEqual([
      "Ended 5j9yqr-reviewer's row: #2110 merged as daaac8e, with no live session",
    ])
  })
})

// 3 Nov, 05:35Z: a reviewer whose row named #689 was ended when #689 merged, while it still held #683, #693 and #106.
describe("a checker's prs list (#706)", () => {
  const A = "https://github.com/o/r/pull/2120"
  const B = "https://github.com/o/r/pull/2121"
  const C = "https://github.com/o/r/pull/2122"
  const OPEN: PrState = { head: "bbb2222", ref: "pg-2100-y", state: "open", verdicts: [] }
  const world = (prs?: string[]) =>
    input({
      prState: async (url) => (url === URL ? MERGED : [A, B, C].includes(url) ? OPEN : null),
      roster: {
        "x7rv2k-reviewer": {
          kind: "reviewer",
          name: "x7rv2k-reviewer",
          pr: URL,
          ...(prs ? { prs } : {}),
          worker: "x7rv2k-worker",
        },
      },
      sessions: {
        "x7rv2k-reviewer": live("x7rv2k-reviewer"),
        "x7rv2k-worker": live("x7rv2k-worker", { status: "busy" }),
      },
      workerPrs: async (name) => (name === "x7rv2k-worker" ? [URL] : []),
    })

  test("a reviewer holding the merged PR and three open ones stays, through endMerged and the sweep", async () => {
    const merged = fakes()
    expect(await endMerged(URL, "daaac8e0000", world([URL, A, B, C]), merged.deps)).toEqual([])
    const swept = fakes()
    expect(await sweep(world([URL, A, B, C]), swept.deps)).toEqual([])
    expect([...merged.closed, ...swept.closed]).toEqual([])
  })

  test("a row whose session is gone keeps its row while its list holds an open PR", async () => {
    const gone = { ...world([URL, A]), sessions: {} }
    const { deps, reported } = fakes()
    expect(await endMerged(URL, "daaac8e0000", gone, deps)).toEqual([])
    expect(reported).toEqual([])
  })

  test("an entry GitHub cannot read keeps a row whose session is gone", async () => {
    const gone = { ...world([URL, "https://github.com/o/r/pull/2199"]), sessions: {} }
    const { deps, reported } = fakes()
    expect(await endMerged(URL, "daaac8e0000", gone, deps)).toEqual([])
    expect(reported).toEqual([])
  })

  test("a row with no prs list, or one whose PRs are all done, ends as today", async () => {
    for (const prs of [undefined, [URL]]) {
      const merged = fakes()
      await endMerged(URL, "daaac8e0000", world(prs), merged.deps)
      expect(merged.closed).toEqual(["x7rv2k-reviewer"])
      const swept = fakes()
      await sweep(world(prs), swept.deps)
      expect(swept.closed).toEqual(["x7rv2k-reviewer"])
    }
  })
})

describe("unsavedLive: the worktrees a session used, read for unsaved work", () => {
  const sh = (cwd: string, ...argv: string[]) => {
    const r = Bun.spawnSync(argv, {
      cwd,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "t",
        GIT_AUTHOR_EMAIL: "t@t",
        GIT_COMMITTER_NAME: "t",
        GIT_COMMITTER_EMAIL: "t@t",
      },
    })
    if (r.exitCode !== 0) throw new Error(`${argv.join(" ")}: ${r.stderr}`)
  }
  // A clone of a scratch remote, pushed clean, a linked worktree of it on a pushed branch, and a transcript whose cwds are the clone and the worktree.
  const scratch = () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "auto-end-")))
    const remote = join(root, "remote.git")
    const main = join(root, "main")
    const dir = join(root, "work")
    sh(root, "git", "init", "-q", "--bare", remote)
    sh(root, "git", "clone", "-q", remote, main)
    writeFileSync(join(main, "a.txt"), "a\n")
    sh(main, "git", "add", "a.txt")
    sh(main, "git", "commit", "-qm", "a")
    sh(main, "git", "push", "-q", "origin", "HEAD")
    sh(main, "git", "worktree", "add", "-q", "-b", "work", dir)
    sh(dir, "git", "push", "-q", "origin", "work")
    const projects = join(root, "projects")
    mkdirSync(join(projects, "-scratch"), { recursive: true })
    writeFileSync(
      join(projects, "-scratch", "sess-1.jsonl"),
      `${JSON.stringify({ cwd: main, type: "user" })}\n${JSON.stringify({ cwd: dir, type: "user" })}\n`,
    )
    const target: Target = {
      kind: "reviewer",
      name: "k3m9px-reviewer",
      refs: [],
      sessionId: "sess-1",
    }
    return { dir, main, projects, target }
  }

  test("a clean, pushed worktree reads null; an uncommitted file and an unpushed commit each name the worktree", async () => {
    const { dir, projects, target } = scratch()
    expect(await unsavedLive(target, projects)).toBeNull()
    writeFileSync(join(dir, "b.txt"), "b\n")
    expect(await unsavedLive(target, projects)).toBe(`uncommitted work in ${dir}`)
    sh(dir, "git", "add", "b.txt")
    sh(dir, "git", "commit", "-qm", "b")
    expect(await unsavedLive(target, projects)).toBe(`unpushed commits in ${dir}`)
  })

  // PG-1165: the post-merge cleanup discards a finished PR's worktree, so its unsaved work holds no end
  test("a Playground worktree whose PR merged or closed holds no end, while an open or unreadable one, or another repo's, still does", async () => {
    const { dir, main, projects, target } = scratch()
    const wt = join(main, ".claude", "worktrees", "review-1")
    sh(main, "git", "worktree", "add", "-q", "-b", "PG-1-thing", wt)
    writeFileSync(join(wt, "wip.txt"), "x\n")
    writeFileSync(
      join(projects, "-scratch", "sess-1.jsonl"),
      `${JSON.stringify({ cwd: main })}\n${JSON.stringify({ cwd: wt })}\n`,
    )
    const url = "https://github.com/o/r/pull/1"
    const merged = { ...target, pr: url }
    const asked: string[] = []
    const done = (finished: boolean) => ({
      finished: async (path: string, pr?: string) => (asked.push(`${path} ${pr}`), finished),
      main,
    })
    expect(await unsavedLive(merged, projects, done(true))).toBeNull()
    expect(asked).toEqual([`${wt} ${url}`])
    expect(await unsavedLive(merged, projects, done(false))).toBe(`uncommitted work in ${wt}`)
    expect(await unsavedLive(merged, projects)).toBe(`uncommitted work in ${wt}`)
    writeFileSync(join(dir, "b.txt"), "b\n")
    writeFileSync(join(projects, "-scratch", "sess-1.jsonl"), `${JSON.stringify({ cwd: dir })}\n`)
    expect(await unsavedLive(merged, projects, done(true))).toBe(`uncommitted work in ${dir}`)
    const lines = await endOne(merged, "worker-prs-done", {
      cleanup: async () => [`removed ${wt}`],
      close: async () => ({ ok: true, out: "" }),
      report: async () => {},
      unsaved: (t) => unsavedLive(t, projects, done(true)),
    })
    expect(lines[0]!.text).toStartWith("Not ended k3m9px-reviewer")
    writeFileSync(
      join(projects, "-scratch", "sess-1.jsonl"),
      `${JSON.stringify({ cwd: main })}\n${JSON.stringify({ cwd: wt })}\n`,
    )
    const ended = await endOne(merged, "worker-prs-done", {
      cleanup: async () => [`removed ${wt}`],
      close: async () => ({ ok: true, out: "" }),
      report: async () => {},
      unsaved: (t) => unsavedLive(t, projects, done(true)),
    })
    expect(ended).toEqual([
      { text: `Ended k3m9px-reviewer: worker-prs-done; cleanup: removed ${wt}`, to: "builder" },
    ])
  })

  test("the main checkout every session starts in is never read: its untracked files hold no end", async () => {
    const { main, projects, target } = scratch()
    writeFileSync(join(main, "par.out"), "x\n")
    expect(await unsavedLive(target, projects)).toBeNull()
  })

  // PG-2521: a worker resumed from the managers' worktree was held by the managers' untracked .scratch/ there
  test("the managers' leads worktree a worker ran in is not the worker's: its untracked files hold no end, it is never cleaned, and the worker's own PR worktree still is", async () => {
    const { main, projects } = scratch()
    const leads = join(main, LEADS_WORKTREE)
    sh(main, "git", "worktree", "add", "-q", "-b", "leads", leads)
    mkdirSync(join(leads, ".scratch"))
    writeFileSync(join(leads, ".scratch", "card.ts"), "x\n")
    const own = join(main, ".claude", "worktrees", "pg-7")
    sh(main, "git", "worktree", "add", "-q", "-b", "PG-7-fix", own)
    writeFileSync(join(projects, "-scratch", "sess-1.jsonl"), `${JSON.stringify({ cwd: leads })}\n`)
    const worker: Target = {
      kind: "worker",
      name: "pyctkg-worker",
      pr: "https://github.com/o/r/pull/7",
      refs: ["PG-7-fix"],
      sessionId: "sess-1",
    }
    expect(await worktreesOf(worker, projects, main)).toEqual([own])
    expect(await unsavedLive(worker, projects)).toBeNull()
    const ended = await endOne(worker, "worker-prs-done", {
      cleanup: async () => [],
      close: async () => ({ ok: true, out: "" }),
      report: async () => {},
      unsaved: (t) => unsavedLive(t, projects),
    })
    expect(ended[0]!.text).toStartWith("Ended pyctkg-worker: worker-prs-done")
    expect(existsSync(join(leads, ".scratch", "card.ts"))).toBe(true)
  })

  // PG-4489: five finished reviewers stayed open over the worktree their worker started them in, whose own PR had merged at its head
  const oldFolder = () => {
    const made = scratch()
    const { main, projects } = made
    const old = join(main, ".claude", "worktrees", "pg-old")
    sh(main, "git", "worktree", "add", "-q", "-b", "PG-2-old", old)
    writeFileSync(join(old, "c.txt"), "c\n")
    sh(old, "git", "add", "c.txt")
    sh(old, "git", "commit", "-qm", "c")
    writeFileSync(join(projects, "-scratch", "sess-1.jsonl"), `${JSON.stringify({ cwd: old })}\n`)
    const checker: Target = { ...made.target, pr: "https://github.com/o/r/pull/7" }
    // GitHub's answer for the folder's own branch, as rm's reader gives it
    const reading = (own: Awaited<ReturnType<RmDeps["prState"]>>) => ({
      finished: async () => false,
      landed: (path: string) => landedAt(path, { prState: async () => own }),
      main,
    })
    const head = Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: old }).stdout.toString().trim()
    return { ...made, checker, head, old, reading }
  }

  test("five checkers that only ran in one old folder all end", async () => {
    const { checker, projects, reading } = oldFolder()
    for (const n of [1, 2, 3, 4, 5]) {
      const name = `k${n}-reviewer`
      const lines = await endOne({ ...checker, name }, "checker-pr-done", {
        close: async () => ({ ok: true, out: "" }),
        report: async () => {},
        unsaved: (t) => unsavedLive(t, projects, reading(null)),
      })
      expect(lines[0]!.text).toStartWith(`Ended ${name}: checker-pr-done`)
    }
  })

  test("a checker that only ran in a folder with uncommitted work ends, and nothing cleans, discards or moves the folder", async () => {
    const { checker, main, old, projects, reading } = oldFolder()
    writeFileSync(join(old, "wip.txt"), "x\n")
    const calls: string[] = []
    const deps = {
      containers: async () => [],
      git: async (dir: string) => (calls.push(`git ${dir}`), null),
      main,
      rm: async (path: string) => (calls.push(`rm ${path}`), { ok: true, out: "" }),
    } as unknown as CleanupDeps
    const lines = await endOne(checker, "checker-pr-done", {
      cleanup: cleanupLive(projects, async () => deps),
      close: async () => ({ ok: true, out: "" }),
      report: async () => {},
      unsaved: (t) => unsavedLive(t, projects, reading(null)),
    })
    expect(lines.map((l) => l.text)).toEqual(["Ended k3m9px-reviewer: checker-pr-done"])
    expect(calls).toEqual([])
    expect(await Bun.file(join(old, "wip.txt")).text()).toBe("x\n")
  })

  test("a make call that only goes on to read an old folder does not hold the checker", async () => {
    const { checker, main, old, projects, reading } = oldFolder()
    writeFileSync(join(old, "wip.txt"), "x\n")
    for (const command of [
      `git -C ${main} worktree add --detach .claude/worktrees/review-7 && ls ${old}`,
      `git clone -q r .claude/worktrees/review-7\ngit -C ${old} status`,
      `git clone -q r x | tail -1; git -C ${old} status`,
      `grep -rn clone ${old}/scripts`,
    ]) {
      const use = { type: "tool_use", id: "1", name: "Bash", input: { command } }
      writeFileSync(
        join(projects, "-scratch", "sess-1.jsonl"),
        `${JSON.stringify({ cwd: old, message: { content: [use] } })}\n`,
      )
      expect(await unsavedLive(checker, projects, reading(null))).toBeNull()
    }
  })

  test("a checker is still held by uncommitted work in its own clone, one named for its PR or one it made", async () => {
    const { checker, main, projects, reading } = oldFolder()
    for (const name of ["review-7", "review-r-7", "made-by-it"]) {
      const clone = join(main, ".claude", "worktrees", name)
      sh(main, "git", "worktree", "add", "-q", "--detach", clone)
      writeFileSync(join(clone, "wip.txt"), "x\n")
      const call = {
        cwd: clone,
        message: {
          content: [
            {
              type: "tool_use",
              id: "1",
              name: "Bash",
              input: {
                command: name === "made-by-it" ? `git worktree add ${clone}` : "git status",
              },
            },
          ],
        },
      }
      writeFileSync(join(projects, "-scratch", "sess-1.jsonl"), `${JSON.stringify(call)}\n`)
      expect(await unsavedLive(checker, projects, reading(null))).toBe(
        `uncommitted work in ${clone}`,
      )
      sh(main, "git", "worktree", "remove", "--force", clone)
    }
  })

  // PG-4489 round 3: a clone under another name is the checker's by its make call, one through $PLAYGROUND_REPO or in a chain that failed later too
  test("a checker is held by uncommitted work in a clone it made through $PLAYGROUND_REPO or in a chain that failed", async () => {
    const { checker, main, projects, reading } = oldFolder()
    const clone = join(main, ".claude", "worktrees", "base-7")
    sh(main, "git", "worktree", "add", "-q", "--detach", clone)
    writeFileSync(join(clone, "wip.txt"), "x\n")
    const held = `uncommitted work in ${clone}`
    for (const [command, failed] of [
      ['git -C "$PLAYGROUND_REPO" worktree add --detach .claude/worktrees/base-7', false],
      [
        'git -C "$PLAYGROUND_REPO" worktree move .claude/worktrees/x "$PLAYGROUND_REPO/.claude/worktrees/base-7"',
        false,
      ],
      [`git -C "\${PLAYGROUND_REPO:?}" worktree add .claude/worktrees/base-7`, false],
      [`git worktree add ${clone} && bun test x`, true],
      // round 4: AGENTS.md's own worktree command, whose path the shell reader cannot work out
      [
        `git fetch origin canary && git worktree add --no-track "$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")/.claude/worktrees/base-7" -b x origin/canary`,
        false,
      ],
    ] as const) {
      const use = { type: "tool_use", id: "1", name: "Bash", input: { command } }
      const result = { type: "tool_result", tool_use_id: "1", is_error: failed }
      writeFileSync(
        join(projects, "-scratch", "sess-1.jsonl"),
        `${JSON.stringify({ cwd: clone, message: { content: [use] } })}\n${JSON.stringify({ cwd: clone, message: { content: [result] } })}\n`,
      )
      expect(await unsavedLive(checker, projects, reading(null))).toBe(held)
    }
    // the cleanup keeps its rule: what only a failed call names is not the session's to move
    expect(await worktreesOf(checker, projects, main)).toEqual([])
  })

  test("a worker's folder whose own PR merged at its head holds nobody, while commits past it, an open or unread PR and uncommitted work still do", async () => {
    const { checker, head, old, projects, reading } = oldFolder()
    const worker: Target = { ...checker, kind: "worker", name: "pyctkg-worker" }
    const read = (own: Awaited<ReturnType<RmDeps["prState"]>>) =>
      unsavedLive(worker, projects, reading(own))
    const merged = { head, number: 2, state: "MERGED" as "CLOSED" | "MERGED" | "OPEN" }
    expect(await read(merged)).toBeNull()
    const held = `unpushed commits in ${old}`
    expect(await read({ ...merged, state: "OPEN" })).toBe(held)
    expect(await read({ ...merged, state: "CLOSED" })).toBe(held)
    expect(await read(null)).toBe(held)
    expect(await read("none")).toBe(held)
    expect(await read({ unreachable: "gh timed out" })).toBe(held)
    writeFileSync(join(old, "wip.txt"), "x\n")
    expect(await read(merged)).toBe(`uncommitted work in ${old}`)
    sh(old, "git", "add", "wip.txt")
    sh(old, "git", "commit", "-qm", "past the merged head")
    expect(await read(merged)).toBe(held)
  })

  // PG-4489 round 1: a checker on two PRs keeps the hold on its clone of the other one, and that clone once merged holds nobody
  test("a checker on two PRs is held by uncommitted work in its clone of either, and not by a merged one's clean clone", async () => {
    const { checker, main, projects, reading } = oldFolder()
    sh(main, "git", "remote", "set-url", "origin", "https://github.com/o/r.git")
    const first = "https://github.com/o/r/pull/7"
    const two = { ...checker, pr: "https://github.com/o/r/pull/8", prs: [first] }
    const clone = join(main, ".claude", "worktrees", "review-7")
    sh(main, "git", "worktree", "add", "-q", "--detach", clone)
    writeFileSync(join(clone, "wip.txt"), "x\n")
    writeFileSync(join(projects, "-scratch", "sess-1.jsonl"), `${JSON.stringify({ cwd: clone })}\n`)
    expect(await unsavedLive(two, projects, reading(null))).toBe(`uncommitted work in ${clone}`)
    sh(clone, "git", "add", "wip.txt")
    sh(clone, "git", "commit", "-qm", "scored")
    const finished = async (path: string, pr?: string) => path === clone && pr === first
    expect(await unsavedLive(two, projects, { ...reading(null), finished })).toBeNull()
  })

  test("auto-end's leads worktree is the folder spawn.sh's manager mode starts every manager in", async () => {
    const spawn = await Bun.file(join(import.meta.dir, "../../../../scripts/spawn.sh")).text()
    expect(spawn).toContain(`DIR="\${PLAYGROUND_REPO:-$MAIN}/${LEADS_WORKTREE}"`)
  })

  test("a read that fails holds the end: a worktree with no commit to read, and a transcript folder that cannot be read", async () => {
    const { main, projects, target } = scratch()
    const bare = join(projects, "..", "empty")
    sh(main, "git", "worktree", "add", "-q", "--orphan", "-b", "empty", bare)
    writeFileSync(join(projects, "-scratch", "sess-1.jsonl"), `${JSON.stringify({ cwd: bare })}\n`)
    expect(await unsavedLive(target, projects)).toBe(`could not check ${bare}`)
    const file = join(projects, "..", "not-a-folder")
    writeFileSync(file, "")
    expect(await unsavedLive(target, file)).toBe(`could not check its transcript in ${file}`)
  })
})

// PG-919: a merge cleans what each closed session used
describe("reasonOf: the line a kept worktree names, from playground rm's or dev:stop's output (#2407)", () => {
  const crash = [
    "12 |   const moved = quarantine(path)",
    "                 ^",
    "error: ENOENT: no such file or directory, lstat '/made/up/trash'",
    "      at quarantine (/made/up/index.ts:500:12)",
    "",
    "Bun v1.4.4 (Linux arm64)",
    "",
  ].join("\n")

  test.each([
    [
      "a Bun crash names its error line, not the version footer",
      crash,
      "error: ENOENT: no such file or directory, lstat '/made/up/trash'",
    ],
    [
      "a refusal names its own last line",
      "checking /made/up/wt\nplayground: refused: it holds work no remote has",
      "playground: refused: it holds work no remote has",
    ],
    [
      "dev:stop's own line wins over the footer",
      "starting\ndev:stop: no stack is recorded in /made/up/wt\nBun v1.4.4 (Linux x64)",
      "dev:stop: no stack is recorded in /made/up/wt",
    ],
    [
      "a footer alone after a plain line names that line",
      "something failed\nBun v1.4.4 (Linux arm64)\n",
      "something failed",
    ],
    ["no output at all names none", "", ""],
  ])("%s", (_, out, line) => {
    expect(reasonOf(out)).toBe(line)
  })
})

describe("cleanWorktree: each worktree a closed session used, removed with its containers and branch once its work is saved", () => {
  const ENV = {
    ...process.env,
    GIT_AUTHOR_EMAIL: "t@t",
    GIT_AUTHOR_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@t",
    GIT_COMMITTER_NAME: "t",
  }
  const run = (cwd: string, ...argv: string[]) => {
    const r = Bun.spawnSync(argv, { cwd, env: ENV })
    if (r.exitCode !== 0) throw new Error(`${argv.join(" ")}: ${r.stderr}`)
  }
  const live = (container: string) => container === "playground-dashboard-db"
  // A scratch remote and its clone as the main checkout, with a pushed worktree pg-1 in its .claude/worktrees on branch PG-1-thing.
  const recorded = (wt: string) => {
    mkdirSync(join(wt, ".turbo"), { recursive: true })
    writeFileSync(join(wt, ".turbo", "dev.pgid"), "{}")
  }

  const machine = (name = "pg-1", at?: (main: string) => string) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "cleanup-")))
    const remote = join(root, "remote.git")
    const main = join(root, "main")
    run(root, "git", "init", "-q", "--bare", remote)
    run(root, "git", "clone", "-q", remote, main)
    writeFileSync(join(main, "a.txt"), "a\n")
    // as the repo's own .gitignore keeps a stack's record out of git status
    writeFileSync(join(main, ".gitignore"), ".turbo/\n")
    run(main, "git", "add", "a.txt", ".gitignore")
    run(main, "git", "commit", "-qm", "a")
    run(main, "git", "push", "-q", "origin", "HEAD")
    const wt = at ? at(main) : join(main, ".claude", "worktrees", name)
    run(main, "git", "worktree", "add", "-q", "-b", "PG-1-thing", wt)
    run(wt, "git", "push", "-q", "origin", "PG-1-thing")
    return { main, root, wt }
  }
  const branches = (repo: string) =>
    Bun.spawnSync(["git", "-C", repo, "branch", "--format=%(refname:short)"]).stdout.toString()
  // Real git on the scratch repos; playground rm stands in as git worktree remove in the scratch main checkout, refusing when told to; docker lists the given names.
  const fakes = (
    main: string,
    listed: string[] | null,
    refuse?: string,
    over: Partial<CleanupDeps> = {},
  ) => {
    const calls: string[] = []
    const deps: CleanupDeps = {
      containers: async () => listed,
      devStop: async (dir) => (calls.push(`dev:stop ${dir}`), { ok: true, out: "" }),
      git: async (dir, args) => {
        const r = Bun.spawnSync(["git", "-C", dir, ...args], { env: ENV })
        return r.exitCode === 0 ? r.stdout.toString().trim() : null
      },
      finished: async () => false,
      held: async () => null,
      live,
      liveBranch: "live/dashboard",
      main,
      removeContainer: async (name) => (calls.push(`docker rm -fv ${name}`), true),
      rm: async (path, reason) => {
        calls.push(`rm ${path} (${reason})`)
        if (refuse) return { ok: false, out: refuse }
        run(main, "git", "worktree", "remove", path)
        return { ok: true, out: "" }
      },
      ...over,
    }
    return { calls, deps }
  }

  test("a clean, pushed worktree goes, with its dev stack stopped, its two containers and its branch", async () => {
    const { main, wt } = machine()
    const listed = ["playground-pg-1-db", "playground-pg-1-redis", "playground-dashboard-db"]
    recorded(wt)
    const { calls, deps } = fakes(main, listed)
    expect(await cleanWorktree(wt, "k3m9px-reviewer ended", deps)).toBe(
      `removed ${wt}, containers playground-pg-1-db, playground-pg-1-redis, branch PG-1-thing`,
    )
    expect(calls).toEqual([
      `dev:stop ${wt}`,
      `rm ${wt} (k3m9px-reviewer ended)`,
      "docker rm -fv playground-pg-1-db",
      "docker rm -fv playground-pg-1-redis",
    ])
    expect(existsSync(wt)).toBe(false)
    expect(branches(main)).not.toContain("PG-1-thing")
  })

  test("a dirty worktree, or one with unpushed commits, is kept with the reason, and nothing of it is touched", async () => {
    const { main, wt } = machine()
    const { calls, deps } = fakes(main, ["playground-pg-1-db"])
    writeFileSync(join(wt, "wip.txt"), "x\n")
    expect(await cleanWorktree(wt, "r ended", deps)).toBe(`kept ${wt}: uncommitted work`)
    run(wt, "git", "add", "wip.txt")
    run(wt, "git", "commit", "-qm", "wip")
    expect(await cleanWorktree(wt, "r ended", deps)).toBe(`kept ${wt}: unpushed commits`)
    expect(calls).toEqual([])
    expect(existsSync(wt)).toBe(true)
    expect(branches(main)).toContain("PG-1-thing")
  })

  test("a commit on no remote ref counts as pushed once named as a PR's head GitHub keeps, as after a merge deletes its branch", async () => {
    const { main, wt } = machine()
    const { deps } = fakes(main, [])
    writeFileSync(join(wt, "wip.txt"), "x\n")
    run(wt, "git", "add", "wip.txt")
    run(wt, "git", "commit", "-qm", "wip")
    const head = Bun.spawnSync(["git", "-C", wt, "rev-parse", "HEAD"]).stdout.toString().trim()
    expect(await cleanWorktree(wt, "r ended", deps, { pushed: head })).toBe(
      `removed ${wt}, branch PG-1-thing`,
    )
  })

  test("a worktree playground rm refuses is kept with its refusal, and its containers and branch stay", async () => {
    const { main, wt } = machine()
    const refusal = `${wt} is held by pid 7 (zsh) working in ${wt}`
    recorded(wt)
    const { calls, deps } = fakes(main, ["playground-pg-1-db"], refusal)
    expect(await cleanWorktree(wt, "r ended", deps)).toBe(`kept ${wt}: ${refusal}`)
    expect(calls).toEqual([`dev:stop ${wt}`, `rm ${wt} (r ended)`])
    expect(branches(main)).toContain("PG-1-thing")
  })

  test("the live dashboard's checkout is kept before anything runs, even clean and pushed", async () => {
    const { main } = machine()
    const desk = join(main, ".claude", "worktrees", "desk")
    run(main, "git", "worktree", "add", "-q", "-b", "live/dashboard", desk)
    run(desk, "git", "push", "-q", "origin", "live/dashboard")
    const { calls, deps } = fakes(main, ["playground-desk-db"])
    expect(await cleanWorktree(desk, "r ended", deps)).toBe(
      `kept ${desk}: the live dashboard's checkout`,
    )
    expect(calls).toEqual([])
    expect(existsSync(desk)).toBe(true)
  })

  test("a worktree a live session holds is kept before its dev stack is stopped", async () => {
    const { main, wt } = machine()
    const holder = `${wt} is held by k3m9px-worker, which the roster lists as working`
    const { calls, deps } = fakes(main, ["playground-pg-1-db"], undefined, {
      held: async () => holder,
    })
    expect(await cleanWorktree(wt, "r ended", deps)).toBe(`kept ${wt}: ${holder}`)
    expect(calls).toEqual([])
  })

  test("the session's PR goes to the holder check and playground rm, so the merging worker's hold by that PR's number alone does not keep a checker's review-<n>", async () => {
    const { main, wt } = machine("review-2110")
    const url = "https://github.com/o/r/pull/2110"
    const asked: (string | undefined)[] = []
    const { deps } = fakes(main, [], undefined, {
      held: async (_path, pr) => (asked.push(pr), null),
      rm: async (path, _reason, pr) => {
        asked.push(pr)
        run(main, "git", "worktree", "remove", path)
        return { ok: true, out: "" }
      },
    })
    expect(await cleanWorktree(wt, "r ended", deps, { pr: url })).toBe(
      `removed ${wt}, branch PG-1-thing`,
    )
    expect(asked).toEqual([url, url])
  })

  // PG-1165
  test("a merged or closed PR's worktree goes through playground rm --discard whatever it holds, while one whose PR is open or unreadable keeps its work", async () => {
    const { main, wt } = machine()
    const url = "https://github.com/o/r/pull/1"
    const asked: (string | undefined)[] = []
    const open = fakes(main, [], undefined, {
      finished: async (path, pr) => (asked.push(`${path} ${pr}`), false),
    })
    writeFileSync(join(wt, "wip.txt"), "x\n")
    expect(await cleanWorktree(wt, "r ended", open.deps, { pr: url })).toBe(
      `kept ${wt}: uncommitted work`,
    )
    expect(open.calls).toEqual([])
    const moved: string[] = []
    const done = fakes(main, [], undefined, {
      finished: async (path, pr) => (asked.push(`${path} ${pr}`), true),
      rm: async (path, reason, pr, discard) => {
        moved.push(`rm ${path} (${reason}) ${pr} discard=${discard}`)
        return { ok: true, out: "" }
      },
    })
    expect(await cleanWorktree(wt, "r ended", done.deps, { pr: url })).toBe(`removed ${wt}`)
    expect(moved).toEqual([`rm ${wt} (r ended) ${url} discard=true`])
    expect(asked).toEqual([`${wt} ${url}`, `${wt} ${url}`])
  })

  test("another repo's worktree keeps its unpushed commits though its PR merged, since git worktree remove and branch -D leave no trash to restore from", async () => {
    const playground = machine()
    const other = machine()
    const asked: string[] = []
    const { calls, deps } = fakes(playground.main, [], undefined, {
      finished: async (path) => (asked.push(path), true),
    })
    writeFileSync(join(other.wt, "wip.txt"), "x\n")
    run(other.wt, "git", "add", "wip.txt")
    run(other.wt, "git", "commit", "-qm", "wip")
    expect(await cleanWorktree(other.wt, "r ended", deps)).toBe(
      `kept ${other.wt}: unpushed commits`,
    )
    expect(asked).toEqual([])
    expect(calls).toEqual([])
    expect(branches(other.main)).toContain("PG-1-thing")
  })

  test("a clean worktree rm refuses for work not on canary goes through --discard once its PR merged or closed, and stays while it is open", async () => {
    const { main, wt } = machine()
    const unlanded = `${wt}'s HEAD holds work not landed on origin/canary or on any remote branch (fetch origin if it merged or was pushed since): playground rm --worktree ${wt} --discard removes it anyway`
    for (const finished of [false, true]) {
      const moved: string[] = []
      const { deps } = fakes(main, [], undefined, {
        finished: async () => finished,
        rm: async (path, _reason, _pr, discard) => {
          moved.push(`rm ${path} discard=${discard}`)
          return discard ? { ok: true, out: "" } : { ok: false, out: unlanded }
        },
      })
      expect(await cleanWorktree(wt, "r ended", deps)).toBe(
        finished ? `removed ${wt}` : `kept ${wt}: ${unlanded}`,
      )
      expect(moved).toEqual([
        `rm ${wt} discard=false`,
        ...(finished ? [`rm ${wt} discard=true`] : []),
      ])
    }
  })

  test("a dev:stop refusal keeps the worktree, while no recorded stack lets it go", async () => {
    const { main, wt } = machine()
    recorded(wt)
    const refusal = "dev:stop: the stack's process groups also hold pid 9, so nothing is signalled"
    const refused = fakes(main, ["playground-pg-1-db"], undefined, {
      devStop: async () => ({ ok: false, out: refusal }),
    })
    expect(await cleanWorktree(wt, "r ended", refused.deps)).toBe(`kept ${wt}: ${refusal}`)
    expect(refused.calls).toEqual([])
    const none = fakes(main, ["playground-pg-1-db"], undefined, {
      devStop: async () => ({ ok: false, out: `dev:stop: no stack is recorded in ${wt}` }),
    })
    expect(await cleanWorktree(wt, "r ended", none.deps)).toBe(
      `removed ${wt}, containers playground-pg-1-db, branch PG-1-thing`,
    )
  })

  test("a clone with no recorded stack goes without dev:stop, so one with no node_modules, whose dev:stop cannot load, still goes (PG-1186)", async () => {
    const { main, wt } = machine()
    const stops: string[] = []
    const { deps } = fakes(main, [], undefined, {
      devStop: async (dir) => (
        stops.push(dir),
        { ok: false, out: 'error: script "dev:stop" exited with code 1' }
      ),
    })
    expect(await cleanWorktree(wt, "r ended", deps)).toBe(`removed ${wt}, branch PG-1-thing`)
    expect(stops).toEqual([])
  })

  test("a docker ps that cannot list keeps the containers and says so", async () => {
    const { main, wt } = machine()
    const { calls, deps } = fakes(main, null)
    expect(await cleanWorktree(wt, "r ended", deps)).toBe(
      `removed ${wt}, its containers kept since docker ps could not list them, branch PG-1-thing`,
    )
    expect(calls.filter((c) => c.startsWith("docker"))).toEqual([])
  })

  test("the main checkout and a worktree outside .claude/worktrees are never targets", async () => {
    const { main } = machine()
    const { calls, deps } = fakes(main, [])
    expect(await cleanWorktree(main, "r ended", deps)).toBe(`kept ${main}: not a linked worktree`)
    const outside = machine("pg-1", (m) => join(m, "..", "elsewhere"))
    const other = fakes(outside.main, [])
    expect(await cleanWorktree(outside.wt, "r ended", other.deps)).toBe(
      `kept ${outside.wt}: not a worktree in ${join(outside.main, ".claude", "worktrees")}`,
    )
    expect([...calls, ...other.calls]).toEqual([])
    expect(existsSync(outside.wt)).toBe(true)
  })

  test("another repo's clean worktree goes through git worktree remove with no force flag, then prune and its branch; a dirty one is kept", async () => {
    const ours = machine()
    const theirs = machine("zs-1", (m) => join(m, "..", "zerostarter-wt"))
    const { calls, deps } = fakes(ours.main, ["playground-zs-1-db"])
    writeFileSync(join(theirs.wt, "wip.txt"), "x\n")
    expect(await cleanWorktree(theirs.wt, "r ended", deps)).toBe(
      `kept ${theirs.wt}: uncommitted work`,
    )
    run(theirs.wt, "git", "clean", "-qf")
    expect(await cleanWorktree(theirs.wt, "r ended", deps)).toBe(
      `removed ${theirs.wt}, branch PG-1-thing`,
    )
    expect(calls).toEqual([])
    expect(existsSync(theirs.wt)).toBe(false)
    expect(branches(theirs.main)).not.toContain("PG-1-thing")
  })

  // PG-1419: the cleanup's held check carries the worktree's own PR freed, so a merged PR's worktree goes under a stale working row naming its branch, and one with commits past the merged head stays, its commit named
  test("a stale working row naming the branch no longer keeps a merged PR's worktree, and one with a commit past the merged head stays, its commit named", async () => {
    const url = "https://github.com/o/r/pull/1"
    const rmOf = (data: string, main: string, prHead: string): RmDeps => ({
      clones: () => [],
      data,
      defaultBranch: () => null,
      home: data,
      liveBranch: () => "live/dashboard",
      main,
      merged: () => null,
      mergedHead: () => null,
      notify: () => {},
      places: () => [],
      prState: async () => ({ head: prHead, number: 1, state: "MERGED" }),
      procs: () => [],
      session: async () => "t",
    })
    const { main, root, wt } = machine()
    recorded(wt)
    const full = (rev: string) =>
      Bun.spawnSync(["git", "-C", wt, "rev-parse", rev]).stdout.toString().trim()
    writeFileSync(
      join(root, "roster.json"),
      JSON.stringify({
        agents: [{ branch: "PG-1-thing", name: "abc123-worker", status: "working" }],
      }),
    )
    const route = fakes(main, [], undefined, {
      held: (path, pr) => cleanupHeld(path, pr, rmOf(root, main, full("HEAD"))),
    })
    expect(await cleanWorktree(wt, "r ended", route.deps, { pr: url })).toContain(`removed ${wt}`)

    const over = machine()
    const overShort = (rev: string) =>
      Bun.spawnSync(["git", "-C", over.wt, "rev-parse", "--short", rev]).stdout.toString().trim()
    const overFull = (rev: string) =>
      Bun.spawnSync(["git", "-C", over.wt, "rev-parse", rev]).stdout.toString().trim()
    writeFileSync(join(over.wt, "b.txt"), "b\n")
    run(over.wt, "git", "add", "b.txt")
    run(over.wt, "git", "commit", "-qm", "b")
    writeFileSync(
      join(over.root, "roster.json"),
      JSON.stringify({
        agents: [{ branch: "PG-1-thing", name: "abc123-worker", status: "working" }],
      }),
    )
    const stalled = fakes(over.main, [], undefined, {
      finished: async () => true,
      held: (path, pr) => cleanupHeld(path, pr, rmOf(over.root, over.main, overFull("HEAD~1"))),
    })
    expect(await cleanWorktree(over.wt, "r ended", stalled.deps, { pr: url })).toBe(
      `kept ${over.wt}: ${over.wt} is held by abc123-worker, which the roster lists as working, and its commits past merged PR #1's head stay: ${overShort("HEAD")}`,
    )
    expect(existsSync(over.wt)).toBe(true)
  })

  // PG-2498: cleanupHeld always passes --discard, so a row holding the worktree by its own merged PR alone frees it at that PR's head, and keeps it, its commit named, past it
  test("a live row holding the worktree only by its merged PR frees it at the PR's head, and keeps it with a commit past that head", async () => {
    const url = "https://github.com/o/r/pull/1"
    const rmOf = (data: string, main: string, prHead: string): RmDeps => ({
      clones: () => [],
      data,
      defaultBranch: () => null,
      home: data,
      liveBranch: () => "live/dashboard",
      main,
      merged: () => null,
      mergedHead: (_, u) => (u === url ? prHead : null),
      notify: () => {},
      places: () => [],
      prState: async () => ({ head: prHead, number: 1, state: "MERGED" }),
      procs: () => [],
      session: async () => "t",
    })
    const roster = (root: string) =>
      writeFileSync(
        join(root, "roster.json"),
        JSON.stringify({
          agents: [{ branch: "PG-9-other", name: "abc123-worker", pr: url, status: "working" }],
        }),
      )
    const at = machine()
    recorded(at.wt)
    roster(at.root)
    const head = Bun.spawnSync(["git", "-C", at.wt, "rev-parse", "HEAD"]).stdout.toString().trim()
    const freed = fakes(at.main, [], undefined, {
      held: (path, pr) => cleanupHeld(path, pr, rmOf(at.root, at.main, head)),
    })
    expect(await cleanWorktree(at.wt, "r ended", freed.deps)).toContain(`removed ${at.wt}`)

    const over = machine()
    roster(over.root)
    writeFileSync(join(over.wt, "b.txt"), "b\n")
    run(over.wt, "git", "add", "b.txt")
    run(over.wt, "git", "commit", "-qm", "b")
    const rev = (r: string, short = false) =>
      Bun.spawnSync(["git", "-C", over.wt, "rev-parse", ...(short ? ["--short"] : []), r])
        .stdout.toString()
        .trim()
    const kept = fakes(over.main, [], undefined, {
      finished: async () => true,
      held: (path, pr) => cleanupHeld(path, pr, rmOf(over.root, over.main, rev("HEAD~1"))),
    })
    expect(await cleanWorktree(over.wt, "r ended", kept.deps)).toBe(
      `kept ${over.wt}: ${over.wt} is held by abc123-worker, which the roster lists as working, and its commits past merged PR #1's head stay: ${rev("HEAD", true)}`,
    )
    expect(existsSync(over.wt)).toBe(true)
  })

  // #2344: a live row holds a worktree by the worktree's own PR, as removePath's does, so the cleanup's held check keeps it before dev:stop runs in it
  test("a live row listing the worktree's own open PR keeps it at the held check, with no dev:stop", async () => {
    const { main, root, wt } = machine()
    recorded(wt)
    writeFileSync(
      join(root, "roster.json"),
      JSON.stringify({
        agents: [
          { name: "def456-reviewer", pr: "https://github.com/o/r/pull/2435", status: "working" },
        ],
      }),
    )
    const head = Bun.spawnSync(["git", "-C", wt, "rev-parse", "HEAD"]).stdout.toString().trim()
    const rm: RmDeps = {
      clones: () => [],
      data: root,
      defaultBranch: () => null,
      home: root,
      liveBranch: () => "live/dashboard",
      main,
      merged: () => null,
      mergedHead: () => null,
      notify: () => {},
      places: () => [],
      prState: async () => ({ head, number: 2435, state: "OPEN" }),
      procs: () => [],
      session: async () => "t",
    }
    const { calls, deps } = fakes(main, [], undefined, {
      held: (path, pr) => cleanupHeld(path, pr, rm),
    })
    expect(await cleanWorktree(wt, "r ended", deps)).toBe(
      `kept ${wt}: ${wt} is held by def456-reviewer, which the roster lists as working, by its PR https://github.com/o/r/pull/2435`,
    )
    expect(calls).toEqual([])
    expect(existsSync(wt)).toBe(true)
  })

  test("the container names are the worktree's own, whole, and never the live dashboard's or first run's", () => {
    const main = "/h/playground"
    const wt = (name: string) => join(main, ".claude", "worktrees", name)
    expect(containersFor(wt("pg-1"), main, live)).toEqual([
      "playground-pg-1-db",
      "playground-pg-1-redis",
    ])
    expect(containersFor(wt("dashboard"), main, live)).toEqual(["playground-dashboard-redis"])
    expect(containersFor(main, main, live)).toEqual([])
    expect(containersFor(join(wt("pg-1"), "sub"), main, live)).toEqual([])
  })

  test("only a listed name equal to the worktree's own is removed, never one that only starts with it", async () => {
    const { main, wt } = machine()
    const listed = [
      "playground-pg-1-db-ab12",
      "playground-pg-1-dbx",
      "playground-pg-10-db",
      "playground-db",
    ]
    const { calls, deps } = fakes(main, listed)
    expect(await cleanWorktree(wt, "r ended", deps)).toBe(`removed ${wt}, branch PG-1-thing`)
    expect(calls.filter((c) => c.startsWith("docker"))).toEqual([])
  })

  // PG-2120: a reviewer reads its review-<n> clone from outside it, so no transcript cwd names the clone
  const cloned = (names = ["review-7"]) => {
    const { main, root } = machine()
    run(main, "git", "remote", "set-url", "origin", "https://github.com/o/r.git")
    const [clone, ...rest] = names.map((n) => join(main, ".claude", "worktrees", n))
    for (const dir of [clone!, ...rest]) run(main, "git", "worktree", "add", "-q", "--detach", dir)
    const projects = join(root, "projects")
    mkdirSync(join(projects, "-scratch"), { recursive: true })
    writeFileSync(
      join(projects, "-scratch", "sess-1.jsonl"),
      `${JSON.stringify({ cwd: root, type: "user" })}\n`,
    )
    const target: Target = {
      kind: "reviewer",
      name: "k3m9px-reviewer",
      pr: "https://github.com/o/r/pull/7",
      refs: [],
      sessionId: "sess-1",
    }
    return { clone: clone!, main, projects, rest, target }
  }

  test("a reviewer whose row names the main checkout's PR n has its review-<n> clone found and cleaned, though its transcript never ran there", async () => {
    const { clone, main, projects, target } = cloned()
    expect(await worktreesOf(target, projects, main)).toEqual([clone])
    const { calls, deps } = fakes(main, [])
    expect(await cleanupLive(projects, async () => deps)(target)).toEqual([`removed ${clone}`])
    expect(calls).toEqual([`rm ${clone} (k3m9px-reviewer ended)`])
    expect(existsSync(clone)).toBe(false)
  })

  test("a command the reader cannot end names no folder, and the rest of the transcript still counts", async () => {
    const { clone, main, projects, target } = cloned()
    const input = { command: "git worktree add $(echo" }
    appendFileSync(
      join(projects, "-scratch", "sess-1.jsonl"),
      `${JSON.stringify({ message: { content: [{ id: "t1", input, name: "Bash", type: "tool_use" }] }, type: "assistant" })}\n`,
    )
    expect(await worktreesOf(target, projects, main)).toEqual([clone])
  })

  test("a tester whose row names PR n has its test-<n> and test-<n>-before clones found, and never the reviewer's review-<n>", async () => {
    const { clone, main, projects, rest, target } = cloned(["review-7", "test-7", "test-7-before"])
    const tester: Target = { ...target, kind: "tester", name: "k3m9px-tester" }
    expect(await worktreesOf(tester, projects, main)).toEqual(rest)
    expect(await worktreesOf(target, projects, main)).toEqual([clone])
    const lone = cloned(["test-7"])
    expect(await worktreesOf(tester, lone.projects, lone.main)).toEqual([lone.clone])
  })

  test("a transcript that cannot be read cleans nothing, the review clone included, and says so", async () => {
    const { clone, main, projects, target } = cloned()
    const { calls, deps } = fakes(main, [])
    const file = join(projects, "..", "not-a-folder")
    writeFileSync(file, "")
    expect(await cleanupLive(file, async () => deps)(target)).toEqual([
      `could not read its transcript in ${file}, so nothing was cleaned`,
    ])
    expect(calls).toEqual([])
    expect(existsSync(clone)).toBe(true)
  })

  test("a held or dirty review-<n> clone is found, then kept and named", async () => {
    const { clone, main, projects, target } = cloned()
    expect(await worktreesOf(target, projects, main)).toEqual([clone])
    const holder = `${clone} is held by k3m9px-worker, which the roster lists as working`
    const held = fakes(main, [], undefined, { held: async () => holder })
    expect(await cleanWorktree(clone, "r ended", held.deps, { pr: target.pr })).toBe(
      `kept ${clone}: ${holder}`,
    )
    writeFileSync(join(clone, "wip.txt"), "x\n")
    const dirty = fakes(main, [])
    expect(await cleanWorktree(clone, "r ended", dirty.deps, { pr: target.pr })).toBe(
      `kept ${clone}: uncommitted work`,
    )
    expect([...held.calls, ...dirty.calls]).toEqual([])
    expect(existsSync(clone)).toBe(true)
  })

  test("a checker with no PR on its row, a PR of another repo or of a missing clone, a worker, or no main checkout given finds no review clone", async () => {
    const { main, projects, target } = cloned()
    expect(await worktreesOf({ ...target, kind: "reviewer" }, projects, main)).toHaveLength(1)
    const { pr: _pr, ...bare } = target
    expect(await worktreesOf(bare, projects, main)).toEqual([])
    expect(
      await worktreesOf({ ...target, pr: "https://github.com/x/r/pull/7" }, projects, main),
    ).toEqual([])
    expect(
      await worktreesOf({ ...target, pr: "https://github.com/o/r/pull/8" }, projects, main),
    ).toEqual([])
    expect(await worktreesOf({ ...target, kind: "worker" }, projects, main)).toEqual([])
    expect(await worktreesOf(target, projects)).toEqual([])
  })

  // PG-3328: a checker's clone of another repo's PR, a plain git clone in <main>/.claude/worktrees or a worktree of <other checkout>, is found from the git clone, worktree add or worktree move its own transcript ran
  const made = () => {
    const { main, root } = machine()
    run(main, "git", "remote", "set-url", "origin", "https://github.com/o/r.git")
    const other = join(root, "other")
    run(root, "git", "clone", "-q", join(root, "remote.git"), other)
    const at = (leaf: string) => join(main, ".claude", "worktrees", leaf)
    const shapes = {
      "review-<n> in <other checkout>": join(other, ".claude", "worktrees", "review-991"),
      "review-<repo>-<n> in <main>": at("review-z-995"),
      "test-<n> in <main>": at("test-991"),
      "test-<repo>-<n> in <main>": at("test-z-991"),
    }
    const commands = {
      "review-<n> in <other checkout>": [
        `git -C ${other} worktree add --detach ${other}/.claude/worktrees/review-994 HEAD`,
        `git -C ${other} worktree move .claude/worktrees/review-994 .claude/worktrees/review-991`,
      ],
      "review-<repo>-<n> in <main>": [
        `git clone --quiet https://github.com/o/z.git ${shapes["review-<repo>-<n> in <main>"]}`,
      ],
      "test-<n> in <main>": [
        `C=${main}/.claude/worktrees/test-991; git clone -q https://github.com/o/z "$C" && git -C "$C" log -1`,
      ],
      "test-<repo>-<n> in <main>": [
        `cd .claude/worktrees && git clone https://github.com/o/z test-z-991`,
      ],
    }
    run(other, "git", "worktree", "add", "-q", "--detach", shapes["review-<n> in <other checkout>"])
    for (const leaf of ["review-z-995", "test-991", "test-z-991"])
      run(root, "git", "clone", "-q", join(root, "remote.git"), at(leaf))
    const projects = join(root, "projects")
    mkdirSync(join(projects, "-scratch"), { recursive: true })
    const transcript = (shape: keyof typeof shapes) =>
      writeFileSync(
        join(projects, "-scratch", "sess-1.jsonl"),
        commands[shape]
          .map((command) =>
            JSON.stringify({
              cwd: main,
              message: { content: [{ input: { command }, name: "Bash", type: "tool_use" }] },
              type: "assistant",
            }),
          )
          .join("\n"),
      )
    return { main, other, projects, shapes, transcript }
  }
  // the trash move and git's worktree remove and branch delete are recorded, never run, so no folder moves
  const recording = (main: string) => {
    const calls: string[] = []
    const { deps } = fakes(main, [], undefined, {
      git: async (dir, args) => {
        if (["branch", "worktree"].includes(args[0]!) && args[1] !== "list") {
          calls.push(`git -C ${dir} ${args.join(" ")}`)
          return ""
        }
        const r = Bun.spawnSync(["git", "-C", dir, ...args], { env: ENV })
        return r.exitCode === 0 ? r.stdout.toString().trim() : null
      },
      rm: async (path, reason, _pr, discard) => (
        calls.push(`rm ${path} (${reason})${discard ? " --discard" : ""}`),
        { ok: true, out: "" }
      ),
    })
    return { calls, deps }
  }
  const SHAPES = [
    "review-<n> in <other checkout>",
    "review-<repo>-<n> in <main>",
    "test-<n> in <main>",
    "test-<repo>-<n> in <main>",
  ] as const
  const REASONS = ["checker-pr-done (#991 merged)", "checker-worker-gone (q7wz2b-worker)"]
  for (const shape of SHAPES)
    for (const why of REASONS)
      test(`a checker ended as ${why.split(" ")[0]} has its ${shape} clone of another repo's PR removed, found from its own transcript`, async () => {
        const { main, other, projects, shapes, transcript } = made()
        transcript(shape)
        const clone = shapes[shape]
        const kind = shape.startsWith("review") ? "reviewer" : "tester"
        const target: Target = {
          kind,
          name: `k3m9px-${kind}`,
          pr: "https://github.com/o/z/pull/991",
          refs: [],
          sessionId: "sess-1",
        }
        const { calls, deps } = recording(main)
        const lines = await endOne(target, why, {
          cleanup: cleanupLive(projects, async () => deps),
          close: async () => ({ ok: true, out: "" }),
          report: async () => {},
          unsaved: async () => null,
        })
        expect(lines).toEqual([
          { text: `Ended ${target.name}: ${why}; cleanup: removed ${clone}`, to: "builder" },
        ])
        expect(calls).toEqual(
          shape.endsWith("<other checkout>")
            ? [`git -C ${other} worktree remove ${clone}`, `git -C ${other} worktree prune`]
            : [`rm ${clone} (${target.name} ended)`],
        )
      })

  const ended = (kind: "reviewer" | "tester"): Target => ({
    kind,
    name: `k3m9px-${kind}`,
    pr: "https://github.com/o/z/pull/991",
    refs: [],
    sessionId: "sess-1",
  })

  test("a made clone a live session holds, or one with uncommitted or unpushed work, is kept and named in its lead's line, and nothing of it moves", async () => {
    for (const shape of SHAPES) {
      const { main, projects, shapes, transcript } = made()
      transcript(shape)
      const clone = shapes[shape]
      const target = ended(shape.startsWith("review") ? "reviewer" : "tester")
      const end = async (over: Partial<CleanupDeps>) => {
        const { calls, deps } = recording(main)
        const lines = await endOne(target, "checker-worker-gone (q7wz2b-worker)", {
          cleanup: cleanupLive(projects, async () => Object.assign(deps, over)),
          close: async () => ({ ok: true, out: "" }),
          report: async () => {},
          unsaved: async () => null,
        })
        return { calls, text: lines.map((l) => l.text) }
      }
      const holder = `${clone} is held by m2xv8k-reviewer, which the roster lists as working`
      const why = (kept: string) => [
        `Ended ${target.name}: checker-worker-gone (q7wz2b-worker); cleanup: kept ${clone}: ${kept}`,
      ]
      expect(await end({ held: async () => holder })).toEqual({ calls: [], text: why(holder) })
      writeFileSync(join(clone, "wip.txt"), "x\n")
      expect(await end({})).toEqual({ calls: [], text: why("uncommitted work") })
      run(clone, "git", "add", "wip.txt")
      run(clone, "git", "commit", "-qm", "wip")
      expect(await end({ finished: async () => true })).toEqual({
        calls: [],
        text: why("unpushed commits"),
      })
    }
  })

  test("a made plain clone that is still the parent of a linked worktree is kept through the held check and named in its lead's line, and nothing of it moves", async () => {
    const { main, projects, shapes, transcript } = made()
    transcript("review-<repo>-<n> in <main>")
    const clone = shapes["review-<repo>-<n> in <main>"]
    const linked = join(main, ".claude", "worktrees", "review-zs-983")
    run(clone, "git", "worktree", "add", "-q", "--detach", linked)
    const root = dirname(main)
    writeFileSync(join(root, "roster.json"), JSON.stringify({ agents: [] }))
    const rm: RmDeps = {
      clones: () => [],
      data: root,
      defaultBranch: () => null,
      home: root,
      liveBranch: () => "live/dashboard",
      main,
      merged: () => null,
      mergedHead: () => null,
      notify: () => {},
      places: () => [],
      prState: async () => null,
      procs: () => [],
      session: async () => "t",
    }
    const { calls, deps } = recording(main)
    deps.held = (path, pr) => cleanupHeld(path, pr, rm)
    const target = ended("reviewer")
    const lines = await endOne(target, "checker-pr-done (#998 merged)", {
      cleanup: cleanupLive(projects, async () => deps),
      close: async () => ({ ok: true, out: "" }),
      report: async () => {},
      unsaved: async () => null,
    })
    expect(lines.map((l) => l.text)).toEqual([
      `Ended ${target.name}: checker-pr-done (#998 merged); cleanup: kept ${clone}: ${clone} is a clone whose linked worktrees ${linked} still use it: playground rm --worktree removes each of them first`,
    ])
    expect(calls).toEqual([])
    expect(existsSync(linked)).toBe(true)
  })

  test("a review-<n> worktree of <other checkout> goes through that checkout's own git, whose worktree list then no longer names it", async () => {
    const { main, other, projects, shapes, transcript } = made()
    transcript("review-<n> in <other checkout>")
    const clone = shapes["review-<n> in <other checkout>"]
    const { calls, deps } = fakes(main, [])
    expect(await cleanupLive(projects, async () => deps)(ended("reviewer"))).toEqual([
      `removed ${clone}`,
    ])
    expect(calls).toEqual([])
    const list = Bun.spawnSync(["git", "-C", other, "worktree", "list", "--porcelain"])
    expect(list.stdout.toString()).not.toContain(clone)
  })

  test("a clone the checker only entered or read, or one its own command made outside a .claude/worktrees folder, stays", async () => {
    const { main, projects, shapes } = made()
    const clone = shapes["test-<repo>-<n> in <main>"]
    const outside = join(main, "..", "z-991")
    run(main, "git", "clone", "-q", join(main, "..", "remote.git"), outside)
    const command = [
      `cd ${clone} && git log -1`,
      `git -C ${clone} status`,
      `git clone -q https://github.com/o/z ${outside}`,
      `git worktree add --detach "$UNSET/.claude/worktrees/test-z-991"`,
    ]
    writeFileSync(
      join(projects, "-scratch", "sess-1.jsonl"),
      command
        .map((c) =>
          JSON.stringify({
            cwd: main,
            message: { content: [{ input: { command: c }, name: "Bash", type: "tool_use" }] },
            type: "assistant",
          }),
        )
        .join("\n"),
    )
    expect(await worktreesOf(ended("tester"), projects, main)).toEqual([])
    expect(existsSync(clone)).toBe(true)
  })

  test.each([
    ["a clone's source", (c: string) => `git clone --depth 1 ${c} /tmp/elsewhere`, false],
    [
      "a failed move's source",
      (c: string) => `git worktree move ${c} ${dirname(c)}/review-3329`,
      false,
    ],
    [
      "a worktree add's -b branch",
      (c: string) => `git -C ${dirname(c)} worktree add -b ${basename(c)} /tmp/elsewhere HEAD`,
      false,
    ],
    [
      "a clone git refused, its result an error",
      (c: string) => `git clone -q https://github.com/o/z ${c}`,
      true,
    ],
  ])(
    "%s is never taken as made, though it sits in .claude/worktrees",
    async (_what, command, error) => {
      const { main, projects, shapes } = made()
      const clone = shapes["test-<repo>-<n> in <main>"]
      const lines = [
        {
          cwd: main,
          message: {
            content: [
              { id: "toolu_1", input: { command: command(clone) }, name: "Bash", type: "tool_use" },
            ],
          },
          type: "assistant",
        },
        ...(error
          ? [
              {
                cwd: main,
                message: {
                  content: [
                    {
                      content: "fatal: destination path already exists",
                      is_error: true,
                      tool_use_id: "toolu_1",
                      type: "tool_result",
                    },
                  ],
                },
                type: "user",
              },
            ]
          : []),
      ]
      writeFileSync(
        join(projects, "-scratch", "sess-1.jsonl"),
        lines.map((l) => JSON.stringify(l)).join("\n"),
      )
      expect(await worktreesOf(ended("tester"), projects, main)).toEqual([])
    },
  )

  test("a clone named by no directory is its repository's last part in the folder the clone ran in", async () => {
    const { main, projects } = made()
    const worktrees = join(main, ".claude", "worktrees")
    const clone = join(worktrees, "z")
    run(main, "git", "clone", "-q", join(main, "..", "remote.git"), clone)
    const command = `cd ${worktrees} && git clone -q https://github.com/o/z.git`
    writeFileSync(
      join(projects, "-scratch", "sess-1.jsonl"),
      JSON.stringify({
        cwd: main,
        message: {
          content: [{ id: "toolu_1", input: { command }, name: "Bash", type: "tool_use" }],
        },
        type: "assistant",
      }),
    )
    expect(await worktreesOf(ended("tester"), projects, main)).toEqual([clone])
  })

  // PG-2144: an end keeps the other checker's clone of its PR while that checker is live, so the other checker's own end takes it
  const reading = (deps: CleanupDeps, live: string[] | null) =>
    Object.assign(deps, { checkers: async (_pr: string) => live })

  test("a clone the tester's end kept, since the PR's reviewer held it, is taken at the reviewer's end", async () => {
    const { clone, main, projects, rest, target } = cloned(["review-7", "test-7", "test-7-before"])
    const tester: Target = { ...target, kind: "tester", name: "k3m9px-tester" }
    const holder = (path: string) =>
      `${path} is held by k3m9px-reviewer, which the roster lists as working`
    const first = fakes(main, [], undefined, { held: async (path) => holder(path) })
    const atTester = reading(first.deps, ["k3m9px-reviewer"])
    expect(await cleanupLive(projects, async () => atTester)(tester)).toEqual([
      ...rest.map((p) => `kept ${p}: ${holder(p)}`),
      `kept ${clone}: k3m9px-reviewer still checks #7`,
    ])
    const atReviewer = reading(fakes(main, []).deps, ["k3m9px-reviewer"])
    expect(await cleanupLive(projects, async () => atReviewer)(target)).toEqual(
      [clone, ...rest].map((p) => `removed ${p}`),
    )
    expect([clone, ...rest].filter((p) => existsSync(p))).toEqual([])
  })

  test("a kept clone a third, still-live checker of the PR holds stays, named with it, while the ending checker's own clone goes", async () => {
    const { clone, main, projects, rest, target } = cloned(["review-7", "test-7", "test-7-before"])
    const { calls, deps } = fakes(main, [])
    const asked: string[] = []
    const third = Object.assign(deps, {
      checkers: async (pr: string) => (asked.push(pr), ["q7wz2b-tester"]),
    })
    expect(await cleanupLive(projects, async () => third)(target)).toEqual([
      `removed ${clone}`,
      ...rest.map((p) => `kept ${p}: q7wz2b-tester still checks #7`),
    ])
    expect(asked).toEqual(rest.map(() => target.pr!))
    expect(calls).toEqual([`rm ${clone} (k3m9px-reviewer ended)`])
    expect(rest.filter((p) => existsSync(p))).toEqual(rest)
  })

  test("with no other checker live, the other checker's clone still keeps its uncommitted work and a live roster row's hold", async () => {
    const { clone, main, projects, rest, target } = cloned(["review-7", "test-7", "test-7-before"])
    const [head, before] = rest as [string, string]
    const holder = `${head} is held by k3m9px-worker, which the roster lists as working`
    writeFileSync(join(before, "wip.txt"), "x\n")
    const { calls, deps } = fakes(main, [], undefined, {
      held: async (path) => (path === head ? holder : null),
    })
    expect(await cleanupLive(projects, async () => reading(deps, []))(target)).toEqual([
      `removed ${clone}`,
      `kept ${head}: ${holder}`,
      `kept ${before}: uncommitted work`,
    ])
    expect(calls).toEqual([`rm ${clone} (k3m9px-reviewer ended)`])
  })

  test("a roster that cannot be read keeps the other checker's clones, and deps with no roster reader never look at them", async () => {
    const { clone, main, projects, rest, target } = cloned(["review-7", "test-7", "test-7-before"])
    const unread = fakes(main, [])
    expect(await cleanupLive(projects, async () => reading(unread.deps, null))(target)).toEqual([
      `removed ${clone}`,
      ...rest.map((p) => `kept ${p}: the roster could not be read`),
    ])
    const tester: Target = { ...target, kind: "tester", name: "k3m9px-tester" }
    const bare = fakes(main, [])
    expect(await cleanupLive(projects, async () => bare.deps)(tester)).toEqual(
      rest.map((p) => `removed ${p}`),
    )
  })

  // PG-2937: a checker holds PR n's clone while its pr is n, or n is in its prs and n is neither merged nor closed; a merged n drops the prs-listed checker, and a failed read holds
  test("a merged #7 is no longer held by a checker whose pr is #8, only its own clones going", async () => {
    const { clone, main, projects, rest, target } = cloned(["review-7", "test-7", "test-7-before"])
    const url = "https://github.com/o/r/pull/7"
    const roster = JSON.stringify({
      agents: [
        {
          name: "q7wz2b-tester",
          pr: "https://github.com/o/r/pull/8",
          prs: [url],
          status: "working",
        },
      ],
    })
    const { deps } = fakes(main, [], undefined, {
      checkers: async (pr, prsToo) => checkersOf(roster, pr, prsToo),
      finished: async () => true,
    })
    expect(await cleanupLive(projects, async () => deps)(target)).toEqual([
      `removed ${clone}`,
      ...rest.map((p) => `removed ${p}`),
    ])
  })

  test("an open #7 is still held by a checker whose pr is #8, listed only in its prs", async () => {
    const { clone, main, projects, rest, target } = cloned(["review-7", "test-7", "test-7-before"])
    const url = "https://github.com/o/r/pull/7"
    const roster = JSON.stringify({
      agents: [
        {
          name: "q7wz2b-tester",
          pr: "https://github.com/o/r/pull/8",
          prs: [url],
          status: "working",
        },
      ],
    })
    const { deps } = fakes(main, [], undefined, {
      checkers: async (pr, prsToo) => checkersOf(roster, pr, prsToo),
      finished: async () => false,
    })
    expect(await cleanupLive(projects, async () => deps)(target)).toEqual([
      `removed ${clone}`,
      ...rest.map((p) => `kept ${p}: q7wz2b-tester still checks #7`),
    ])
  })

  test("a #7 whose state fails to read is held, the failed read being neither merged nor closed", async () => {
    const { clone, main, projects, rest, target } = cloned(["review-7", "test-7", "test-7-before"])
    const url = "https://github.com/o/r/pull/7"
    const roster = JSON.stringify({
      agents: [
        {
          name: "q7wz2b-tester",
          pr: "https://github.com/o/r/pull/8",
          prs: [url],
          status: "working",
        },
      ],
    })
    const { deps } = fakes(main, [], undefined, {
      checkers: async (pr, prsToo) => checkersOf(roster, pr, prsToo),
      finished: async () => finishedOf(null),
    })
    expect(await cleanupLive(projects, async () => deps)(target)).toEqual([
      `removed ${clone}`,
      ...rest.map((p) => `kept ${p}: q7wz2b-tester still checks #7`),
    ])
  })

  test("a merged #7 is still held by a checker whose own pr is #7, its pr counting on its own", async () => {
    const { clone, main, projects, rest, target } = cloned(["review-7", "test-7", "test-7-before"])
    const url = "https://github.com/o/r/pull/7"
    const roster = JSON.stringify({
      agents: [{ name: "q7wz2b-tester", pr: url, status: "working" }],
    })
    const { deps } = fakes(main, [], undefined, {
      checkers: async (pr, prsToo) => checkersOf(roster, pr, prsToo),
      finished: async () => true,
    })
    expect(await cleanupLive(projects, async () => deps)(target)).toEqual([
      `removed ${clone}`,
      ...rest.map((p) => `kept ${p}: q7wz2b-tester still checks #7`),
    ])
  })

  // #3025: each kept clone's PR is read through that clone's own HEAD, so one clone's reading never holds or frees another
  const URL7 = "https://github.com/o/r/pull/7"
  const twoClones = () => {
    const c = cloned(["review-7", "test-7", "test-7-before"])
    const [first, second] = c.rest as [string, string]
    const commit = (dir: string, file: string) => {
      writeFileSync(join(dir, file), `${file}\n`)
      run(dir, "git", "add", file)
      run(dir, "git", "commit", "-qm", file)
      return Bun.spawnSync(["git", "-C", dir, "rev-parse", "HEAD"]).stdout.toString().trim()
    }
    // the PR's merged head, on a remote ref as its pushed branch is
    const merged = commit(second, "b.txt")
    run(c.main, "git", "update-ref", "refs/remotes/origin/PG-7-thing", merged)
    const roster = JSON.stringify({
      agents: [
        {
          name: "q7wz2b-tester",
          pr: "https://github.com/o/r/pull/8",
          prs: [URL7],
          status: "working",
        },
      ],
    })
    return { ...c, commit, first, merged, roster, second }
  }

  test("a kept clone at the merged head is freed though the first kept clone reads unfinished", async () => {
    const { clone, commit, first, main, projects, roster, second, target } = twoClones()
    commit(first, "c.txt")
    const { deps } = fakes(main, [], undefined, {
      checkers: async (pr, prsToo) => checkersOf(roster, pr, prsToo),
      finished: async (path, pr) => pr === URL7 && path === second,
    })
    const lines = await cleanupLive(projects, async () => deps)(target)
    expect(lines).toContain(`removed ${second}`)
    expect(lines[0]).toBe(`removed ${clone}`)
  })

  test("a kept clone holding a commit no remote holds stays held, named with the checker that holds it", async () => {
    const { commit, first, main, projects, roster, second, target } = twoClones()
    commit(first, "c.txt")
    const { deps } = fakes(main, [], undefined, {
      checkers: async (pr, prsToo) => checkersOf(roster, pr, prsToo),
      finished: async (path, pr) => pr === URL7 && path === second,
    })
    expect(await cleanupLive(projects, async () => deps)(target)).toContain(
      `kept ${first}: q7wz2b-tester still checks #7`,
    )
    expect(existsSync(first)).toBe(true)
  })

  // rm's reader for one machine: MERGED only for the clone at the PR's head, as for a clone at or past it, and null for one behind it or another PR's worktree
  const rmAt = (main: string, at: string, merged: string) => ({
    main,
    mergedHead: (_path: string, url: string) => (url === URL7 ? merged : null),
    prState: async (path: string, pr?: string) =>
      pr === URL7 && path === at ? ({ head: merged, number: 7, state: "MERGED" } as const) : null,
  })

  test("finishedAt frees a clone of the PR at its merged head or behind it, and holds one with a commit the merged head lacks", async () => {
    const { clone, commit, first, main, merged, projects, roster, second, target } = twoClones()
    const rm = rmAt(main, second, merged)
    expect(await finishedAt(second, URL7, rm)).toBe(true)
    expect(await finishedAt(first, URL7, rm)).toBe(true)
    expect(await finishedAt(first, undefined, rm)).toBe(false)
    const { deps } = fakes(main, [], undefined, {
      checkers: async (pr, prsToo) => checkersOf(roster, pr, prsToo),
      finished: (path, pr) => finishedAt(path, pr, rm),
    })
    expect(await cleanupLive(projects, async () => deps)(target)).toEqual(
      [clone, first, second].map((p) => `removed ${p}`),
    )
    const past = twoClones()
    commit(past.first, "c.txt")
    expect(await finishedAt(past.first, URL7, rmAt(past.main, past.second, past.merged))).toBe(
      false,
    )
  })

  test("a worktree whose own PR is open, behind another PR's merged head with uncommitted work, stays held", async () => {
    const { main, merged, second } = twoClones()
    const wt = join(main, ".claude", "worktrees", "PG-9-other")
    run(main, "git", "worktree", "add", "-q", "-b", "PG-9-other", wt, "HEAD")
    writeFileSync(join(wt, "wip.txt"), "x\n")
    const rm = rmAt(main, second, merged)
    expect(await finishedAt(wt, URL7, rm)).toBe(false)
    const { calls, deps } = fakes(main, [], undefined, {
      finished: (path, pr) => finishedAt(path, pr, rm),
    })
    expect(await cleanWorktree(wt, "r ended", deps, { pr: URL7 })).toBe(
      `kept ${wt}: uncommitted work`,
    )
    expect(calls).toEqual([])
    expect(existsSync(join(wt, "wip.txt"))).toBe(true)
  })

  // #2407: safe-delete's cap of 3 moves a minute for each charged name, as a count; each move's name and each carried move kept
  const capped = (deps: CleanupDeps, spent: Record<string, number> = {}) => {
    const charged: string[] = []
    const carried: Carried[] = []
    const spend = (who: string, path: string) => {
      charged.push(`${who} ${path}`)
      spent[who] = (spent[who] ?? 0) + 1
    }
    const { rm } = deps
    const over: Partial<CleanupDeps> = {
      carry: async (item) => void carried.push(item),
      rm: async (path, reason, pr, discard, who) => (
        spend(who!, path),
        rm(path, reason, pr, discard)
      ),
      rmOwn: async (path, _reason, who) => (spend(who, path), { ok: true, out: "" }),
      room: (who) => (spent[who] ?? 0) < 3,
    }
    Object.assign(deps, over)
    return { carried, charged, spent }
  }

  test("an ended checker's clone and leftovers are each charged to the checker, so its worker's own rm right after has its whole minute (#2407)", async () => {
    const { clone, main, projects, target } = cloned()
    const leftovers = ["scratch-k3m9px-reviewer", "tmp-k3m9px-reviewer"].map((n) =>
      join(main, "..", n),
    )
    const { deps } = fakes(main, [], undefined, { leftovers: () => leftovers })
    const { charged, spent } = capped(deps)
    expect(await cleanupLive(projects, async () => deps)(target)).toEqual(
      [clone, ...leftovers].map((p) => `removed ${p}`),
    )
    expect(charged).toEqual([clone, ...leftovers].map((p) => `k3m9px-reviewer ${p}`))
    expect(spent["k3m9px-worker"]).toBeUndefined()
    expect(deps.room!("k3m9px-worker")).toBe(true)
  })

  test("a checker with two clones of one PR has both removed under its name: the one past the cap is carried, never failed, and the next beat takes it (#2407)", async () => {
    const { clone, main, projects, rest, target } = cloned(["test-7", "test-7-before"])
    const [before] = rest as [string]
    const tester: Target = { ...target, kind: "tester", name: "k3m9px-tester" }
    const { deps } = fakes(main, [])
    const spent: Record<string, number> = { "k3m9px-tester": 2 }
    const { carried, charged } = capped(deps, spent)
    expect(await cleanupLive(projects, async () => deps)(tester)).toEqual([
      `removed ${clone}`,
      `kept ${before}: carried to the next auto-end beat, since k3m9px-tester has made its moves for this minute`,
    ])
    expect(carried).toEqual([
      {
        lead: "builder",
        path: before,
        pr: target.pr,
        reason: "k3m9px-tester ended",
        who: "k3m9px-tester",
        worktree: true,
      },
    ])
    expect(existsSync(before)).toBe(true)
    spent["k3m9px-tester"] = 0
    expect(await drainCarried(carried, deps)).toEqual([
      { text: `Cleanup an earlier end carried: removed ${before}`, to: "builder" },
    ])
    expect(charged).toEqual([clone, before].map((p) => `k3m9px-tester ${p}`))
    expect(existsSync(before)).toBe(false)
    expect(await drainCarried(carried, deps)).toEqual([])
  })

  // #4101: a scratchpad past the cap goes on a later beat, whose line alone holds the command that brings it back
  test("a scratchpad the cap carries tells the ended session's own lead its restore command, however often it is carried, and an item with no lead tells ops", async () => {
    const { main, projects, target } = cloned()
    const pad = join(main, "..", "scratchpad-k3m9px-worker")
    mkdirSync(pad)
    const worker: Target = { ...target, kind: "worker", lead: "planner", name: "k3m9px-worker" }
    const { deps } = fakes(main, [], undefined, { leftovers: () => [pad] })
    const spent: Record<string, number> = { "k3m9px-worker": 3 }
    const { carried } = capped(deps, spent)
    const back = "playground rm --restore 20261102T120000Z-k3m9px-worker/1"
    deps.rmOwn = async () => ({ ok: true, out: `Moved to the trash (2 files); ${back} brings it` })
    const waits = `kept ${pad}: carried to the next auto-end beat, since k3m9px-worker has made its moves for this minute`
    expect(await cleanupLive(projects, async () => deps)(worker)).toContain(waits)
    const [first] = carried.filter((item) => item.path === pad)
    const text = (line: string) => `Cleanup an earlier end carried: ${line}`
    expect(await drainCarried([first!], deps)).toEqual([{ text: text(waits), to: "planner" }])
    const again = carried.at(-1)!
    expect(again).toEqual(first!)
    spent["k3m9px-worker"] = 0
    const gone = text(`removed ${pad} (${back} brings it back)`)
    expect(await drainCarried([again], deps)).toEqual([{ text: gone, to: "planner" }])
    const { lead: _, ...old } = first!
    expect(await drainCarried([old], deps)).toEqual([{ text: gone, to: "ops" }])
  })

  test("a leftover a live process holds is kept with its pid in the lead's line and never moved, while the rest go (#2407)", async () => {
    const { main, projects, target } = cloned()
    const worker: Target = { ...target, kind: "worker", name: "k3m9px-worker" }
    const [held, free] = ["tmp-held", "tmp-free"].map((n) => join(main, "..", n)) as [
      string,
      string,
    ]
    const { deps } = fakes(main, [], undefined, {
      heldBy: (path) => (path === held ? "held by pid 4242 (sleep), which still runs in it" : null),
      leftovers: () => [held, free],
    })
    const { charged } = capped(deps)
    expect(await cleanupLive(projects, async () => deps)(worker)).toEqual([
      `kept ${held}: held by pid 4242 (sleep), which still runs in it`,
      `removed ${free}`,
    ])
    expect(charged).toEqual([`k3m9px-worker ${free}`])
  })

  // PG-4728: a scratchpad a checker still names on its command line, tried at each beat for a day
  const DAY = 24 * 60 * 60 * 1000
  const HELD = "held by pid 4242 (claude), which still runs in it"
  const used = (over: Partial<CleanupDeps> = {}, dir = "scratchpad") => {
    const { main, projects, target } = cloned()
    const pad = join(main, "..", dir, "k3m9px-worker")
    mkdirSync(pad, { recursive: true })
    const worker: Target = { ...target, kind: "worker", lead: "planner", name: "k3m9px-worker" }
    const { deps } = fakes(main, [], undefined, {
      ended: async () => true,
      heldBy: (path) => (path === pad ? HELD : null),
      leftovers: () => [pad],
      ...over,
    })
    const { carried, charged } = capped(deps)
    const item: Carried = {
      lead: "planner",
      path: pad,
      reason: "k3m9px-worker ended",
      since: 1000,
      who: "k3m9px-worker",
      worktree: false,
    }
    return { carried, charged, deps, item, pad, projects, worker }
  }

  test.each(["scratch", "scratchpad"])(
    "a %s folder a process uses is carried with no line, and goes at the first beat that finds it free (PG-4728)",
    async (dir) => {
      const { carried, charged, deps, item, pad, projects, worker } = used({}, dir)
      const from = Date.now()
      // the end that has just closed the session does not ask the roster again
      const { ended } = deps
      deps.ended = async () => false
      const said = await cleanupLive(projects, async () => deps)(worker)
      deps.ended = ended
      expect(said.filter((line) => line.includes(pad))).toEqual([])
      expect(carried).toEqual([{ ...item, since: expect.any(Number) }])
      expect(carried[0]!.since).toBeGreaterThanOrEqual(from)
      expect(await drainCarried([item], deps, undefined, 1000 + DAY - 1)).toEqual([])
      expect(carried.at(-1)).toEqual(item)
      expect(charged.filter((line) => line.includes(pad))).toEqual([])
      deps.heldBy = () => null
      expect(await drainCarried([carried.at(-1)!], deps)).toEqual([
        { text: `Cleanup an earlier end carried: removed ${pad}`, to: "planner" },
      ])
      expect(charged).toContain(`k3m9px-worker ${pad}`)
    },
  )

  test("a scratch folder in use for a day gives its lead one line that names the process, and is carried no more (PG-4728)", async () => {
    const { carried, charged, deps, item, pad } = used()
    expect(await drainCarried([item], deps, undefined, 1000 + DAY)).toEqual([
      {
        text: `Cleanup an earlier end carried: kept ${pad}: ${HELD}; carried for a day, so nothing tries it again`,
        to: "planner",
      },
    ])
    expect({ carried, charged }).toEqual({ carried: [], charged: [] })
  })

  test("a scratch folder safe-delete refuses keeps its one line and is not carried (PG-4728)", async () => {
    const { carried, deps, pad, projects, worker } = used({ heldBy: () => null })
    deps.rmOwn = async () => ({ ok: false, out: "past the tripwire" })
    expect(await cleanupLive(projects, async () => deps)(worker)).toContain(
      `kept ${pad}: past the tripwire`,
    )
    expect(carried).toEqual([])
  })

  test.each([
    ["live", JSON.stringify({ agents: [{ name: "k3m9px-worker", status: "working" }] })],
    ["parked", JSON.stringify({ agents: [{ name: "k3m9px-worker", status: "parked" }] })],
    ["unreadable", "{"],
  ])(
    "a carried folder whose session's row is %s is dropped, in use or free, and never moved (PG-4728)",
    async (_, roster) => {
      const { carried, charged, deps, item } = used({
        ended: async (who) => endedRow(roster, who),
      })
      expect(await drainCarried([item], deps, undefined, 1000 + DAY)).toEqual([])
      deps.heldBy = () => null
      expect(await drainCarried([item], deps)).toEqual([])
      expect({ carried, charged }).toEqual({ carried: [], charged: [] })
    },
  )

  test("the row is read after the look for a process, so a session resumed during that look keeps its folder (PG-4728)", async () => {
    let status = "ended"
    const { charged, deps, item } = used({
      ended: async (who) => endedRow(JSON.stringify({ agents: [{ name: who, status }] }), who),
      heldBy: () => ((status = "working"), null),
    })
    expect(await drainCarried([item], deps)).toEqual([])
    expect(charged).toEqual([])
  })

  test("while the live sessions cannot be read, a carried leftover of any kind stays carried with no line, for a day from its first time (PG-4728)", async () => {
    const { carried, charged, deps, item, pad } = used({
      ended: async () => null,
      heldBy: () => null,
    })
    const { since: _, ...free } = item
    const tmp = { ...free, path: join(pad, "..", "..", "playground-k3m9px-worker.x") }
    const at = 1000
    expect(await drainCarried([free, tmp], deps, () => true, at)).toEqual([])
    expect(carried).toEqual([free, tmp].map((it) => ({ ...it, since: at })))
    expect(await drainCarried([carried[0]!], deps, () => true, at + DAY - 1)).toEqual([])
    expect(await drainCarried([carried[0]!], deps, () => true, at + DAY)).toEqual([
      {
        text: `Cleanup an earlier end carried: kept ${pad}: the live sessions could not be read; carried for a day, so nothing tries it again`,
        to: "planner",
      },
    ])
    expect(carried).toHaveLength(3)
    expect(charged).toEqual([])
  })

  // PG-4744: a clone past the cap, in a checkout whose session may have come back since
  const worktree = (ended: CleanupDeps["ended"]) => {
    const { clone, main, target } = cloned()
    const { deps } = fakes(main, [], undefined, { ended })
    const { carried, charged } = capped(deps)
    const item: Carried = {
      lead: "builder",
      path: clone,
      pr: target.pr,
      reason: "k3m9px-reviewer ended",
      who: "k3m9px-reviewer",
      worktree: true,
    }
    return { carried, charged, clone, deps, item }
  }

  test("a carried worktree goes while its session reads ended, and is dropped once it does not (PG-4744)", async () => {
    const asked: string[] = []
    const gone = worktree(async (who) => !!asked.push(who))
    expect(await drainCarried([gone.item], gone.deps)).toEqual([
      { text: `Cleanup an earlier end carried: removed ${gone.clone}`, to: "builder" },
    ])
    expect(asked).toEqual(["k3m9px-reviewer", "k3m9px-reviewer"])
    const back = worktree(async () => false)
    const stopped: string[] = []
    back.deps.devStop = async (dir) => (stopped.push(dir), { ok: true, out: "" })
    expect(await drainCarried([back.item], back.deps)).toEqual([])
    expect([back.carried, back.charged, stopped]).toEqual([[], [], []])
    expect(existsSync(back.clone)).toBe(true)
  })

  test("a carried worktree whose session comes back during its cleanup is kept with one line (PG-4744)", async () => {
    let looks = 0
    const { charged, clone, deps, item } = worktree(async () => ++looks === 1)
    expect(await drainCarried([item], deps)).toEqual([
      {
        text: `Cleanup an earlier end carried: kept ${clone}: k3m9px-reviewer did not read ended right before the move`,
        to: "builder",
      },
    ])
    expect([charged, existsSync(clone)]).toEqual([[], true])
  })

  test("a carried worktree waits a day while the live sessions cannot be read (PG-4744)", async () => {
    const { carried, charged, clone, deps, item } = worktree(async () => null)
    expect(await drainCarried([item], deps, undefined, 1000)).toEqual([])
    expect(carried).toEqual([{ ...item, since: 1000 }])
    expect(await drainCarried([carried[0]!], deps, undefined, 1000 + DAY)).toEqual([
      {
        text: `Cleanup an earlier end carried: kept ${clone}: the live sessions could not be read; carried for a day, so nothing tries it again`,
        to: "builder",
      },
    ])
    expect([carried.length, charged, existsSync(clone)]).toEqual([1, [], true])
  })

  test("a carried worktree past the cap keeps the time it was first held (PG-4744)", async () => {
    const { carried, charged, deps, item } = worktree(async () => true)
    deps.room = () => false
    for (const held of [{ ...item, since: 1000 }, item]) await drainCarried([held], deps)
    expect(carried).toEqual([{ ...item, since: 1000 }, item])
    expect(charged).toEqual([])
  })

  test("each carried move's line is said right after its own move, before the next one starts (PG-4744)", async () => {
    const { deps, item, pad } = used({ heldBy: () => null })
    const seen: string[] = []
    deps.rmOwn = async (path) => (seen.push(`move ${path}`), { ok: true, out: "" })
    const items = [item, { ...item, path: `${pad}-2` }]
    const say = async ({ text, to }: Line) => void seen.push(`${to}: ${text}`)
    const lines = await drainCarried(items, deps, () => true, undefined, say)
    const texts = lines.map(({ text, to }) => `${to}: ${text}`)
    expect(texts).toHaveLength(2)
    expect(seen).toEqual([`move ${pad}`, texts[0]!, `move ${pad}-2`, texts[1]!])
  })

  test("a carried move that throws gives its lead one line, and the next one still goes (PG-4728)", async () => {
    const { deps, item, pad } = used({ heldBy: () => null })
    const other = `${pad}-2`
    deps.rmOwn = async (path) => {
      if (path === pad) throw new Error("disk full")
      return { ok: true, out: "" }
    }
    expect(await drainCarried([item, { ...item, path: other }], deps, () => true)).toEqual([
      { text: `Cleanup an earlier end carried: kept ${pad}: disk full`, to: "planner" },
      { text: `Cleanup an earlier end carried: removed ${other}`, to: "planner" },
    ])
  })

  test("a moved leftover's line names the one command that brings it back", async () => {
    const { main, projects, target } = cloned()
    const worker: Target = { ...target, kind: "worker", name: "k3m9px-worker" }
    const pad = join(main, "..", "scratchpad-k3m9px-worker")
    const { deps } = fakes(main, [], undefined, { leftovers: () => [pad] })
    capped(deps)
    const back = "playground rm --restore 20261102T120000Z-k3m9px-worker/1"
    deps.rmOwn = async () => ({
      ok: true,
      out: `Moved to the trash as 20261102T120000Z-k3m9px-worker/1 (3 files); ${back} brings it back`,
    })
    expect(await cleanupLive(projects, async () => deps)(worker)).toEqual([
      `removed ${pad} (${back} brings it back)`,
    ])
  })

  test("a leftover safe-delete refuses, a temp folder past 2 GB, is kept with its refusal in the lead's line while the rest go (#2407)", async () => {
    const { main, projects, target } = cloned()
    const worker: Target = { ...target, kind: "worker", name: "k3m9px-worker" }
    const [big, small] = ["tmp-big", "tmp-small"].map((n) => join(main, "..", n)) as [
      string,
      string,
    ]
    const refusal = `${big} holds over 2 GB, past the tripwire: it stays in place`
    const { deps } = fakes(main, [], undefined, { leftovers: () => [big, small] })
    capped(deps)
    deps.rmOwn = async (path) =>
      path === big ? { ok: false, out: refusal } : { ok: true, out: "" }
    expect(await cleanupLive(projects, async () => deps)(worker)).toEqual([
      `kept ${big}: ${refusal}`,
      `removed ${small}`,
    ])
  })
})

describe("endMerged: a closed session's worktrees are cleaned after its close, and only then", () => {
  test("the cleanup's lines join the end's line, and a session whose close is refused is not cleaned", async () => {
    const cleaned: string[] = []
    const cleanup = async (target: Target) => (
      cleaned.push(`${target.name} ${target.pr}`),
      [`removed /wt/${target.name}`]
    )
    const roster = { "m4tqzr-reviewer": { kind: "reviewer", name: "m4tqzr-reviewer", pr: URL } }
    const sessions = { "m4tqzr-reviewer": live("m4tqzr-reviewer") }
    const ok = fakes({ cleanup })
    expect(await endMerged(URL, "daaac8e0000", input({ roster, sessions }), ok.deps)).toEqual([
      {
        text: "Ended m4tqzr-reviewer: #2110 merged as daaac8e; cleanup: removed /wt/m4tqzr-reviewer",
        to: "builder",
      },
    ])
    const refused = fakes({ cleanup, close: async () => ({ ok: false, out: "no pane" }) })
    await endMerged(URL, "daaac8e0000", input({ roster, sessions }), refused.deps)
    expect(cleaned).toEqual([`m4tqzr-reviewer ${URL}`])
  })
})

describe("reportArgv: the roster write that ends a row records why", () => {
  test.each([
    ["ended automatically: worker-prs-done", "worker-prs-done"],
    ["ended automatically: checker-nothing (head scored), with no live session", "checker-nothing"],
    ["ended automatically: #12 merged as daaac8e", "merged"],
  ])("%s ends the row with endReason %s, so a resume needs --force", (text, reason) => {
    expect(reportArgv("w1-worker", text).slice(2)).toEqual([
      "report",
      "w1-worker",
      text,
      `endReason=${reason}`,
      "status=ended",
    ])
  })
})

describe("an ended session's leftovers and the moves its end carried (#2407)", () => {
  test("leftoversOf names its scratch and scratchpad folders, its memory settings file and, on Linux alone, each temp folder spawn.sh made it, never a longer name's", () => {
    const tmp = [
      "playground-k3m9px-worker.AbC123",
      "playground-k3m9px-worker.Zz9",
      "playground-k3m9px-worker-x.Q1",
      "playground-k3m9px-worker2.Q2",
      "playground-builder.Z2",
    ]
    const entries = ["factory-settings-400k-memory-k3m9px-worker.json"]
    expect(leftoversOf("k3m9px-worker", "/d", entries, tmp, "darwin")).toEqual([
      "/d/scratch/k3m9px-worker",
      "/d/scratchpad/k3m9px-worker",
      "/d/factory-settings-400k-memory-k3m9px-worker.json",
    ])
    expect(leftoversOf("k3m9px-worker", "/d", entries, tmp, "linux")).toEqual([
      "/d/scratch/k3m9px-worker",
      "/d/scratchpad/k3m9px-worker",
      "/d/factory-settings-400k-memory-k3m9px-worker.json",
      "/tmp/playground-k3m9px-worker.AbC123",
      "/tmp/playground-k3m9px-worker.Zz9",
    ])
  })

  // #3506: every settings file spawn.sh builds for the session alone (safe-delete's SESSION_SETTINGS) goes with it, read from the data folder itself
  test("leftoversOf names each of the session's own settings files the data folder holds, a sandbox-tagged one included, and no other session's file or shared file (#3506)", () => {
    const data = realpathSync(mkdtempSync(join(tmpdir(), "leftovers-")))
    const own = [
      "factory-settings-400k-memory-k3m9px-worker.json",
      "factory-settings-glm-sandbox-400k-memory-k3m9px-worker.json",
      "factory-settings-manager-sandbox-400k-k3m9px-worker.json",
      "factory-settings-sandbox-closed-400k-k3m9px-worker.json",
    ]
    const others = [
      "factory-settings-400k.json",
      "factory-settings-400k-k3m9px-worker.json",
      "factory-settings-400k-memory-k3m9px-worker2.json",
      "factory-settings-400k-memory-x-k3m9px-worker.json",
      "factory-settings-sandbox-closed-400k.json",
      "factory-settings-sandbox-closed-400k-k3m9px-worker-x.json",
      "roster.json",
    ]
    for (const name of [...own, ...others]) writeFileSync(join(data, name), "{}")
    expect(
      leftoversOf("k3m9px-worker", data, readdirSync(data), [], "darwin").filter((path) =>
        basename(path).startsWith("factory-settings-"),
      ),
    ).toEqual(own.map((name) => join(data, name)))
  })

  test("leftoversOf reads no other session's memory file as its own: session memory-foo leaves foo's untagged memory file in place (#3506)", () => {
    const entries = ["factory-settings-400k-memory-foo.json"]
    expect(leftoversOf("memory-foo", "/d", entries, [], "darwin")).toEqual([
      "/d/scratch/memory-foo",
      "/d/scratchpad/memory-foo",
    ])
    expect(leftoversOf("foo", "/d", entries, [], "darwin")).toEqual([
      "/d/scratch/foo",
      "/d/scratchpad/foo",
      "/d/factory-settings-400k-memory-foo.json",
    ])
  })

  test("the sweep makes the moves an earlier end carried before it ends anyone", async () => {
    const line = { text: "Cleanup an earlier end carried: removed /x", to: "ops" }
    const { deps } = fakes({ carried: async () => [line] })
    expect(await sweep(input(), deps)).toEqual([line])
  })
})

describe("the record of carried moves outlives a restart and a damaged line (PG-4728)", () => {
  const item = (path: string, since?: number): Carried => ({
    path,
    reason: "k3m9px-worker ended",
    ...(since === undefined ? {} : { since }),
    who: "k3m9px-worker",
    worktree: false,
  })
  const record = (...lines: string[]) => {
    const file = join(realpathSync(mkdtempSync(join(tmpdir(), "carried-"))), "carried.jsonl")
    if (lines.length) writeFileSync(file, lines.map((line) => `${line}\n`).join(""))
    return file
  }
  // the items each drain was handed
  const drains = () => {
    const seen: Carried[][] = []
    return { drain: async (items: Carried[]) => (seen.push(items), []), seen }
  }

  test("a run that dies in the drain leaves its list for the next run, with the time each folder was first held, and the list written since goes the run after", async () => {
    const file = record(JSON.stringify(item("/a", 5)))
    await expect(
      takeCarried(file, async () => {
        throw new Error("killed")
      }),
    ).rejects.toThrow("killed")
    writeFileSync(file, `${JSON.stringify(item("/b", 9))}\n`)
    const { drain, seen } = drains()
    for (let run = 0; run < 3; run++) expect(await takeCarried(file, drain)).toEqual([])
    expect(seen).toEqual([[item("/a", 5)], [item("/b", 9)]])
    expect(readdirSync(dirname(file))).toEqual([])
  })

  // each row: whether the folder is in use at each of the three runs after the dead one
  test.each([
    ["free at once", [false, false, false]],
    ["in use for one more run", [true, false, false]],
    ["in use for two more runs", [true, true, false]],
  ])(
    "a folder both lists hold, as a run that dies after it carried it leaves them, moves once with one line: %s",
    async (_, inUse) => {
      const pad = join(
        realpathSync(mkdtempSync(join(tmpdir(), "both-"))),
        "scratchpad",
        "k3m9px-worker",
      )
      mkdirSync(pad, { recursive: true })
      const now = Date.now()
      const file = record(JSON.stringify(item(pad, now)))
      writeFileSync(`${file}.taking`, `${JSON.stringify(item(pad))}\n`)
      const moved: string[] = []
      const said: string[] = []
      for (const used of inUse) {
        const deps = {
          carry: async (it: Carried) => appendFileSync(file, `${JSON.stringify(it)}\n`),
          ended: async () => true,
          heldBy: () => (used ? "held by pid 4194305 (claude)" : null),
          rmOwn: async (path: string) => {
            moved.push(path)
            rmSync(path, { recursive: true })
            return { ok: true, out: "" }
          },
        } as unknown as CleanupDeps
        const lines = await takeCarried(file, (items) => drainCarried(items, deps))
        said.push(...lines.map((line) => line.text))
      }
      expect(moved).toEqual([pad])
      expect(said).toEqual([`Cleanup an earlier end carried: removed ${pad}`])
      expect(readdirSync(dirname(file))).toEqual([])
    },
  )

  test("a drain that cannot start leaves the list whole for the next run", async () => {
    const file = record(JSON.stringify(item("/a", 5)))
    expect(await takeCarried(file, async () => null)).toEqual([])
    const { drain, seen } = drains()
    await takeCarried(file, drain)
    expect(seen).toEqual([[item("/a", 5)]])
  })

  test("a folder the list holds twice is handed on once, by the time it was first held", async () => {
    const twice = [item("/a"), item("/a", 7), item("/a", 5), item("/a", 9), item("/a")]
    const { drain, seen } = drains()
    await takeCarried(record(...twice.map((it) => JSON.stringify(it))), drain)
    expect(seen).toEqual([[item("/a", 5)]])
  })

  test("each entry that does not read gives ops one line that holds it, and the rest go on", async () => {
    const whole = JSON.stringify(item("/a", 5))
    const bad = [
      whole.slice(0, -9),
      "null",
      JSON.stringify({ ...item("/b"), path: 1 }),
      JSON.stringify({ ...item("/c"), reason: 1 }),
      JSON.stringify({ ...item("/d"), who: 1 }),
      JSON.stringify({ ...item("/e"), since: "5" }),
    ]
    const { drain, seen } = drains()
    const lines = bad.map((line) => ({
      text: `Cleanup an earlier end carried: an entry does not read, so nothing tries it again: ${line}`,
      to: "ops",
    }))
    const said: Line[] = []
    const say = async (line: Line) => void said.push(line)
    expect(await takeCarried(record(...bad, whole), drain, say)).toEqual(lines)
    expect(said).toEqual(lines)
    expect(seen).toEqual([[item("/a", 5)]])
  })
})

// PG-4728: the beat's own wiring (the record, the roster, the process list and rm) on a data folder of its own
test("the live beat carries a folder a process names, or any while the live sessions cannot be read, leaves a parked and a live session's, and moves the first once it is free (PG-4728)", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "carried-live-")))
  const data = join(home, ".playground")
  // the job's own config folder, and the default one, where a session may be listed alone (PG-4744)
  const own = join(home, "own")
  const listed = [join(own, "sessions"), join(home, ".claude", "sessions")] as const
  mkdirSync(listed[1], { recursive: true })
  // a name of its own each run, since the process check reads it on every command line
  const run = crypto.randomUUID().slice(0, 6)
  const rows = { free: "ended", live: "ended", livedone: "done", parked: "parked" }
  const names = Object.keys(rows).map((key) => `${key}${run}-worker`)
  const pads = names.map((name) => join(data, "scratchpad", name))
  const [used] = pads as [string]
  for (const pad of pads) {
    mkdirSync(pad, { recursive: true })
    writeFileSync(join(pad, "brief.md"), "x\n")
  }
  const agents = Object.values(rows).map((status, i) => ({ name: names[i], status }))
  writeFileSync(join(data, "roster.json"), JSON.stringify({ agents }))
  const record = join(data, "ops", "tick", "auto-end-carried.jsonl")
  mkdirSync(dirname(record), { recursive: true })
  const entries = names.map((who, i) => ({
    path: pads[i],
    reason: `${who} ended`,
    who,
    worktree: false,
  }))
  writeFileSync(record, entries.map((entry) => `${JSON.stringify(entry)}\n`).join(""))
  const module = join(import.meta.dir, "../../../../scripts/ops/optimizer/auto_end.ts")
  const beat = async () => {
    const script = `const { liveDeps } = await import(${JSON.stringify(module)}); const said = []; const lines = await liveDeps("", async (line) => { said.push(line) }).carried(); console.log(JSON.stringify([lines, said]))`
    const child = Bun.spawn([process.execPath, "-e", script], {
      env: scratchEnv(home, { CLAUDE_CONFIG_DIR: own }),
      stderr: "pipe",
      stdout: "pipe",
    })
    const [out, err] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ])
    expect({ code: await child.exited, err }).toMatchObject({ code: 0 })
    const [lines, said] = JSON.parse(out.trim().split("\n").at(-1)!)
    expect(said).toEqual(lines)
    return lines
  }
  const left = async () =>
    (await Bun.file(record).text())
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l))
  const held = (list: typeof entries) => list.map((e) => ({ ...e, since: expect.any(Number) }))
  // no list in the job's own folder yet, so the beat cannot tell which sessions run
  expect(await beat()).toEqual([])
  expect(await left()).toEqual(held(entries.slice(0, 3)))
  mkdirSync(listed[0], { recursive: true })
  for (const [i, name] of names.slice(1, 3).entries())
    writeFileSync(join(listed[i]!, `${i}.json`), JSON.stringify({ name, pid: process.pid }))
  const reader = Bun.spawn(
    [process.execPath, "-e", "setTimeout(() => {}, 15_000)", join(used, "brief.md")],
    { cwd: home, env: scratchEnv(home) },
  )
  try {
    expect(await beat()).toEqual([])
    expect(await left()).toEqual(held(entries.slice(0, 1)))
  } finally {
    reader.kill()
    await reader.exited
  }
  expect(pads.map((pad) => existsSync(pad))).toEqual([true, true, true, true])
  // a machine with no list in the default folder reads the job's own alone
  rmSync(listed[1], { recursive: true })
  const [line, ...rest] = await beat()
  expect(line.to).toBe("ops")
  expect(line.text).toStartWith(
    `Cleanup an earlier end carried: removed ${used} (playground rm --restore `,
  )
  expect(rest).toEqual([])
  expect([...pads, record].map((path) => existsSync(path))).toEqual([
    false,
    true,
    true,
    true,
    false,
  ])
}, 60_000)

// PG-4744: a broken process list, on the job's own wiring and a data folder of its own
test("the job keeps a carried folder while the process list breaks off, and tells ops before the list of moves goes (PG-4744)", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "carried-job-")))
  const data = join(home, ".playground")
  const ops = join(data, "ops")
  const who = "k3m9px-worker"
  const pad = join(data, "scratchpad", who)
  const bin = join(home, "bin")
  for (const dir of [pad, join(ops, "tick"), join(home, ".claude", "sessions"), bin])
    mkdirSync(dir, { recursive: true })
  // it prints a first row, then ends by a signal
  writeFileSync(join(bin, "lsof"), "#!/bin/sh\nprintf 'p1\\nfcwd\\nn/\\n'\nkill -9 $$\n", {
    mode: 0o755,
  })
  writeFileSync(
    join(data, "roster.json"),
    JSON.stringify({ agents: [{ name: who, status: "ended" }] }),
  )
  const record = join(ops, "tick", "auto-end-carried.jsonl")
  const item = { path: pad, reason: `${who} ended`, who, worktree: false }
  writeFileSync(record, `${JSON.stringify(item)}\n`)
  const module = join(import.meta.dir, "../../../../packages/scripts/src/ops-tick/tick.ts")
  const script = `
    const { existsSync } = await import("node:fs")
    const { autoEnd } = await import(${JSON.stringify(module)})
    const sent = []
    const send = async (to, text) => sent.push({ listed: existsSync(${JSON.stringify(`${record}.taking`)}), text, to })
    await autoEnd()({ now: new Date(), ops: ${JSON.stringify(ops)}, send })
    console.log(JSON.stringify(sent))`
  const child = Bun.spawn([process.execPath, "-e", script], {
    env: scratchEnv(home, { PATH: `${bin}:${process.env.PATH}` }),
    stderr: "pipe",
    stdout: "pipe",
  })
  const [out, err] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  expect({ code: await child.exited, err }).toMatchObject({ code: 0 })
  expect(JSON.parse(out.trim().split("\n").at(-1)!)).toEqual([
    {
      listed: true,
      text: `Cleanup an earlier end carried: kept ${pad}: the processes' folders cannot be listed, so ${pad} stays`,
      to: "ops",
    },
  ])
  expect([pad, record, `${record}.taking`].map((path) => existsSync(path))).toEqual([
    true,
    false,
    false,
  ])
}, 60_000)

// PG-4744: off Linux the process list alone names who uses a temp folder
test("off Linux an ended session's leftover stays while the process list breaks off or names a process in it, and moves once none does (PG-4744)", async () => {
  const module = join(import.meta.dir, "../../../../scripts/ops/optimizer/auto_end.ts")
  const beat = async (cwd: string, end: string, pad = false) => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "carried-mac-")))
    const data = join(home, ".playground")
    const who = `t${crypto.randomUUID().slice(0, 5)}-worker`
    const temp = pad ? join(data, "scratchpad", who) : mkdtempSync(`/tmp/playground-${who}.`)
    const bin = join(home, "bin")
    for (const dir of [temp, join(data, "ops", "tick"), join(home, ".claude", "sessions"), bin])
      mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(bin, "lsof"),
      `#!/bin/sh\nprintf 'p1\\nfcwd\\nn%s\\n' '${cwd || temp}'\n${end}\n`,
      { mode: 0o755 },
    )
    writeFileSync(
      join(data, "roster.json"),
      JSON.stringify({ agents: [{ name: who, status: "ended" }] }),
    )
    writeFileSync(
      join(data, "ops", "tick", "auto-end-carried.jsonl"),
      `${JSON.stringify({ path: temp, reason: `${who} ended`, who, worktree: false })}\n`,
    )
    const script = `
      Object.defineProperty(process, "platform", { value: "darwin" })
      const { liveDeps } = await import(${JSON.stringify(module)})
      console.log(JSON.stringify(await liveDeps("").carried()))`
    const child = Bun.spawn([process.execPath, "-e", script], {
      env: scratchEnv(home, { PATH: `${bin}:${process.env.PATH}` }),
      stderr: "pipe",
      stdout: "pipe",
    })
    const [out, err] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ])
    const stays = existsSync(temp)
    rmSync(temp, { force: true, recursive: true })
    expect({ code: await child.exited, err }).toMatchObject({ code: 0 })
    const [line] = JSON.parse(out.trim().split("\n").at(-1)!)
    return { stays, text: line.text.replaceAll(temp, "<temp>") }
  }
  const [signal, failed, scratch, used, free] = await Promise.all([
    beat("", "kill -9 $$"),
    beat("", "echo 'lsof: no more files' >&2; exit 1"),
    beat("", "kill -9 $$", true),
    beat("", "exit 0"),
    beat("/", "exit 0"),
  ])
  const kept = "Cleanup an earlier end carried: kept <temp>: "
  const unread = { stays: true, text: `${kept}the processes' folders cannot be listed` }
  expect([signal, failed]).toEqual([unread, unread])
  expect(scratch).toEqual({ ...unread, text: `${unread.text}, so <temp> stays` })
  expect(used).toEqual({ stays: true, text: expect.stringContaining(`${kept}held by pid 1 (`) })
  expect(free).toEqual({
    stays: false,
    text: expect.stringContaining("Cleanup an earlier end carried: removed <temp> ("),
  })
}, 60_000)

test("endedRow reads a row that is ended or done, and no other status, name or text (PG-4728)", () => {
  const roster = (status: string) => JSON.stringify({ agents: [null, { name: "a", status }] })
  expect(["done", "ended"].map((status) => endedRow(roster(status), "a"))).toEqual([true, true])
  const others = ["closed", "merged", "parked", "paused", "starting", "waiting", "working"]
  expect(others.filter((status) => endedRow(roster(status), "a"))).toEqual([])
  expect(["", "{}", "[]"].filter((text) => endedRow(text, "a"))).toEqual([])
  expect(endedRow(roster("ended"), "b")).toBe(false)
})

test("scratchUse names a process that uses a folder in scratch/ or scratchpad/, and nothing for a free one, one elsewhere or a list that cannot be read (PG-4728)", () => {
  const data = realpathSync(mkdtempSync(join(tmpdir(), "use-")))
  const [pad, scratch, tmp] = ["scratchpad/a", "scratch/a", "tmp/a"].map((n) => join(data, n)) as [
    string,
    string,
    string,
  ]
  for (const dir of [pad, scratch, tmp]) mkdirSync(dir, { recursive: true })
  const reads = (path: string) => () => [
    { command: `claude ${path}/brief.md`, cwd: "/", pid: 4_194_305, ppid: 1, sockets: [] },
  ]
  expect(scratchUse(pad, data, reads(pad))).toContain("held by pid 4194305")
  expect(scratchUse(scratch, data, reads(scratch))).toContain("held by pid 4194305")
  expect(scratchUse(pad, data, reads(scratch))).toBeNull()
  expect(scratchUse(tmp, data, reads(tmp))).toBeNull()
  expect(scratchUse(pad, data, () => null)).toBeNull()
})

// #2407: a process still running in an ended session's leftover, an orphan that outlived it, keeps the leftover, named by its pid
describe("a leftover a live process holds stays (#2407)", () => {
  test.skipIf(process.platform !== "linux")(
    "procHoldersOf names a child whose working folder is inside, and one holding a file there open, and nothing for a folder no process holds",
    async () => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), "held-")))
      const [cwdHeld, fileHeld, free] = ["cwd", "file", "free"].map((n) => join(root, n)) as [
        string,
        string,
        string,
      ]
      for (const dir of [cwdHeld, fileHeld, free]) mkdirSync(dir)
      writeFileSync(join(fileHeld, "log"), "")
      const sleeper = Bun.spawn(["sleep", "30"], { cwd: cwdHeld })
      const tail = Bun.spawn(["tail", "-f", join(fileHeld, "log")], { cwd: root })
      try {
        await Bun.sleep(200)
        expect(procHoldersOf(cwdHeld)).toContainEqual({ command: "sleep", pid: sleeper.pid })
        expect(procHoldersOf(fileHeld)).toContainEqual({ command: "tail", pid: tail.pid })
        expect(procHoldersOf(free)).toEqual([])
        expect(procHoldersOf(join(root, "gone"))).toEqual([])
      } finally {
        sleeper.kill()
        tail.kill()
      }
    },
  )
})
