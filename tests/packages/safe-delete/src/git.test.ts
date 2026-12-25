import { describe, expect, spyOn, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

import {
  clock,
  git,
  gitLater,
  MAX_STARTS,
  noStarts,
  withGitCount,
} from "../../../../packages/safe-delete/src/git"

const ROOT = join(import.meta.dir, "..", "..", "..", "..")

// One call's count, the causes it noted, and the starts Bun was asked for, each answered with no process; `takes` moves the made-up clock while a start runs.
const counted = (left: number, made = 0, takes = 0) => {
  const notes: string[] = []
  const timeouts: (number | undefined)[] = []
  let now = 1_000
  const time = spyOn(performance, "now").mockImplementation(() => now)
  const spawn = spyOn(Bun, "spawnSync").mockImplementation(((
    _: string[],
    options: { timeout?: number },
  ) => {
    timeouts.push(options.timeout)
    now += takes
    return { exitCode: 0, stdout: Buffer.from("read") }
  }) as never)
  const starts = noStarts()
  starts[0] = made
  const count = { note: (cause: string) => notes.push(cause), starts, until: clock() + left }
  const asks = <T>(body: () => T): T => {
    try {
      return withGitCount(count, body)
    } finally {
      time.mockRestore()
      spawn.mockRestore()
    }
  }
  return { asks, notes, starts, timeouts, wait: (ms: number) => (now += ms) }
}

describe("a start of git inside a hook call", () => {
  test("the last start under the limit runs, and the next one does not", () => {
    const call = counted(5_000, MAX_STARTS - 1)
    call.asks(() => {
      expect(git(["status"]).stdout).toBe("read")
      expect(call.notes).toEqual([])
      expect(() => git(["status"])).toThrow(RangeError)
    })
    expect(call.timeouts).toHaveLength(1)
    expect(call.notes).toEqual([`more than ${MAX_STARTS} starts of git`])
  })

  test("it runs for the time the call has left, or its own when that is shorter", () => {
    const call = counted(5_000)
    call.asks(() => {
      git(["status"])
      git(["status"], { timeout: 2_000 })
      call.wait(4_000)
      git(["status"], { timeout: 2_000 })
    })
    expect(call.timeouts).toEqual([5_000, 2_000, 1_000])
    expect(call.notes).toEqual([])
  })

  test("none runs once the call's time has passed", () => {
    const call = counted(5_000)
    call.asks(() => {
      call.wait(5_000)
      expect(() => git(["status"])).toThrow(RangeError)
      expect(() => gitLater(["status"])).toThrow(RangeError)
    })
    expect(call.timeouts).toEqual([])
    expect(call.notes).toEqual(["git past the guards' time", "git past the guards' time"])
  })

  test("one that uses up the call's time gives no answer", () => {
    const call = counted(5_000, 0, 5_000)
    call.asks(() => expect(() => git(["status"])).toThrow(RangeError))
    expect(call.timeouts).toEqual([5_000])
    expect(call.notes).toEqual(["git past the guards' time"])
  })

  test("one started without a wait counts, and tells when it used up the call's time", async () => {
    const notes: string[] = []
    const starts = noStarts()
    const count = { note: (cause: string) => notes.push(cause), starts, until: clock() + 60_000 }
    await withGitCount(count, async () => {
      const spawn = spyOn(Bun, "spawn")
      const { child, inTime } = gitLater(["--version"])
      const timeout = spawn.mock.calls[0]?.[1]?.timeout
      spawn.mockRestore()
      expect(timeout).toBeGreaterThan(0)
      expect(timeout).toBeLessThanOrEqual(60_000)
      expect(await child.exited).toBe(0)
      inTime()
      expect(notes).toEqual([])
      const real = performance.now()
      const time = spyOn(performance, "now").mockImplementation(() => real + 120_000)
      try {
        expect(inTime).toThrow(RangeError)
      } finally {
        time.mockRestore()
      }
    })
    expect(starts[0]).toBe(1)
    expect(notes).toEqual(["git past the guards' time"])
  })
})

test("git keeps the timeout its caller gives", () => {
  expect(git(["--version"]).stdout).toStartWith("git version")
  const spawn = spyOn(Bun, "spawnSync")
  try {
    git(["--version"], { timeout: 9_000 })
    expect(spawn.mock.calls[0]?.[1]).toMatchObject({ timeout: 9_000 })
  } finally {
    spawn.mockRestore()
  }
})

// The bundles a Bash call runs, which hold what a guard can reach and nothing else, and which hooks-bundle.test.ts holds to their sources
const BUNDLES = ["guards", "no-extensions-write-worker"]

// Each use of Bun past the members that start nothing, each list that opens with git, and each module that starts programs
const startsIn = (text: string) =>
  text.match(
    /\bBun\b(?!\.(?:deepEquals|file|Glob|sleep|stdin|which|write)\b)[^\n]{0,28}|\[\s*["'`](?:[^"'`\n]*\/)?git["'`][^\n]{0,20}|(?:from|import|require)\s*\(?\s*["'](?:bun|(?:node:)?child_process)["']/g,
  ) ?? []

test("the guards start git through git.ts alone, and any new start of a program is read here first", () => {
  const found = BUNDLES.map((name) =>
    startsIn(readFileSync(join(ROOT, "scripts", "hooks", "bundled", `${name}.js`), "utf8")),
  )
  expect(found).toEqual([
    [
      'Bun.spawnSync(["git", ...args],',
      'Bun.spawn(["git", ...args], { e',
      "Bun.spawn(command, {",
      'Bun.spawn(["bun", setting, "ses',
      // a word no-stash looks for in a script, never a program
      '["git"]));',
      'Bun.spawnSync(["/bin/ps", "-axo',
      "Bun.spawn([docker, ...args], {",
      "Bun.spawn(command, { cwd, env, ",
      "Bun.spawn(argv, { env, stderr: ",
      // the PR head's read, which output() gives to gitLater
      '["git", "ls-remote", url, ',
      "Bun.spawn([process.execPath, li",
    ],
    ['Bun.spawnSync(["git", ...args],', 'Bun.spawn(["bun", setting, "ses'],
  ])
})

test.each([
  'const p = Bun.spawnSync(["git", "status"])',
  'const p = output(["git", "status"])',
  'const p = output(["/usr/bin/git", "status"])',
  "await Bun.$`git status`",
  'Bun["spawn"](command)',
  "(Bun).spawnSync(command)",
  "const { spawnSync } = Bun",
  "const other = globalThis.Bun",
  'import { $ } from "bun"',
  '(await import("bun")).spawnSync(command)',
  'import { execSync } from "node:child_process"',
  'const { execSync } = require("child_process")',
])("a new start of a program is seen: %s", (line) => {
  expect(startsIn(line).length).toBeGreaterThan(0)
})
