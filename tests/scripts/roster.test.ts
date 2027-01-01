import { afterAll, afterEach, describe, expect, test } from "bun:test"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { utimes } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { dataDir } from "../../packages/env/src/data-dir"
import { USAGE } from "../../scripts/roster"
import { storeWith } from "./hooks/render-set"

const script = join(import.meta.dir, "..", "..", "scripts", "roster.ts")
const scratch = mkdtempSync(join(tmpdir(), "roster-ts-"))
afterAll(() => rmSync(scratch, { force: true, recursive: true }))

type Agent = Record<string, unknown> & { name: string }
type RosterFile = { agents: Agent[]; backlog?: string[]; updatedAt?: string }

let dirs = 0
// A config folder of its own per case, holding the roster as earlier writes left it (none when agents is null).
// A config folder whose store sets factory.repo to acme/app, so a bare PR number never reads the checkout's origin, which a box run has none of.
const configWith = (agents: Agent[] | null, backlog?: string[]): string => {
  const dir = join(scratch, `config-${++dirs}`)
  mkdirSync(join(dir, "playground"), { recursive: true })
  storeWith(join(dir, "playground"), {}, { "factory.repo": "acme/app" })
  if (agents)
    writeFileSync(
      join(dir, "playground", "roster.json"),
      JSON.stringify({ agents, backlog, updatedAt: "2026-10-01T00:00:00Z" }),
    )
  return dir
}

// A config folder whose store sets factory.repo, the repository a bare PR number links into.
const factoryConfig = (agents: Agent[]): string => {
  const dir = configWith(agents)
  storeWith(join(dir, "playground"), {}, { "factory.repo": "acme/factory" })
  return dir
}

const run = async (config: string, args: string[], readback?: Agent[], env = {}) => {
  // A read-back seed file holds the row the set reads back, so a prs-= the write-back just cleared still reads set in the read-back, which the read-back check refuses, so the check has a row that drives it. The preload is a .ts module, since a preload is never a .json file Bun can import.
  const seed = readback ? join(scratch, `readback-${++dirs}.seed.json`) : undefined
  if (seed) writeFileSync(seed, JSON.stringify({ agents: readback }))
  const preload = readback ? join(import.meta.dir, "roster-readback-stub.ts") : undefined
  const argv = preload ? ["bun", "--preload", preload, script, ...args] : ["bun", script, ...args]
  const proc = Bun.spawn(argv, {
    env: {
      ...process.env,
      CLAUDE_CONFIG_DIR: config,
      PLAYGROUND_DATA_DIR: join(config, "playground"),
      PLAYGROUND_MERGE_QUEUE: join(config, "playground", "merge-queue.json"),
      ...(seed ? { ROSTER_READBACK_FILE: seed } : {}),
      ...env,
    },
    stderr: "pipe",
    stdout: "pipe",
  })
  const code = await proc.exited
  const path = join(config, "playground", "roster.json")
  return {
    code,
    err: await new Response(proc.stderr).text(),
    out: await new Response(proc.stdout).text(),
    roster: existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as RosterFile) : null,
  }
}

// A UTC ISO time the given minutes from now, as `date -u +%FT%TZ` prints one.
const inMinutes = (minutes: number) =>
  new Date(Date.now() + minutes * 60_000).toISOString().replace(/\.\d{3}Z$/, "Z")

const agentOf = (roster: RosterFile | null, name: string) =>
  roster?.agents.find((a) => a.name === name)

const WITH_PR: Agent = {
  branch: "pg-1-x",
  kind: "worker",
  lastReport: "PR opened",
  lastReportAt: "2026-10-01T00:00:00Z",
  name: "worker-greed",
  pr: "https://github.com/acme/app/pull/1",
  repo: "acme/app",
  role: "worker",
  status: "working",
  task: "Fix the export",
  title: "Export fix",
}

