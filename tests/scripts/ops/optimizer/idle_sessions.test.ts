import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { costOf } from "../../../../api/hono/src/lib/usage/prices"
import {
  branchUnmergedLive,
  collect,
  formatRow,
  formatTotal,
  liveInput,
  liveSessions,
  type PrState,
  prStateLive,
  type RegistryEntry,
  restoreWaitingIn,
  resumeNames,
  type Row,
  spend,
} from "../../../../scripts/ops/optimizer/idle_sessions"

const NOW = 1_760_700_000

type Deps = Parameters<typeof collect>[0]

const emptyDir = () => mkdtempSync(join(tmpdir(), "idle-sessions-"))

const entry = (over: Partial<RegistryEntry> = {}): RegistryEntry => ({
  name: "reviewer-quiet-copy",
  pid: 4242,
  sessionId: "sess-quiet-copy",
  status: "idle",
  statusUpdatedAt: (NOW - 45 * 60) * 1000,
  ...over,
})

const deps = (over: Partial<Deps> = {}): Deps => ({
  hours: 1,
  now: NOW,
  prState: async () => null,
  projectsDir: emptyDir(),
  roster: {},
  sessions: {},
  workerPrs: async () => [],
  ...over,
})

const whys = (rows: Row[]) => rows.map((r) => r.why)

// issue 4345: a row's branch is unmerged while it exists here and no merged PR has it as its head
describe("branchUnmergedLive", () => {
  const repo = () => {
    const dir = emptyDir()
    const git = (...args: string[]) =>
      Bun.spawnSync([
        "git",
        "-C",
        dir,
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@localhost",
        ...args,
      ])
    git("init", "-q")
    git("commit", "-q", "--allow-empty", "-m", "a")
    git("branch", "pg-2100-next")
    git("remote", "add", "origin", "https://github.com/acme/app.git")
    return dir
  }
  const pulls = (merged: boolean) => async () => [
    { merged_at: merged ? "2026-10-01T00:00:00Z" : null },
  ]

  test("an existing branch with no merged PR is unmerged; a merged one and a missing one are not", async () => {
    const cwd = repo()
    expect(await branchUnmergedLive(cwd, "acme/app", "pg-2100-next", pulls(false))).toBe(true)
    expect(await branchUnmergedLive(cwd, "acme/app", "pg-2100-next", pulls(true))).toBe(false)
    expect(await branchUnmergedLive(cwd, "acme/app", "pg-9-gone", pulls(false))).toBe(false)
  })

  test("a folder that is gone, not a checkout or of another repo says nothing about the branch", async () => {
    for (const cwd of [undefined, join(emptyDir(), "gone"), emptyDir(), repo()]) {
      const other = cwd ? "acme/other" : "acme/app"
      expect(await branchUnmergedLive(cwd, other, "pg-9-gone", pulls(false))).toBe(true)
      expect(await branchUnmergedLive(cwd, other, "pg-9-gone", pulls(true))).toBe(false)
    }
    expect(await branchUnmergedLive(repo(), null, "pg-2100-next", pulls(true))).toBe(true)
  })

  test("liveInput reads the worker's session folder and roster row for it", async () => {
    const cwd = repo()
    const config = emptyDir()
    const data = emptyDir()
    await Bun.write(
      join(config, "sessions", "1.json"),
      JSON.stringify({ cwd, name: "q6dmtb-worker", pid: process.pid }),
    )
    await Bun.write(join(data, "roster.json"), JSON.stringify({ agents: [] }))
    const env = { CLAUDE_CONFIG_DIR: config, PLAYGROUND_DATA_DIR: data }
    const before = Object.keys(env).map((k) => [k, process.env[k]] as const)
    Object.assign(process.env, env)
    try {
      const asked: string[] = []
      const { branchUnmerged } = await liveInput(1, NOW, async (path) => {
        asked.push(path)
        return []
      })
      expect(await branchUnmerged!("q6dmtb-worker", "pg-2100-next")).toBe(true)
      expect(asked).toEqual(["repos/acme/app/pulls?head=acme:pg-2100-next&state=all"])
    } finally {
      for (const [k, v] of before) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
    }
  })

  test("an unreadable PR list keeps the branch unmerged", async () => {
    expect(await branchUnmergedLive(repo(), "acme/app", "pg-2100-next", async () => null)).toBe(
      true,
    )
  })
})

describe("liveSessions", () => {
  const folder = (files: Record<string, string>) => {
    const dir = emptyDir()
    for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, file), text)
    return dir
  }
  const entry = (name: string, pid: number) => JSON.stringify({ name, pid })
  // past Linux's highest pid
  const GONE = 4_194_305
  const names = async (dir: string, strict?: boolean) =>
    Object.keys(await liveSessions(dir, strict))

  test("strict reads the running sessions, past the damaged entry and the one with no name of those that have gone", async () => {
    const dir = folder({
      [`${GONE + 1}.json`]: JSON.stringify({ pid: GONE + 1 }),
      "1.json": entry("a", process.pid),
      "2.json": entry("b", GONE),
      [`${GONE}.json`]: "{",
    })
    expect(await names(dir, true)).toEqual(["a"])
  })

  test("a folder that is gone and the entry of a running process that is damaged or has no name throw when strict alone", async () => {
    const gone = join(emptyDir(), "gone")
    const damaged = folder({ "1.json": entry("a", process.pid), [`${process.pid}.json`]: "{" })
    const unnamed = folder({
      "1.json": entry("a", process.pid),
      [`${process.pid}.json`]: JSON.stringify({ pid: process.pid }),
    })
    for (const [dir, read] of [
      [gone, []],
      [unnamed, ["a"]],
      [damaged, ["a"]],
    ] as const) {
      expect(await names(dir)).toEqual([...read])
      await expect(liveSessions(dir, true)).rejects.toThrow()
    }
  })
})

