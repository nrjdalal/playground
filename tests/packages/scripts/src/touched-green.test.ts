import { describe, expect, spyOn, test } from "bun:test"
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  docsOnly,
  failedRows,
  MARK,
  markGreen,
  PASSED,
  pushRefusal,
  readsDocs,
  worktree,
  type MarkIo,
} from "../../../../packages/scripts/src/touched-green"
import { scratchEnv } from "../../../scratch-env"

// PG-3837: started from another worktree's folder, a run tested that folder's branch and marked it
describe("worktree", () => {
  test("names the worktree its own file sits in, run from another repo's folder", () => {
    const dir = mkdtempSync(join(tmpdir(), "touched-green-worktree-"))
    const back = process.cwd()
    try {
      expect(Bun.spawnSync(["git", "init", "-q"], { cwd: dir }).exitCode).toBe(0)
      process.chdir(dir)
      expect(realpathSync(worktree())).toBe(realpathSync(join(import.meta.dir, "../../../..")))
    } finally {
      process.chdir(back)
      rmSync(dir, { force: true, recursive: true })
    }
  })
})

const ZERO = "0".repeat(40)
const OLD = "a".repeat(40)
const HEAD = "b".repeat(40)
const GREEN = { code: 0, output: "" }
const line = (branch: string, sha: string) =>
  `refs/heads/${branch} ${sha} refs/heads/${branch} ${ZERO}\n`

describe("pushRefusal", () => {
  test("refuses a PG- branch whose head has no green mark, naming the command to run", () => {
    const refusal = pushRefusal(line("PG-3287-push-waits", HEAD), null)
    expect(refusal).toContain(HEAD.slice(0, 7))
    expect(refusal).toContain("bun packages/scripts/src/touched-green.ts <your session name>")
  })

  test("refuses a PG- branch whose mark is from an older head", () => {
    expect(pushRefusal(line("PG-3287-push-waits", HEAD), OLD)).toContain(HEAD.slice(0, 7))
  })

  test("allows a PG- branch whose mark is its head", () => {
    expect(pushRefusal(line("PG-3287-push-waits", HEAD), HEAD)).toBeNull()
    expect(pushRefusal(line("pg-3287-push-waits", HEAD), `${HEAD}\n`)).toBeNull()
  })

  test("leaves a branch that is not PG-, and a delete, alone", () => {
    expect(pushRefusal(line("canary", HEAD), null)).toBeNull()
    expect(pushRefusal(line("before-PG-3287", HEAD), null)).toBeNull()
    expect(pushRefusal(line("PG-3287-push-waits", ZERO), null)).toBeNull()
  })
})

// a stub io whose every test run is recorded in `ran`, green unless `over.tests` says otherwise
const io = (dir: string, over: Partial<MarkIo> = {}): MarkIo & { ran: string[][] } => {
  const ran: string[][] = []
  const tests = over.tests ?? (() => GREEN)
  return {
    changed: () => ["packages/scripts/src/a.ts"],
    dirty: () => false,
    gitDir: () => dir,
    head: () => HEAD,
    held: () => false,
    text: () => "",
    timings: () => ({}),
    touched: () => ["tests/a.test.ts", "tests/b.test.ts"],
    ...over,
    ran,
    tests: (files, set) => {
      ran.push(files)
      return tests(files, set)
    },
  }
}