describe("set", () => {
  test("a new agent takes its kind and role from kind=, its name aside", async () => {
    const r = await run(configWith([]), [
      "set",
      "k3v9q2-reviewer",
      "kind=reviewer",
      "task=Review #97",
      "worker=x7mh4d-worker",
    ])
    expect(r.code).toBe(0)
    expect(agentOf(r.roster, "k3v9q2-reviewer")).toEqual({
      kind: "reviewer",
      name: "k3v9q2-reviewer",
      role: "worker",
      status: "starting",
      task: "Review #97",
      title: "",
      worker: "x7mh4d-worker",
    })
    const runner = await run(configWith([]), ["set", "x7mh4d-runner", "kind=runner", "task=t"])
    expect(agentOf(runner.roster, "x7mh4d-runner")?.role).toBe("runner")
    const builder = await run(configWith([]), ["set", "x7mh4d-builder", "kind=builder", "task=t"])
    expect(agentOf(builder.roster, "x7mh4d-builder")?.role).toBe("manager")
  })

  test("a new agent with an old name takes the kind its prefix gives", async () => {
    const r = await run(configWith([]), ["set", "runner-pride", "task=t", "workspace=workspace:3"])
    expect(agentOf(r.roster, "runner-pride")).toMatchObject({ kind: "runner", role: "runner" })
    const plain = await run(configWith([]), ["set", "dispatcher", "status=working", "task=t"])
    expect(agentOf(plain.roster, "dispatcher")).toMatchObject({ role: "manager" })
    expect(agentOf(plain.roster, "dispatcher")?.kind).toBeUndefined()
  })

  // A bare id such as 5kp7k9 gives no kind, so a row made from it would read as a live worker nothing ends.
  test("a new agent under a bare id, which gives no kind, is refused, naming <name>-worker, and the roster is left as it was", async () => {
    const config = configWith([WITH_PR])
    const r = await run(config, ["set", "5kp7k9", "task=x"])
    expect(r.code).toBe(1)
    expect(r.err).toContain("5kp7k9 is not on the roster yet")
    expect(r.err).toContain("5kp7k9-worker")
    expect(r.roster).toMatchObject({ agents: [WITH_PR], updatedAt: "2026-10-01T00:00:00Z" })
  })

  test("report and assign on a new bare id are refused the same way, and the roster is left as it was", async () => {
    const config = configWith([WITH_PR])
    for (const args of [
      ["report", "5kp7k9", "started", "task=x"],
      ["assign", "5kp7k9", "Title", "does x"],
    ] as const) {
      const r = await run(config, [...args])
      expect(r.code).toBe(1)
      expect(r.err).toContain("5kp7k9 is not on the roster yet")
      expect(r.err).toContain("5kp7k9-worker")
      expect(r.roster).toMatchObject({ agents: [WITH_PR], updatedAt: "2026-10-01T00:00:00Z" })
    }
  })

  // A job name such as nightly-digest gives no kind even with -worker appended, so the refusal names the kind= pair alone.
  test("a new agent under a job name is refused, naming kind= alone, and the roster is left as it was", async () => {
    const config = configWith([WITH_PR])
    const r = await run(config, ["set", "nightly-digest", "task=x"])
    expect(r.code).toBe(1)
    expect(r.err).toContain("nightly-digest is not on the roster yet")
    expect(r.err).toContain("give kind=<kind> for a job under a name of its own")
    expect(r.err).not.toContain("nightly-digest-worker")
    expect(r.roster).toMatchObject({ agents: [WITH_PR], updatedAt: "2026-10-01T00:00:00Z" })
  })

  test("a new agent under a bare id still takes its row when kind= gives one", async () => {
    const r = await run(configWith([]), ["set", "5kp7k9", "task=x", "kind=runner"])
    expect(r.code).toBe(0)
    expect(agentOf(r.roster, "5kp7k9")).toMatchObject({ kind: "runner", role: "runner" })
  })

  test("a bare row already on the roster still takes every write", async () => {
    const bare: Agent = { name: "5kp7k9", role: "worker", status: "working", task: "x", title: "" }
    const r = await run(configWith([bare]), ["set", "5kp7k9", "status=ended"])
    expect(r.code).toBe(0)
    expect(agentOf(r.roster, "5kp7k9")?.status).toBe("ended")
  })

  // the dashboard's schema drops an agent with no task, so a spawned probe went missing from the board.
  test("a new agent with no task, or an empty one, is refused, naming task=, and the roster is left as it was", async () => {
    const config = configWith([WITH_PR])
    const pair = "add task=<what it does>"
    for (const [args, fix] of [
      [["set", "probe-x", "kind=probe"], pair],
      [["set", "probe-x", "kind=probe", "task="], pair],
      [["set", "probe-x", "task=  "], pair],
      [["report", "probe-x", "started"], pair],
      [["assign", "probe-x", "Probe", ""], "give what it does as assign's <task> word"],
    ] as const) {
      const r = await run(config, [...args])
      expect(r.code).toBe(1)
      expect(r.err).toContain("probe-x is not on the roster yet")
      expect(r.err).toContain(fix)
      expect(r.roster).toMatchObject({ agents: [WITH_PR], updatedAt: "2026-10-01T00:00:00Z" })
    }
    const kept = await run(config, ["set", "worker-greed", "status=parked", "hold=#12"])
    expect(kept.code).toBe(0)
    expect(agentOf(kept.roster, "worker-greed")).toEqual({
      ...WITH_PR,
      hold: "#12",
      status: "parked",
    })
  })

  test("a kind outside the list is refused, and the roster is left as it was", async () => {
    const config = configWith([WITH_PR])
    const r = await run(config, ["set", "worker-greed", "kind=wizard"])
    expect(r.code).toBe(2)
    expect(r.err).toContain("kind takes one of assistant, builder, dispatcher")
    expect(r.roster).toMatchObject({ agents: [WITH_PR], updatedAt: "2026-10-01T00:00:00Z" })
  })

  test("a new task on an agent holding a pr is refused, naming assign", async () => {
    const config = configWith([WITH_PR])
    const r = await run(config, ["set", "worker-greed", "task=Something else"])
    expect(r.code).toBe(1)
    expect(r.err).toContain("worker-greed holds a pr")
    expect(r.err).toContain("roster.ts assign worker-greed")
    expect(r.roster?.agents).toEqual([WITH_PR])
    const at = inMinutes(90)
    const eta = await run(config, ["set", "worker-greed", `eta=${at}`])
    expect(eta.code).toBe(0)
    expect(agentOf(eta.roster, "worker-greed")).toEqual({ ...WITH_PR, eta: at })
  })

  // rows read by their first ask while no title was set, and set refused one on a row holding a pr.
  test("a title on an agent holding a pr is set, leaving its pr, branch and repo", async () => {
    const config = configWith([WITH_PR])
    const r = await run(config, ["set", "worker-greed", "title=Fix the CSV export"])
    expect(r.code).toBe(0)
    expect(agentOf(r.roster, "worker-greed")).toEqual({ ...WITH_PR, title: "Fix the CSV export" })
  })

  // a reviewer moved to another PR by message kept its old worker, which held that worker's ended row in the sidebar.
  test("a checker's pr or worker moves only through assign, which takes both, and set or report naming either is refused", async () => {
    const checker: Agent = {
      kind: "reviewer",
      name: "k3v9q2-reviewer",
      pr: "https://github.com/acme/app/pull/1",
      role: "worker",
      status: "working",
      task: "Review #1",
      title: "Reviewer of x7mh4d-worker",
      worker: "x7mh4d-worker",
    }
    const config = configWith([checker])
    for (const args of [
      ["set", "k3v9q2-reviewer", "pr=2"],
      ["set", "k3v9q2-reviewer", "worker=b4n8tz-worker"],
      ["set", "k3v9q2-reviewer", "worker=b4n8tz-worker", "pr=2"],
      ["report", "k3v9q2-reviewer", "on #2", "pr=2"],
      ["assign", "k3v9q2-reviewer", "Reviewer", "Review #2", "pr=2"],
      ["assign", "k3v9q2-reviewer", "Reviewer", "Review #2", "worker=b4n8tz-worker"],
    ]) {
      const r = await run(config, args)
      expect(r.code).toBe(1)
      expect(r.err).toContain(
        "roster.ts assign k3v9q2-reviewer <title> <task> worker=<worker> pr=<url>",
      )
      expect(r.roster?.agents).toEqual([checker])
    }
    for (const pairs of [["worker=x7mh4d-worker", "pr=1"], ["status=waiting"]]) {
      const same = await run(config, ["set", "k3v9q2-reviewer", ...pairs])
      expect(same.code).toBe(0)
    }
    const retask = await run(config, [
      "assign",
      "k3v9q2-reviewer",
      "Reviewer of b4n8tz-worker",
      "Review #2",
      "worker=b4n8tz-worker",
      "pr=2",
    ])
    expect(retask.code).toBe(0)
    expect(agentOf(retask.roster, "k3v9q2-reviewer")).toEqual({
      ...checker,
      pr: "https://github.com/acme/app/pull/2",
      prs: ["https://github.com/acme/app/pull/1", "https://github.com/acme/app/pull/2"],
      task: "Review #2",
      title: "Reviewer of b4n8tz-worker",
      worker: "b4n8tz-worker",
    })
    const worker = await run(configWith([WITH_PR]), ["set", "worker-greed", "pr=2"])
    expect(worker.code).toBe(0)
  })

  test("an ended checker's restart moves its pr together with its prs in one set, as spawn.sh's --pr writes them, while a set naming pr alone is still refused (#1135)", async () => {
    const ended: Agent = {
      kind: "reviewer",
      name: "k3v9q2-reviewer",
      pr: "https://github.com/acme/app/pull/1",
      prs: ["https://github.com/acme/app/pull/1"],
      role: "worker",
      status: "ended",
      task: "Review #1",
      title: "Reviewer of x7mh4d-worker",
      worker: "x7mh4d-worker",
    }
    const restart = await run(configWith([ended]), [
      "set",
      "k3v9q2-reviewer",
      "status=starting",
      "prs=https://github.com/acme/app/pull/2",
      "pr=https://github.com/acme/app/pull/2",
    ])
    expect(restart.code).toBe(0)
    expect(agentOf(restart.roster, "k3v9q2-reviewer")).toEqual({
      ...ended,
      pr: "https://github.com/acme/app/pull/2",
      prs: ["https://github.com/acme/app/pull/2"],
      status: "starting",
    })
    const issue = await run(configWith([ended]), [
      "set",
      "k3v9q2-reviewer",
      "status=starting",
      "prs=https://github.com/acme/app/issues/5",
      "pr=",
    ])
    expect(issue.code).toBe(0)
    expect(agentOf(issue.roster, "k3v9q2-reviewer")?.pr).toBeUndefined()
    const alone = await run(configWith([ended]), ["set", "k3v9q2-reviewer", "pr=2"])
    expect(alone.code).toBe(1)
  })

  // the checker reaper ended a reviewer whose lead had added PRs with prs+= alone while its row still named a worker that had ended (#1839).
  describe("a checker whose worker is missing or ended takes no new PR but through assign (#1839)", () => {
    const pull = (n: number) => `https://github.com/acme/app/pull/${n}`
    const gone: Agent = {
      kind: "worker",
      name: "x7mh4d-worker",
      role: "worker",
      status: "ended",
      task: "Fix #1",
    }
    const live: Agent = { ...gone, name: "b4n8tz-worker", status: "working", task: "Fix #3" }
    const checker: Agent = {
      kind: "reviewer",
      name: "k3v9q2-reviewer",
      pr: pull(1),
      prs: [pull(1)],
      role: "worker",
      status: "working",
      task: "Review #1",
      title: "Reviewer of x7mh4d-worker",
      worker: "x7mh4d-worker",
    }
    const { pr: _pr, prs: _prs, worker: _worker, ...bare } = checker
    const FIX = "roster.ts assign k3v9q2-reviewer <title> <task> worker=<live worker> pr=<PR url>"

    for (const [why, agents, args] of [
      [
        "prs+= while its worker has ended",
        [gone, live, checker],
        ["set", "k3v9q2-reviewer", "prs+=2"],
      ],
      [
        "prs= while its worker has ended",
        [gone, live, checker],
        ["set", "k3v9q2-reviewer", "prs=1,2"],
      ],
      [
        "report's prs+= while its worker has ended",
        [gone, live, checker],
        ["report", "k3v9q2-reviewer", "on #2", "prs+=2"],
      ],
      [
        "assign naming an ended worker",
        [gone, live, checker],
        ["assign", "k3v9q2-reviewer", "Reviewer", "Review #2", "worker=x7mh4d-worker", "pr=2"],
      ],
      [
        "a restart of an ended checker whose worker has ended",
        [gone, { ...checker, status: "ended" }],
        ["set", "k3v9q2-reviewer", "kind=reviewer", "status=starting", "prs=3", "pr=3"],
      ],
      [
        "a restart of an ended checker on the PR it holds, whose worker has ended",
        [gone, { ...checker, status: "ended" }],
        ["set", "k3v9q2-reviewer", "kind=reviewer", "status=starting", "prs=1", "pr=1"],
      ],
      [
        "a restart of an ended checker with no worker, as a lead's column writes one",
        [{ ...bare, status: "ended" }],
        ["set", "k3v9q2-reviewer", "kind=reviewer", "status=starting", "prs=3", "pr=3"],
      ],
      ["prs+= with no worker", [bare], ["set", "k3v9q2-reviewer", "prs+=2"]],
      ["a first pr with no worker", [bare], ["set", "k3v9q2-reviewer", "pr=2"]],
    ] as [string, Agent[], string[]][])
      test(`refuses ${why}, naming assign with a live worker, and writes nothing`, async () => {
        const r = await run(configWith(agents), args)
        expect(r.code).toBe(1)
        expect(r.err).toContain(FIX)
        expect(r.roster?.agents).toEqual(agents)
      })

    test("takes prs-= and a status while its worker has ended", async () => {
      const config = configWith([gone, live, checker])
      expect((await run(config, ["set", "k3v9q2-reviewer", "prs-=1"])).code).toBe(0)
      expect((await run(config, ["set", "k3v9q2-reviewer", "status=waiting"])).code).toBe(0)
    })

    test("a checker a lead started with no worker, refused prs+=, takes the PR through the assign the refusal names", async () => {
      const config = configWith([live, bare])
      const refused = await run(config, ["set", "k3v9q2-reviewer", "prs+=2"])
      expect(refused.code).toBe(1)
      expect(refused.err).toContain(FIX)
      const assigned = await run(config, [
        "assign",
        "k3v9q2-reviewer",
        "Reviewer of b4n8tz-worker",
        "Review #2",
        "worker=b4n8tz-worker",
        "pr=2",
      ])
      expect(assigned.code).toBe(0)
      expect(agentOf(assigned.roster, "k3v9q2-reviewer")).toMatchObject({
        pr: pull(2),
        prs: [pull(2)],
        worker: "b4n8tz-worker",
      })
    })

    test("assign with a live worker moves it to the new PR", async () => {
      const r = await run(configWith([gone, live, checker]), [
        "assign",
        "k3v9q2-reviewer",
        "Reviewer of b4n8tz-worker",
        "Review #3",
        "worker=b4n8tz-worker",
        "pr=3",
      ])
      expect(r.code).toBe(0)
      expect(agentOf(r.roster, "k3v9q2-reviewer")).toMatchObject({
        pr: pull(3),
        prs: [pull(1), pull(3)],
        worker: "b4n8tz-worker",
      })
    })

    // the help said a live worker= alone moved such a checker, which assign refuses on a row still holding its old pr (PG-2523)
    test("the help's checker line is the rule assign holds: a row holding a pr takes worker= and pr= together", async () => {
      expect(USAGE).toContain(
        "a checker whose row holds a pr or item takes worker= and pr= (or item=) together on assign, pr= naming an open pull request",
      )
      const config = configWith([gone, live, checker])
      const alone = await run(config, [
        "assign",
        "k3v9q2-reviewer",
        "Reviewer of b4n8tz-worker",
        "Review #3",
        "worker=b4n8tz-worker",
      ])
      expect(alone.code).toBe(1)
      expect(alone.roster?.agents).toEqual([gone, live, checker])
      const both = await run(config, [
        "assign",
        "k3v9q2-reviewer",
        "Reviewer of b4n8tz-worker",
        "Review #3",
        "worker=b4n8tz-worker",
        "pr=3",
      ])
      expect(both.code).toBe(0)
      expect(agentOf(both.roster, "k3v9q2-reviewer")).toMatchObject({
        pr: pull(3),
        worker: "b4n8tz-worker",
      })
    })

    test("prs+= with a live worker passes, as spawn.sh's first write of a new checker gives it", async () => {
      const r = await run(configWith([live]), [
        "set",
        "k3v9q2-reviewer",
        "kind=reviewer",
        "task=Review #3",
        "prs+=3",
        "pr=3",
        "worker=b4n8tz-worker",
      ])
      expect(r.code).toBe(0)
      expect(agentOf(r.roster, "k3v9q2-reviewer")).toMatchObject({ pr: pull(3), prs: [pull(3)] })
    })

    test("spawn.sh's restart of an ended checker passes, by resume and by a column under a live worker", async () => {
      const ended: Agent = { ...checker, status: "ended", worker: "b4n8tz-worker" }
      const resume = await run(configWith([live, ended]), [
        "set",
        "k3v9q2-reviewer",
        "kind=reviewer",
        "status=starting",
        "prs=2",
        "pr=2",
      ])
      expect(resume.code).toBe(0)
      const column = await run(configWith([gone, live, ended]), [
        "set",
        "k3v9q2-reviewer",
        "kind=reviewer",
        "status=starting",
        "prs=3",
        "pr=3",
        "worker=b4n8tz-worker",
      ])
      expect(column.code).toBe(0)
      expect(agentOf(column.roster, "k3v9q2-reviewer")).toMatchObject({
        pr: pull(3),
        prs: [pull(3)],
        status: "starting",
        worker: "b4n8tz-worker",
      })
    })
  })

  test("a title loses a trailing (#N) and is cut to 40 characters; an empty value removes its key", async () => {
    const r = await run(configWith([]), [
      "set",
      "worker-envy",
      "task=t",
      "title=A title that runs well past forty characters (#97)",
      "kind=",
    ])
    expect(agentOf(r.roster, "worker-envy")?.title).toBe("A title that runs well past forty charac")
    expect(agentOf(r.roster, "worker-envy")).not.toHaveProperty("kind")
  })

  // code-review-loop's recovery scan holds a PR by its full URL alone, so a bare number read as lost.
  test("a bare pr number, with or without #, becomes the full URL of the call's repo, else the row's, else factory.repo's", async () => {
    const url = "https://github.com/acme/app/pull/1561"
    for (const pr of ["1561", "#1561"]) {
      const r = await run(configWith([]), ["set", "worker-envy", "task=t", `pr=${pr}`])
      expect(r.code).toBe(0)
      expect(agentOf(r.roster, "worker-envy")?.pr).toBe(url)
      const a = await run(configWith([]), [
        "assign",
        "reviewer-envy",
        "Review",
        "t",
        "worker=worker-envy",
        `pr=${pr}`,
      ])
      expect(a.code).toBe(0)
      expect(agentOf(a.roster, "reviewer-envy")?.pr).toBe(url)
    }
    const otherRepo = "acme-labs/acme-app"
    const call = await run(configWith([]), [
      "set",
      "worker-envy",
      "task=t",
      "pr=7",
      `repo=${otherRepo}`,
    ])
    expect(agentOf(call.roster, "worker-envy")?.pr).toBe(`https://github.com/${otherRepo}/pull/7`)
    const row = await run(configWith([{ ...WITH_PR, repo: otherRepo }]), [
      "set",
      "worker-greed",
      "pr=#8",
    ])
    expect(agentOf(row.roster, "worker-greed")?.pr).toBe(`https://github.com/${otherRepo}/pull/8`)
    const cleared = await run(factoryConfig([{ ...WITH_PR, repo: otherRepo }]), [
      "assign",
      "worker-greed",
      "Next",
      "t",
      "pr=9",
    ])
    expect(agentOf(cleared.roster, "worker-greed")?.pr).toBe(
      "https://github.com/acme/factory/pull/9",
    )
    const emptied = await run(factoryConfig([{ ...WITH_PR, repo: otherRepo }]), [
      "set",
      "worker-greed",
      "repo=",
      "pr=11",
    ])
    expect(agentOf(emptied.roster, "worker-greed")?.pr).toBe(
      "https://github.com/acme/factory/pull/11",
    )
    const full = `https://github.com/${otherRepo}/pull/10`
    const kept = await run(configWith([]), ["set", "worker-envy", "task=t", `pr=${full}`])
    expect(agentOf(kept.roster, "worker-envy")?.pr).toBe(full)
  })

  // a bare pr number resolves to this repo's PR of that number, so a checker of another repo's PR names the full URL (#3456, #4146, #2988)
  test("a bare pr number on a call whose worker= holds a PR in another repo is refused, naming the full URL form", async () => {
    const elsewhere = {
      kind: "worker",
      name: "b4n8tz-worker",
      pr: "https://github.com/acme-labs/acme-app/pull/7",
      repo: "acme-labs/acme-app",
      role: "worker",
      status: "working",
      task: "Port the fixtures",
    }
    const checker = {
      kind: "reviewer",
      name: "k3v9q2-reviewer",
      role: "worker",
      status: "working",
      task: "Review #7",
      worker: "b4n8tz-worker",
    }
    for (const args of [
      ["assign", "k3v9q2-reviewer", "Review", "Review #7", "worker=b4n8tz-worker", "pr=7"],
      ["set", "k3v9q2-reviewer", "worker=b4n8tz-worker", "pr=7"],
      ["report", "k3v9q2-reviewer", "Scored", "worker=b4n8tz-worker", "pr=7"],
    ]) {
      const r = await run(configWith([elsewhere, checker]), args)
      expect(r.code).toBe(2)
      expect(r.err).toContain("pr=https://github.com/acme-labs/acme-app/pull/<n>")
      expect(r.roster).toMatchObject({
        agents: [elsewhere, checker],
        updatedAt: "2026-10-01T00:00:00Z",
      })
    }
  })

  test("repo= given, the full URL, or a worker whose PR is in this repo: the pr still stores", async () => {
    const elsewhere = {
      kind: "worker",
      name: "b4n8tz-worker",
      pr: "https://github.com/acme-labs/acme-app/pull/7",
      repo: "acme-labs/acme-app",
      role: "worker",
      status: "working",
      task: "Port the fixtures",
    }
    const checker = {
      kind: "reviewer",
      name: "k3v9q2-reviewer",
      role: "worker",
      status: "working",
      task: "Review #7",
      worker: "b4n8tz-worker",
    }
    const named = await run(configWith([elsewhere, checker]), [
      "assign",
      "k3v9q2-reviewer",
      "Review",
      "Review #7",
      "worker=b4n8tz-worker",
      "pr=7",
      "repo=acme-labs/acme-app",
    ])
    expect(named.code).toBe(0)
    expect(agentOf(named.roster, "k3v9q2-reviewer")?.pr).toBe(
      "https://github.com/acme-labs/acme-app/pull/7",
    )
    const full = await run(configWith([elsewhere, checker]), [
      "assign",
      "k3v9q2-reviewer",
      "Review",
      "Review #7",
      "worker=b4n8tz-worker",
      "pr=https://github.com/acme-labs/acme-app/pull/7",
    ])
    expect(full.code).toBe(0)
    expect(agentOf(full.roster, "k3v9q2-reviewer")?.pr).toBe(
      "https://github.com/acme-labs/acme-app/pull/7",
    )
    const here = { ...elsewhere, pr: "https://github.com/acme/app/pull/7", repo: "acme/app" }
    const same = await run(configWith([here, checker]), [
      "assign",
      "k3v9q2-reviewer",
      "Review",
      "Review #7",
      "worker=b4n8tz-worker",
      "pr=7",
    ])
    expect(same.code).toBe(0)
    expect(agentOf(same.roster, "k3v9q2-reviewer")?.pr).toBe("https://github.com/acme/app/pull/7")
  })

  // the check reads the repo the write will use: an assign clears the row's repo first, and a repo= in the call wins (#3456)
  test("a bare pr on a checker row that holds a repo is checked against the repo the write uses", async () => {
    const worker = (name: string, pr: string) => ({
      kind: "worker",
      name,
      pr,
      role: "worker",
      status: "working",
      task: "Port the fixtures",
    })
    const there = worker("b4n8tz-worker", "https://github.com/acme-labs/acme-app/pull/7")
    const here = worker("c5m1xw-worker", "https://github.com/acme/app/pull/5")
    const checker = {
      kind: "reviewer",
      name: "k3v9q2-reviewer",
      repo: "acme-labs/acme-app",
      role: "worker",
      status: "working",
      task: "Review #7",
      worker: "b4n8tz-worker",
    }
    const elsewhere = await run(configWith([there, here, checker]), [
      "assign",
      "k3v9q2-reviewer",
      "Review",
      "Review #7",
      "worker=b4n8tz-worker",
      "pr=7",
    ])
    expect(elsewhere.code).toBe(2)
    const set = await run(configWith([there, here, checker]), [
      "set",
      "k3v9q2-reviewer",
      "repo=",
      "pr=7",
      "worker=b4n8tz-worker",
    ])
    expect(set.code).toBe(2)
    const factory = await run(configWith([there, here, checker]), [
      "assign",
      "k3v9q2-reviewer",
      "Review",
      "Review #5",
      "worker=c5m1xw-worker",
      "pr=5",
    ])
    expect(factory.code).toBe(0)
    expect(agentOf(factory.roster, "k3v9q2-reviewer")?.pr).toBe(
      "https://github.com/acme/app/pull/5",
    )
  })

  test("a bare number in prs or prs+ is refused beside another repo's worker, and the repo name is read in any case", async () => {
    const worker = {
      kind: "worker",
      name: "b4n8tz-worker",
      pr: "https://github.com/Acme-Labs/Acme-App/pull/7",
      role: "worker",
      status: "working",
      task: "Port the fixtures",
    }
    const checker = {
      kind: "reviewer",
      name: "k3v9q2-reviewer",
      pr: "https://github.com/Acme-Labs/Acme-App/pull/7",
      role: "worker",
      status: "working",
      task: "Review #7",
      worker: "b4n8tz-worker",
    }
    for (const [arg, key] of [
      ["prs+=7", "prs+"],
      ["prs=7,8", "prs"],
    ]) {
      const r = await run(configWith([worker, checker]), ["set", "k3v9q2-reviewer", arg])
      expect(r.code).toBe(2)
      expect(r.err).toContain(`${key}=https://github.com/Acme-Labs/Acme-App/pull/<n>`)
    }
    const sameRepo = { ...worker, pr: "https://github.com/ACME/APP/pull/7" }
    const ok = await run(configWith([sameRepo, checker]), ["set", "k3v9q2-reviewer", "prs+=8"])
    expect(ok.code).toBe(0)
  })

  // issue 4345: a new branch beside an old pr is how a finished-looking row ends a working worker
  test("set branch= on a row holding a pr says the row still holds it, unless the call sets pr or keeps the branch", async () => {
    const warned = await run(configWith([WITH_PR]), ["set", "worker-greed", "branch=pg-2-y"])
    expect(warned.code).toBe(0)
    expect(warned.err).toContain("still holds pr https://github.com/acme/app/pull/1")
    for (const args of [["branch=pg-1-x"], ["branch=pg-2-y", "pr="], ["branch=pg-2-y", "pr=2"]]) {
      const quiet = await run(configWith([WITH_PR]), ["set", "worker-greed", ...args])
      expect(quiet.code).toBe(0)
      expect(quiet.err).not.toContain("still holds pr")
    }
  })

  test("any other pr value is refused, naming the URL form, and the roster is left as it was", async () => {
    const config = configWith([WITH_PR])
    for (const args of [
      ["set", "worker-greed", "pr=abc"],
      ["set", "worker-greed", "pr=0"],
      ["set", "worker-greed", "pr=1561x"],
      ["set", "worker-greed", "pr=github.com/acme/app/pull/1"],
      ["set", "worker-greed", "repo=bad", "pr=7"],
      ["report", "worker-greed", "opened", "pr=#x"],
      ["assign", "worker-greed", "Next", "t", "pr=abc"],
    ]) {
      const r = await run(config, args)
      expect(r.code).toBe(2)
      expect(r.err).toContain("https://github.com/<owner>/<name>/pull/<n>")
      expect(r.roster).toMatchObject({ agents: [WITH_PR], updatedAt: "2026-10-01T00:00:00Z" })
    }
  })

  test("every write stamps updatedAt from the clock, and a missing roster starts empty", async () => {
    const before = Date.now() - 1000
    const r = await run(configWith(null), ["set", "worker-envy", "kind=worker", "task=t"])
    expect(r.code).toBe(0)
    expect(r.roster?.agents.map((a) => a.name)).toEqual(["worker-envy"])
    expect(r.roster?.updatedAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/)
    expect(Date.parse(r.roster?.updatedAt ?? "")).toBeGreaterThanOrEqual(before)
  })

  test("with PLAYGROUND_DATA_DIR set, the row lands in that data folder, where spawn.sh reads the roster", async () => {
    const config = configWith(null)
    const data = join(scratch, `data-${++dirs}`)
    storeWith(data, {}, { "factory.repo": "acme/app" })
    const env = { ...process.env, CLAUDE_CONFIG_DIR: config, PLAYGROUND_DATA_DIR: data }
    const proc = Bun.spawn(["bun", script, "set", "x7mh4d-worker", "task=t"], {
      env,
      stderr: "pipe",
      stdout: "pipe",
    })
    expect(await proc.exited).toBe(0)
    const read = JSON.parse(readFileSync(join(dataDir(env), "roster.json"), "utf8")) as RosterFile
    expect(agentOf(read, "x7mh4d-worker")?.task).toBe("t")
    expect(existsSync(join(config, "playground", "roster.json"))).toBe(false)
  })
})