describe("collect: live sessions with nothing to do", () => {
  test("a busy session is never listed", async () => {
    const rows = await collect(
      deps({
        roster: { "reviewer-quiet-copy": { name: "reviewer-quiet-copy", status: "ended" } },
        sessions: { "reviewer-quiet-copy": entry({ status: "busy" }) },
      }),
    )
    expect(rows).toEqual([])
  })

  test("a session quiet under 10 minutes is never listed", async () => {
    const rows = await collect(
      deps({
        roster: { "reviewer-quiet-copy": { name: "reviewer-quiet-copy", status: "ended" } },
        sessions: {
          "reviewer-quiet-copy": entry({ statusUpdatedAt: (NOW - 9 * 60) * 1000 }),
        },
      }),
    )
    expect(rows).toEqual([])
  })

  test("checker-worker-gone: listed when the worker has no live session, kept when it has", async () => {
    const roster = { "reviewer-lust-7": { name: "reviewer-lust-7", worker: "worker-lust" } }
    const reviewer = entry({ name: "reviewer-lust-7", sessionId: "sess-r7" })
    const gone = await collect(deps({ roster, sessions: { "reviewer-lust-7": reviewer } }))
    expect(whys(gone)).toEqual([["checker-worker-gone (worker-lust)"]])

    const kept = await collect(
      deps({
        roster,
        sessions: { "reviewer-lust-7": reviewer, "worker-lust": entry({ name: "worker-lust" }) },
      }),
    )
    expect(kept).toEqual([])

    // the py's semantics: a live worker- name that merely starts with the worker's keeps it
    const prefix = await collect(
      deps({
        roster,
        sessions: {
          "reviewer-lust-7": reviewer,
          "worker-lust-2": entry({ name: "worker-lust-2" }),
        },
      }),
    )
    expect(prefix).toEqual([])
  })

  // #1932: a checker scoring an extension item holds an item and no pr, and is still ended once its worker has gone
  test("checker-worker-gone: listed for a row holding an item as for one holding a pr", async () => {
    const reviewer = entry({ name: "reviewer-lust-7", sessionId: "sess-r7" })
    for (const row of [
      { item: "acme/script/start-up", prs: ["acme/script/start-up"] },
      { pr: "https://github.com/o/r/pull/7", prs: ["https://github.com/o/r/pull/7"] },
    ]) {
      const roster = {
        "reviewer-lust-7": { name: "reviewer-lust-7", worker: "worker-lust", ...row },
      }
      const gone = await collect(deps({ roster, sessions: { "reviewer-lust-7": reviewer } }))
      expect(whys(gone)).toEqual([["checker-worker-gone (worker-lust)"]])
    }
  })

  // #1738: the row's worker names one PR's worker; an open PR of a live worker keeps the reviewer on.
  test("checker-worker-gone: kept while an open PR on its prs list has a live worker, listed when that worker is gone too", async () => {
    const OPEN = "https://github.com/o/r/pull/2130"
    const open = { head: "ccc3333", state: "open", verdicts: [] }
    const prState = async (url: string) => (url === OPEN ? open : null)
    const roster = {
      "b4w2k8-reviewer": {
        kind: "reviewer",
        name: "b4w2k8-reviewer",
        prs: [OPEN],
        worker: "a3f9d1-worker",
      },
      "c5e7g2-worker": { kind: "worker", name: "c5e7g2-worker", pr: OPEN },
    }
    const reviewer = entry({ name: "b4w2k8-reviewer" })

    // the row's worker is gone, and the open PR belongs to another worker whose session is live
    const kept = await collect(
      deps({
        prState,
        roster,
        sessions: {
          "b4w2k8-reviewer": reviewer,
          "c5e7g2-worker": entry({ name: "c5e7g2-worker" }),
        },
        workerPrs: async (name) => (name === "c5e7g2-worker" ? [OPEN] : []),
      }),
    )
    expect(kept).toEqual([])

    // every open PR of a gone worker still ends the reviewer
    const goneOwner = await collect(
      deps({
        prState,
        roster,
        sessions: { "b4w2k8-reviewer": reviewer },
        workerPrs: async (name) => (name === "c5e7g2-worker" ? [OPEN] : []),
      }),
    )
    expect(whys(goneOwner)).toEqual([["checker-worker-gone (a3f9d1-worker)"]])
  })

  // most live workers carry no roster pr: a live worker's own PRs, its roster pr and open branch PRs among them, keep the checker on
  test("checker-worker-gone: kept while an open PR on its prs list is a live worker's open branch PR, its row holding no pr", async () => {
    const OPEN = "https://github.com/o/r/pull/2131"
    const prState = async (url: string) =>
      url === OPEN ? { head: "ddd4444", state: "open", verdicts: [] } : null
    const roster = {
      "e6h8j3-reviewer": {
        kind: "reviewer",
        name: "e6h8j3-reviewer",
        prs: [OPEN],
        worker: "b4w2k8-worker",
      },
      "f7k9l4-worker": { kind: "worker", name: "f7k9l4-worker" },
    }
    const kept = await collect(
      deps({
        prState,
        roster,
        sessions: {
          "e6h8j3-reviewer": entry({ name: "e6h8j3-reviewer" }),
          "f7k9l4-worker": entry({ name: "f7k9l4-worker" }),
        },
        workerPrs: async (name) => (name === "f7k9l4-worker" ? [OPEN] : []),
      }),
    )
    expect(kept).toEqual([])
  })

  // a checker with no open PR reads no live worker's PRs at all
  test("checker-worker-gone: a checker whose PRs are all done reads no live worker's PRs", async () => {
    const MERGED = "https://github.com/o/r/pull/2131"
    let reads = 0
    const rows = await collect(
      deps({
        prState: async () => ({ head: "ddd4444", state: "merged", verdicts: [] }),
        roster: {
          "e6h8j3-reviewer": {
            kind: "reviewer",
            name: "e6h8j3-reviewer",
            prs: [MERGED],
            worker: "b4w2k8-worker",
          },
          "f7k9l4-worker": { kind: "worker", name: "f7k9l4-worker" },
        },
        sessions: {
          "e6h8j3-reviewer": entry({ name: "e6h8j3-reviewer" }),
          // busy, so collect skips its own row and the count holds servesLiveWorker's reads alone
          "f7k9l4-worker": entry({ name: "f7k9l4-worker", status: "busy" }),
        },
        workerPrs: async (name) => {
          if (name === "f7k9l4-worker") reads++
          return [MERGED]
        },
      }),
    )
    expect(whys(rows)).toEqual([
      ["checker-worker-gone (b4w2k8-worker)", "checker-pr-done (merged)"],
    ])
    expect(reads).toBe(0)
  })

  // the reads wait for the gone worker and cost one GitHub read per live worker, whatever the open PR count
  test("checker-worker-gone: servesLiveWorker reads each live worker's PRs once per call", async () => {
    const OPEN = "https://github.com/o/r/pull/2131"
    const OTHER = "https://github.com/o/r/pull/2133"
    let reads = 0
    const rows = await collect(
      deps({
        prState: async () => ({ head: "ddd4444", state: "open", verdicts: [] }),
        roster: {
          "e6h8j3-reviewer": {
            kind: "reviewer",
            name: "e6h8j3-reviewer",
            prs: [OPEN, OTHER],
            worker: "b4w2k8-worker",
          },
          "f7k9l4-worker": { kind: "worker", name: "f7k9l4-worker" },
        },
        sessions: {
          "e6h8j3-reviewer": entry({ name: "e6h8j3-reviewer" }),
          // busy, so collect skips its own row and the count holds servesLiveWorker's reads alone
          "f7k9l4-worker": entry({ name: "f7k9l4-worker", status: "busy" }),
        },
        workerPrs: async (name) => {
          if (name === "f7k9l4-worker") reads++
          return [OTHER]
        },
      }),
    )
    expect(rows).toEqual([])
    expect(reads).toBe(1)
  })

  test("checker-worker-gone: a live worker does not keep a checker whose PR to it is closed or merged", async () => {
    const DONE = "https://github.com/o/r/pull/2131"
    const roster = {
      "e6h8j3-reviewer": {
        kind: "reviewer",
        name: "e6h8j3-reviewer",
        prs: [DONE],
        worker: "b4w2k8-worker",
      },
      "f7k9l4-worker": { kind: "worker", name: "f7k9l4-worker" },
    }
    for (const [how, state] of [
      ["closed", "closed"],
      ["merged", "merged"],
    ] as const) {
      const rows = await collect(
        deps({
          prState: async (url) => (url === DONE ? { head: "ddd4444", state, verdicts: [] } : null),
          roster,
          sessions: {
            "e6h8j3-reviewer": entry({ name: "e6h8j3-reviewer" }),
            "f7k9l4-worker": entry({ name: "f7k9l4-worker" }),
          },
          workerPrs: async (name) => (name === "f7k9l4-worker" ? [DONE] : []),
        }),
      )
      expect(whys(rows)).toEqual([
        ["checker-worker-gone (b4w2k8-worker)", `checker-pr-done (${how})`],
      ])
    }
  })

  // a checker is known by its roster kind, so a name with no role prefix still is one.
  test("a checker by its roster kind is flagged like one by its name; another kind is not a checker", async () => {
    const roster = {
      "k3v9q2-reviewer": { kind: "reviewer", name: "k3v9q2-reviewer", worker: "x7mh4d-worker" },
    }
    const reviewer = entry({ name: "k3v9q2-reviewer", sessionId: "sess-k3" })
    const gone = await collect(deps({ roster, sessions: { "k3v9q2-reviewer": reviewer } }))
    expect(whys(gone)).toEqual([["checker-worker-gone (x7mh4d-worker)"]])
    const kept = await collect(
      deps({
        roster,
        sessions: {
          "k3v9q2-reviewer": reviewer,
          "x7mh4d-worker": entry({ name: "x7mh4d-worker" }),
        },
      }),
    )
    expect(kept).toEqual([])
    const notChecker = await collect(
      deps({
        roster: { "reviewer-odd": { kind: "worker", name: "reviewer-odd" } },
        sessions: { "reviewer-odd": entry({ name: "reviewer-odd" }) },
      }),
    )
    expect(notChecker).toEqual([])
    // an id name carries no sin, so a checker with no roster link names no worker-reviewer
    const unlinked = await collect(
      deps({ sessions: { "k3v9q2-reviewer": entry({ name: "k3v9q2-reviewer" }) } }),
    )
    expect(unlinked).toEqual([])
  })

  // #2614: after a power cut the load gate held two workers' resumes, so they had no live session yet and their reviewers were ended as gone
  test("checker-worker-gone: kept while its worker comes back, its roster row live with a resume record or printed waiting by the latest restore", async () => {
    const roster = (status: string) => ({
      "k3v9q2-reviewer": { kind: "reviewer", name: "k3v9q2-reviewer", worker: "x7mh4d-worker" },
      "x7mh4d-worker": { kind: "worker", name: "x7mh4d-worker", status },
    })
    const sessions = { "k3v9q2-reviewer": entry({ name: "k3v9q2-reviewer", sessionId: "sess-k3" }) }
    const named = new Set(["x7mh4d-worker"])
    const gone = [["checker-worker-gone (x7mh4d-worker)"]]
    expect(await collect(deps({ resumable: named, roster: roster("working"), sessions }))).toEqual(
      [],
    )
    expect(
      await collect(deps({ restoreWaiting: named, roster: roster("waiting"), sessions })),
    ).toEqual([])
    expect(whys(await collect(deps({ roster: roster("working"), sessions })))).toEqual(gone)
    for (const status of ["done", "ended", "parked"]) {
      expect(
        whys(await collect(deps({ resumable: named, roster: roster(status), sessions }))),
      ).toEqual(gone)
      expect(
        whys(await collect(deps({ restoreWaiting: named, roster: roster(status), sessions }))),
      ).toEqual(gone)
    }
  })

  // #2704: a reaper beat between the lead's hand-off and the next review never ends a queue reviewer; one of its own open PRs still active keeps it on, even with the row's worker paused and no live session
  test("checker-worker-gone: kept while one of its open PRs was active under the last day, the row's worker paused and no live session", async () => {
    const OPEN = "https://github.com/o/r/pull/2140"
    const recent = new Date((NOW - 60 * 60) * 1000).toISOString()
    const prState = async (url: string) =>
      url === OPEN ? { head: "eee5555", state: "open", updatedAt: recent, verdicts: [] } : null
    const rows = await collect(
      deps({
        prState,
        roster: {
          "a1b2c3-reviewer": {
            kind: "reviewer",
            name: "a1b2c3-reviewer",
            prs: [OPEN],
            worker: "a1b2c3-worker",
          },
          "a1b2c3-worker": { kind: "worker", name: "a1b2c3-worker", status: "paused" },
        },
        sessions: { "a1b2c3-reviewer": entry({ name: "a1b2c3-reviewer", sessionId: "sess-a1" }) },
      }),
    )
    expect(rows).toEqual([])
  })

  // #2704: an open PR last active over the day ago is no activity, so the reaper ends the queue reviewer even with the row's worker paused and no live session
  test("checker-worker-gone: ended when one of its open PRs was last active over the last day, the row's worker paused and no live session", async () => {
    const OPEN = "https://github.com/o/r/pull/2141"
    const stale = new Date((NOW - 2 * 24 * 3600) * 1000).toISOString()
    const prState = async (url: string) =>
      url === OPEN ? { head: "eee6666", state: "open", updatedAt: stale, verdicts: [] } : null
    const rows = await collect(
      deps({
        prState,
        roster: {
          "a1b2c4-reviewer": {
            kind: "reviewer",
            name: "a1b2c4-reviewer",
            prs: [OPEN],
            worker: "a1b2c4-worker",
          },
          "a1b2c4-worker": { kind: "worker", name: "a1b2c4-worker", status: "paused" },
        },
        sessions: { "a1b2c4-reviewer": entry({ name: "a1b2c4-reviewer", sessionId: "sess-b1" }) },
      }),
    )
    expect(whys(rows)).toEqual([["checker-worker-gone (a1b2c4-worker)"]])
  })

  test("checker-worker-gone: a PR only its transcript links keeps no checker, however active", async () => {
    const LINKED = "https://github.com/o/r/pull/2142"
    const recent = new Date((NOW - 60 * 60) * 1000).toISOString()
    const prState = async (url: string) =>
      url === LINKED ? { head: "eee7777", state: "open", updatedAt: recent, verdicts: [] } : null
    const rows = await collect(
      deps({
        linkedPrs: async () => [LINKED],
        prState,
        roster: {
          "a1b2c5-reviewer": { kind: "reviewer", name: "a1b2c5-reviewer", worker: "a1b2c5-worker" },
          "a1b2c5-worker": { kind: "worker", name: "a1b2c5-worker", status: "paused" },
        },
        sessions: { "a1b2c5-reviewer": entry({ name: "a1b2c5-reviewer", sessionId: "sess-c1" }) },
      }),
    )
    expect(whys(rows)).toEqual([["checker-worker-gone (a1b2c5-worker)"]])
  })

  test("checker-pr-done: one merged PR flags, and so do two closed ones", async () => {
    const sessions = {
      "tester-bright-lark": entry({ name: "tester-bright-lark", sessionId: "sess-t" }),
      "worker-bright-lark": entry({ name: "worker-bright-lark" }),
    }
    const merged = await collect(
      deps({
        prState: async () => ({ head: "abc1234", state: "merged", verdicts: [] }),
        sessions,
        workerPrs: async (name) =>
          name.startsWith("tester-") ? ["https://github.com/o/r/pull/1"] : [],
      }),
    )
    expect(whys(merged)).toEqual([["checker-pr-done (merged)"]])

    const closed = await collect(
      deps({
        prState: async () => ({ head: "abc1234", state: "closed", verdicts: [] }),
        sessions,
        workerPrs: async (name) =>
          name.startsWith("tester-")
            ? ["https://github.com/o/r/pull/1", "https://github.com/o/r/pull/2"]
            : [],
      }),
    )
    expect(whys(closed)).toEqual([["checker-pr-done (closed)"]])
  })

  // #3720: a checker's own PRs decide checker-pr-done; its worker's other open PRs do not hold it
  describe("checker-pr-done reads the checker's own PRs alone", () => {
    const own = "https://github.com/o/r/pull/11"
    const next = "https://github.com/o/r/pull/12"
    const roster = (prs: string[]) => ({
      "k3m9qa-reviewer": {
        kind: "reviewer",
        name: "k3m9qa-reviewer",
        pr: prs[0],
        prs,
        worker: "k3m9qa-worker",
      },
      "k3m9qa-worker": { kind: "worker", name: "k3m9qa-worker", pr: next },
    })
    const sessions = {
      "k3m9qa-reviewer": entry({ name: "k3m9qa-reviewer", sessionId: "sess-k3r" }),
      "k3m9qa-worker": entry({ name: "k3m9qa-worker", sessionId: "sess-k3w" }),
    }
    const prState = async (url: string): Promise<PrState> =>
      url === own
        ? {
            head: "aaa1111",
            mergeSha: "c0ffee1234",
            mergedAt: "2026-11-01T00:10:00Z",
            state: "merged",
            verdicts: [],
          }
        : { head: "bbb2222", state: "open", verdicts: [] }

    test("ends once its own PR merged, while its worker holds another open PR", async () => {
      const rows = await collect(
        deps({
          prState,
          roster: roster([own]),
          sessions,
          workerPrs: async (name) =>
            name === "k3m9qa-worker" ? [next] : name === "k3m9qa-reviewer" ? [own] : [],
        }),
      )
      expect(rows.map((r) => [r.name, r.why, r.donePr, r.sha])).toEqual([
        ["k3m9qa-reviewer", ["checker-pr-done (merged)"], "11", "c0ffee1234"],
      ])
    })

    test("stays live while one of its own PRs is still open", async () => {
      const third = "https://github.com/o/r/pull/13"
      const rows = await collect(
        deps({
          prState,
          roster: roster([own, third]),
          sessions,
          workerPrs: async (name) =>
            name === "k3m9qa-worker" ? [next] : name === "k3m9qa-reviewer" ? [own] : [],
        }),
      )
      expect(rows).toEqual([])
    })
  })

  // #1762: the PR that closed last names the how; an older merged PR on the list does not
  test("checker-pr-done: the how reads from the PR that closed last, not from an older merged one", async () => {
    const sessions = {
      "tester-mild-cove": entry({ name: "tester-mild-cove", sessionId: "sess-mc" }),
      "worker-mild-cove": entry({ name: "worker-mild-cove" }),
    }
    const rows = await collect(
      deps({
        prState: async (url) =>
          url.endsWith("/1")
            ? {
                head: "aaa1111",
                mergeSha: "meeeee1000",
                mergedAt: "2026-11-01T00:10:00Z",
                state: "merged",
                verdicts: [],
              }
            : {
                closedAt: "2026-11-01T03:00:00Z",
                head: "bbb2222",
                state: "closed",
                verdicts: [],
              },
        sessions,
        workerPrs: async (name) =>
          name.startsWith("tester-")
            ? ["https://github.com/o/r/pull/1", "https://github.com/o/r/pull/2"]
            : [],
      }),
    )
    expect(whys(rows)).toEqual([["checker-pr-done (closed)"]])
  })

  test("checker-nothing: the head scored lists at 10+ quiet minutes, not at 9", async () => {
    const base = {
      prState: async (): Promise<PrState> => ({
        head: "abc1234567890",
        state: "open",
        verdicts: [{ at: "abc1234", gate: "review" }],
      }),
      sessions: {
        "reviewer-held-gate": entry({ name: "reviewer-held-gate", sessionId: "sess-h" }),
        "worker-held-gate": entry({ name: "worker-held-gate" }),
      },
      workerPrs: async () => ["https://github.com/o/r/pull/9"],
    }
    const listed = await collect(deps(base))
    expect(whys(listed)).toEqual([["checker-nothing (head scored)"]])

    const fresh = await collect(
      deps({
        ...base,
        sessions: {
          "reviewer-held-gate": entry({
            name: "reviewer-held-gate",
            sessionId: "sess-h",
            statusUpdatedAt: (NOW - 9 * 60) * 1000,
          }),
          "worker-held-gate": entry({ name: "worker-held-gate" }),
        },
      }),
    )
    expect(fresh).toEqual([])
  })

  // PG-4489: a reviewer stayed open 129 minutes because its worker had other open PRs
  const checking = (name: string, own: PrState, over: Partial<RegistryEntry> = {}) => {
    const mine = "https://github.com/o/r/pull/1"
    const others = "https://github.com/o/r/pull/2"
    const kind = name.split("-")[1]!
    return collect(
      deps({
        prState: async (url) =>
          url === mine ? own : { head: "bbb2222999", state: "open", verdicts: [] },
        roster: { [name]: { name, kind, prs: [mine], worker: "m5pp68-worker" } },
        sessions: {
          [name]: entry({
            name,
            sessionId: "sess-c",
            statusUpdatedAt: (NOW - 10 * 60) * 1000,
            ...over,
          }),
          "m5pp68-worker": entry({ name: "m5pp68-worker" }),
        },
        workerPrs: async (w) => (w === "m5pp68-worker" ? [mine, others] : []),
      }),
    ).then((rows) =>
      rows
        .filter((r) => r.name === name)
        .flatMap((r) => {
          expect(r.prs).toEqual([mine])
          return r.why
        }),
    )
  }
  const open = (gate?: "review" | "tester"): PrState => ({
    head: "abc1234567890",
    state: "open",
    verdicts: gate ? [{ at: "abc1234", gate, pass: gate === "tester" || undefined }] : [],
  })

  test("a checker's own scored head ends it whatever its worker's other PRs hold, a reviewer and a tester alike", async () => {
    expect(await checking("k1-reviewer", open("review"))).toEqual(["checker-nothing (head scored)"])
    expect(await checking("k1-tester", open("tester"))).toEqual(["checker-nothing (head scored)"])
    // a waiting command left in the background is no work
    expect(await checking("k1-reviewer", open("review"), { status: "shell" })).toEqual([
      "checker-nothing (head scored)",
    ])
  })

  test("a tester whose PASS is on an older head than the PR's newest stays", async () => {
    const pushed = { ...open("tester"), head: "ccc3333999" }
    expect(await checking("k1-tester", pushed)).toEqual([])
  })

  test("a tester's FAIL at the head keeps it, and a later PASS there ends it", async () => {
    const fail = { at: "abc1234", gate: "tester" as const, pass: false }
    const failed = { ...open(), verdicts: [fail] }
    expect(await checking("k1-tester", failed)).toEqual([])
    const passed = { ...open(), verdicts: [fail, { ...fail, pass: true }] }
    expect(await checking("k1-tester", passed)).toEqual(["checker-nothing (head scored)"])
    const after = { ...open(), verdicts: [{ ...fail, pass: true }, fail] }
    expect(await checking("k1-tester", after)).toEqual([])
  })

  test("a checker in the middle of a round stays", async () => {
    expect(await checking("k1-reviewer", open("review"), { status: "busy" })).toEqual([])
    expect(await checking("k1-tester", open("tester"), { status: "busy" })).toEqual([])
  })

  test("a checker with a head it has not scored stays", async () => {
    expect(await checking("k1-reviewer", open())).toEqual([])
    expect(await checking("k1-reviewer", open("tester"))).toEqual([])
    expect(await checking("k1-tester", open("review"))).toEqual([])
    const moved = { ...open("review"), head: "ccc3333999" }
    expect(await checking("k1-reviewer", moved)).toEqual([])
  })

  // PG-4704: auto-end closed a tester whose row held an ETA 27 minutes ahead, in the middle of a count it ran after its verdict
  describe("a checker's ETA on its row", () => {
    const iso = (minutes: number) => new Date((NOW + minutes * 60) * 1000).toISOString()
    const mine = "https://github.com/o/r/pull/1"
    const ends = async (name: string, own: PrState, eta?: string, live = true, quiet = 45) =>
      whys(
        await collect(
          deps({
            prState: async () => own,
            roster: {
              [name]: { eta, kind: name.slice(3), name, prs: [mine], worker: "m5pp68-worker" },
            },
            sessions: {
              [name]: entry({
                name,
                sessionId: "sess-e",
                statusUpdatedAt: (NOW - quiet * 60) * 1000,
              }),
              ...(live ? { "m5pp68-worker": entry({ name: "m5pp68-worker" }) } : {}),
            },
          }),
        ),
      )
    // none, cleared, passed, now, and no time at all
    const over = [undefined, "", iso(-1), iso(0), "<ETA>"]

    for (const [name, gate] of [
      ["k1-reviewer", "review"],
      ["k1-tester", "tester"],
    ] as const) {
      test(`${name}: an ETA ahead keeps it on a scored head, and any other ends it`, async () => {
        expect(await ends(name, open(gate), iso(1))).toEqual([])
        for (const eta of over)
          expect(await ends(name, open(gate), eta)).toEqual([["checker-nothing (head scored)"]])
      })

      test(`${name}: an ETA ahead keeps it once its worker is gone, and any other ends it`, async () => {
        expect(await ends(name, open(), iso(1), false)).toEqual([])
        for (const eta of over)
          expect(await ends(name, open(), eta, false)).toEqual([
            ["checker-worker-gone (m5pp68-worker)"],
          ])
      })

      test(`${name}: an ETA keeps it 2 hours past its verdict at the most`, async () => {
        const said = (minutes: number): PrState => ({
          ...open(gate),
          verdicts: [{ ...open(gate).verdicts[0]!, posted: iso(-minutes) }],
        })
        const day = iso(24 * 60)
        for (const live of [true, false]) {
          expect(await ends(name, said(119), day, live)).toEqual([])
          expect(await ends(name, said(120), day, live)).toHaveLength(1)
        }
        // quiet for longer than its verdict is old, as when a run waits on the comment
        expect(await ends(name, said(119), day, true, 180)).toEqual([])
      })

      test(`${name}: with no verdict of its own at the head, the 2 hours run from when it went quiet`, async () => {
        const day = iso(24 * 60)
        const old = { ...open(gate).verdicts[0]!, posted: iso(-180) }
        const other = gate === "review" ? ("tester" as const) : ("review" as const)
        for (const verdicts of [[], [{ ...old, at: "fff9999" }], [{ ...old, gate: other }]]) {
          const own = { ...open(), verdicts }
          expect(await ends(name, own, day, false, 119)).toEqual([])
          expect(await ends(name, own, day, false, 120)).toHaveLength(1)
        }
      })

      test(`${name}: its PRs all merged or closed end it, an ETA ahead or not`, async () => {
        for (const state of ["merged", "closed"])
          expect(await ends(name, { ...open(), state }, iso(1))).toEqual([
            [`checker-pr-done (${state})`],
          ])
      })
    }
  })

  test("a checker's 2 hours run from its newest verdict, over its own PRs alone", async () => {
    const iso = (minutes: number) => new Date((NOW + minutes * 60) * 1000).toISOString()
    const pr = (n: number) => `https://github.com/o/r/pull/${n}`
    const kept = async (own: number[]) => {
      const rows = await collect(
        deps({
          // #1 was scored 3 hours ago and #2 an hour ago
          prState: async (url) => ({
            head: "abc1234567890",
            state: "open",
            verdicts: [{ at: "abc1234", gate: "review", posted: iso(url === pr(1) ? -180 : -60) }],
          }),
          roster: {
            "k1-reviewer": {
              eta: iso(60),
              kind: "reviewer",
              name: "k1-reviewer",
              prs: own.map(pr),
              worker: "m5pp68-worker",
            },
          },
          sessions: {
            "k1-reviewer": entry({ name: "k1-reviewer", sessionId: "sess-n" }),
            "m5pp68-worker": entry({ name: "m5pp68-worker" }),
          },
          workerPrs: async (w) => (w === "m5pp68-worker" ? [pr(1), pr(2)] : []),
        }),
      )
      return !rows.some((row) => row.name === "k1-reviewer")
    }
    expect(await kept([1, 2])).toBe(true)
    expect(await kept([2, 1])).toBe(true)
    expect(await kept([1])).toBe(false)
  })

  test("two PRs, one scored and one unscored, keep the checker off the list (Merritt's case)", async () => {
    const rows = await collect(
      deps({
        prState: async (url) =>
          url.endsWith("/1")
            ? {
                head: "abc1234567890",
                state: "open",
                verdicts: [{ at: "abc1234", gate: "review" }],
              }
            : { head: "bbb2222999", state: "open", verdicts: [] },
        sessions: {
          "reviewer-sure-note": entry({ name: "reviewer-sure-note", sessionId: "sess-sn" }),
          "worker-sure-note": entry({ name: "worker-sure-note" }),
        },
        workerPrs: async () => ["https://github.com/o/r/pull/1", "https://github.com/o/r/pull/2"],
      }),
    )
    expect(rows).toEqual([])
  })

  test("a verdict read from GitHub keeps its comment's time, which the 2 hours run from", async () => {
    const at = "2026-10-01T00:00:00Z"
    const read = await prStateLive(
      "https://github.com/o/r/pull/7",
      NOW,
      join(emptyDir(), "prs.json"),
      async (path) =>
        path.includes("/comments")
          ? [
              {
                body: "## TesterBot · PASS at 100e4d8 · drove the login",
                created_at: at,
                user: { login: "o" },
              },
            ]
          : { comments: 1, head: { ref: "pg-1-x", sha: "100e4d8a3332d2bb" }, state: "open" },
      () => ["o"],
    )
    expect(read?.verdicts.map((v) => v.posted)).toEqual([at])
  })

  test("checker-nothing reads each checker's own verdict alone: a tester's PASS keeps the reviewer (#3156)", async () => {
    const HEAD = "100e4d8a3332d2bb"
    const live = (lines: string[]) => {
      const cache = join(emptyDir(), "prs.json")
      const api = async (path: string) =>
        path.includes("/comments")
          ? lines.map((body) => ({ body, user: { login: "o" } }))
          : { comments: lines.length, head: { ref: "pg-3146-x", sha: HEAD }, state: "open" }
      return (url: string) => prStateLive(url, NOW, cache, api, () => ["o"])
    }
    const ended = async (lines: string[]) =>
      (
        await collect(
          deps({
            prState: live(lines),
            sessions: {
              "c2bjhz-reviewer": entry({ name: "c2bjhz-reviewer", sessionId: "sess-r" }),
              "5289bs-tester": entry({ name: "5289bs-tester", sessionId: "sess-t" }),
            },
            workerPrs: async () => ["https://github.com/o/r/pull/3148"],
          }),
        )
      )
        .filter((r) => r.why.includes("checker-nothing (head scored)"))
        .map((r) => r.name)
        .sort()
    const review = "## ReviewBot · round 1: 5/5 at 100e4d8 · 0 blocking, 0 should-fix, 0 nits"
    const tester = "## TesterBot · PASS at 100e4d8 · drove the login"
    const newUser = "## NewUserGate · PASS at 100e4d8 · 7 of 7 passed"
    expect(await ended([tester])).toEqual(["5289bs-tester"])
    expect(await ended([review])).toEqual(["c2bjhz-reviewer"])
    expect(await ended([review, tester])).toEqual(["5289bs-tester", "c2bjhz-reviewer"])
    expect(await ended([newUser])).toEqual([])
  })

  test("roster-says-<status> fires for paused and ended", async () => {
    for (const status of ["paused", "ended"]) {
      const rows = await collect(
        deps({
          roster: { "worker-tame-hart": { name: "worker-tame-hart", status } },
          sessions: {
            "worker-tame-hart": entry({ name: "worker-tame-hart", sessionId: "sess-w" }),
          },
        }),
      )
      expect(whys(rows)).toEqual([[`roster-says-${status}`]])
    }
  })

  test("a shell session shows +bg, an idle one the blank column, and the total line closes", async () => {
    const flag = (status: string) =>
      collect(
        deps({
          roster: { "reviewer-held-gate": { name: "reviewer-held-gate", status: "ended" } },
          sessions: {
            "reviewer-held-gate": entry({
              name: "reviewer-held-gate",
              sessionId: "sess-h",
              status,
            }),
            "worker-held-gate": entry({ name: "worker-held-gate" }),
          },
        }),
      )
    const shell = await flag("shell")
    expect(shell[0]?.status).toBe("shell")
    expect(formatRow(shell[0], 1)).toBe(
      `${"reviewer-held-gate".padEnd(28)} +bg quiet    45m  $ 0.00/1h  roster-says-ended`,
    )
    expect(formatTotal(shell, 1)).toBe("1 idle with nothing to do; $0.00 over the last 1h")

    const idle = await flag("idle")
    expect(formatRow(idle[0], 1)).toBe(
      `${"reviewer-held-gate".padEnd(28)}     quiet    45m  $ 0.00/1h  roster-says-ended`,
    )
  })

  test("a non-checker session with nothing against it is never listed", async () => {
    const rows = await collect(
      deps({
        sessions: {
          "runner-plain-relay": entry({ name: "runner-plain-relay", sessionId: "sess-r" }),
          "worker-tame-hart": entry({ name: "worker-tame-hart", sessionId: "sess-w" }),
        },
      }),
    )
    expect(rows).toEqual([])
  })
})

