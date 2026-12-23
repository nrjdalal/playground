import { afterAll, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { parsePlan } from "../../../../../api/hono/src/lib/apps/plan"
import { runPlan } from "../../../../../packages/scripts/src/playground/plan-lanes"

const LANES = join(import.meta.dir, "../../../../../packages/scripts/src/playground/plan-lanes.ts")
const CLI = join(import.meta.dir, "../../../../../packages/scripts/src/playground/cli.ts")
const root = mkdtempSync(join(tmpdir(), "plan-lanes-"))
afterAll(() => rmSync(root, { force: true, recursive: true }))

const NOW = new Date("2026-10-07T10:00:00Z")
const AT = "2026-10-07T10:00:00Z"

const item = (id: string) => ({
  id,
  outcome: `What ${id} does.`,
  size: "small",
  title: `Item ${id}`,
})

const seed = () => {
  const data = mkdtempSync(join(root, "data-"))
  mkdirSync(join(data, "bundles"))
  const path = join(data, "bundles", "plan.json")
  writeFileSync(
    path,
    JSON.stringify({
      generatedAt: "2026-10-06T00:00:00Z",
      later: [{ id: "12" }],
      lanes: [
        { id: "easy", items: [item("1"), item("2")], title: "Easy" },
        { id: "hard", items: [], testArea: "tests", title: "Hard" },
      ],
    }),
  )
  return { data, path }
}

const run = (path: string, words: string[]) => runPlan(words, { now: () => NOW, path })
const raw = (path: string) => JSON.parse(readFileSync(path, "utf8"))
const read = (path: string) => parsePlan(readFileSync(path, "utf8"), NOW)
const ids = (path: string, lane: string) =>
  read(path)
    .plan?.lanes.find((l) => l.id === lane)
    ?.items.map((i) => i.id)

const ADD = ["add", "easy", "3", "--title", "Item 3", "--outcome", "What 3 does."]

describe("plan add", () => {
  test("writes a row the reader reads back, keeping what it does not know and one backup", () => {
    const { path } = seed()
    const before = readFileSync(path, "utf8")
    expect(run(path, ADD).code).toBe(0)
    expect(read(path).problems).toEqual([])
    expect(ids(path, "easy")).toEqual(["1", "2", "3"])
    expect(raw(path).generatedAt).toBe(AT)
    expect(raw(path).later).toEqual([{ id: "12" }])
    expect(raw(path).lanes[0].items[0].size).toBe("small")
    expect(raw(path).lanes[1].testArea).toBe("tests")
    expect(readFileSync(`${path}.bak`, "utf8")).toBe(before)
  })

  test("--rank puts it at that place in the lane", () => {
    const { path } = seed()
    expect(run(path, [...ADD, "--rank", "2"]).code).toBe(0)
    expect(ids(path, "easy")).toEqual(["1", "3", "2"])
  })

  test.each([
    ["an unknown lane", ["add", "nope", "3", "--title", "t", "--outcome", "o"], "no lane nope"],
    ["an id already there", ["add", "hard", "1", "--title", "t", "--outcome", "o"], "1 is already"],
    ["no outcome line", ["add", "easy", "3", "--title", "t"], "usage:"],
    ["a rank that is no place", [...ADD, "--rank", "0"], "usage:"],
    ["an unknown verb", ["drop", "1"], "usage:"],
  ])("refuses %s and writes nothing", (_, words, why) => {
    const { path } = seed()
    const before = readFileSync(path, "utf8")
    const out = run(path, words)
    expect(out.code).not.toBe(0)
    expect(out.line).toContain(why)
    expect(readFileSync(path, "utf8")).toBe(before)
  })
})

describe("plan move, claim and done", () => {
  test("move takes the item to the end of the lane named", () => {
    const { path } = seed()
    expect(run(path, ["move", "1", "hard"]).code).toBe(0)
    expect(ids(path, "easy")).toEqual(["2"])
    expect(ids(path, "hard")).toEqual(["1"])
  })

  test("claim names the session and the time, on the item and in flight, once", () => {
    const { path } = seed()
    expect(run(path, ["claim", "1", "worker-a"]).code).toBe(0)
    expect(run(path, ["claim", "1", "worker-b"]).code).toBe(0)
    expect(read(path).problems).toEqual([])
    expect(raw(path).lanes[0].items[0]).toMatchObject({
      start: AT,
      status: "IN FLIGHT",
      worker: "worker-b",
    })
    expect(read(path).plan?.inFlight).toEqual([
      { id: "1", outcome: "What 1 does.", since: AT, worker: "worker-b" },
    ])
  })

  test("claim keeps what the in-flight row holds, and clears an old finish", () => {
    const { path } = seed()
    const flying = raw(path)
    const eta = "2026-10-08T00:00:00Z"
    const pr = "https://github.com/example/app/pull/7"
    Object.assign(flying.lanes[0].items[0], { finish: AT, status: "DONE" })
    flying.inFlight = [{ eta, id: "1", note: "kept", outcome: "old", pr, worker: "worker-a" }]
    writeFileSync(path, JSON.stringify(flying))
    expect(run(path, ["claim", "1", "worker-b"]).code).toBe(0)
    expect(raw(path).inFlight).toEqual([
      { eta, id: "1", note: "kept", outcome: "What 1 does.", pr, since: AT, worker: "worker-b" },
    ])
    expect(raw(path).lanes[0].items[0].finish).toBeNull()
  })

  test("claim keeps the forecast finish of an item not done", () => {
    const { path } = seed()
    const forecast = raw(path)
    const finish = "2026-10-09T00:00:00Z"
    Object.assign(forecast.lanes[0].items[0], { finish, status: "READY" })
    writeFileSync(path, JSON.stringify(forecast))
    expect(run(path, ["claim", "1", "worker-a"]).code).toBe(0)
    expect(raw(path).lanes[0].items[0].finish).toBe(finish)
  })

  test("done stamps the finish and takes the item out of flight", () => {
    const { path } = seed()
    run(path, ["claim", "1", "worker-a"])
    expect(run(path, ["done", "1"]).code).toBe(0)
    expect(read(path).problems).toEqual([])
    expect(raw(path).lanes[0].items[0]).toMatchObject({ finish: AT, status: "DONE" })
    expect(read(path).plan?.inFlight).toEqual([])
  })

  test.each([
    [["move", "9", "hard"], "no item 9"],
    [["move", "1", "nope"], "no lane nope"],
    [["claim", "9", "worker-a"], "no item 9"],
    [["done", "9"], "no item 9"],
  ])("refuses %j and writes nothing", (words, why) => {
    const { path } = seed()
    const before = readFileSync(path, "utf8")
    expect(run(path, words)).toEqual({ code: 1, line: `playground plan: ${why} in the plan` })
    expect(readFileSync(path, "utf8")).toBe(before)
  })

  test("refuses an item the Dashboard would refuse", () => {
    const { path } = seed()
    const broken = raw(path)
    delete broken.lanes[0].items[0].outcome
    writeFileSync(path, JSON.stringify(broken))
    const before = readFileSync(path, "utf8")
    const out = run(path, ["move", "1", "hard"])
    expect(out.code).toBe(1)
    expect(out.line).toContain("outcome")
    expect(readFileSync(path, "utf8")).toBe(before)
  })
})

describe("what a command leaves alone", () => {
  test("every field it does not know, and a parked item's pr", () => {
    const { path } = seed()
    const parked = raw(path)
    const pr = "https://github.com/example/app/pull/7"
    Object.assign(parked.lanes[0].items[0], { note: { why: "parked" }, pr })
    writeFileSync(path, JSON.stringify(parked))
    for (const words of [
      ["move", "1", "hard"],
      ["claim", "1", "worker-a"],
      ["done", "1"],
    ])
      expect(run(path, words).code).toBe(0)
    expect(raw(path).lanes[1].items[0]).toMatchObject({
      note: { why: "parked" },
      pr,
      size: "small",
    })
    expect(raw(path).lanes[1].testArea).toBe("tests")
    expect(raw(path).later).toEqual([{ id: "12" }])
  })

  test("a file that changed between its read and its write, writing nothing", () => {
    const { path } = seed()
    const other = readFileSync(path, "utf8").replace("Item 2", "Item two")
    const out = runPlan(["done", "1"], {
      now: () => {
        writeFileSync(path, other)
        return NOW
      },
      path,
    })
    expect(out).toEqual({
      code: 1,
      line: "playground plan: the plan file changed while this ran; run it again",
    })
    expect(readFileSync(path, "utf8")).toBe(other)
    expect(existsSync(`${path}.bak`)).toBe(false)
  })
})

describe("playground plan", () => {
  test("edits the data folder's plan from a factory session", () => {
    const { data, path } = seed()
    const out = Bun.spawnSync([process.execPath, "--no-env-file", CLI, "plan", ...ADD], {
      env: {
        HOME: data,
        PATH: process.env.PATH,
        PLAYGROUND_DATA_DIR: data,
        PLAYGROUND_ROLE: "worker",
      },
    })
    expect(out.stderr.toString()).toBe("")
    expect(out.exitCode).toBe(0)
    expect(raw(path).lanes[0].items.map((i: { id: string }) => i.id)).toEqual(["1", "2", "3"])
  })
})

describe("the lock", () => {
  test("writers running at once all land", async () => {
    const { path } = seed()
    const added = ["a", "b", "c", "d", "e", "f"]
    const codes = await Promise.all(
      added.map(
        (id) =>
          Bun.spawn([
            process.execPath,
            "-e",
            `import { runPlan } from ${JSON.stringify(LANES)}; process.exit(runPlan(["add", "hard", "${id}", "--title", "t", "--outcome", "o"], { now: () => new Date("${AT}"), path: ${JSON.stringify(path)} }).code)`,
          ]).exited,
      ),
    )
    expect(codes).toEqual(added.map(() => 0))
    expect(ids(path, "hard")?.sort()).toEqual(added)
  })
})