// a mistyped key once left two rows reading working for over an hour, counted live by the Dashboard and the sweep (#1290).
describe("unknown keys (#1290)", () => {
  test("a mistyped status is refused by set, report and assign, naming status as the nearest field, and writes nothing", async () => {
    const config = configWith([WITH_PR])
    for (const args of [
      ["set", "worker-greed", "stauts=working"],
      ["report", "worker-greed", "r1", "stauts=working"],
      ["assign", "worker-greed", "Chore", "Do it", "stauts=working"],
    ]) {
      const r = await run(config, args)
      expect(r.code).toBe(2)
      expect(r.err).toContain('did you mean "status"?')
      expect(r.roster).toMatchObject({ agents: [WITH_PR], updatedAt: "2026-10-01T00:00:00Z" })
    }
  })

  test("a key far from every field is refused with no guess, naming the keys it takes", async () => {
    const config = configWith([WITH_PR])
    const r = await run(config, ["set", "worker-greed", "wibble=1", "task=t"])
    expect(r.code).toBe(2)
    expect(r.err).toContain('not "wibble"')
    expect(r.err).toContain("reportsTo")
    expect(r.err).not.toContain("did you mean")
    expect(r.roster).toMatchObject({ agents: [WITH_PR], updatedAt: "2026-10-01T00:00:00Z" })
  })

  test("every key a caller sets still sets", async () => {
    // a fresh row without a pr, since task= on a row holding one goes through assign
    const config = configWith([])
    const seeded = await run(config, ["set", "worker-greed", "task=Seed"])
    expect(seeded.code).toBe(0)
    expect(agentOf(seeded.roster, "worker-greed")?.task).toBe("Seed")
    const values: Record<string, string> = {
      asks: "#i1 #i2",
      backlogNext: "3",
      backlogTaken: "1 2",
      branch: "pg-1290-roster-unknown-key",
      eta: inMinutes(90),
      kind: "worker",
      lastReport: "r1",
      lastReportAt: "2026-10-01T00:00:00Z",
      lead: "builder",
      machine: "pride@spark-bravo",
      memory: "off",
      mode: "prepare",
      owner: "PG-1290",
      pr: "2",
      prs: "2",
      "prs+": "3",
      reportsTo: "builder",
      repo: "acme/app",
      role: "worker",
      sandbox: "on",
      schedule: "always",
      size: "medium",
      slot: "2",
      status: "working",
      surface: "surface:3",
      ticket: "ENG-1290",
      title: "Fix the export",
      worker: "x7mh4d-worker",
      workspace: "workspace:3",
    }
    for (const [key, value] of Object.entries(values)) {
      const stored = key === "prs+" ? "prs" : key
      const r = await run(config, ["set", "worker-greed", `${key}=${value}`])
      expect([key, r.code]).toEqual([key, 0])
      expect(agentOf(r.roster, "worker-greed")?.[stored]).toBeDefined()
    }
    const parked = await run(config, ["set", "worker-greed", "status=parked", "hold=#12"])
    expect(parked.code).toBe(0)
    expect(agentOf(parked.roster, "worker-greed")?.hold).toBe("#12")
    const cleared = await run(config, ["set", "worker-greed", "prs-=3", "mode="])
    expect(cleared.code).toBe(0)
  })
})

// a reviewer scoring an extension item kept the ended worker it last served, since pr= took a GitHub PR alone, and the checker reaper ended it mid-review (#1851).
describe("an extension item as a checker's pr (#1851)", () => {
  const pull = (n: number) => `https://github.com/acme/app/pull/${n}`
  const REF = "acme/script/start-up"
  const gone: Agent = {
    kind: "worker",
    name: "x7mh4d-worker",
    role: "worker",
    status: "ended",
    task: "Fix #1",
  }
  const live: Agent = { ...gone, name: "b4n8tz-worker", status: "working", task: "Fix #3" }
  const checker: Agent = {
    kind: "reviewer",
    name: "k3v9q2-reviewer",
    pr: pull(1),
    prs: [pull(1)],
    role: "worker",
    status: "working",
    task: "Review #1",
    title: "Reviewer of x7mh4d-worker",
    worker: "x7mh4d-worker",
  }
  const assign = (pr: string, worker = "b4n8tz-worker") => [
    "assign",
    "k3v9q2-reviewer",
    "Review: the start-up script",
    "Score the item",
    `worker=${worker}`,
    `pr=${pr}`,
  ]

  test("assign with a live worker and an item ref sets the worker and keeps the ref in prs, leaving pr unset", async () => {
    const r = await run(configWith([gone, live, checker]), assign(REF))
    expect(r.code).toBe(0)
    const row = agentOf(r.roster, "k3v9q2-reviewer")
    expect(row).toMatchObject({ prs: [pull(1), REF], status: "working", worker: "b4n8tz-worker" })
    expect(row).not.toHaveProperty("pr")
  })

  for (const bad of ["-acme/script/start-up", "acme/widget/start-up", "acme/script/Start-Up"])
    test(`refuses the ref ${bad}, naming the form, and writes nothing`, async () => {
      const agents = [gone, live, checker]
      const r = await run(configWith(agents), assign(bad))
      expect(r.code).toBe(2)
      expect(r.err).toContain("<scope>/<kind>/<key>")
      expect(r.roster?.agents).toEqual(agents)
    })

  test("refuses an item ref with an ended worker, naming assign with a live worker", async () => {
    const agents = [gone, live, checker]
    const r = await run(configWith(agents), assign(REF, "x7mh4d-worker"))
    expect(r.code).toBe(1)
    expect(r.err).toContain(
      "roster.ts assign k3v9q2-reviewer <title> <task> worker=<live worker> pr=<PR url>",
    )
    expect(r.roster?.agents).toEqual(agents)
  })

  test("prs+= and prs-= take an item ref on a checker with a live worker", async () => {
    const config = configWith([live, { ...checker, worker: "b4n8tz-worker" }])
    const added = await run(config, ["set", "k3v9q2-reviewer", `prs+=${REF}`])
    expect(added.code).toBe(0)
    expect(agentOf(added.roster, "k3v9q2-reviewer")?.prs).toEqual([pull(1), REF])
    const removed = await run(config, ["set", "k3v9q2-reviewer", `prs-=${REF}`])
    expect(agentOf(removed.roster, "k3v9q2-reviewer")?.prs).toEqual([pull(1)])
  })

  test("a pr that is an issue URL is refused on stderr with exit 2, which no-roster-write relies on, and writes nothing", async () => {
    const r = await run(configWith([WITH_PR]), [
      "set",
      "worker-greed",
      "pr=https://github.com/acme/app/issues/9",
    ])
    expect(r.code).toBe(2)
    expect(r.err).toContain("roster.ts: pr takes https://github.com/<owner>/<name>/pull/<n>")
    expect(agentOf(r.roster, "worker-greed")?.pr).toBe(WITH_PR.pr)
  })

  test("a worker's pr takes no item ref", async () => {
    const r = await run(configWith([live]), ["set", "b4n8tz-worker", `pr=${REF}`])
    expect(r.code).toBe(2)
    expect(agentOf(r.roster, "b4n8tz-worker")).toEqual(live)
  })
})