// 5j9yqr-reviewer sat on a merged PR with no pr or worker on its roster row, and the detector read only that row.
describe("collect: a session's PRs, from the roster first, then its transcript", () => {
  const MERGED = "https://github.com/o/r/pull/2110"
  const OPEN = "https://github.com/o/r/pull/2111"
  const states: Record<string, PrState> = {
    [MERGED]: {
      head: "abc1234",
      mergeSha: "daaac8e0000",
      ref: "pg-2099-x",
      state: "merged",
      verdicts: [],
    },
    [OPEN]: { head: "bbb2222", ref: "pg-2100-y", state: "open", verdicts: [] },
  }
  const prState = async (url: string) => states[url] ?? null

  test("a checker whose own row holds no pr is done by its worker's roster pr", async () => {
    const rows = await collect(
      deps({
        prState,
        roster: {
          "m4tqzr-reviewer": { kind: "reviewer", name: "m4tqzr-reviewer", worker: "m4tqzr-worker" },
        },
        sessions: {
          "m4tqzr-reviewer": entry({ name: "m4tqzr-reviewer" }),
          "m4tqzr-worker": entry({ name: "m4tqzr-worker", status: "busy" }),
        },
        workerPrs: async (name) => (name === "m4tqzr-worker" ? [MERGED] : []),
      }),
    )
    expect(rows.map((r) => [r.name, r.why, r.sha])).toEqual([
      ["m4tqzr-reviewer", ["checker-pr-done (merged)"], "daaac8e0000"],
    ])
  })

  test("a checker the roster links to nothing is done by the PRs its transcript links", async () => {
    const rows = await collect(
      deps({
        linkedPrs: async (id) => (id === "sess-5j" ? [MERGED] : []),
        prState,
        sessions: {
          "5j9yqr-reviewer": entry({ name: "5j9yqr-reviewer", sessionId: "sess-5j" }),
          "5j9yqr-worker": entry({ name: "5j9yqr-worker" }),
        },
      }),
    )
    expect(whys(rows)).toEqual([["checker-pr-done (merged)"]])
  })

  test("a checker whose transcript links a second, open PR stays off the list", async () => {
    const rows = await collect(
      deps({
        linkedPrs: async () => [MERGED, OPEN],
        prState,
        roster: { "fnhq3x-reviewer": { kind: "reviewer", name: "fnhq3x-reviewer", pr: MERGED } },
        sessions: {
          "fnhq3x-reviewer": entry({ name: "fnhq3x-reviewer", sessionId: "sess-f" }),
          "fnhq3x-worker": entry({ name: "fnhq3x-worker" }),
        },
        workerPrs: async (name) => (name === "fnhq3x-reviewer" ? [MERGED] : []),
      }),
    )
    expect(rows).toEqual([])
  })

  test("worker-prs-done: a worker whose PRs are all merged, never one with an open PR or none", async () => {
    const worker = (prs: string[], pr = MERGED) =>
      collect(
        deps({
          prState,
          roster: { "q6dmtb-worker": { kind: "worker", name: "q6dmtb-worker", pr } },
          sessions: { "q6dmtb-worker": entry({ name: "q6dmtb-worker", sessionId: "sess-q" }) },
          workerPrs: async () => prs,
        }),
      )
    // nyrjqv-worker, 26 Oct: its transcript linked a merged PR while its roster held a new task and no pr
    expect(await worker([MERGED], "")).toEqual([])
    const done = await worker([MERGED])
    expect(done.map((r) => [r.why, r.refs])).toEqual([
      [["worker-prs-done (merged)"], ["pg-2099-x"]],
    ])
    expect(await worker([MERGED, OPEN])).toEqual([])
    expect(await worker([])).toEqual([])
  })

  test("worker-prs-done: a worker whose row names another branch, not merged, is kept; the merged PR's own branch or none ends it", async () => {
    const asked: string[] = []
    const worker = (branch: string | undefined, unmerged: boolean) =>
      collect(
        deps({
          branchUnmerged: async (_name, b) => {
            asked.push(b)
            return unmerged
          },
          prState,
          roster: {
            "q6dmtb-worker": { branch, kind: "worker", name: "q6dmtb-worker", pr: MERGED },
          },
          sessions: { "q6dmtb-worker": entry({ name: "q6dmtb-worker" }) },
          workerPrs: async () => [MERGED],
        }),
      )
    expect(await worker("pg-2100-next", true)).toEqual([])
    expect(asked).toEqual(["pg-2100-next"])
    // the next branch merged or gone: ended as before
    expect(whys(await worker("pg-2100-next", false))).toEqual([["worker-prs-done (merged)"]])
    expect(whys(await worker("pg-2099-x", true))).toEqual([["worker-prs-done (merged)"]])
    expect(whys(await worker(undefined, true))).toEqual([["worker-prs-done (merged)"]])
  })

  test("worker-prs-done: a worker in shell, its background task still running, is kept; the same worker idle is flagged", async () => {
    const worker = (status: string) =>
      collect(
        deps({
          prState,
          roster: { "b4t5xn-worker": { kind: "worker", name: "b4t5xn-worker", pr: MERGED } },
          sessions: { "b4t5xn-worker": entry({ name: "b4t5xn-worker", status }) },
          workerPrs: async () => [MERGED],
        }),
      )
    expect(await worker("shell")).toEqual([])
    expect(whys(await worker("idle"))).toEqual([["worker-prs-done (merged)"]])
  })

  test("checker-pr-done: a checker in shell is still flagged", async () => {
    const rows = await collect(
      deps({
        prState,
        roster: { "b4t5xn-reviewer": { kind: "reviewer", name: "b4t5xn-reviewer", pr: MERGED } },
        sessions: {
          "b4t5xn-reviewer": entry({ name: "b4t5xn-reviewer", status: "shell" }),
          "b4t5xn-worker": entry({ name: "b4t5xn-worker", status: "busy" }),
        },
        workerPrs: async (name) => (name === "b4t5xn-reviewer" ? [MERGED] : []),
      }),
    )
    expect(whys(rows)).toEqual([["checker-pr-done (merged)"]])
  })

  // issue 3209: each message to a checker wakes it, so its quiet clock rarely reaches 10 minutes
  test("checker-pr-done: an idle checker quiet 2 minutes is flagged, and the same checker busy is kept", async () => {
    const checker = (status: string) =>
      collect(
        deps({
          prState,
          roster: { "w3kq7d-reviewer": { kind: "reviewer", name: "w3kq7d-reviewer", pr: MERGED } },
          sessions: {
            "w3kq7d-reviewer": entry({
              name: "w3kq7d-reviewer",
              status,
              statusUpdatedAt: (NOW - 2 * 60) * 1000,
            }),
          },
          workerPrs: async (name) => (name === "w3kq7d-reviewer" ? [MERGED] : []),
        }),
      )
    expect(whys(await checker("idle"))).toEqual([["checker-pr-done (merged)"]])
    expect(await checker("busy")).toEqual([])
  })

  test("worker-prs-done: a worker quiet 2 minutes is kept, whatever its PRs", async () => {
    const rows = await collect(
      deps({
        prState,
        roster: { "w3kq7d-worker": { kind: "worker", name: "w3kq7d-worker", pr: MERGED } },
        sessions: {
          "w3kq7d-worker": entry({
            name: "w3kq7d-worker",
            statusUpdatedAt: (NOW - 2 * 60) * 1000,
          }),
        },
        workerPrs: async () => [MERGED],
      }),
    )
    expect(rows).toEqual([])
  })

  test("an idle checker quiet 2 minutes is read for checker-pr-done alone", async () => {
    const rows = await collect(
      deps({
        prState,
        roster: {
          "w3kq7d-reviewer": {
            kind: "reviewer",
            name: "w3kq7d-reviewer",
            pr: OPEN,
            status: "paused",
            worker: "w3kq7d-worker",
          },
        },
        sessions: {
          "w3kq7d-reviewer": entry({
            name: "w3kq7d-reviewer",
            statusUpdatedAt: (NOW - 2 * 60) * 1000,
          }),
        },
        workerPrs: async (name) => (name === "w3kq7d-reviewer" ? [OPEN] : []),
      }),
    )
    expect(rows).toEqual([])
  })
})