describe("markGreen", () => {
  const scratch = () => mkdtempSync(join(tmpdir(), "touched-green-"))
  const mark = (dir: string) => {
    try {
      return readFileSync(join(dir, MARK), "utf8")
    } catch {
      return null
    }
  }

  test("a fully green run marks the head", async () => {
    const dir = scratch()
    try {
      const stub = io(dir)
      expect(await markGreen(stub)).toBe(0)
      expect(stub.ran).toEqual([["tests/a.test.ts", "tests/b.test.ts"]])
      expect(mark(dir)).toBe(`${HEAD}\n`)
      expect(pushRefusal(line("PG-1-x", HEAD), mark(dir))).toBeNull()
    } finally {
      rmSync(dir, { force: true, recursive: true })
    }
  })

  test("a run inside a run-slot lane refuses before any test run, naming the bare command", async () => {
    const dir = scratch()
    const error = spyOn(console, "error").mockImplementation(() => {})
    try {
      const stub = io(dir, { held: () => true })
      expect(await markGreen(stub)).toBe(2)
      expect(stub.ran).toEqual([])
      expect(mark(dir)).toBeNull()
      expect(error.mock.calls.flat().join("\n")).toContain(
        "bun packages/scripts/src/touched-green.ts <your session name>",
      )
    } finally {
      error.mockRestore()
      rmSync(dir, { force: true, recursive: true })
    }
  })

  test("a run outside a run-slot lane goes ahead", async () => {
    const dir = scratch()
    try {
      const stub = io(dir, { held: () => false })
      expect(await markGreen(stub)).toBe(0)
      expect(stub.ran).toHaveLength(1)
    } finally {
      rmSync(dir, { force: true, recursive: true })
    }
  })

  // the real script in a scratch repo with an untracked file, so a run that misses RUN_SLOT_HELD stops at dirty() (exit 1), under scratchEnv's HOME with no run-slot.sh and none of this machine's git settings
  test("the script reads RUN_SLOT_HELD: set refuses with exit 2, unset goes on to the next check", () => {
    const dir = scratch()
    const script = join(import.meta.dir, "../../../../packages/scripts/src/touched-green.ts")
    const env = scratchEnv(dir, { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" })
    const run = (held?: string) => {
      const out = Bun.spawnSync(["bun", "--no-env-file", script, "worker-x"], {
        cwd: dir,
        env: held === undefined ? env : { ...env, RUN_SLOT_HELD: held },
        stdin: "ignore",
        timeout: 30_000,
      })
      return { code: out.exitCode, err: out.stderr.toString() }
    }
    try {
      expect(Bun.spawnSync(["git", "init", "-q"], { cwd: dir, env }).exitCode).toBe(0)
      writeFileSync(join(dir, "untracked"), "")
      const held = run("/nowhere/run-slot-1 1")
      expect(held.code).toBe(2)
      expect(held.err).toContain("bun packages/scripts/src/touched-green.ts <your session name>")
      expect(run()).toMatchObject({ code: 1 })
    } finally {
      rmSync(dir, { force: true, recursive: true })
    }
  }, 60_000)

  test("a red run marks nothing and keeps an older head's mark from counting", async () => {
    const dir = scratch()
    try {
      expect(await markGreen(io(dir, { head: () => OLD }))).toBe(0)
      expect(await markGreen(io(dir, { tests: () => ({ code: 1, output: "" }) }))).toBe(1)
      expect(mark(dir)).toBe(`${OLD}\n`)
      expect(pushRefusal(line("PG-1-x", HEAD), mark(dir))).toContain(HEAD.slice(0, 7))
    } finally {
      rmSync(dir, { force: true, recursive: true })
    }
  })

  test("a long untimed list runs in chunks of 200, and a red later chunk marks nothing", async () => {
    const dir = scratch()
    try {
      const files = Array.from({ length: 401 }, (_, i) => `tests/f${i}.test.ts`)
      const green = io(dir, { touched: () => files })
      expect(await markGreen(green)).toBe(0)
      expect(green.ran.map((c) => c.length)).toEqual([200, 200, 1])
      expect(green.ran.flat()).toEqual(files)
      const other = scratch()
      try {
        const ran: number[] = []
        const red = io(other, {
          tests: (chunk) => {
            ran.push(chunk.length)
            return ran.length === 2 ? { code: 1, output: "" } : GREEN
          },
          touched: () => files,
        })
        expect(await markGreen(red)).toBe(1)
        expect(ran).toEqual([200, 200])
        expect(mark(other)).toBeNull()
      } finally {
        rmSync(other, { force: true, recursive: true })
      }
    } finally {
      rmSync(dir, { force: true, recursive: true })
    }
  })

  test("each chunk tells run-slot its set's file count, and a lone retry names none", async () => {
    const dir = scratch()
    try {
      const files = Array.from({ length: 401 }, (_, i) => `tests/f${i}.test.ts`)
      const sets: (number | undefined)[] = []
      const timedOut =
        "tests/f0.test.ts:\n(fail) slow [5001.00ms]\n  ^ this test timed out after 5000ms.\n 1 fail\nRan 1 test across 1 file. [5.10s]\n"
      const stub = io(dir, {
        tests: (chunk, set) => {
          sets.push(set)
          return chunk.length === 200 && sets.length === 1
            ? { code: 1, output: `bun test v1\n${timedOut}` }
            : GREEN
        },
        touched: () => files,
      })
      expect(await markGreen(stub)).toBe(0)
      expect(sets).toEqual([401, undefined, 401, 401])
    } finally {
      rmSync(dir, { force: true, recursive: true })
    }
  })

  test("a list whose expected time passes one deadline runs in more than one chunk", async () => {
    const dir = scratch()
    try {
      const files = Array.from({ length: 10 }, (_, i) => `tests/slow${i}.test.ts`)
      const timings = Object.fromEntries(files.map((f) => [f, 300_000]))
      const stub = io(dir, { timings: () => timings, touched: () => files })
      expect(await markGreen(stub)).toBe(0)
      expect(stub.ran.map((c) => c.length)).toEqual([4, 4, 2])
      expect(stub.ran.flat()).toEqual(files)
    } finally {
      rmSync(dir, { force: true, recursive: true })
    }
  })

  test("an empty touched list marks the head with no run", async () => {
    const dir = scratch()
    try {
      const stub = io(dir, { touched: () => [] })
      expect(await markGreen(stub)).toBe(0)
      expect(stub.ran).toEqual([])
      expect(mark(dir)).toBe(`${HEAD}\n`)
    } finally {
      rmSync(dir, { force: true, recursive: true })
    }
  })

  test("a tree with uncommitted edits runs nothing and marks nothing", async () => {
    const dir = scratch()
    try {
      const stub = io(dir, { dirty: () => true })
      expect(await markGreen(stub)).toBe(1)
      expect(stub.ran).toEqual([])
      expect(mark(dir)).toBeNull()
    } finally {
      rmSync(dir, { force: true, recursive: true })
    }
  })
})

// a run stopped after its first chunk, as a TaskStop or a load pause stops one: chunk 2 of 401 untimed files reads red, and nothing after it runs
describe("a rerun at the same head", () => {
  const scratch = () => mkdtempSync(join(tmpdir(), "touched-green-resume-"))
  const files = Array.from({ length: 401 }, (_, i) => `tests/f${i}.test.ts`)
  const stopped = async (dir: string, head: string) => {
    let calls = 0
    const stub = io(dir, {
      head: () => head,
      tests: () => (++calls === 2 ? { code: 143, output: "" } : GREEN),
      touched: () => files,
    })
    expect(await markGreen(stub)).toBe(143)
    expect(stub.ran.map((c) => c.length)).toEqual([200, 200])
  }
  const mark = (dir: string) => {
    try {
      return readFileSync(join(dir, MARK), "utf8")
    } catch {
      return null
    }
  }

  test("starts at chunk 2 once chunk 1 passed, and marks the head when the rest pass", async () => {
    const dir = scratch()
    try {
      await stopped(dir, HEAD)
      expect(mark(dir)).toBeNull()
      const rerun = io(dir, { touched: () => files })
      expect(await markGreen(rerun)).toBe(0)
      expect(rerun.ran.flat()).toEqual(files.slice(200))
      expect(mark(dir)).toBe(`${HEAD}\n`)
    } finally {
      rmSync(dir, { force: true, recursive: true })
    }
  })

  test("at a new head runs every chunk again", async () => {
    const dir = scratch()
    try {
      await stopped(dir, OLD)
      const rerun = io(dir, { touched: () => files })
      expect(await markGreen(rerun)).toBe(0)
      expect(rerun.ran.map((c) => c.length)).toEqual([200, 200, 1])
      expect(rerun.ran.flat()).toEqual(files)
    } finally {
      rmSync(dir, { force: true, recursive: true })
    }
  })

  test("records no chunk and marks nothing when the tree turns dirty during the run", async () => {
    const dir = scratch()
    try {
      let reads = 0
      const stub = io(dir, { dirty: () => ++reads > 1, touched: () => files })
      expect(await markGreen(stub)).toBe(1)
      expect(stub.ran.map((c) => c.length)).toEqual([200])
      expect(() => readFileSync(join(dir, PASSED), "utf8")).toThrow()
      expect(mark(dir)).toBeNull()
    } finally {
      rmSync(dir, { force: true, recursive: true })
    }
  })

  test("records no chunk and marks nothing when the head moves during the run", async () => {
    const dir = scratch()
    try {
      let reads = 0
      const stub = io(dir, { head: () => (++reads > 1 ? OLD : HEAD), touched: () => files })
      expect(await markGreen(stub)).toBe(1)
      expect(stub.ran.map((c) => c.length)).toEqual([200])
      expect(() => readFileSync(join(dir, PASSED), "utf8")).toThrow()
      expect(mark(dir)).toBeNull()
    } finally {
      rmSync(dir, { force: true, recursive: true })
    }
  })

  test("with a dirty tree runs nothing and marks nothing, and keeps the record for the clean rerun", async () => {
    const dir = scratch()
    try {
      await stopped(dir, HEAD)
      const dirty = io(dir, { dirty: () => true, touched: () => files })
      expect(await markGreen(dirty)).toBe(1)
      expect(dirty.ran).toEqual([])
      expect(mark(dir)).toBeNull()
      const clean = io(dir, { touched: () => files })
      expect(await markGreen(clean)).toBe(0)
      expect(clean.ran.flat()).toEqual(files.slice(200))
    } finally {
      rmSync(dir, { force: true, recursive: true })
    }
  })
})

// real bun test runs of fixture files in a scratch folder, so the retry reads bun's own report; a file "once" runs slow only on its first run
describe("a timed-out row", () => {
  const firstRunOnly = `import { existsSync, writeFileSync } from "node:fs"
import { join } from "node:path"
const seen = join(import.meta.dir, import.meta.file + ".seen")
export const first = !existsSync(seen)
writeFileSync(seen, "")
`
  const FIXTURES: Record<string, string> = {
    "after-once.test.ts": `import { expect, test } from "bun:test"
${firstRunOnly}
test("waits on a slow call", async () => {
  if (!first) return
  await Bun.sleep(300)
  expect(143).toBe(0)
}, 100)
test("next", async () => {
  if (first) await Bun.sleep(400)
})
`,
    "always.test.ts": `import { test } from "bun:test"
test("waits on a slow call", async () => {
  await Bun.sleep(1000)
}, 100)
`,
    "assert.test.ts": `import { expect, test } from "bun:test"
test("adds", () => {
  expect(1 + 1).toBe(3)
})
`,
    "exit.test.ts": `import { test } from "bun:test"
test("leaves", () => {
  process.exit(0)
})
`,
    "hook-once.test.ts": `import { afterAll, test } from "bun:test"
${firstRunOnly}
afterAll(async () => {
  if (first) await Bun.sleep(1000)
}, 100)
test("runs", () => {})
`,
    "load.test.ts": `import { test } from "bun:test"
throw new Error("load failure")
test("never", () => {})
`,
    "once.test.ts": `import { test } from "bun:test"
${firstRunOnly}
test("waits on a slow call", async () => {
  if (first) await Bun.sleep(1000)
}, 100)
`,
    "stray.test.ts": `import { afterAll, test } from "bun:test"
afterAll(async () => {
  await Bun.sleep(200)
})
test("starts a stray timer", () => {
  setTimeout(() => {
    throw new Error("stray")
  }, 50)
})
`,
  }

  // `apart` runs as a second bun pass after the rest, as the sandbox runs its SERIAL files
  const run = async (touched: string[], apart: string[] = []) => {
    const dir = mkdtempSync(join(tmpdir(), "touched-green-retry-"))
    for (const [name, text] of Object.entries(FIXTURES)) writeFileSync(join(dir, name), text)
    const pass = (files: string[]) => {
      const out = Bun.spawnSync(["bun", "test", ...files.map((f) => `./${f}`)], { cwd: dir })
      return { code: out.exitCode ?? 1, output: out.stdout.toString() + out.stderr.toString() }
    }
    const stub = io(dir, {
      tests: (files) => {
        const passes = [
          files.filter((f) => !apart.includes(f)),
          files.filter((f) => apart.includes(f)),
        ]
        const runs = passes.filter((p) => p.length > 0).map(pass)
        return {
          code: runs.find((r) => r.code !== 0)?.code ?? 0,
          output: runs.map((r) => r.output).join("\n"),
        }
      },
      touched: () => touched,
    })
    const said: string[] = []
    const log = spyOn(console, "log").mockImplementation((text) => said.push(String(text)))
    const error = spyOn(console, "error").mockImplementation((text) => said.push(String(text)))
    try {
      const code = await markGreen(stub)
      const mark = Bun.file(join(dir, MARK))
      return { code, marked: await mark.exists(), ran: stub.ran, said: said.join("\n") }
    } finally {
      log.mockRestore()
      error.mockRestore()
      rmSync(dir, { force: true, recursive: true })
    }
  }

  test("a test that times out once, then passes alone, goes green with a retry line naming it and both times", async () => {
    const result = await run(["once.test.ts"])
    expect(result.ran).toEqual([["once.test.ts"], ["once.test.ts"]])
    expect(result.code).toBe(0)
    expect(result.marked).toBe(true)
    expect(result.said).toMatch(
      /retry once\.test\.ts > waits on a slow call: timed out at \d+ms, passed alone in \d+ms/,
    )
  }, 60_000)

  test("an afterAll hook that times out once is retried like a test", async () => {
    const result = await run(["hook-once.test.ts"])
    expect(result.ran).toEqual([["hook-once.test.ts"], ["hook-once.test.ts"]])
    expect(result.code).toBe(0)
    expect(result.marked).toBe(true)
    expect(result.said).toMatch(
      /retry hook-once\.test\.ts > \(unnamed\): timed out at \d+ms, its file passed alone in \d+ms/,
    )
  }, 60_000)

  test("a test that fails an assertion stays red, with no retry", async () => {
    const result = await run(["assert.test.ts"])
    expect(result.ran).toEqual([["assert.test.ts"]])
    expect(result.code).toBe(1)
    expect(result.marked).toBe(false)
    expect(result.said).not.toContain("retry")
  }, 60_000)

  test("a timeout beside an assertion failure, or beside a file that fails to load, stays red with no retry", async () => {
    for (const other of ["assert.test.ts", "load.test.ts"]) {
      const result = await run(["once.test.ts", other])
      expect(result.ran).toEqual([["once.test.ts", other]])
      expect(result.code).toBe(1)
      expect(result.marked).toBe(false)
      expect(result.said).not.toContain("retry")
    }
  }, 60_000)

  test("a test that times out, then throws from its body after, an unhandled error in its own file, is retried like a timeout", async () => {
    const result = await run(["after-once.test.ts"])
    expect(result.ran).toEqual([["after-once.test.ts"], ["after-once.test.ts"]])
    expect(result.code).toBe(0)
    expect(result.marked).toBe(true)
    expect(result.said).toMatch(
      /retry after-once\.test\.ts > waits on a slow call: timed out at \d+ms, passed alone in \d+ms/,
    )
  }, 60_000)

  test("a timeout beside an unhandled error in a file with no timed-out row stays red, with no retry", async () => {
    const result = await run(["once.test.ts", "stray.test.ts"])
    expect(result.ran).toEqual([["once.test.ts", "stray.test.ts"]])
    expect(result.code).toBe(1)
    expect(result.marked).toBe(false)
    expect(result.said).not.toContain("retry")
  }, 60_000)

  test("a test that times out twice stays red, with both times printed", async () => {
    const result = await run(["always.test.ts"])
    expect(result.ran).toEqual([["always.test.ts"], ["always.test.ts"]])
    expect(result.code).toBe(1)
    expect(result.marked).toBe(false)
    expect(result.said).toMatch(
      /retry always\.test\.ts > waits on a slow call: timed out at \d+ms, timed out again at \d+ms/,
    )
  }, 60_000)

  test("reads each failed row once, past bun's closing list of them", () => {
    const output = [
      "tests/a.test.ts:",
      "(fail) slow [30001.00ms]",
      "  ^ this test timed out after 30000ms.",
      "(pass) quick [1.00ms]",
      "",
      "1 tests failed:",
      "(fail) slow [30001.00ms]",
      "",
      " 1 pass",
      " 1 fail",
    ].join("\n")
    expect(failedRows(output, ["tests/a.test.ts"])).toEqual([
      { file: "tests/a.test.ts", ms: 30001, name: "slow", timedOut: true },
    ])
  })

  test("a timed-out row beside a pass that ended with no summary, a test's process.exit, stays red with no retry", async () => {
    const result = await run(["once.test.ts", "exit.test.ts"], ["exit.test.ts"])
    expect(result.ran).toEqual([["once.test.ts", "exit.test.ts"]])
    expect(result.code).toBe(1)
    expect(result.marked).toBe(false)
    expect(result.said).not.toContain("retry")
  }, 60_000)

  test("a timed-out row beside a pass the sandbox killed at its deadline stays red with no retry", async () => {
    const dir = mkdtempSync(join(tmpdir(), "touched-green-"))
    const output = [
      "bun test v1.4.5 (a7733435c) 4x PARALLEL",
      "",
      "tests/b.test.ts:",
      "test-sandbox: parallel pass passed its deadline (1200s): 1 of 1 files ran (0 finished, 1 still running: tests/b.test.ts); 0 never started",
      "bun test v1.4.5 (a7733435c)",
      "",
      "tests/a.test.ts:",
      "(fail) slow [5001.00ms]",
      "  ^ this test timed out after 5000ms.",
      "",
      " 0 pass",
      " 1 fail",
      "Ran 1 test across 1 file. [5.10s]",
    ].join("\n")
    const stub = io(dir, { tests: (files) => (files.length > 1 ? { code: 124, output } : GREEN) })
    const log = spyOn(console, "log").mockImplementation(() => {})
    const error = spyOn(console, "error").mockImplementation(() => {})
    try {
      expect(await markGreen(stub)).toBe(124)
      expect(stub.ran).toEqual([["tests/a.test.ts", "tests/b.test.ts"]])
      // with the killed pass's banner gone, banners and summaries match, so the deadline line alone reads null
      expect(
        failedRows(output.replace(/^bun test v.* PARALLEL$/m, ""), [
          "tests/a.test.ts",
          "tests/b.test.ts",
        ]),
      ).toBeNull()
    } finally {
      log.mockRestore()
      error.mockRestore()
      rmSync(dir, { force: true, recursive: true })
    }
  })

  test("matches an unhandled error to its file by its stack, never the header it prints under, and reads a count with no block of its own as red", () => {
    const block = (file: string) => [
      "",
      "# Unhandled error between tests",
      "-------------------------------",
      "error: expect(received).toBe(expected)",
      `      at <anonymous> (/repo/${file}:4:15)`,
      "-------------------------------",
    ]
    const output = (under: string, named: string, errors = " 1 error") =>
      [
        "bun test v1.4.5 (a7733435c) 4x PARALLEL",
        "tests/a.test.ts:",
        "(fail) slow [30001.00ms]",
        "  ^ this test timed out after 30000ms.",
        `${under}:`,
        ...block(named),
        "",
        " 1 pass",
        " 1 fail",
        errors,
        "Ran 2 tests across 2 files. [30.10s]",
      ].join("\n")
    const files = ["tests/a.test.ts", "tests/b.test.ts"]
    const rows = [{ file: "tests/a.test.ts", ms: 30001, name: "slow", timedOut: true }]
    expect(failedRows(output("tests/b.test.ts", "tests/a.test.ts"), files)).toEqual(rows)
    expect(failedRows(output("tests/a.test.ts", "tests/b.test.ts"), files)).toBeNull()
    expect(failedRows(output("tests/b.test.ts", "tests/a.test.ts", " 2 errors"), files)).toBeNull()
  })

  test("times a retried row by its own pass row, a hook by its file's summary, never the wait for the run", async () => {
    const dir = mkdtempSync(join(tmpdir(), "touched-green-"))
    const first = {
      code: 1,
      output: [
        "bun test v1.4.5 (a7733435c) 4x PARALLEL",
        "tests/a.test.ts:",
        "(fail) slow [30001.00ms]",
        "  ^ this test timed out after 30000ms.",
        "(fail) (unnamed) [30002.00ms]",
        "  ^ a beforeEach/afterEach hook timed out for this test.",
        "",
        " 0 pass",
        " 2 fail",
        "Ran 2 tests across 2 files. [60.10s]",
      ].join("\n"),
    }
    const again = {
      code: 0,
      output: [
        "bun test v1.4.5 (a7733435c) 4x PARALLEL",
        "tests/a.test.ts:",
        "(pass) slow [12.00ms]",
        "",
        " 1 pass",
        " 0 fail",
        "Ran 1 test across 1 file. [1.50s]",
      ].join("\n"),
    }
    const stub = io(dir, {
      tests: async (files) => {
        if (files.length > 1) return first
        await Bun.sleep(50)
        return again
      },
    })
    const said: string[] = []
    const log = spyOn(console, "log").mockImplementation((text) => said.push(String(text)))
    const error = spyOn(console, "error").mockImplementation(() => {})
    try {
      expect(await markGreen(stub)).toBe(0)
      expect(said).toContain(
        "touched-green: retry tests/a.test.ts > slow: timed out at 30001ms, passed alone in 12ms",
      )
      expect(said).toContain(
        "touched-green: retry tests/a.test.ts > (unnamed): timed out at 30002ms, its file passed alone in 1500ms",
      )
    } finally {
      log.mockRestore()
      error.mockRestore()
      rmSync(dir, { force: true, recursive: true })
    }
  })

  test("a retried chunk runs its Python tests after, since the sandbox skips them once bun fails", async () => {
    const dir = mkdtempSync(join(tmpdir(), "touched-green-"))
    const first = {
      code: 1,
      output:
        "tests/a.test.ts:\n(fail) slow [30001.00ms]\n  ^ this test timed out after 30000ms.\n\n 0 pass\n 1 fail\n",
    }
    const stub = io(dir, {
      tests: (files) => (files.length > 1 ? first : GREEN),
      touched: () => ["tests/a.test.ts", "tests/test_b.py"],
    })
    const log = spyOn(console, "log").mockImplementation(() => {})
    const error = spyOn(console, "error").mockImplementation(() => {})
    try {
      expect(await markGreen(stub)).toBe(0)
      expect(stub.ran).toEqual([
        ["tests/a.test.ts", "tests/test_b.py"],
        ["tests/a.test.ts"],
        ["tests/test_b.py"],
      ])
    } finally {
      log.mockRestore()
      error.mockRestore()
      rmSync(dir, { force: true, recursive: true })
    }
  })
})

// lefthook itself on this repo's own pre-push scripts block, in a scratch repo pushing to a bare one beside it: touched-green.sh runs for real, and each other script, which reads the pushed refs too, is a stub that drains its stdin, so the hold is shown with every reader lefthook.yml has
describe("the real pre-push hook", () => {
  const ROOT = join(import.meta.dir, "../../../..")
  const LEFTHOOK_BIN = "node_modules/.bin/lefthook"
  // nothing from this machine's git or lefthook settings, as tests/lefthook.test.ts's SCRATCH_ENV says why
  const env: Record<string, string> = {
    ...Object.fromEntries(
      Object.entries(process.env).filter(
        (entry): entry is [string, string] =>
          entry[1] !== undefined && !/^(GIT_|LEFTHOOK)/.test(entry[0]),
      ),
    ),
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  }

  test("holds a PG- push whose head has no green mark, and lets it through once marked", async () => {
    const config = Bun.YAML.parse(await Bun.file(join(ROOT, "lefthook.yml")).text()) as {
      "pre-push": { scripts: Record<string, unknown> }
    }
    const scripts = config["pre-push"].scripts
    expect(Object.keys(scripts)).toContain("touched-green.sh")
    const dir = mkdtempSync(join(tmpdir(), "touched-green-hook-"))
    const repo = join(dir, "repo")
    const remote = join(dir, "remote.git")
    const run = (argv: string[]) => {
      const out = Bun.spawnSync(argv, { cwd: repo, env, stdin: "ignore", timeout: 30_000 })
      return { code: out.exitCode, out: out.stdout.toString() + out.stderr.toString() }
    }
    const git = (...args: string[]) =>
      run(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args])
    try {
      mkdirSync(join(repo, ".lefthook/pre-push"), { recursive: true })
      mkdirSync(join(repo, "node_modules/.bin"), { recursive: true })
      symlinkSync(join(ROOT, LEFTHOOK_BIN), join(repo, LEFTHOOK_BIN))
      // touched-green.ts imports code-review-loop's state.ts, so both trees are linked in
      for (const tree of ["extensions", "packages"]) symlinkSync(join(ROOT, tree), join(repo, tree))
      for (const name of Object.keys(scripts))
        await Bun.write(
          join(repo, ".lefthook/pre-push", name),
          name === "touched-green.sh"
            ? Bun.file(join(ROOT, ".lefthook/pre-push", name))
            : "#!/usr/bin/env bash\ncat >/dev/null\n",
        )
      // JSON is YAML, so the scripts block goes in as lefthook read it
      await Bun.write(
        join(repo, "lefthook.yml"),
        JSON.stringify({ lefthook: `bun ${LEFTHOOK_BIN}`, "pre-push": { scripts } }),
      )
      await Bun.write(join(repo, ".gitignore"), "extensions\nnode_modules\npackages\n")
      expect(git("init", "-q", "-b", "PG-1-x")).toMatchObject({ code: 0 })
      expect(run(["git", "init", "-q", "--bare", remote])).toMatchObject({ code: 0 })
      expect(git("remote", "add", "origin", remote)).toMatchObject({ code: 0 })
      expect(run(["bun", LEFTHOOK_BIN, "install"])).toMatchObject({ code: 0 })
      expect(git("add", "-A")).toMatchObject({ code: 0 })
      expect(git("commit", "-q", "--no-verify", "-m", "x")).toMatchObject({ code: 0 })
      const head = git("rev-parse", "HEAD").out.trim()

      const held = git("push", "-q", "origin", "PG-1-x")
      expect(held.code).not.toBe(0)
      expect(held.out).toContain(`PG-1-x at ${head.slice(0, 7)} has no green run`)
      expect(git("ls-remote", "origin", "refs/heads/PG-1-x").out).toBe("")

      await Bun.write(join(repo, ".git", MARK), `${head}\n`)
      expect(git("push", "-q", "origin", "PG-1-x")).toMatchObject({ code: 0 })
      expect(git("ls-remote", "origin", "refs/heads/PG-1-x").out).toContain(head)
    } finally {
      rmSync(dir, { force: true, recursive: true })
    }
  }, 60_000)
})

describe("a docs-only head", () => {
  test("is one whose every changed file is Markdown or .mdx, skill files included", () => {
    expect(docsOnly(["README.md", "extensions/core/skills/playbook/SKILL.md"])).toBe(true)
    expect(docsOnly(["web/next/content/docs/index.mdx"])).toBe(true)
    expect(
      docsOnly(["README.md", "extensions/core/skills/code-review-loop/scripts/state.ts"]),
    ).toBe(false)
    expect(docsOnly(["lefthook.yml"])).toBe(false)
    expect(docsOnly([])).toBe(false)
  })

  const DOC = "extensions/core/skills/playbook/SESSIONS.md"
  const reads = (test: string, text: string) => readsDocs(test, text, [DOC])

  test("keeps a changed doc's own test and a test naming it by path or file name", () => {
    expect(reads("tests/extensions/core/skills/playbook/SESSIONS.test.ts", "")).toBe(true)
    expect(reads("tests/a.test.ts", `Bun.file(join(ROOT, "${DOC}"))`)).toBe(true)
    expect(reads("tests/a.test.ts", 'join(PLAYBOOK, "SESSIONS.md")')).toBe(true)
  })

  test("keeps a test that lists docs by a glob or an extension", () => {
    expect(reads("tests/a.test.ts", 'new Bun.Glob("**/SKILL.md")')).toBe(true)
    expect(reads("tests/a.test.ts", 'new Bun.Glob("content/**/*.{md,mdx}")')).toBe(true)
    expect(reads("tests/a.test.ts", 'readdirSync(dir).filter((f) => f.endsWith(".md"))')).toBe(true)
    expect(reads("tests/test_links.py", 'ROOT.rglob("*.md")')).toBe(true)
  })

  test("keeps a test that names a folder holding a changed doc", () => {
    const rule = "extensions/core/rules/ask.md"
    expect(
      readsDocs("tests/a.test.ts", 'join(import.meta.dir, "..", "..", "extensions", "core")', [
        rule,
      ]),
    ).toBe(true)
    expect(
      readsDocs("tests/a.test.ts", 'readdirSync(join(ROOT, "extensions/core/rules"))', [rule]),
    ).toBe(true)
    expect(
      readsDocs("tests/a.test.ts", 'readdirSync(join(ROOT, "scripts", "hooks"))', [rule]),
    ).toBe(false)
    expect(readsDocs("tests/a.test.ts", 'join(ROOT, "extensions/core/rules-old")', [rule])).toBe(
      false,
    )
  })

  // the two a vendored skill's doc or a rule turns red: drift.test.ts walks each vendored skill's folder against MANIFEST, and core.test.ts reads every rule through scripts/hooks/rules.ts
  test("keeps drift.test.ts and core.test.ts for a vendored skill's doc and a rule", async () => {
    const changed = [
      "extensions/core/skills/codebase-design/DEEPENING.md",
      "extensions/core/rules/ask.md",
    ]
    for (const test of [
      "tests/extensions/core/upstream/drift.test.ts",
      "tests/extensions/core/skills/playbook/core.test.ts",
    ]) {
      const text = await Bun.file(join(import.meta.dir, "../../../..", test)).text()
      expect(readsDocs(test, text, changed)).toBe(true)
    }
  })

  test("keeps a test that walks the tree, and one whose source scans the repo", () => {
    expect(reads("tests/a.test.ts", '["git",\n  "-C",\n  ROOT,\n  "grep",\n  "-l"]')).toBe(true)
    expect(reads("tests/a.test.ts", 'Bun.spawnSync(["git", "ls-files", "-z"])')).toBe(true)
    expect(reads("tests/a.test.ts", 'Bun.spawnSync(["git", "-C", ROOT, "grep", "-l", x])')).toBe(
      true,
    )
    expect(reads("tests/test_x.py", "for path in os.walk(ROOT):")).toBe(true)
    expect(reads("tests/packages/scripts/src/trace-count/count.test.ts", "")).toBe(true)
    // skills-manager.ts --check reads every SKILL.md (#3298)
    expect(
      readsDocs("tests/packages/scripts/src/skills-manager.test.ts", "", [
        "skills/zerostarter/dev/SKILL.md",
      ]),
    ).toBe(true)
  })

  test("drops a test that reads only code, or writes a doc as a fixture of its own", () => {
    expect(reads("tests/a.test.ts", 'new Bun.Glob("**/*.tsx").scan(WEB)')).toBe(false)
    expect(reads("tests/a.test.ts", 'readdirSync(join(ROOT, "scripts/ops"))')).toBe(false)
    expect(reads("tests/a.test.ts", 'writeFileSync(join(tmp, "README.md"), "demo")')).toBe(false)
    expect(reads("tests/a.test.ts", 'spawn(["worker", "worker-x", "b.md"])')).toBe(false)
  })

  const texts: Record<string, string> = {
    "tests/extensions/core/skills/playbook/SESSIONS.test.ts": 'import { read } from "./read"',
    "tests/scripts/readme-tables.test.ts": 'git ls-files "*.md"',
    "tests/web/next/src/headings.test.ts": 'new Bun.Glob("**/*.tsx")',
  }
  const stub = (dir: string, changed: string[]) => {
    const ran: string[][] = []
    const io: MarkIo = {
      changed: () => changed,
      dirty: () => false,
      gitDir: () => dir,
      head: () => HEAD,
      held: () => false,
      tests: (files) => {
        ran.push(files)
        return GREEN
      },
      text: (test) => texts[test]!,
      timings: () => ({}),
      touched: () => Object.keys(texts),
    }
    return { io, ran }
  }

  test("runs only the touched tests that can read a doc, and marks the head", async () => {
    const dir = mkdtempSync(join(tmpdir(), "touched-green-"))
    try {
      const { io, ran } = stub(dir, [DOC])
      expect(await markGreen(io)).toBe(0)
      expect(ran).toEqual([
        [
          "tests/extensions/core/skills/playbook/SESSIONS.test.ts",
          "tests/scripts/readme-tables.test.ts",
        ],
      ])
      expect(readFileSync(join(dir, MARK), "utf8")).toBe(`${HEAD}\n`)
    } finally {
      rmSync(dir, { force: true, recursive: true })
    }
  })

  test("a head that changes any file but a doc runs the whole list", async () => {
    const dir = mkdtempSync(join(tmpdir(), "touched-green-"))
    try {
      const { io, ran } = stub(dir, [DOC, "lefthook.yml"])
      expect(await markGreen(io)).toBe(0)
      expect(ran).toEqual([Object.keys(texts)])
    } finally {
      rmSync(dir, { force: true, recursive: true })
    }
  })
})