// a checker scoring an extension revision has no pull request, so assign names the item it scores now by item=, beside pr= for a pull request (#1932)
describe("item= on a checker (#1932)", () => {
  const pull = (n: number) => `https://github.com/acme/app/pull/${n}`
  const REF = "acme/script/start-up"
  const live: Agent = {
    kind: "worker",
    name: "b4n8tz-worker",
    role: "worker",
    status: "working",
    task: "Fix #3",
  }
  const checker: Agent = {
    kind: "reviewer",
    name: "k3v9q2-reviewer",
    pr: pull(1),
    prs: [pull(1)],
    role: "worker",
    status: "working",
    task: "Review #1",
    title: "Reviewer of x7mh4d-worker",
    worker: "x7mh4d-worker",
  }
  const assign = (...pairs: string[]) => [
    "assign",
    "k3v9q2-reviewer",
    "Review: the start-up script",
    "Score the item",
    "worker=b4n8tz-worker",
    ...pairs,
  ]

  test("assign with item= sets the checker's worker, title and item, keeps the item in prs and clears its pr", async () => {
    const r = await run(configWith([live, checker]), assign(`item=${REF}`))
    expect(r.code).toBe(0)
    const row = agentOf(r.roster, "k3v9q2-reviewer")
    expect(row).toMatchObject({
      item: REF,
      prs: [pull(1), REF],
      status: "working",
      task: "Score the item",
      title: "Review: the start-up script",
      worker: "b4n8tz-worker",
    })
    expect(row).not.toHaveProperty("pr")
  })

  test("assign with pr= sets the pr as today, and clears an item the row held", async () => {
    const r = await run(configWith([live, { ...checker, item: REF }]), assign(`pr=${pull(3)}`))
    expect(r.code).toBe(0)
    const row = agentOf(r.roster, "k3v9q2-reviewer")
    expect(row).toMatchObject({ pr: pull(3), prs: [pull(1), pull(3)], worker: "b4n8tz-worker" })
    expect(row).not.toHaveProperty("item")
  })

  test("assign with both pr= and item= is refused, and writes nothing", async () => {
    const agents = [live, checker]
    const r = await run(configWith(agents), assign(`pr=${pull(3)}`, `item=${REF}`))
    expect(r.code).toBe(2)
    expect(r.err).toContain("pr= or item=, not both")
    expect(r.roster?.agents).toEqual(agents)
  })

  for (const bad of ["start-up", "acme/script", "acme/widget/start-up", pull(3)])
    test(`a malformed item=${bad} is refused with the shape it takes, and writes nothing`, async () => {
      const agents = [live, checker]
      const r = await run(configWith(agents), assign(`item=${bad}`))
      expect(r.code).toBe(2)
      expect(r.err).toContain("<scope>/<kind>/<key>")
      expect(r.roster?.agents).toEqual(agents)
    })

  test("item= is refused on a worker, and through set on a checker, which moves through assign", async () => {
    const agents = [live, { ...checker, worker: "b4n8tz-worker" }]
    const worker = await run(configWith(agents), ["set", "b4n8tz-worker", `item=${REF}`])
    expect(worker.code).toBe(2)
    expect(worker.roster?.agents).toEqual(agents)
    const set = await run(configWith(agents), ["set", "k3v9q2-reviewer", `item=${REF}`])
    expect(set.code).toBe(1)
    expect(set.err).toContain("roster.ts assign k3v9q2-reviewer")
    expect(set.roster?.agents).toEqual(agents)
  })

  test("assign without worker= is refused on a row holding an item, as on one holding a pr, and writes nothing", async () => {
    const onItem: Agent = { ...checker, item: REF, prs: [REF], worker: "b4n8tz-worker" }
    delete onItem.pr
    const agents = [live, onItem]
    for (const pair of [`item=acme/script/other`, `pr=${pull(9)}`]) {
      const r = await run(configWith(agents), ["assign", "k3v9q2-reviewer", "Review: s", "t", pair])
      expect(r.code).toBe(1)
      expect(r.err).toContain("roster.ts assign k3v9q2-reviewer")
      expect(r.roster?.agents).toEqual(agents)
    }
  })
})

describe("prs (#706)", () => {
  const pull = (n: number) => `https://github.com/acme/app/pull/${n}`
  const ISSUE = "https://github.com/acme/app/issues/9"
  const reviewer: Agent = {
    kind: "reviewer",
    name: "x7rv2k-reviewer",
    pr: pull(1),
    role: "worker",
    status: "working",
    task: "Review #1",
    title: "Reviewer of x7rv2k-worker",
    worker: "x7rv2k-worker",
  }

  test("prs= sets the list, prs+= adds one, prs-= removes one, and the last removal drops the key", async () => {
    const config = configWith([reviewer])
    const set = await run(config, ["set", "x7rv2k-reviewer", "prs=1,#2"])
    expect(set.code).toBe(0)
    expect(agentOf(set.roster, "x7rv2k-reviewer")?.prs).toEqual([pull(1), pull(2)])
    const added = await run(config, ["set", "x7rv2k-reviewer", `prs+=${ISSUE}`, "prs+=2"])
    expect(agentOf(added.roster, "x7rv2k-reviewer")?.prs).toEqual([pull(1), pull(2), ISSUE])
    const removed = await run(config, ["set", "x7rv2k-reviewer", "prs-=1", `prs-=${ISSUE}`])
    expect(agentOf(removed.roster, "x7rv2k-reviewer")?.prs).toEqual([pull(2)])
    const empty = await run(config, ["set", "x7rv2k-reviewer", "prs-=2"])
    // a prs-= of the row's own pr clears pr too, so removing every PR leaves no pr behind
    expect(agentOf(empty.roster, "x7rv2k-reviewer")).toEqual({ ...reviewer, pr: undefined })
  })

  test("a prs entry that is no PR and no issue is refused, naming both forms, and writes nothing", async () => {
    const config = configWith([reviewer])
    const r = await run(config, ["set", "x7rv2k-reviewer", "prs+=next"])
    expect(r.code).toBe(2)
    expect(r.err).toContain("prs takes https://github.com/<owner>/<name>/pull/<n>")
    expect(r.err).toContain("https://github.com/<owner>/<name>/issues/<n>")
    expect(r.roster?.agents).toEqual([reviewer])
  })

  test("a checker's assign keeps its list and adds the old and the next PR; a worker's assign writes none", async () => {
    const config = configWith([{ ...reviewer, prs: [pull(1), ISSUE] }, WITH_PR])
    const next = await run(config, [
      "assign",
      "x7rv2k-reviewer",
      "Reviewer of b4n8tz-worker",
      "Review #3",
      "worker=b4n8tz-worker",
      "pr=3",
    ])
    expect(next.code).toBe(0)
    expect(agentOf(next.roster, "x7rv2k-reviewer")?.prs).toEqual([pull(1), ISSUE, pull(3)])
    const worker = await run(config, ["assign", "worker-greed", "New chore", "Do it"])
    expect(agentOf(worker.roster, "worker-greed")?.prs).toBeUndefined()
  })
})

// A checker queued the PR it now serves as both its pr and its only prs, so prs-= of it had to clear pr too, not leave pr holding the merged PR.
describe("prs-= clears a matching pr", () => {
  const pull = (n: number) => `https://github.com/acme/app/pull/${n}`
  const checker: Agent = {
    kind: "reviewer",
    name: "k3v9q2-reviewer",
    pr: pull(1),
    prs: [pull(1)],
    role: "worker",
    status: "working",
    task: "Review #1",
    title: "Reviewer of x7mh4d-worker",
    worker: "x7mh4d-worker",
  }

  test("prs-= of a checker's own pr clears pr, so holders exits 1 and assign has no old pr to re-add", async () => {
    const config = configWith([checker])
    const cleared = await run(config, ["set", "k3v9q2-reviewer", "prs-=1"])
    expect(cleared.code).toBe(0)
    expect(agentOf(cleared.roster, "k3v9q2-reviewer")).not.toHaveProperty("pr")
    expect(agentOf(cleared.roster, "k3v9q2-reviewer")?.prs).not.toBeDefined()
    const holders = await run(config, ["holders", "1"])
    expect([holders.code, holders.out]).toEqual([1, ""])
    const reassigned = await run(config, [
      "assign",
      "k3v9q2-reviewer",
      "Reviewer of b4n8tz-worker",
      "Review #2",
      "worker=b4n8tz-worker",
      "pr=2",
    ])
    expect(reassigned.code).toBe(0)
    expect(agentOf(reassigned.roster, "k3v9q2-reviewer")?.prs).toEqual([pull(2)])
  })

  // the comment's case, measured once a merged PR was cleared from a row by hand
  test("prs-= of a checker whose pr is the PR leaves the row with no pr, so holders reads empty", async () => {
    const config = configWith([checker])
    const cleared = await run(config, ["set", "k3v9q2-reviewer", "prs-=1"])
    expect(agentOf(cleared.roster, "k3v9q2-reviewer")).not.toHaveProperty("pr")
    expect(agentOf(cleared.roster, "k3v9q2-reviewer")?.prs).not.toBeDefined()
    const holders = await run(config, ["holders", "1"])
    expect([holders.code, holders.out]).toEqual([1, ""])
  })

  // set reads the row back through the move guard, so a prs-= that would leave the PR in pr or prs is refused, naming the entry
  test("a prs-= leaves no old pr behind, and the row reads back clean on the next set", async () => {
    const config = configWith([checker])
    const cleared = await run(config, ["set", "k3v9q2-reviewer", "prs-=1"])
    expect(cleared.code).toBe(0)
    expect(agentOf(cleared.roster, "k3v9q2-reviewer")).not.toHaveProperty("pr")
    expect(agentOf(cleared.roster, "k3v9q2-reviewer")?.prs).not.toBeDefined()
    const again = await run(config, ["set", "k3v9q2-reviewer", "status=waiting"])
    expect(again.code).toBe(0)
    expect(agentOf(again.roster, "k3v9q2-reviewer")).not.toHaveProperty("pr")
    expect(agentOf(again.roster, "k3v9q2-reviewer")?.prs).not.toBeDefined()
    expect(agentOf(again.roster, "k3v9q2-reviewer")?.status).toBe("waiting")
  })

  test("a prs-= of another PR beside an empty pr= is refused as a move, and writes nothing", async () => {
    const config = configWith([{ ...checker, prs: [pull(1), pull(2)] }])
    const refused = await run(config, ["set", "k3v9q2-reviewer", `prs-=${pull(2)}`, "pr="])
    expect(refused.code).not.toBe(0)
    expect(refused.err).toContain("roster.ts assign k3v9q2-reviewer")
    expect(agentOf(refused.roster, "k3v9q2-reviewer")).toEqual({
      ...checker,
      prs: [pull(1), pull(2)],
    })
  })

  test("a prs+= that puts back the PR a prs-= took in the same call passes the read-back", async () => {
    const config = configWith([checker])
    const kept = await run(config, ["set", "k3v9q2-reviewer", `prs-=${pull(1)}`, `prs+=${pull(1)}`])
    expect([kept.code, kept.err]).toEqual([0, ""])
    expect(agentOf(kept.roster, "k3v9q2-reviewer")?.prs).toEqual([pull(1)])
  })

  // The read-back returns the row as it was, so a prs-= the write-back just cleared still reads set, and the read-back check refuses, naming the entry.
  test("a prs-= whose read-back still holds the removed PR is refused, naming the entry and the PR", async () => {
    const config = configWith([checker])
    const refused = await run(config, ["set", "k3v9q2-reviewer", "prs-=1"], [checker])
    expect(refused.code).not.toBe(0)
    expect(refused.err).toContain("k3v9q2-reviewer")
    expect(refused.err).toContain(pull(1))
    // The write-back persisted the clear; only the read-back check refused, so the row here is the real one, not the stale read-back.
    const row = refused.roster?.agents.find((a) => a.name === "k3v9q2-reviewer")
    expect((row as unknown as { pr?: unknown })?.pr).toBeUndefined()
    expect((row as unknown as { prs?: unknown })?.prs).toBeUndefined()
  })
})