describe("collect: a checker's prs list (#706)", () => {
  const SCORED = "https://github.com/o/r/pull/2110"
  const UNSCORED = "https://github.com/o/r/pull/2111"
  const ISSUE = "https://github.com/o/r/issues/2112"
  const states: Record<string, PrState> = {
    [ISSUE]: { head: "", state: "open", verdicts: [] },
    [SCORED]: { head: "abc1234567", state: "open", verdicts: [{ at: "abc1234", gate: "review" }] },
    [UNSCORED]: { head: "bbb2222", state: "open", verdicts: [] },
  }
  const reviewer = (prs?: string[]) =>
    collect(
      deps({
        prState: async (url) => states[url] ?? null,
        roster: {
          "x7rv2k-reviewer": {
            kind: "reviewer",
            name: "x7rv2k-reviewer",
            pr: SCORED,
            ...(prs ? { prs } : {}),
            worker: "x7rv2k-worker",
          },
        },
        sessions: {
          "x7rv2k-reviewer": entry({ name: "x7rv2k-reviewer" }),
          "x7rv2k-worker": entry({ name: "x7rv2k-worker", status: "busy" }),
        },
        workerPrs: async (name) => (name === "x7rv2k-worker" ? [SCORED] : []),
      }),
    )

  test("checker-nothing keeps a reviewer whose list holds a PR not yet opened, or one not yet scored", async () => {
    expect(await reviewer([SCORED, ISSUE])).toEqual([])
    expect(await reviewer([SCORED, UNSCORED])).toEqual([])
  })

  test("a row with no prs list, or one whose PRs are all scored, is flagged as today", async () => {
    expect(whys(await reviewer())).toEqual([["checker-nothing (head scored)"]])
    expect(whys(await reviewer([SCORED]))).toEqual([["checker-nothing (head scored)"]])
  })
})

