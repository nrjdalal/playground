import { afterAll, describe, expect, spyOn, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

const { fixtureRestart, resumeFlags, restartArgv, restartPrs, restartSession } =
  await import("../../../../../../api/hono/src/lib/dashboard/restart")
const { unstickPath } = await import("../../../../../../api/hono/src/lib/dashboard/unstick")
type Run = import("../../../../../../api/hono/src/lib/dashboard/restart").Run

const scratch = mkdtempSync(join(tmpdir(), "restart-"))
afterAll(() => rmSync(scratch, { force: true, recursive: true }))

const SESSION = {
  cwd: "/Users/someone/playground/.claude/worktrees/leads",
  name: "dispatcher",
  sessionId: "0f000000-0000-4000-8000-000000000001",
}

// A resume record as spawn.sh writes it at every herdr start: an exec line, then the pairs its start was given.
const record = (name: string, pairs: string) =>
  `#!/bin/bash\n# spawn.sh writes this at every herdr start and resume; spawn.sh restore reads its exec line and the server it ran on.\n# server: playground\nexec /Users/someone/playground/scripts/spawn.sh resume ${name} /nowhere s-${name} ${pairs}\n`

// spawn.sh as a script: each argv recorded, the answers given in turn.
const spawn = (...answers: { code: number; stderr?: string }[]) => {
  const calls: string[][] = []
  const run: Run = async (argv) => {
    calls.push(argv)
    return { stderr: "", stdout: "", ...(answers[calls.length - 1] ?? { code: 0 }) }
  }
  return { calls, run }
}

describe("a restart after a login expires", () => {
  test("an --ssh probe is refused before the close, since spawn.sh resume refuses its record and the close would end it", async () => {
    const { calls, run } = spawn()
    const restarted = await restartSession(
      { ...SESSION, name: "rbwxpg-probe", remote: true },
      {
        data: scratch,
        live: true,
        root: "/p",
        run,
      },
    )
    expect(restarted).toMatchObject({ status: "refused" })
    expect(restarted.status === "refused" && restarted.detail).toContain("another machine")
    expect(calls).toEqual([])
  })

  test("a checker's resume names its pr first, then the rest of its prs, and one naming no pull request, issues alone included, reads null, which the route refuses before the close; a session that is no checker or has no row names none (#1135)", () => {
    const A = "https://github.com/acme/factory/pull/1"
    const B = "https://github.com/acme/factory/pull/2"
    const ISSUE = "https://github.com/acme/factory/issues/5"
    expect(restartPrs(true, { pr: A, prs: [A, B] })).toEqual([A, B])
    expect(restartPrs(true, { pr: B, prs: [A, B] })).toEqual([B, A])
    expect(restartPrs(true, { prs: [A, B] })).toEqual([A, B])
    expect(restartPrs(true, { pr: B })).toEqual([B])
    expect(restartPrs(true, {})).toBeNull()
    expect(restartPrs(true, { prs: [ISSUE] })).toBeNull()
    expect(restartPrs(true, { pr: A, prs: [ISSUE, A] })).toEqual([A, ISSUE])
    expect(restartPrs(true, { prs: ["acme/script/start-up"] })).toBeNull()
    expect(restartPrs(true, { pr: A, prs: [A, "acme/script/start-up"] })).toEqual([
      A,
      "acme/script/start-up",
    ])
    expect(restartPrs(true, undefined)).toBeUndefined()
    expect(restartPrs(false, { pr: A, prs: [A] })).toBeUndefined()
  })

  test("closes the pane spawn.sh opened, then resumes the same session on the account added", async () => {
    const { calls, run } = spawn({ code: 0 }, { code: 0 })
    const done = await restartSession(
      { ...SESSION, account: "made-up@example.com" },
      { data: scratch, live: true, root: "/p", run },
    )
    expect(done).toEqual({ status: "restarted" })
    expect(calls).toEqual([
      ["/p/scripts/spawn.sh", "close", "dispatcher"],
      [
        "/p/scripts/spawn.sh",
        "resume",
        "dispatcher",
        SESSION.cwd,
        SESSION.sessionId,
        "--account",
        "made-up@example.com",
      ],
    ])
  })

  test("from a worktree, both steps run the main checkout's spawn.sh, which refuses a resume from a worktree's copy that differs, so the close would leave the session down", async () => {
    const { calls, run } = spawn()
    await restartSession(SESSION, {
      data: scratch,
      live: true,
      root: "/p/.claude/worktrees/desk",
      run,
    })
    expect(calls.map((argv) => argv.slice(0, 2))).toEqual([
      ["/p/scripts/spawn.sh", "close"],
      ["/p/scripts/spawn.sh", "resume"],
    ])
  })

  // spawn.sh's line shows nowhere else once its step passes, so a Restart once changed a session's model unseen (#4222)
  test("a session that came back on another model has spawn.sh's line in the API's log, and any other writes none", async () => {
    const said =
      "spawn.sh: dispatcher resumes on claude-opus-5-6, since models.claude no longer lists claude-opus-4-5, the model its resume record names"
    const warn = spyOn(console, "warn").mockImplementation(() => {})
    try {
      for (const stderr of ["the pane opened\n", `the pane opened\n${said}\n`]) {
        const { run } = spawn({ code: 0 }, { code: 0, stderr })
        const done = await restartSession(SESSION, { data: scratch, live: true, root: "/p", run })
        expect(done).toEqual({ status: "restarted" })
      }
      expect(warn.mock.calls).toEqual([[`restart: ${said}`]])
    } finally {
      warn.mockRestore()
    }
  })

  test("with no account it resumes on this Mac's own login, naming no --account", () => {
    expect(restartArgv("/p", SESSION)[1]).toEqual([
      "/p/scripts/spawn.sh",
      "resume",
      "dispatcher",
      SESSION.cwd,
      SESSION.sessionId,
    ])
  })

  test("a checker's restart names the PRs its row lists, so its resume on the row close ended starts again (#1135)", async () => {
    const { calls, run } = spawn({ code: 0 }, { code: 0 })
    const prs = [
      "https://github.com/acme/factory/pull/1",
      "https://github.com/acme/factory/issues/2",
    ]
    const checker = { ...SESSION, name: "reviewer-brave-otter", prs }
    expect(await restartSession(checker, { data: scratch, live: true, root: "/p", run })).toEqual({
      status: "restarted",
    })
    expect(calls[1]).toEqual([
      "/p/scripts/spawn.sh",
      "resume",
      "reviewer-brave-otter",
      SESSION.cwd,
      SESSION.sessionId,
      "--pr",
      prs.join(","),
    ])
  })

  test("a resume names the model and the effort its record names, a checker its effort alone, and a pin spawn.sh refuses a model beside none (#4102)", () => {
    const data = join(scratch, "flags")
    mkdirSync(join(data, "resume"), { recursive: true })
    mkdirSync(join(data, "backends"), { recursive: true })
    const PR = "https://github.com/acme/factory/pull/1"
    const records: Record<string, string> = {
      "r1-worker": record("r1-worker", "--model claude-opus-5-5 --effort xhigh"),
      "r2-reviewer": record("r2-reviewer", `--model claude-opus-5-6 --effort max --pr ${PR}`),
      // an exec line whose pairs do not read as restore reads them: one pair with no value
      "r4-worker": record("r4-worker", "--model"),
      "r5-worker": record("r5-worker", "--model claude-opus-5-5 --effort low"),
      "r6-worker": record("r6-worker", "--model claude-opus-5-5 --effort high"),
      // a checker of two PRs, whose comma spawn.sh's %q escapes
      "r9-reviewer": record("r9-reviewer", `--effort max --pr ${PR}\\,${PR}0`),
      // a model models.claude no longer lists
      "r8-worker": record("r8-worker", "--model claude-opus-4-5 --effort low"),
      // an exec line that is no resume restore runs
      "r7-worker":
        "#!/bin/bash\n# server: playground\nexec /Users/someone/playground/scripts/spawn.sh start r7-worker\n",
    }
    const pins: Record<string, string> = {
      "r2-reviewer": "claude\n",
      "r5-worker": "claude-code local 3100\n",
      "r6-worker": "codex openai\n",
    }
    for (const [name, body] of Object.entries(records))
      writeFileSync(join(data, "resume", `${name}.sh`), body)
    for (const [name, pin] of Object.entries(pins)) writeFileSync(join(data, "backends", name), pin)
    expect(resumeFlags("r1-worker", { data })).toEqual({
      effort: "xhigh",
      model: "claude-opus-5-5",
    })
    // a reviewer runs on models.checker alone, so its record's model is dropped and its effort kept
    expect(resumeFlags("r2-reviewer", { checker: true, data })).toEqual({ effort: "max" })
    expect(resumeFlags("r9-reviewer", { checker: true, data })).toEqual({ effort: "max" })
    // no record at all adds nothing
    expect(resumeFlags("r3-worker", { data })).toEqual({})
    expect(resumeFlags("r4-worker", { data })).toEqual({})
    // a local pin takes the effort, which spawn.sh reads by its value alone, and no model, which it refuses beside the pin
    expect(resumeFlags("r5-worker", { data })).toEqual({ effort: "low" })
    // a codex pin runs on the model its own config names, so it takes neither
    expect(resumeFlags("r6-worker", { data })).toEqual({})
    expect(resumeFlags("r7-worker", { data })).toEqual({})
    // a model models.claude no longer lists is passed on, since spawn.sh's resume puts the session on models.default itself
    expect(resumeFlags("r8-worker", { data })).toEqual({ effort: "low", model: "claude-opus-4-5" })
  })

  test("a restart's resume names the model and the effort its record names (#4102)", async () => {
    const data = join(scratch, "run")
    mkdirSync(join(data, "resume"), { recursive: true })
    writeFileSync(
      join(data, "resume", "dispatcher.sh"),
      record("dispatcher", "--model claude-opus-5-5 --effort xhigh"),
    )
    const { calls, run } = spawn({ code: 0 }, { code: 0 })
    expect(await restartSession(SESSION, { data, live: true, root: "/p", run })).toEqual({
      status: "restarted",
    })
    expect(calls[0]).toEqual(["/p/scripts/spawn.sh", "close", "dispatcher"])
    expect(calls[1]).toEqual([
      "/p/scripts/spawn.sh",
      "resume",
      "dispatcher",
      SESSION.cwd,
      SESSION.sessionId,
      "--effort",
      "xhigh",
      "--model",
      "claude-opus-5-5",
    ])
  })

  test("a checker's restart keeps its record's effort and drops its model, since spawn.sh runs one on models.checker alone (#4102)", async () => {
    const data = join(scratch, "checker")
    mkdirSync(join(data, "resume"), { recursive: true })
    const PR = "https://github.com/acme/factory/pull/1"
    writeFileSync(
      join(data, "resume", "reviewer-brave-otter.sh"),
      record("reviewer-brave-otter", `--model claude-opus-5-6 --effort max --pr ${PR}`),
    )
    const { calls, run } = spawn({ code: 0 }, { code: 0 })
    expect(
      await restartSession(
        { ...SESSION, name: "reviewer-brave-otter", prs: [PR] },
        {
          checker: true,
          data,
          live: true,
          root: "/p",
          run,
        },
      ),
    ).toEqual({ status: "restarted" })
    expect(calls[1]).toEqual([
      "/p/scripts/spawn.sh",
      "resume",
      "reviewer-brave-otter",
      SESSION.cwd,
      SESSION.sessionId,
      "--effort",
      "max",
      "--pr",
      PR,
    ])
  })

  test("a refused close stops it there, with spawn.sh's own words", async () => {
    const { calls, run } = spawn({ code: 1, stderr: "spawn.sh: no pane is labelled dispatcher\n" })
    expect(await restartSession(SESSION, { data: scratch, live: true, root: "/p", run })).toEqual({
      detail: "spawn.sh: no pane is labelled dispatcher",
      status: "refused",
    })
    expect(calls).toHaveLength(1)
  })

  test("a fixture stack runs nothing and clears only that session's login block", () => {
    const path = join(scratch, "state.json")
    const blocked = [
      { kind: "login", name: "dispatcher" },
      { kind: "usage-limit", name: "dispatcher" },
      { kind: "login", name: "planner" },
    ]
    writeFileSync(path, JSON.stringify({ blocked, writtenAt: "2026-12-31T12:00:00.000Z" }))
    fixtureRestart("dispatcher", path)
    const state = JSON.parse(readFileSync(path, "utf8"))
    expect(state.blocked).toEqual(blocked.slice(1))
    expect(state.writtenAt).toBe("2026-12-31T12:00:00.000Z")
  })

  test("a fixture stack's restart runs no spawn.sh, though its root names the main checkout", async () => {
    const path = unstickPath()
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, JSON.stringify({ blocked: [] }))
    const { calls, run } = spawn()
    expect(await restartSession(SESSION, { live: false, root: "/p", run })).toEqual({
      status: "restarted",
    })
    expect(calls).toEqual([])
  })
})