// ops-report took an ended session whose status held a sentence for one that was down.
describe("status", () => {
  const statuses = join(import.meta.dir, "..", "..", "scripts", "roster-statuses.json")

  test("is defined once, holding the words ops-report reads as finished", async () => {
    const { finished, live } = (await Bun.file(statuses).json()) as Record<string, string[]>
    expect(finished).toEqual(["closed", "done", "ended", "merged", "parked", "paused"])
    expect(live).toEqual(["starting", "waiting", "working"])
  })

  test("holds every word a roster reader compares a status with", async () => {
    const { finished, live } = (await Bun.file(statuses).json()) as Record<string, string[]>
    const root = join(import.meta.dir, "..", "..")
    // Each reader by the expression it reads a roster entry's status through.
    for (const [file, through] of [
      ["api/hono/src/lib/dashboard/agents.ts", "agent\\.status"],
      ["packages/config/src/kinds.ts", "status"],
      ["packages/scripts/src/ops-sweep/sweep.ts", "a\\.status"],
      ["packages/scripts/src/ops-tick/tick.ts", "agent\\?\\.status"],
      ["packages/scripts/src/verify/checks.ts", "a\\.status"],
      ["scripts/ops/optimizer/idle_sessions.ts", "r\\.status"],
      ["scripts/ops/up.py", 'a\\.get\\("status"\\)'],
      ["scripts/spawn.sh", 'a\\.get\\("status"\\)'],
      ["extensions/core/skills/code-review-loop/scripts/state.ts", "a\\.status"],
      ["web/next/src/components/dashboard/status-table.tsx", "agent\\.status"],
      ["web/next/src/lib/agents.ts", "agent\\.status"],
    ] as const) {
      const text = readFileSync(join(root, file), "utf8")
      const all = (pattern: string) => [...text.matchAll(new RegExp(pattern, "g"))]
      const quoted = (lists: RegExpExecArray[]) =>
        lists.flatMap((m) => [...m[1]!.matchAll(/"([a-z-]+)"/g)].map((q) => q[1]))
      const words = [
        ...all(`(?<![\\w.])${through} [!=]==? "([a-z-]+)"`).map((m) => m[1]),
        ...quoted(all(`\\[([^\\]]*)\\]\\.includes\\(${through}\\)`)),
        ...quoted(all(`${through} (?:not )?in \\(([^)]*)\\)`)),
        ...quoted(all(`(?:SEATLESS|HELD) = new Set(?:<string>)?\\(\\[(.*)\\]\\)`)),
      ]
      expect({ file, read: words.length > 0 }).toEqual({ file, read: true })
      for (const word of words)
        expect({ file, word, listed: [...live!, ...finished!].includes(word!) }).toEqual({
          file,
          word,
          listed: true,
        })
    }
  })

  test("takes every word of the list", async () => {
    const { finished, live } = (await Bun.file(statuses).json()) as Record<string, string[]>
    const config = configWith([WITH_PR])
    for (const word of [...live!, ...finished!]) {
      // a park names what it waits on
      const hold = word === "parked" ? ["hold=#12"] : []
      const r = await run(config, ["set", "worker-greed", `status=${word}`, ...hold])
      expect([r.code, agentOf(r.roster, "worker-greed")?.status]).toEqual([0, word])
    }
  })

  test("refuses any other text on set, report and assign, naming report, and writes nothing", async () => {
    const config = configWith([WITH_PR])
    for (const args of [
      ["set", "worker-greed", "status=ended: #1522 merged d2868c2"],
      ["set", "worker-greed", "status="],
      ["set", "worker-greed", "status=working", "status=free text here"],
      ["report", "worker-greed", "r3 4/5", "status=fixing S1"],
      ["assign", "worker-greed", "Chore", "Do it", "status=active"],
    ]) {
      const r = await run(config, args)
      expect(r.code).toBe(2)
      expect(r.err).toContain("status takes one of starting, waiting, working, closed, done, ended")
      expect(r.err).toContain('roster.ts report worker-greed "<text>"')
      expect(r.roster).toMatchObject({ agents: [WITH_PR], updatedAt: "2026-10-01T00:00:00Z" })
    }
  })

  test("leaves a row already holding text: its other keys still write", async () => {
    const old = { ...WITH_PR, status: "#1114 r3 4/5 @7453ba1, fixing S1/S2" }
    const at = inMinutes(90)
    const r = await run(configWith([old]), ["set", "worker-greed", `eta=${at}`])
    expect(r.code).toBe(0)
    expect(agentOf(r.roster, "worker-greed")).toEqual({ ...old, eta: at })
    const report = await run(configWith([old]), [
      "report",
      "worker-greed",
      "merged",
      "status=ended",
    ])
    expect(agentOf(report.roster, "worker-greed")?.status).toBe("ended")
  })
})

// a lead that spawned and briefed a session skipped assign, so its row read starting long after it had reported (#3192).
describe("a starting row's first report", () => {
  // the row as spawn.sh's start writes it
  const spawned = async () => {
    const config = configWith([])
    const r = await run(config, ["set", "x7mh4d-worker", "kind=worker", "task=brief.md"])
    expect(agentOf(r.roster, "x7mh4d-worker")?.status).toBe("starting")
    return config
  }

  test.each([
    ["report", ["report", "x7mh4d-worker", "red test committed"]],
    ["set eta=", ["set", "x7mh4d-worker", `eta=${inMinutes(60)}`]],
    ["set lastReport=", ["set", "x7mh4d-worker", "lastReport=PR opened"]],
  ])("by %s moves it to working", async (_case, args) => {
    const config = await spawned()
    const r = await run(config, args)
    expect(r.code).toBe(0)
    expect(agentOf(r.roster, "x7mh4d-worker")?.status).toBe("working")
  })

  test("leaves a row whose session never came up at starting, and a status the call gives wins", async () => {
    const config = await spawned()
    const title = await run(config, ["set", "x7mh4d-worker", "title=Export fix"])
    expect(agentOf(title.roster, "x7mh4d-worker")?.status).toBe("starting")
    const waiting = await run(config, ["report", "x7mh4d-worker", "at a prompt", "status=waiting"])
    expect(agentOf(waiting.roster, "x7mh4d-worker")?.status).toBe("waiting")
    const later = await run(config, ["report", "x7mh4d-worker", "still at it"])
    expect(agentOf(later.roster, "x7mh4d-worker")?.status).toBe("waiting")
  })
})

// spawn.sh resume reads why a row ended, so a session auto-end or a done ended stays down unless --force (#2351).
describe("endReason", () => {
  test("a done row records done, a reason given wins, and a live status or an assign drops it", async () => {
    const config = configWith([WITH_PR])
    const done = await run(config, ["set", "worker-greed", "status=done"])
    expect(agentOf(done.roster, "worker-greed")?.endReason).toBe("done")
    const given = await run(config, [
      "report",
      "worker-greed",
      "ended automatically: worker-prs-done",
      "endReason=worker-prs-done",
      "status=ended",
    ])
    expect(agentOf(given.roster, "worker-greed")).toMatchObject({
      endReason: "worker-prs-done",
      status: "ended",
    })
    const back = await run(config, ["set", "worker-greed", "status=starting"])
    expect(agentOf(back.roster, "worker-greed")?.endReason).toBeUndefined()
    await run(config, ["set", "worker-greed", "status=done"])
    const assigned = await run(config, ["assign", "worker-greed", "Next", "Do the next one"])
    expect(agentOf(assigned.roster, "worker-greed")?.endReason).toBeUndefined()
    expect(agentOf(assigned.roster, "worker-greed")?.status).toBe("working")
  })

  test("a plain ended write records none, so a close then a resume needs no --force", async () => {
    const r = await run(configWith([WITH_PR]), ["set", "worker-greed", "status=ended"])
    expect(agentOf(r.roster, "worker-greed")).toMatchObject({ status: "ended" })
    expect(agentOf(r.roster, "worker-greed")?.endReason).toBeUndefined()
  })
})

// a worker sent its lead the literal placeholder <ETA>, and the roster stored it.
describe("eta", () => {
  test.each([
    ["the placeholder", "<ETA>"],
    ["a clock time alone", "13:50Z"],
    ["a time a minute past", inMinutes(-1)],
    ["a date no calendar holds", "2099-02-30T00:00:00Z"],
  ])("%s is refused by set, report and assign, naming the recipe", async (_case, value) => {
    for (const args of [
      ["set", "worker-greed", `eta=${value}`],
      ["report", "worker-greed", "PR opened", `eta=${value}`],
      ["assign", "worker-greed", "Export fix", "Fix the export", `eta=${value}`],
    ]) {
      const r = await run(configWith([WITH_PR]), args)
      expect(r.code).toBe(2)
      expect(r.err).toContain("an ETA is `date -u` plus your estimate, in UTC")
      expect(r.roster).toMatchObject({ agents: [WITH_PR], updatedAt: "2026-10-01T00:00:00Z" })
    }
  })

  // apply() writes every pair, the last one winning, so a refused eta= after a good one must not slip through.
  test("every eta= a call gives is read, so a bad one after a good one or an empty one is refused", async () => {
    for (const first of [`eta=${inMinutes(60)}`, "eta="]) {
      const r = await run(configWith([WITH_PR]), ["set", "worker-greed", first, "eta=<ETA>"])
      expect(r.code).toBe(2)
      expect(r.roster).toMatchObject({ agents: [WITH_PR], updatedAt: "2026-10-01T00:00:00Z" })
    }
  })

  test("a future UTC ISO time is stored, and an empty eta= clears it", async () => {
    const config = configWith([WITH_PR])
    const at = inMinutes(60)
    const set = await run(config, ["set", "worker-greed", `eta=${at}`])
    expect(set.code).toBe(0)
    expect(agentOf(set.roster, "worker-greed")?.eta).toBe(at)
    const cleared = await run(config, ["report", "worker-greed", "merged abc1234", "eta="])
    expect(cleared.code).toBe(0)
    expect(agentOf(cleared.roster, "worker-greed")).not.toHaveProperty("eta")
  })
})

// owner= marks the owner's own ask a session works on, which run-slot.sh ranks after the merge gates; it names the ask, never a person
describe("owner", () => {
  test.each([
    ["a word", "me"],
    ["a session name", "dispatcher"],
    ["a bare number", "12"],
    ["a Linear URL", "https://linear.app/x/issue/AB-1"],
  ])(
    "%s is refused by set, report and assign, naming the forms, and writes nothing",
    async (_case, value) => {
      for (const args of [
        ["set", "worker-greed", `owner=${value}`],
        ["report", "worker-greed", "PR opened", `owner=${value}`],
        ["assign", "worker-greed", "Export fix", "Fix the export", `owner=${value}`],
      ]) {
        const r = await run(configWith([WITH_PR]), args)
        expect(r.code).toBe(2)
        expect(r.err).toContain("owner takes the owner's ask it serves")
        expect(r.roster).toMatchObject({ agents: [WITH_PR], updatedAt: "2026-10-01T00:00:00Z" })
      }
    },
  )

  test("an Inbox item, an issue or PR, or a decision is stored, and an empty owner= clears it", async () => {
    const config = configWith([WITH_PR])
    for (const value of [
      "#i949",
      "PG-1057",
      "#1057",
      "https://github.com/acme/app/issues/3",
      "https://github.com/acme/app/pull/4",
      "d-0935",
    ]) {
      const r = await run(config, ["set", "worker-greed", `owner=${value}`])
      expect(r.code).toBe(0)
      expect(agentOf(r.roster, "worker-greed")?.owner).toBe(value)
    }
    const cleared = await run(config, ["set", "worker-greed", "owner="])
    expect(cleared.code).toBe(0)
    expect(agentOf(cleared.roster, "worker-greed")).not.toHaveProperty("owner")
  })

  test("assign clears it with the old task's pr", async () => {
    const r = await run(configWith([{ ...WITH_PR, owner: "#i949" }]), [
      "assign",
      "worker-greed",
      "New chore",
      "Do the new chore",
    ])
    expect(r.code).toBe(0)
    expect(agentOf(r.roster, "worker-greed")).not.toHaveProperty("owner")
  })
})

// a parked row names what it waits on, so the sweep tells its lead once that closes
describe("hold", () => {
  test("a park with no hold is refused by set, report and assign, naming the forms, and writes nothing", async () => {
    for (const args of [
      ["set", "worker-greed", "status=parked"],
      ["report", "worker-greed", "Parked on the load hold", "status=parked"],
      ["assign", "worker-greed", "Export fix", "Fix the export", "status=parked"],
    ]) {
      const r = await run(configWith([WITH_PR]), args)
      expect(r.code).toBe(2)
      expect(r.err).toContain("add hold=#<n>, hold=#i<n>, hold=d-<n>")
      expect(r.roster).toMatchObject({ agents: [WITH_PR], updatedAt: "2026-10-01T00:00:00Z" })
    }
  })

  // a hold on another repo's issue or PR names its repo, so the sweep reads it there (#3406, #3302)
  test("a park on an issue or PR, an Inbox item, a decision, or another repo's issue or PR is stored", async () => {
    for (const [hold, stored] of [
      ["#12", "#12"],
      ["#i5", "#i5"],
      ["d-215", "d-215"],
      ["acme-labs/acme-app#12", "acme-labs/acme-app#12"],
      ["https://github.com/acme-labs/acme-app/pull/12", "acme-labs/acme-app#12"],
      ["https://github.com/acme-labs/acme-app/issues/12", "acme-labs/acme-app#12"],
    ] as const) {
      const r = await run(configWith([WITH_PR]), [
        "set",
        "worker-greed",
        "status=parked",
        `hold=${hold}`,
      ])
      expect(r.code).toBe(0)
      expect(agentOf(r.roster, "worker-greed")).toMatchObject({ hold: stored, status: "parked" })
    }
  })

  test("any other hold is refused, naming the forms, and writes nothing", async () => {
    const r = await run(configWith([WITH_PR]), ["set", "worker-greed", "status=parked", "hold=abc"])
    expect(r.code).toBe(2)
    expect(r.err).toContain(
      "hold takes #<n> (an issue or PR), #i<n> (an Inbox item), d-<n> (a decision), owner/repo#<n> or a PR or issue URL, not abc",
    )
    expect(r.roster).toMatchObject({ agents: [WITH_PR], updatedAt: "2026-10-01T00:00:00Z" })
  })

  test("an empty hold= on a parked row is refused, and on any other row clears it", async () => {
    const parked = { ...WITH_PR, hold: "#12", status: "parked" }
    const refused = await run(configWith([parked]), ["set", "worker-greed", "hold="])
    expect(refused.code).toBe(2)
    expect(refused.err).toContain("add hold=#<n>, hold=#i<n>, hold=d-<n>")
    const cleared = await run(configWith([{ ...WITH_PR, hold: "#12" }]), [
      "set",
      "worker-greed",
      "hold=",
    ])
    expect(cleared.code).toBe(0)
    expect(agentOf(cleared.roster, "worker-greed")).not.toHaveProperty("hold")
  })

  test("a row parked with no hold before this check still takes a write that leaves its park alone", async () => {
    const r = await run(configWith([{ ...WITH_PR, status: "parked" }]), [
      "set",
      "worker-greed",
      "eta=",
    ])
    expect(r.code).toBe(0)
  })

  test("leaving the park drops its hold, so a later park names a fresh one", async () => {
    const r = await run(configWith([{ ...WITH_PR, hold: "#12", status: "parked" }]), [
      "set",
      "worker-greed",
      "status=working",
    ])
    expect(r.code).toBe(0)
    expect(agentOf(r.roster, "worker-greed")).not.toHaveProperty("hold")
    const again = await run(configWith([{ ...WITH_PR, hold: "#12", status: "parked" }]), [
      "assign",
      "worker-greed",
      "Next chore",
      "Do the next chore",
    ])
    expect(again.code).toBe(0)
    expect(agentOf(again.roster, "worker-greed")).not.toHaveProperty("hold")
  })

  test("a hold on a row the call leaves not parked is refused naming status=parked, and stores nothing (#1102)", async () => {
    const working = await run(configWith([WITH_PR]), ["set", "worker-greed", "hold=#5"])
    expect(working.code).toBe(2)
    expect(working.err).toContain("add status=parked to the same call")
    expect(agentOf(working.roster, "worker-greed")).toEqual(WITH_PR)
    const config = configWith([{ ...WITH_PR, hold: "#12", status: "parked" }])
    const left = await run(config, ["set", "worker-greed", "status=working", "hold=#5"])
    expect(left.code).toBe(2)
    expect(left.err).toContain("add status=parked to the same call")
    expect(agentOf(left.roster, "worker-greed")).toMatchObject({ hold: "#12", status: "parked" })
  })
})

