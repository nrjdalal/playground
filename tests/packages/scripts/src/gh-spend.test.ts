import { afterAll, describe, expect, test } from "bun:test"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  ghLogin,
  logSpent,
  pointsOf,
  type Reading,
  readingOf,
  spendLog,
  type Spent,
  summary,
  tally,
} from "../../../../packages/scripts/src/gh-spend"
import { scratchEnv } from "../../../scratch-env"
import { storeWith } from "../../../scripts/hooks/render-set"

const ROOT = join(import.meta.dir, "..", "..", "..", "..")
const dir = mkdtempSync(join(tmpdir(), "gh-spend-"))
afterAll(() => rmSync(dir, { force: true, recursive: true }))

const limit = (used: number, remaining: number, reset = 1798010382) => ({
  limit: 5000,
  remaining,
  reset,
  used,
})
const answer = (core: object, graphql: object) =>
  JSON.stringify({ resources: { core, graphql, search: limit(0, 30) } })

describe("a reading of GitHub's own count", () => {
  test("keeps each limit's used, remaining and reset, with the login", () => {
    expect(
      readingOf(answer(limit(2779, 2221), limit(532, 4468)), "2026-12-23T07:53:00Z", "me"),
    ).toEqual({
      at: "2026-12-23T07:53:00Z",
      limits: { core: limit(2779, 2221), graphql: limit(532, 4468) },
      login: "me",
    })
  })

  test("reads suspect when used and remaining cannot both be true, and not for a limit gone past", () => {
    const at = "2026-12-20T17:26:00Z"
    expect(readingOf(answer(limit(10, 4990), limit(0, 0)), at, "me").suspect).toBe(true)
    expect(readingOf(answer(limit(10, 59), limit(5, 4995)), at, "me").suspect).toBe(true)
    expect(readingOf(answer(limit(5012, 0), limit(5, 4995)), at, "me").suspect).toBeUndefined()
  })
})

describe("one gh call's points", () => {
  test("are a query's own cost, summed over its pages, and 1 for a REST call", () => {
    const page = (cost: number) => `{"data":{"rateLimit":{"cost":${cost},"remaining":9},"x":1}}`
    expect(pointsOf(["api", "graphql", "-f", "query=x"], `[${page(3)},${page(4)}]`)).toEqual({
      core: 0,
      graphql: 7,
    })
    expect(pointsOf(["api", "repos/a/b"], "{}")).toEqual({ core: 1, graphql: 0 })
    expect(pointsOf(["api", "rate_limit"], "{}")).toEqual({ core: 0, graphql: 0 })
  })

  test("are at least 1 where gh shows no cost", () => {
    const hidden = { atLeast: true as const, core: 0, graphql: 1 }
    expect(pointsOf(["pr", "view", "9"], "{}")).toEqual(hidden)
    expect(pointsOf(["api", "graphql", "-f", "query=x"], "")).toEqual(hidden)
    expect(pointsOf(["api", "repos/a/b/pulls/9/files", "--paginate"], "")).toEqual({
      atLeast: true,
      core: 1,
      graphql: 0,
    })
  })

  test("add up to one run, and the next run starts at 0", () => {
    const run = tally()
    run.add(["api", "repos/a/b"], "")
    run.add(["pr", "view", "9"], "")
    expect(run.take()).toEqual({ atLeast: true, core: 1, graphql: 1 })
    expect(run.take()).toEqual({ core: 0, graphql: 0 })
  })
})

describe("a caller's line", () => {
  const saved = process.env.PLAYGROUND_DATA_DIR
  const into = (data: string, write: () => void) => {
    process.env.PLAYGROUND_DATA_DIR = data
    try {
      write()
    } finally {
      if (saved === undefined) delete process.env.PLAYGROUND_DATA_DIR
      else process.env.PLAYGROUND_DATA_DIR = saved
    }
  }

  test("holds its name, login and points, and a run that spent nothing writes none", () => {
    const data = join(dir, "line")
    into(data, () => logSpent("pr:merge", { core: 0, graphql: 0 }, () => "me"))
    expect(existsSync(spendLog(data))).toBe(false)
    into(data, () => logSpent("pr:merge", { atLeast: true, core: 4, graphql: 2 }, () => "me"))
    const { at, ...line } = JSON.parse(readFileSync(spendLog(data), "utf8"))
    expect(Date.parse(at)).toBeGreaterThan(0)
    expect(line).toEqual({ atLeast: true, caller: "pr:merge", core: 4, graphql: 2, login: "me" })
  })

  test("never fails its caller when the log cannot be written", () => {
    const data = join(dir, "blocked")
    writeFileSync(data, "a file where the folder goes")
    into(data, () => logSpent("pr:merge", { core: 1, graphql: 0 }, () => "me"))
    into(join(dir, "no-gh"), () =>
      logSpent("pr:merge", { core: 1, graphql: 0 }, () => {
        throw new Error("gh is not on PATH")
      }),
    )
  })

  test("names a token in the environment as one, with nothing of it", () => {
    expect(ghLogin({ GH_TOKEN: "made-up-value" })).toBe("env token")
    expect(ghLogin({ GITHUB_TOKEN: "made-up-value" })).toBe("env token")
  })
})