describe("liveInput's readers of who comes back (#2614)", () => {
  test("resumeNames names each record in the resume folder, and none for a folder that is not there", () => {
    const dir = emptyDir()
    writeFileSync(join(dir, "x7mh4d-worker.sh"), "#!/bin/bash\n")
    writeFileSync(join(dir, "k3v9q2-reviewer.sh"), "#!/bin/bash\n")
    writeFileSync(join(dir, "notes.txt"), "")
    expect([...resumeNames(dir)].sort()).toEqual(["k3v9q2-reviewer", "x7mh4d-worker"])
    expect(resumeNames(join(dir, "gone")).size).toBe(0)
  })

  test("restoreWaitingIn names each session a server's latest restore log prints as waiting, and no other line", async () => {
    const dir = emptyDir()
    writeFileSync(
      join(dir, "playground.restore.log"),
      [
        "restored dispatcher",
        "skipped b7k2mq-worker: live",
        "skipped p4r7ya-worker: its roster row reads ended",
        "waiting x7mh4d-worker: the load gate holds it: load 18.2 is over 15",
        "not restored a3f9d1-worker: it cannot read the roster",
      ].join("\n"),
    )
    writeFileSync(
      join(dir, "playground-probes.restore.log"),
      "waiting s8hk2v-probe: focus stands for builder\n",
    )
    writeFileSync(join(dir, "playground.restore"), "waiting q9z1xx-worker: not a log\n")
    expect([...(await restoreWaitingIn(dir))].sort()).toEqual(["s8hk2v-probe", "x7mh4d-worker"])
    expect((await restoreWaitingIn(join(dir, "gone"))).size).toBe(0)
  })
})