describe("assign, report and backlog", () => {
  test("assign gives a new task, clearing the old one's pr, branch, repo and report, its kind kept", async () => {
    const r = await run(configWith([WITH_PR]), [
      "assign",
      "worker-greed",
      "New chore",
      "Do the new chore",
    ])
    expect(r.code).toBe(0)
    expect(agentOf(r.roster, "worker-greed")).toEqual({
      kind: "worker",
      name: "worker-greed",
      role: "worker",
      status: "working",
      task: "Do the new chore",
      title: "New chore",
    })
  })

  test("report sets lastReport and stamps lastReportAt", async () => {
    const r = await run(configWith([WITH_PR]), ["report", "worker-greed", "CI green"])
    const agent = agentOf(r.roster, "worker-greed")
    expect(agent?.lastReport).toBe("CI green")
    expect(agent?.lastReportAt).not.toBe("2026-10-01T00:00:00Z")
  })

  test("backlog appends one entry", async () => {
    const r = await run(configWith([], ["first"]), ["backlog", "Fix: second"])
    expect(r.roster?.backlog).toEqual(["first", "Fix: second"])
  })

  test("backlog-done marks one entry with its issue, the others and the length kept", async () => {
    const r = await run(configWith([], ["first", "Fix: second", "third"]), [
      "backlog-done",
      "1",
      "1402",
    ])
    expect(r.code).toBe(0)
    expect(r.roster?.backlog).toEqual(["first", "[#1402] Fix: second", "third"])
    expect(r.roster?.updatedAt).not.toBe("2026-10-01T00:00:00Z")
  })

  test("backlog-done refuses a bad index, a bad issue and a marked entry, and writes nothing", async () => {
    const backlog = ["first", "[#7] filed"]
    const config = configWith([], backlog)
    for (const [args, code, reason] of [
      [["2", "9"], 2, "takes an index from 0 to 1, not 2"],
      [["-1", "9"], 2, "takes an index from 0 to 1, not -1"],
      [["1.5", "9"], 2, "takes an index from 0 to 1, not 1.5"],
      [["x", "9"], 2, "takes an index from 0 to 1, not x"],
      [["01", "9"], 2, "takes an index from 0 to 1, not 01"],
      [["0", "0"], 2, "takes a positive issue number, not 0"],
      [["0", "#9"], 2, "takes a positive issue number, not #9"],
      [["0", "9.5"], 2, "takes a positive issue number, not 9.5"],
      [["0"], 2, "takes a positive issue number\n"],
      [["0", "9", "extra"], 2, "takes one issue number, not also extra"],
      [["1", "9"], 1, "entry 1 is already marked: [#7] filed"],
    ] as const) {
      const r = await run(config, ["backlog-done", ...args])
      expect(r.code).toBe(code)
      expect(r.err).toContain(reason)
      expect(r.roster).toMatchObject({ backlog, updatedAt: "2026-10-01T00:00:00Z" })
    }
    const empty = await run(configWith([], []), ["backlog-done", "0", "9"])
    expect([empty.code, empty.err]).toEqual([
      1,
      "roster.ts: backlog-done finds the backlog empty\n",
    ])
    for (const [args, reason] of [
      [["x", "0"], "takes a positive issue number, not 0"],
      [["0", "9", "extra"], "takes one issue number, not also extra"],
    ] as const) {
      const r = await run(configWith([], []), ["backlog-done", ...args])
      expect(r.code).toBe(2)
      expect(r.err).toContain(reason)
    }
  })

  test("backlog-done marks an entry queued with a leading [# that is no mark", async () => {
    const config = configWith([], ["[#todo] queued by hand", "[#0] zero", "[#012] padded"])
    const runs = []
    for (const at of ["0", "1", "2"]) runs.push(await run(config, ["backlog-done", at, "9"]))
    expect(runs.map((r) => r.code)).toEqual([0, 0, 0])
    expect(runs.at(-1)?.roster?.backlog).toEqual([
      "[#9] [#todo] queued by hand",
      "[#9] [#0] zero",
      "[#9] [#012] padded",
    ])
  })
})

describe("backfill", () => {
  test("each entry with no kind takes the one its prefix gives; a set kind and any other name stay", async () => {
    const config = configWith([
      { name: "worker-greed", role: "worker", status: "working", task: "t" },
      { name: "reviewer-greed-97", role: "worker", status: "working", task: "t" },
      { name: "runner-pride", role: "runner", status: "working", task: "t" },
      { name: "probe-history", role: "worker", status: "working", task: "t" },
      { kind: "researcher", name: "worker-envy", role: "worker", status: "working", task: "t" },
      { name: "builder", role: "manager", status: "working", task: "t" },
    ])
    const r = await run(config, ["backfill"])
    expect(r.code).toBe(0)
    expect(r.roster?.agents.map((a) => [a.name, a.kind])).toEqual([
      ["worker-greed", "worker"],
      ["reviewer-greed-97", "reviewer"],
      ["runner-pride", "runner"],
      ["probe-history", "probe"],
      ["worker-envy", "researcher"],
      ["builder", undefined],
    ])
    const again = await run(config, ["backfill"])
    expect(again.roster?.agents).toEqual(r.roster?.agents ?? [])
  })
})

describe("who", () => {
  test("prints the live entry of a manager kind, else its sessions.names name, and writes nothing", async () => {
    const config = configWith([
      { name: "builder", role: "manager", status: "working", task: "t" },
      { kind: "builder", name: "x7mh4d-builder", role: "manager", status: "working", task: "t" },
    ])
    const builder = await run(config, ["who", "builder"])
    expect([builder.code, builder.out]).toEqual([0, "x7mh4d-builder\n"])
    expect(builder.roster?.updatedAt).toBe("2026-10-01T00:00:00Z")
    const ops = await run(config, ["who", "ops"])
    expect([ops.code, ops.out]).toEqual([0, "ops\n"])
    const none = await run(configWith(null), ["who", "planner"])
    expect([none.code, none.out, none.roster]).toEqual([0, "planner\n", null])
  })

  test("who dispatcher prints the primary's live name, and who dispatcher 2 the second's", async () => {
    const config = configWith([
      { kind: "dispatcher", name: "dispatcher", role: "manager", status: "working", task: "t" },
      {
        kind: "dispatcher",
        name: "q8r2tx-dispatcher",
        role: "manager",
        slot: "2",
        status: "working",
        task: "t",
      },
    ])
    const alpha = await run(config, ["who", "dispatcher"])
    expect([alpha.code, alpha.out]).toEqual([0, "dispatcher\n"])
    const bravo = await run(config, ["who", "dispatcher", "2"])
    expect([bravo.code, bravo.out]).toEqual([0, "q8r2tx-dispatcher\n"])
    const none = await run(configWith(null), ["who", "dispatcher", "2"])
    expect([none.code, none.out]).toEqual([0, "dispatcher-2\n"])
  })

  test("who takes a slot for the dispatcher alone, and only 1 or 2", async () => {
    for (const argv of [
      ["who", "dispatcher", "3"],
      ["who", "dispatcher", "Bravo"],
      ["who", "builder", "2"],
    ]) {
      const r = await run(configWith([]), argv)
      expect(r.code).toBe(2)
      expect(r.out).toBe("")
    }
  })

  // #779: ops-dm-watch hands an unanswered DM to whoever holds the assistant seat, so the Assistant takes it under any name
  test("who assistant prints the live entry the roster gives the assistant kind, and with none exits 1 printing nothing", async () => {
    const config = configWith([
      { kind: "assistant", name: "k3m9px-worker", role: "worker", status: "working", task: "t" },
    ])
    const held = await run(config, ["who", "assistant"])
    expect([held.code, held.out]).toEqual([0, "k3m9px-worker\n"])
    const none = await run(configWith([]), ["who", "assistant"])
    expect([none.code, none.out]).toEqual([1, ""])
    expect(none.err).toContain("no live session holds the assistant seat")
    const set = await run(configWith([]), ["set", "x7mh4d-worker", "kind=assistant", "task=t"])
    expect(set.code, set.err).toBe(0)
    expect(agentOf(set.roster, "x7mh4d-worker")?.role).toBe("manager")
  })

  test("refuses a kind that is not a manager's", async () => {
    const r = await run(configWith([]), ["who", "worker"])
    expect(r.code).toBe(2)
    expect(r.err).toContain("planner, builder, ops, optimizer, dispatcher")
    expect(r.out).toBe("")
  })
})