describe("the hour's sum", () => {
  const reset = (iso: string) => Date.parse(iso) / 1000
  const reading: Reading = {
    at: "2026-12-23T07:53:00Z",
    limits: {
      core: limit(100, 4900, reset("2026-12-23T08:10:00Z")),
      graphql: limit(60, 4940, reset("2026-12-23T08:30:00Z")),
    },
    login: "me",
  }
  const spent = (at: string, caller: string, core: number, graphql: number, more = {}): Spent => ({
    at: `2026-12-23T${at}:00Z`,
    caller,
    core,
    graphql,
    login: "me",
    ...more,
  })
  const log = [
    spent("07:05", "ops-sweep", 9, 9),
    spent("07:20", "pr:merge", 20, 5, { atLeast: true }),
    spent("07:35", "ops-sweep", 0, 6),
    spent("07:40", "ops-sweep", 0, 6),
    spent("07:45", "pr-board", 2, 9),
    spent("07:46", "pr-board", 50, 50, { login: "other" }),
    reading,
    spent("07:58", "pr-board", 0, 9),
    spent("08:05", "pr:merge", 7, 3, { atLeast: true }),
    spent("08:20", "pr-board", 0, 9),
    spent("08:40", "pr-board", 0, 9),
  ]
    .map((line) => `${JSON.stringify(line)}\n`)
    .join("")

  test("counts each caller from the start of GitHub's own window to the reading, leaves the rest to the sessions, and names what callers spent from there to the reset", () => {
    expect(summary(log, "2026-12-23T07")).toBe(
      [
        "core, 07:10Z to 07:53Z, me: 100 of 5000 points",
        "  pr-board: 2",
        "  pr:merge: at least 20",
        "  sessions and other callers: at most 78",
        "  after the reading, to 08:10Z: pr:merge at least 7",
        "graphql, 07:30Z to 07:53Z, me: 60 of 5000 points",
        "  ops-sweep: 12",
        "  pr-board: 9",
        "  sessions and other callers: 39",
        "  after the reading, to 08:30Z: pr-board 18, pr:merge at least 3",
      ].join("\n"),
    )
    expect(summary(log)).toBe(summary(log, "2026-12-23T07"))
  })

  test("skips a line cut short", () => {
    expect(summary(`{"at":"2026-12-2\n${log}`)).toBe(summary(log))
  })

  test("sums nothing from a suspect reading, and says when an hour has none", () => {
    const bad = `${JSON.stringify({ ...reading, suspect: true })}\n`
    expect(summary(bad)).toStartWith("the reading at 2026-12-23T07:53:00Z is suspect")
    expect(summary(bad)).not.toContain("sessions and other callers")
    expect(summary(log, "2026-12-23T06")).toBe("no reading in 2026-12-23T06")
  })
})

describe("each fixed caller logs its run", () => {
  const home = join(dir, "home")
  const bin = join(dir, "bin")
  mkdirSync(home)
  mkdirSync(bin)
  // A gh that knows its login, answers every GraphQL query with a cost of 3, and refuses the rest.
  writeFileSync(
    join(bin, "gh"),
    `#!/bin/sh
case "$1 $2" in
  "config get") echo me ;;
  "api graphql") echo '{"data":{"rateLimit":{"cost":3},"repository":{},"search":{"nodes":[]},"viewer":{"login":"me"}}}' ;;
  *) echo "no such PR" >&2; exit 1 ;;
esac
`,
  )
  chmodSync(join(bin, "gh"), 0o755)
  const envAt = (data: string) =>
    scratchEnv(home, { PATH: `${bin}:${process.env.PATH}`, PLAYGROUND_DATA_DIR: data })
  const linesAt = (data: string): Spent[] =>
    existsSync(spendLog(data))
      ? readFileSync(spendLog(data), "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line))
      : []

  test.each([
    ["pr:merge", "cli.ts", ["9", "--explain"]],
    ["pr:train", "train-cli.ts", ["forecast"]],
  ])("%s, on a run that refuses too", (caller, file, args) => {
    const data = join(dir, file)
    mkdirSync(data)
    storeWith(data, {}, { "factory.repo": "acme/factory" })
    const run = Bun.spawnSync(
      [
        process.execPath,
        "--no-env-file",
        join(ROOT, "packages/scripts/src/pr-merge", file),
        ...args,
        "--repo",
        "acme/app",
      ],
      { cwd: ROOT, env: envAt(data), stderr: "pipe", timeout: 30_000 },
    )
    expect(run.exitCode).toBe(1)
    const [line] = linesAt(data)
    expect(line, run.stderr.toString()).toMatchObject({ caller, login: "me" })
    expect(line!.core + line!.graphql).toBeGreaterThan(0)
  })

  // Read from its text, since a real pass starts the ops jobs and prunes docker.
  test("ops-sweep, with the cost GitHub gave each of its queries", async () => {
    const text = await Bun.file(join(ROOT, "packages/scripts/src/ops-sweep/cli.ts")).text()
    expect(text).toContain('if (argv[0] === "gh") points.add(argv.slice(1), out)')
    expect(text).toContain('logSpent("ops-sweep", points.take())')
    for (const file of ["sweep.ts", "ship-now.ts"]) {
      const source = await Bun.file(join(ROOT, "packages/scripts/src/ops-sweep", file)).text()
      const queries = source.match(/const query = `.{24}/g) ?? []
      expect(queries.length).toBe(source.split('"graphql"').length - 1)
      for (const query of queries) expect(query).toStartWith("const query = `{ rateLimit { cost }")
    }
  })
})