describe("spend: a transcript's Claude cost", () => {
  test("an assistant line costs what the repo's price table gives, deduped and unpriced models free", async () => {
    const dir = emptyDir()
    mkdirSync(join(dir, "proj-a", "sess-9", "subagents"), { recursive: true })
    const line = (id: string, model: string) =>
      JSON.stringify({
        message: {
          id,
          model,
          usage: {
            cache_creation: { ephemeral_1h_input_tokens: 100 },
            cache_creation_input_tokens: 400,
            cache_read_input_tokens: 2000,
            input_tokens: 1000,
            output_tokens: 500,
          },
        },
        timestamp: new Date((NOW - 60) * 1000).toISOString(),
        type: "assistant",
      })
    writeFileSync(join(dir, "proj-a", "sess-9.jsonl"), `${line("m1", "claude-opus-5-5")}\n`)
    writeFileSync(
      join(dir, "proj-a", "sess-9", "subagents", "sub.jsonl"),
      `${line("m1", "claude-opus-5-5")}\n${line("m2", "claude-who-knows")}\n`,
    )
    const usd = await spend("sess-9", 1, NOW, dir)
    const priced = costOf("claude-opus-5-5", {
      cacheRead: 2000,
      cacheWrite: 400,
      cacheWrite1h: 100,
      input: 1000,
      output: 500,
    })
    if (priced === null) throw new Error("claude-opus-5-5 left the price table")
    expect(usd).toBe(priced)
    expect(usd).toBeCloseTo(0.0167, 10)
  })
})