// #2155: a reviewer read the roster by eye, found no holder, and moved a clone another live reviewer still held
describe("holders", () => {
  const rows: Agent[] = [
    {
      name: "k3m9px-reviewer",
      pr: "https://github.com/acme/app/pull/7",
      status: "working",
      task: "t",
    },
    {
      name: "q8r2tx-reviewer",
      pr: "https://github.com/acme/app/pull/5",
      prs: ["https://github.com/acme/app/pull/5", "https://github.com/acme/app/pull/7"],
      status: "waiting",
      task: "t",
    },
    {
      name: "x7mh4d-reviewer",
      pr: "https://github.com/acme/app/pull/7",
      status: "ended",
      task: "t",
    },
    {
      name: "z2w5vn-reviewer",
      pr: "https://github.com/acme/app/pull/9",
      status: "ended",
      task: "t",
    },
  ]
  const bytes = (config: string) => readFileSync(join(config, "playground", "roster.json"), "utf8")

  const holdersOf = async (pr: string) => {
    const config = configWith(rows)
    const before = bytes(config)
    const r = await run(config, ["holders", pr])
    expect(bytes(config)).toBe(before)
    return { code: r.code, names: r.out.split("\n").filter(Boolean) }
  }

  test("a live row naming the PR in pr holds it, by its number or its URL, exiting 0 and writing nothing", async () => {
    for (const pr of ["7", "#7", "https://github.com/acme/app/pull/7"]) {
      const r = await holdersOf(pr)
      expect(r.code).toBe(0)
      expect(r.names).toContain("k3m9px-reviewer")
    }
    expect(await holdersOf("5")).toEqual({ code: 0, names: ["q8r2tx-reviewer"] })
  })

  test("a live row naming the PR only in prs holds it", async () => {
    const r = await holdersOf("7")
    expect(r.code).toBe(0)
    expect(r.names).toContain("q8r2tx-reviewer")
  })

  test("an ended row naming the PR holds nothing", async () => {
    const r = await holdersOf("7")
    expect(r.names).not.toContain("x7mh4d-reviewer")
    expect(r.names).toEqual(["k3m9px-reviewer", "q8r2tx-reviewer"])
  })

  test("a PR no live row names prints nothing and exits 1, writing nothing", async () => {
    const config = configWith(rows)
    const before = bytes(config)
    for (const pr of ["9", "8", "https://github.com/acme/other/pull/7"]) {
      const r = await run(config, ["holders", pr])
      expect([r.code, r.out]).toEqual([1, ""])
    }
    expect(bytes(config)).toBe(before)
  })

  // PG-3214: a checker's row can hold an extension repo's PR, and a bare number read as the factory repo's alone exited 1 there, which frees a clone that PR still holds
  test("a bare number counts a live row holding that PR on any repo, an extension repo's included, naming each row", async () => {
    const config = configWith([
      ...rows,
      {
        name: "m4t8kq-reviewer",
        pr: "https://github.com/acme/ext/pull/27",
        status: "working",
        task: "t",
      },
      {
        name: "p6v3hd-reviewer",
        prs: ["https://github.com/other/tools/pull/27"],
        status: "waiting",
        task: "t",
      },
      {
        name: "w9c2rn-reviewer",
        pr: "https://github.com/acme/ext/pull/27",
        status: "ended",
        task: "t",
      },
    ])
    const before = bytes(config)
    for (const pr of ["27", "#27"]) {
      const r = await run(config, ["holders", pr])
      expect([r.code, r.out.split("\n").filter(Boolean)]).toEqual([
        0,
        ["m4t8kq-reviewer", "p6v3hd-reviewer"],
      ])
    }
    const url = await run(config, ["holders", "https://github.com/acme/ext/pull/27"])
    expect([url.code, url.out.split("\n").filter(Boolean)]).toEqual([0, ["m4t8kq-reviewer"]])
    const factory = await run(config, ["holders", "7"])
    expect([factory.code, factory.out.split("\n").filter(Boolean)]).toEqual([
      0,
      ["k3m9px-reviewer", "q8r2tx-reviewer"],
    ])
    expect(bytes(config)).toBe(before)
  })

  test("a roster that does not read exits 2, never 1, so a bad read never frees a clone", async () => {
    const missing = await run(configWith(null), ["holders", "7"])
    expect([missing.code, missing.out, missing.roster]).toEqual([2, "", null])
    expect(missing.err).toContain("cannot be read")
    const config = configWith(null)
    writeFileSync(join(config, "playground", "roster.json"), "{")
    const torn = Bun.spawnSync(["bun", script, "holders", "7"], {
      env: {
        ...process.env,
        CLAUDE_CONFIG_DIR: config,
        PLAYGROUND_DATA_DIR: join(config, "playground"),
      },
    })
    expect([torn.exitCode, torn.stdout.toString()]).toEqual([2, ""])
    expect(torn.stderr.toString()).toContain("cannot be read")
    expect(bytes(config)).toBe("{")
  })

  test("a roster holding a row that is no object exits 2, never 1", async () => {
    const config = configWith([null as unknown as Agent, ...rows])
    const before = bytes(config)
    const r = await run(config, ["holders", "7"])
    expect([r.code, r.out]).toEqual([2, ""])
    expect(r.err).toContain("cannot read the roster")
    expect(bytes(config)).toBe(before)
  })

  test("refuses a word that is no PR, and a second one", async () => {
    for (const argv of [["holders", "abc"], ["holders", "7", scratch, "8"], ["holders"]]) {
      const r = await run(configWith(rows), argv)
      expect([r.code, r.out]).toEqual([2, ""])
      expect(r.err).toContain("holders takes one PR")
    }
  })

  // PG-4749: a reviewer moved a clone whose old PR no row named, while another one's builds still ran in it
  test("a process that works in the clone holds it, also when no live row names its PR, until it ends", async () => {
    const clone = realpathSync(mkdtempSync(join(scratch, "review-9-")))
    const inner = join(clone, "web")
    mkdirSync(inner)
    const child = Bun.spawn(["sleep", "60"], { cwd: inner })
    const config = configWith(rows)
    const before = bytes(config)
    try {
      const used = await run(config, ["holders", "9", clone])
      expect(used.code).toBe(0)
      expect(used.out).toContain(
        `${clone} is held by pid ${child.pid} (sleep 60) working in ${inner}`,
      )
      const short = clone.slice(0, -1)
      mkdirSync(short)
      const beside = await run(config, ["holders", "9", short])
      expect([beside.code, beside.out]).toEqual([1, ""])
      const link = join(scratch, "clone-link")
      symlinkSync(clone, link)
      expect((await run(config, ["holders", "9", link])).code).toBe(0)
    } finally {
      child.kill()
      await child.exited
    }
    const free = await run(config, ["holders", "9", clone])
    expect([free.code, free.out]).toEqual([1, ""])
    // the words the review skill tells a reviewer to look for
    expect(free.err).toContain("no live row holds")
    expect(bytes(config)).toBe(before)
  })

  test("a clone's name is read whole, whatever the caller's locale", async () => {
    const clone = join(realpathSync(scratch), "review-9-caf\u00e9\\\u{1fae9}")
    mkdirSync(clone)
    const child = Bun.spawn(["sleep", "60"], { cwd: clone })
    const config = configWith(rows)
    try {
      const used = await run(config, ["holders", "9", clone], undefined, { LC_ALL: "C" })
      expect([used.code, used.err]).toEqual([0, ""])
      expect(used.out).toContain(`pid ${child.pid} (sleep 60) working in ${clone}`)
    } finally {
      child.kill()
      await child.exited
    }
    expect((await run(config, ["holders", "9", clone], undefined, { LC_ALL: "C" })).code).toBe(1)
  })

  test("a list of processes that cannot be read exits 2, never 1, and is read only for a folder no row holds", async () => {
    const clone = mkdtempSync(join(scratch, "review-9-"))
    const bin = mkdtempSync(join(scratch, "bin-"))
    for (const name of ["lsof", "ps"]) {
      writeFileSync(join(bin, name), "#!/bin/sh\nexit 1\n")
      chmodSync(join(bin, name), 0o755)
    }
    const config = configWith(rows)
    const holders = (...words: string[]) => {
      const r = Bun.spawnSync([process.execPath, script, "holders", ...words], {
        env: {
          ...process.env,
          CLAUDE_CONFIG_DIR: config,
          PATH: `${bin}:${process.env.PATH}`,
          PLAYGROUND_DATA_DIR: join(config, "playground"),
        },
      })
      return [r.exitCode, r.stdout.toString(), r.stderr.toString()] as const
    }
    const [code, out, err] = holders("9", clone)
    expect([code, out]).toEqual([2, ""])
    expect(err).toContain("processes' folders cannot be listed")
    expect(holders("9")[0]).toBe(1)
    // an unset variable in the call gives an empty word
    for (const none of ["", `${clone}-gone`, join(bin, "ps")])
      expect(holders("9", none)).toEqual([2, "", `roster.ts: no such folder "${none}"\n`])
    expect(holders("5", clone).slice(0, 2)).toEqual([0, "q8r2tx-reviewer\n"])
  })
})

test("an unknown command prints the usage and writes nothing", async () => {
  const config = configWith([WITH_PR])
  const r = await run(config, ["frob", "x"])
  expect(r.code).toBe(2)
  expect(r.err.trim()).toBe(USAGE)
  expect(r.roster?.updatedAt).toBe("2026-10-01T00:00:00Z")
})

describe("name", () => {
  test("a name outside spawn.sh's word shape is refused on set, report and assign, naming it, and writes nothing", async () => {
    const config = configWith([WITH_PR])
    for (const args of [
      ["set", "worker-rail-slot 2026-10-20T14:30:00Z", "eta="],
      ["report", "worker:greed", "hello"],
      ["assign", "worker/greed", "Title", "Do it"],
      ["set", "k3m9px_worker", "task=t"],
      ["set", "--help", "task=t"],
    ]) {
      const r = await run(config, args)
      expect(r.code).toBe(2)
      expect(r.err).toContain("lowercase words joined by hyphens")
      expect(r.err).toContain(args[1]!)
      expect(r.roster).toMatchObject({ agents: [WITH_PR], updatedAt: "2026-10-01T00:00:00Z" })
    }
  })

  test("an ordinary session name still passes", async () => {
    const r = await run(configWith([]), ["set", "k3m9px-worker", "task=t"])
    expect(r.code).toBe(0)
    expect(agentOf(r.roster, "k3m9px-worker")).toMatchObject({ name: "k3m9px-worker" })
  })
})

describe("restore points", () => {
  // roster.ts keeps the five versions beside the file, newest first, each 0600, so a lost row comes back from the newest one that holds it.
  const dataOf = (config: string) => join(config, "playground")
  const versionPath = (data: string, n: number) => join(data, `roster.json.${n}`)
  const versionList = (data: string) =>
    [1, 2, 3, 4, 5, 6].filter((n) => existsSync(versionPath(data, n))).sort((a, b) => a - b)
  const etaAt = (data: string, n: number) =>
    JSON.parse(readFileSync(versionPath(data, n), "utf8")).agents.find(
      (a: Agent) => a.name === "worker-restore",
    )?.eta

  test("six writes keep the five versions before the latest, newest first, each 0600", async () => {
    // A seeded roster written 0644, so the six sets make six versions and the oldest, the seed's, drops at the cap.
    const config = configWith([])
    const data = dataOf(config)
    const etas = [
      inMinutes(60),
      inMinutes(50),
      inMinutes(40),
      inMinutes(30),
      inMinutes(20),
      inMinutes(10),
    ]
    // The first set makes the row and needs task=; each set then sets a different eta, so each version holds a distinct time.
    await run(config, ["set", "worker-restore", "task=Keep versions", `eta=${etas[0]}`])
    // The seed's version is 0600 though the seed is 0644.
    expect(statSync(versionPath(data, 1)).mode & 0o777).toBe(0o600)
    for (let i = 1; i < etas.length; i++)
      await run(config, ["set", "worker-restore", `eta=${etas[i]}`])
    // The five versions before the latest exist, the sixth does not.
    expect(versionList(data)).toEqual([1, 2, 3, 4, 5])
    expect(existsSync(versionPath(data, 6))).toBe(false)
    // Newest first: .1 holds the fifth call, .5 the first.
    expect(etaAt(data, 1)).toBe(etas[4])
    expect(etaAt(data, 5)).toBe(etas[0])
    // Each version is mode 0600.
    for (let n = 1; n <= 5; n++) expect(statSync(versionPath(data, n)).mode & 0o777).toBe(0o600)
  })

  test("a refused call leaves the versions as they were", async () => {
    // A config folder of its own with no roster yet, so the two good sets are the only writes.
    const config = configWith(null)
    const data = dataOf(config)
    await run(config, ["set", "worker-restore", "task=Keep versions", `eta=${inMinutes(30)}`])
    await run(config, ["set", "worker-restore", `eta=${inMinutes(20)}`])
    // The second set kept the first set's roster as .1, the one version so far.
    expect(versionList(data)).toEqual([1])
    const before1 = readFileSync(versionPath(data, 1), "utf8")
    // A key the roster does not know is refused before the write, so nothing is written and no version is added.
    const refused = await run(config, ["set", "worker-restore", "nosuchkey=1"])
    expect(refused.code).not.toBe(0)
    // The versions are unchanged: none added, and .1 still the same text.
    expect(versionList(data)).toEqual([1])
    expect(readFileSync(versionPath(data, 1), "utf8")).toBe(before1)
  })

  test("a version that cannot be rotated still lets the roster write land", async () => {
    // .5 is a non-empty folder, so the rotation's rename of .4 onto it fails; the write must still land regardless.
    const config = configWith(null)
    const data = dataOf(config)
    writeFileSync(versionPath(data, 4), "{}")
    mkdirSync(versionPath(data, 5), { recursive: true })
    writeFileSync(join(versionPath(data, 5), "locked"), "x")
    // .4 exists, so the rotation tries to move it onto the non-empty .5 and fails; roster.json does not yet exist, the set makes it.
    const eta = inMinutes(15)
    const res = await run(config, ["set", "worker-restore", "task=Keep versions", `eta=${eta}`])
    // The write lands: exit 0, the row holds the new eta, the non-empty .5 stays a folder.
    expect(res.code).toBe(0)
    expect(
      JSON.parse(readFileSync(join(config, "playground", "roster.json"), "utf8")).agents.find(
        (a: Agent) => a.name === "worker-restore",
      )?.eta,
    ).toBe(eta)
    expect(statSync(versionPath(data, 5)).isDirectory()).toBe(true)
  })
})

// The write lock, which serialises two roster writes so neither drops the other (#2966).
const lockPathFor = (config: string) => join(config, "playground", "roster.json.lock")
const isoNow = (): string => new Date().toISOString().replace(/\.\d{3}Z$/, "Z")
// The sets still running, which each row's end stops by their own handles, and a count of ended rows, which a row's loop holds against its own start, so a row that times out leaves no set running and no later round asserting, even once the next row has begun.
const lockSets = new Set<Bun.Subprocess>()
let lockRowsEnded = 0
const lockSet = async (
  config: string,
  name: string,
  eta: string,
  hold?: { at: "judge" | "takeover" | "write"; gate: string },
): Promise<{ code: number; err: string }> => {
  const stub = hold ? ["--preload", join(import.meta.dir, "roster-gate-stub.ts")] : []
  const proc = Bun.spawn(["bun", ...stub, script, "set", name, `eta=${eta}`], {
    env: {
      ...process.env,
      CLAUDE_CONFIG_DIR: config,
      PLAYGROUND_DATA_DIR: join(config, "playground"),
      ...(hold ? { ROSTER_GATE: hold.gate, ROSTER_GATE_AT: hold.at } : {}),
    },
    stderr: "pipe",
    stdout: "pipe",
  })
  lockSets.add(proc)
  const code = await proc.exited
  lockSets.delete(proc)
  return { code, err: await new Response(proc.stderr).text() }
}

// Waits for a held call to reach its gate, or for `ms` from its start when the lock may keep it from there.
const reached = async (gate: string, ms = 30_000): Promise<void> => {
  while (!existsSync(`${gate}.up`)) await Bun.sleep(5)
  const end = Date.now() + ms
  while (!existsSync(`${gate}.at`) && Date.now() < end) await Bun.sleep(5)
}
const open = (gate: string) => writeFileSync(`${gate}.go`, "")

const LOCK_ROWS = ["lock-r0", "lock-r1", "lock-r2"] as const
const lockConfig = (): string =>
  configWith(
    LOCK_ROWS.map((name) => ({
      kind: "worker",
      name,
      role: "worker",
      status: "working",
      task: "t",
    })),
  )
const lockEtas = (config: string) => {
  const roster = JSON.parse(
    readFileSync(join(config, "playground", "roster.json"), "utf8"),
  ) as RosterFile
  return LOCK_ROWS.map((name) => agentOf(roster, name)?.eta)
}