describe("prStateLive: the PR cache", () => {
  const URL = "https://github.com/o/r/pull/2110"
  const pull = (state: string, merged = false) => ({
    head: { ref: "pg-2099-x", sha: "abc1234" },
    merge_commit_sha: merged ? "daaac8e0000" : null,
    merged_at: merged ? "2026-10-26T04:00:00Z" : null,
    state,
  })
  const reads = (answers: unknown[]) => {
    const paths: string[] = []
    return {
      api: async (path: string) => (
        paths.push(path),
        path.includes("/comments") ? [] : answers.shift()
      ),
      paths,
    }
  }

  test("a merged PR is read once and kept with its merged_at; a closed one is read again, since go.py reopens it", async () => {
    const cache = join(emptyDir(), "prs.json")
    const merged = reads([pull("closed", true)])
    const first = await prStateLive(URL, 1_000, cache, merged.api)
    expect(first?.state).toBe("merged")
    expect(first?.mergedAt).toBe("2026-10-26T04:00:00Z")
    const kept = await prStateLive(URL, 1_000_000, cache, merged.api)
    expect(kept?.state).toBe("merged")
    expect(kept?.mergedAt).toBe("2026-10-26T04:00:00Z")
    expect(merged.paths).toHaveLength(1)

    const other = "https://github.com/o/r/pull/2111"
    const reopened = reads([pull("closed"), pull("open")])
    expect((await prStateLive(other, 1_000, cache, reopened.api))?.state).toBe("closed")
    expect((await prStateLive(other, 1_000_000, cache, reopened.api))?.state).toBe("open")
  })

  // The live read whole, its logins from the data folder's settings and gh's own account, with gh a stub on PATH.
  test.each([
    ["acme/app", ["Acme", "acme-checker"]],
    ["org/listed", ["org", "acme", "acme-checker"]],
    ["org/other", ["org", "acme"]],
  ])(
    "on %s a verdict counts from a trusted login alone, the gh account's on another owner's repo too (#4108)",
    (repo, counted) => {
      const box = emptyDir()
      mkdirSync(join(box, "extensions"))
      const values = {
        "github.reviewerRepos": ["org/listed"],
        "github.reviewers": ["acme-checker"],
      }
      writeFileSync(
        join(box, "extensions", "policy.json"),
        JSON.stringify({ schemaVersion: 1, values }),
      )
      const logins = ["Acme", "acme", "acme-checker", "org", "stranger"]
      const said = logins.map((login, i) => ({
        body: `## ReviewBot · round 1: 5/5 at ${i}000000 · 0 blocking`,
        user: { login },
      }))
      const comments = [...said, { body: "## TesterBot · PASS at 9000000", user: null }]
      writeFileSync(join(box, "comments.json"), JSON.stringify(comments))
      writeFileSync(join(box, "pull.json"), JSON.stringify({ ...pull("open"), comments: 6 }))
      const gh = `#!/bin/sh
case "$2" in
user) echo acme ;;
*/comments*) cat "${box}/comments.json" ;;
*) cat "${box}/pull.json" ;;
esac
`
      writeFileSync(join(box, "gh"), gh, { mode: 0o755 })
      const module = join(import.meta.dir, "../../../../scripts/ops/optimizer/idle_sessions")
      const code = `import { prStateLive } from ${JSON.stringify(module)}
const url = "https://github.com/${repo}/pull/1"
const read = await prStateLive(url, 1_000, ${JSON.stringify(join(box, "prs.json"))})
console.log(JSON.stringify(read?.verdicts.map((v) => v.at)))`
      const env = { ...process.env, PATH: `${box}:${process.env.PATH}`, PLAYGROUND_DATA_DIR: box }
      const run = Bun.spawnSync([process.execPath, "-e", code], { env })
      const at = JSON.parse(run.stdout.toString() || "null") as string[] | null
      const names = [...new Set(at?.map((sha) => logins[Number(sha[0])]!.toLowerCase()))]
      expect(names.sort()).toEqual(counted.map((login) => login.toLowerCase()).sort())
    },
  )

  // A checker's prs list names a PR not yet opened by its issue, open until the PR that closes it merges.
  test("an issue reads open or closed, with no head and no verdicts (#706)", async () => {
    const cache = join(emptyDir(), "prs.json")
    const issue = "https://github.com/o/r/issues/2112"
    const answers = reads([{ state: "open" }, { state: "closed" }])
    expect(await prStateLive(issue, 1_000, cache, answers.api)).toMatchObject({
      head: "",
      state: "open",
      verdicts: [],
    })
    expect((await prStateLive(issue, 1_000_000, cache, answers.api))?.state).toBe("closed")
    expect(answers.paths).toEqual(["repos/o/r/issues/2112", "repos/o/r/issues/2112"])
  })
})