describe("the write lock (#2966)", () => {
  afterEach(() => {
    lockRowsEnded++
    for (const proc of lockSets) proc.kill()
  })

  // Two sets on two rows, launched before either is awaited, so both load the same file and race; each round's times are distinct, so a lost change shows on read-back.
  // Its limit of 750 s is its work, 50 rounds of the lock's 15 s wait at most, where 30 s ran out at load5 about 30; not timeout 0, since then an earlier row's spent timer ends this row's sets (oven-sh/bun#50348, measured).
  test("fifty rounds of two overlapping sets each keep both updates", async () => {
    const config = configWith([
      { kind: "worker", name: "lock-r0", role: "worker", status: "working", task: "t" },
      { kind: "worker", name: "lock-r1", role: "worker", status: "working", task: "t" },
    ])
    const ended = lockRowsEnded
    const lost: string[] = []
    for (let round = 0; round < 50; round++) {
      const a = inMinutes(60 + round)
      const b = inMinutes(61 + round)
      const [r0, r1] = await Promise.all([
        lockSet(config, "lock-r0", a),
        lockSet(config, "lock-r1", b),
      ])
      if (lockRowsEnded !== ended) return
      expect(
        r0,
        `round ${round}: lock-r0's write was refused, threw or took the lock over`,
      ).toEqual({
        code: 0,
        err: "",
      })
      expect(
        r1,
        `round ${round}: lock-r1's write was refused, threw or took the lock over`,
      ).toEqual({
        code: 0,
        err: "",
      })
      const roster = JSON.parse(
        readFileSync(join(config, "playground", "roster.json"), "utf8"),
      ) as RosterFile
      if (agentOf(roster, "lock-r0")?.eta !== a) lost.push(`round ${round}: lock-r0`)
      if (agentOf(roster, "lock-r1")?.eta !== b) lost.push(`round ${round}: lock-r1`)
    }
    expect(lost, "updates lost by a write that exited 0").toEqual([])
  }, 750_000)

  // Two calls meet one dead lock, and the second acts on it only once the first is past its own takeover, or held out by the lock.
  test("two calls that meet one stale lock never both hold it", async () => {
    const config = lockConfig()
    writeFileSync(lockPathFor(config), `4194305 ${isoNow()}`)
    const [a, b] = [inMinutes(60), inMinutes(61)]
    const [first, late] = [join(config, "first"), join(config, "late")]
    const lateSet = lockSet(config, "lock-r1", b, { at: "takeover", gate: late })
    await reached(late)
    const firstSet = lockSet(config, "lock-r0", a, { at: "write", gate: first })
    await reached(first, 1500)
    open(late)
    await Promise.race([lateSet, Bun.sleep(1500)])
    open(first)
    const codes = (await Promise.all([firstSet, lateSet])).map((r) => r.code)
    expect({ codes, etas: lockEtas(config) }).toEqual({ codes: [0, 0], etas: [a, b, undefined] })
  }, 60_000)

  // The same with no crash: a call reads a live holder's lock, the holder ends as it should, and a third call takes the lock before the first acts on what it read.
  test("a holder that ends while another call waits leaves the next holder's lock alone", async () => {
    const config = lockConfig()
    const etas = [inMinutes(60), inMinutes(61), inMinutes(62)] as const
    const [first, late, third] = [
      join(config, "first"),
      join(config, "late"),
      join(config, "third"),
    ]
    const firstSet = lockSet(config, "lock-r0", etas[0], { at: "write", gate: first })
    await reached(first)
    const lateSet = lockSet(config, "lock-r1", etas[1], { at: "judge", gate: late })
    await reached(late, 1500)
    open(first)
    await firstSet
    const thirdSet = lockSet(config, "lock-r2", etas[2], { at: "write", gate: third })
    await reached(third, 1500)
    open(late)
    await Promise.race([lateSet, Bun.sleep(1500)])
    open(third)
    const codes = (await Promise.all([firstSet, lateSet, thirdSet])).map((r) => r.code)
    expect({ codes, etas: lockEtas(config) }).toEqual({ codes: [0, 0, 0], etas: [...etas] })
  }, 60_000)

  // The system frees the lock of a write killed outright, so the next writes, two at once, both land.
  test("a write killed while it holds the lock never blocks the next two or loses one", async () => {
    const config = lockConfig()
    const gate = join(config, "killed")
    const killed = lockSet(config, "lock-r2", inMinutes(62), { at: "write", gate })
    await reached(gate)
    for (const proc of lockSets) proc.kill("SIGKILL")
    expect((await killed).code).not.toBe(0)
    const [a, b] = [inMinutes(60), inMinutes(61)]
    const sets = await Promise.all([lockSet(config, "lock-r0", a), lockSet(config, "lock-r1", b)])
    expect(sets.map((r) => r.code)).toEqual([0, 0])
    expect(lockEtas(config)).toEqual([a, b, undefined])
  }, 60_000)

  // An older copy of roster.ts knows roster.json.lock alone, so this row plays one: it takes the file, reads the roster, and writes it back once a new call has met the file.
  test("a write waits for an older copy's lock file, and both updates land", async () => {
    const config = lockConfig()
    const roster = join(config, "playground", "roster.json")
    const [a, b] = [inMinutes(60), inMinutes(61)]
    writeFileSync(lockPathFor(config), `${process.pid} ${isoNow()}`, { flag: "wx" })
    const old = JSON.parse(readFileSync(roster, "utf8")) as RosterFile
    const gate = join(config, "met")
    const set = lockSet(config, "lock-r1", b, { at: "judge", gate })
    await reached(gate)
    open(gate)
    await Promise.race([set, Bun.sleep(500)])
    agentOf(old, "lock-r0")!.eta = a
    writeFileSync(roster, JSON.stringify(old))
    rmSync(lockPathFor(config))
    expect((await set).code).toBe(0)
    expect(lockEtas(config)).toEqual([a, b, undefined])
  }, 60_000)

  // The other way round: a write holds the file an older copy takes by an exclusive create, under a live pid, until it has written.
  test("a write holds the older copy's lock file until it lands", async () => {
    const config = lockConfig()
    const gate = join(config, "holds")
    const set = lockSet(config, "lock-r0", inMinutes(60), { at: "write", gate })
    await reached(gate)
    const pid = Number(readFileSync(lockPathFor(config), "utf8").split(" ")[0])
    expect([...lockSets].map((proc) => proc.pid)).toEqual([pid])
    open(gate)
    expect((await set).code).toBe(0)
    expect(existsSync(lockPathFor(config))).toBe(false)
  }, 60_000)

  // An older copy can take the file between a write's read of it and its check that the pid is gone, so a write removes only the lock it judged.
  test("a write that judged a gone holder leaves an older copy's newer lock in place", async () => {
    const config = lockConfig()
    writeFileSync(lockPathFor(config), `4194305 ${isoNow()}`)
    const gate = join(config, "judged")
    const b = inMinutes(61)
    const set = lockSet(config, "lock-r1", b, { at: "judge", gate })
    await reached(gate)
    const newer = `${process.pid} ${isoNow()}`
    writeFileSync(lockPathFor(config), newer)
    open(gate)
    await Promise.race([set, Bun.sleep(500)])
    expect(existsSync(lockPathFor(config)) && readFileSync(lockPathFor(config), "utf8")).toBe(newer)
    rmSync(lockPathFor(config))
    expect(await set).toEqual({ code: 0, err: "" })
  }, 60_000)

  // A lock whose pid is gone is stale, so the next write takes it over, says so on stderr and leaves none behind; the pid is above every system's pid limit, so no process can hold it (.agents/testing.md's Traps).
  test("a lock left by a process that is gone is taken over, saying so on stderr", async () => {
    const config = configWith([WITH_PR])
    const deadPid = 4_194_305
    writeFileSync(lockPathFor(config), `${deadPid} ${isoNow()}`)
    expect(existsSync(lockPathFor(config))).toBe(true)
    const eta = inMinutes(60)
    const r = await run(config, ["set", "worker-greed", `eta=${eta}`])
    expect(r.code).toBe(0)
    expect(r.err).toContain(`took over ${lockPathFor(config)}, held by gone pid ${deadPid}`)
    expect(agentOf(r.roster, "worker-greed")?.eta).toBe(eta)
    expect(existsSync(lockPathFor(config))).toBe(false)
  })

  // A held lock, an older copy's file or another write's, makes the write wait, then refuse, naming the holder and leaving the roster as it was; the test's timeout, four times the 15 s wait, bounds the wait, since a bound in milliseconds fails on a busy machine.
  test("a live lock makes a write refuse after its wait, naming the holder", async () => {
    const [byFile, byWrite] = [lockConfig(), lockConfig()]
    const eta = inMinutes(60)
    writeFileSync(lockPathFor(byFile), `${process.pid} ${isoNow()}`)
    const gate = join(byWrite, "holds")
    const holder = lockSet(byWrite, "lock-r0", eta, { at: "write", gate })
    await reached(gate)
    const holderPid = [...lockSets][0]!.pid
    const start = Date.now()
    // Started a second on, so it is still waiting on the first write when that one refuses, and one limit has to cover both of its waits.
    const queued = Bun.sleep(1000).then(async () => {
      const from = Date.now()
      const { code } = await lockSet(byFile, "lock-r2", inMinutes(62))
      return { code, took: Date.now() - from }
    })
    const refused = await Promise.all(
      [byFile, byWrite].map((config) => lockSet(config, "lock-r1", inMinutes(61))),
    )
    const took = Date.now() - start
    expect(took).toBeGreaterThanOrEqual(15_000)
    const second = await queued
    expect(second.code).toBe(1)
    // A share of the first write's own wait, so a busy machine stretches both.
    expect(second.took / took).toBeLessThan(1.5)
    expect(refused.map((r) => r.code)).toEqual([1, 1])
    expect(refused[0]!.err).toContain(`${lockPathFor(byFile)} is held by pid ${process.pid}`)
    expect(refused[1]!.err).toContain(`${lockPathFor(byWrite)} is held by pid ${holderPid}`)
    expect(existsSync(lockPathFor(byFile))).toBe(true)
    expect(lockEtas(byFile)).toEqual([undefined, undefined, undefined])
    open(gate)
    expect((await holder).code).toBe(0)
    expect(lockEtas(byWrite)).toEqual([eta, undefined, undefined])
  }, 60_000)

  // SQLite opens a file it cannot write read-only, where its exclusive transaction locks nothing.
  test.skipIf(process.getuid?.() === 0)(
    "a system lock file it cannot write stops a write, leaving the roster as it was",
    async () => {
      const config = lockConfig()
      writeFileSync(`${lockPathFor(config)}.db`, "", { mode: 0o444 })
      const { code, err } = await lockSet(config, "lock-r0", inMinutes(60))
      expect(code).toBe(1)
      expect(err).toContain("roster.json.lock.db")
      expect(lockEtas(config)).toEqual([undefined, undefined, undefined])
    },
  )

  // An empty lock from a write killed between open and writeFile, its mtime over 30 s old, is still taken over, says so on stderr, and the next write lands.
  test("an empty lock over 30 s old is taken over, saying so on stderr, so the next write lands", async () => {
    const config = configWith([WITH_PR])
    writeFileSync(lockPathFor(config), "")
    await utimes(lockPathFor(config), new Date(Date.now()), new Date(Date.now() - 60_000))
    const eta = inMinutes(60)
    const r = await run(config, ["set", "worker-greed", `eta=${eta}`])
    expect(r.code).toBe(0)
    expect(r.err).toContain(`took over ${lockPathFor(config)}, empty and over 30 s old`)
    expect(agentOf(r.roster, "worker-greed")?.eta).toBe(eta)
    expect(existsSync(lockPathFor(config))).toBe(false)
  })
})

describe("an eta write moves its PR's merge-queue entry", () => {
  const queue = JSON.stringify({
    parked: [],
    queue: [{ etaMerge: "2026-10-01T00:00:00Z", item: "Fix the export", pr: 1 }],
  })
  const row = (fields: Partial<Agent> = {}): Agent => ({ ...WITH_PR, ...fields })
  // the run's queue file, seeded, and what it holds after
  const moved = async (agent: Agent, seed: string, args: (at: string) => string[]) => {
    const config = configWith([agent])
    const path = join(config, "playground", "merge-queue.json")
    writeFileSync(path, seed)
    const at = inMinutes(30)
    const r = await run(config, args(at))
    return { ...r, at, queue: readFileSync(path, "utf8") }
  }
  const set = (name: string) => (at: string) => ["set", name, `eta=${at}`]

  test("set and report move the row's eta and the queued etaMerge together", async () => {
    for (const args of [
      set("worker-greed"),
      (at: string) => ["report", "worker-greed", "PR opened", `eta=${at}`],
    ]) {
      const r = await moved(row(), queue, args)
      expect(r.code).toBe(0)
      expect(agentOf(r.roster, "worker-greed")?.eta).toBe(r.at)
      expect(JSON.parse(r.queue)).toEqual({
        parked: [],
        queue: [{ etaMerge: r.at, item: "Fix the export", pr: 1 }],
      })
    }
  })

  test("an unqueued PR, another repo's PR, a checker's row and an empty eta= leave the queue alone", async () => {
    const cases: [Agent, (at: string) => string[]][] = [
      [row({ pr: "https://github.com/acme/app/pull/2" }), set("worker-greed")],
      [row({ pr: "https://github.com/acme/other/pull/1" }), set("worker-greed")],
      [row({ kind: "reviewer", name: "k3v9q2-reviewer" }), set("k3v9q2-reviewer")],
      [row(), () => ["set", "worker-greed", "eta="]],
    ]
    for (const [agent, args] of cases) {
      const r = await moved(agent, queue, args)
      expect(r.code).toBe(0)
      expect(r.queue).toBe(queue)
      expect(r.err).toBe("")
    }
  })

  test("a call the roster refuses moves neither", async () => {
    const r = await moved(row(), queue, (at) => ["set", "worker-greed", `eta=${at}`, "hold=#5"])
    expect(r.code).toBe(2)
    expect(r.queue).toBe(queue)
  })

  test("a queue file that does not read still writes the roster and names the file", async () => {
    const r = await moved(row(), "not valid json", set("worker-greed"))
    expect(r.code).toBe(0)
    expect(agentOf(r.roster, "worker-greed")?.eta).toBe(r.at)
    expect(r.queue).toBe("not valid json")
    expect(r.err.trim().split("\n")).toHaveLength(1)
    expect(r.err).toContain("merge-queue.json")
  })
})
