// A worker's touched tests, run green, mark its head: `<session>` runs code-review-loop's touched-tests list for HEAD against origin/canary through run-slot, a docs-only head only the tests on it that read docs, and, only when every file passes (a file red by bun timeouts alone rerun once by itself first), writes HEAD's sha to `touched-green` in this worktree's git dir; `--push`, lefthook's pre-push job, reads that mark alone and refuses a push of a PG- branch whose pushed sha it does not name.

import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

import {
  chunksOf,
  GIT_GREP,
  mirrors,
  SCANS_THROUGH_SOURCE,
  timingsOf,
  WALKS_REPO,
} from "../../../extensions/core/skills/code-review-loop/scripts/state"

export const MARK = "touched-green"
// The head a run is at, then each file whose chunk passed there, so a rerun at that head skips them
export const PASSED = "touched-green-passed"
const BASE = "origin/canary"
const ZERO = /^0+$/
const PG = /^refs\/heads\/pg-\d/i
const COMMAND = "bun packages/scripts/src/touched-green.ts <your session name>"
const DOC = /\.mdx?$/
// A glob over docs (`**/*.md`, `*.{md,mdx}`) or a doc extension filter (`.endsWith(".md")`)
const DOC_FILTER = /\*[^"'`\s]*\.(?:mdx?\b|\{[^}]*\bmdx?\b)|["'`]\.mdx?["'`]/
// A run of quoted path parts, as `join(ROOT, "..", "extensions", "core")` or `"docs/playground"` spells a folder
const PARTS = /["'`][\w./-]+["'`](?:\s*,\s*["'`][\w./-]+["'`])*/g

// Each folder a test's text spells, its `.` and `..` parts dropped
const foldersNamed = (text: string): string[] =>
  [...text.matchAll(PARTS)].map((m) =>
    m[0]
      .split(/["'`,\s/]+/)
      .filter((part) => part && part !== "." && part !== "..")
      .join("/"),
  )

// A diff of Markdown and .mdx files alone, skill files included
export const docsOnly = (changed: string[]): boolean =>
  changed.length > 0 && changed.every((f) => DOC.test(f))

// A test a docs-only diff can turn red: a changed doc's own test, one naming a changed doc by its path or quoted file name (a doc pin), one naming a folder that holds a changed doc, one listing docs by a glob or an extension, one walking the tree (state.ts's GIT_GREP and WALKS_REPO), or one whose source scans the repo
export const readsDocs = (test: string, text: string, changed: string[]): boolean =>
  changed.some(
    (f) => mirrors(f).has(test) || text.includes(f) || text.includes(`"${f.split("/").at(-1)}"`),
  ) ||
  foldersNamed(text).some((folder) => changed.some((f) => f.startsWith(`${folder}/`))) ||
  DOC_FILTER.test(text) ||
  GIT_GREP.test(text) ||
  WALKS_REPO.test(text) ||
  SCANS_THROUGH_SOURCE.includes(test)

// The refusal for git's pre-push lines (`<local ref> <local sha> <remote ref> <remote sha>`), null when every pushed PG- branch's sha is the mark's; a delete and any other branch read nothing.
export const pushRefusal = (stdin: string, mark: string | null): string | null => {
  const marked = mark?.trim()
  for (const line of stdin.split("\n")) {
    const [, local, remoteRef] = line.trim().split(/\s+/)
    if (!local || ZERO.test(local) || !remoteRef || !PG.test(remoteRef)) continue
    if (local !== marked)
      return `${remoteRef.slice("refs/heads/".length)} at ${local.slice(0, 7)} has no green run of its touched tests; run ${COMMAND} in this worktree, then push again`
  }
  return null
}

// A test run's exit code and what it printed
export type Run = { code: number; output: string }

export type MarkIo = {
  changed: (head: string) => string[]
  dirty: () => boolean
  gitDir: () => string
  head: () => string
  // true inside a run-slot lane (`RUN_SLOT_HELD`), where a chunk that queues for a second lane leaves this one idle
  held: () => boolean
  // `set` is the whole touched set's file count, which run-slot reads as RUN_SLOT_FILES to keep two big sets apart on a loaded machine; a lone retry names none
  tests: (files: string[], set?: number) => Run | Promise<Run>
  text: (test: string) => string
  timings: () => Record<string, number>
  touched: (head: string) => string[]
}

// A failed row in bun test's report: the file whose header it sits under, its name, its time and whether bun timed it out (a test's own timeout, or a hook's)
type Row = { file: string; ms: number; name: string; timedOut: boolean }

const FAIL_ROW = /^\(fail\) (.*) \[([\d.]+)ms\]$/
const TIMED_OUT = /^\s*\^ (?:this test|a .*hook) timed out\b/
const FAIL_COUNT = /^\s*(\d+) fail$/
const ERROR_COUNT = /^\s*(\d+) errors?$/
// bun's block for an error thrown between tests, which a timed-out test's body throws once it runs on past its timeout
const UNHANDLED = "# Unhandled error between tests"
const RULE = /^-+$/
// bun's closing list of the rows already shown, which ends at the pass's counts
const RECAP = /^\d+ tests? failed:$/
// each bun pass opens with its banner and, once it ends whole, closes with its summary
const BANNER = /^bun test v/
const SUMMARY = /^Ran \d+ tests? across/
// test-sandbox.ts's line for a parallel pass it killed at its deadline
const DEADLINE = "passed its deadline"

// The failed rows of a run's output, or null when a failure has no row of its own: a file that failed to load, an unhandled error whose stack names no file with a timed-out row, a pass killed at its deadline or ended with no summary (a test's process.exit), a row under no header naming one of the run's files
export const failedRows = (output: string, files: string[]): Row[] | null => {
  const lines = output.replace(/\x1b\[[\d;]*m/g, "").split("\n")
  const opened = lines.filter((line) => BANNER.test(line)).length
  const closed = lines.filter((line) => SUMMARY.test(line)).length
  if (output.includes(DEADLINE) || opened !== closed) return null
  const rows: Row[] = []
  // the files each unhandled error's stack names, read by path since a parallel pass can print a block under another file's header
  const strays: string[][] = []
  let counted = 0
  let errors = 0
  let file: string | undefined
  let recap = false
  let stray: string[] | null = null
  for (const [i, line] of lines.entries()) {
    if (line === UNHANDLED) stray = []
    else if (stray && RULE.test(line) && lines[i - 1] !== UNHANDLED) {
      strays.push(stray)
      stray = null
    } else if (stray && /^\s*at /.test(line))
      stray.push(...files.filter((f) => line.includes(`/${f}:`)))
    if (line.endsWith(":") && files.includes(line.slice(0, -1))) file = line.slice(0, -1)
    errors += Number(ERROR_COUNT.exec(line)?.[1] ?? 0)
    if (RECAP.test(line)) recap = true
    if (line.trim() === "") recap = false
    counted += Number(FAIL_COUNT.exec(line)?.[1] ?? 0)
    const row = FAIL_ROW.exec(line)
    if (!row || recap) continue
    if (!file) return null
    const timedOut = TIMED_OUT.test(lines[i + 1] ?? "")
    rows.push({ file, ms: Number(row[2]), name: row[1]!, timedOut })
  }
  const timedOutFiles = new Set(rows.filter((row) => row.timedOut).map((row) => row.file))
  if (errors !== strays.length || !strays.every((named) => named.some((f) => timedOutFiles.has(f))))
    return null
  return rows.length > 0 && rows.length === counted ? rows : null
}

const took = (ms: number) => `${Math.round(ms)}ms`

// A row's own time from its `(pass) <name> [ms]` line in a run's output, else null (a hook has no pass row)
const passedIn = (output: string, name: string): number | null => {
  const line = output.split("\n").find((l) => l.startsWith(`(pass) ${name} [`))
  const ms = line && /\[([\d.]+)ms\]$/.exec(line)
  return ms ? Number(ms[1]) : null
}

// The file's own time from bun's `Ran N tests across 1 file. [<time>]` summary, so a wait for the run's slot never counts
const ranIn = (output: string): number | null => {
  const time = /^Ran \d+ tests? across .*\[([\d.]+)(ms|s)\]$/m.exec(output)
  return time ? Number(time[1]) * (time[2] === "s" ? 1000 : 1) : null
}

// A red chunk whose every failure is a bun timeout reruns each timed-out file alone, one at a time, printing a retry line per row with both times, then the chunk's Python tests, which the sandbox skips once bun fails; any other red, and a row that times out again, keeps the run's exit code
const retried = async (io: MarkIo, chunk: string[], first: Run): Promise<number> => {
  const rows = failedRows(first.output, chunk)
  if (!rows?.every((row) => row.timedOut)) return first.code
  for (const file of new Set(rows.map((row) => row.file))) {
    const again = await io.tests([file])
    const later = failedRows(again.output, [file]) ?? []
    const fileTime = ranIn(again.output)
    for (const row of rows.filter((r) => r.file === file)) {
      const twice = later.find((r) => r.name === row.name && r.timedOut)
      const own = passedIn(again.output, row.name)
      const verdict = again.code === 0 ? "passed" : `failed (exit ${again.code})`
      const second = twice
        ? `timed out again at ${took(twice.ms)}`
        : own !== null
          ? `passed alone in ${took(own)}`
          : `its file ${verdict} alone${fileTime === null ? "" : ` in ${took(fileTime)}`}`
      console.log(
        `touched-green: retry ${file} > ${row.name}: timed out at ${took(row.ms)}, ${second}`,
      )
    }
    if (again.code !== 0) return again.code
  }
  const python = chunk.filter((file) => file.endsWith(".py"))
  return python.length > 0 ? (await io.tests(python)).code : 0
}

// The files whose chunk passed at head, from the git dir's PASSED record, empty when it names another head
const passedAt = (dir: string, head: string): Set<string> => {
  try {
    const [at, ...files] = readFileSync(join(dir, PASSED), "utf8").split("\n").filter(Boolean)
    return new Set(at === head ? files : [])
  } catch {
    return new Set()
  }
}

// Runs the head's touched tests in chunks cut by expected time (state.ts's chunksOf over its timings), so each fits the test sandbox's 1200 s deadline, stopping at the first red one after a red chunk of timeouts alone has had its one retry (retried), and marks the head once every chunk is green, its exit code; a docs-only head runs only those that can read a doc (readsDocs), since no other test reads its text; a rerun at a head skips the files whose chunk passed there with the tree still clean and the head unmoved (PASSED), so a stop costs only its own chunk; a run inside a run-slot lane runs nothing and exits 2, naming the bare command; a tree with uncommitted edits or an untracked file runs nothing, since its run would not be the head's.
export const markGreen = async (io: MarkIo): Promise<number> => {
  if (io.held()) {
    console.error(
      `touched-green: runs bare, since it takes run-slot itself for each chunk; a wrap holds a lane idle while a chunk queues. Run: ${COMMAND}`,
    )
    return 2
  }
  if (io.dirty()) {
    console.error("touched-green: commit your edits first, so the run is the head's")
    return 1
  }
  const head = io.head()
  const touched = io.touched(head)
  const changed = io.changed(head)
  const files = docsOnly(changed)
    ? touched.filter((t) => readsDocs(t, io.text(t), changed))
    : touched
  if (files.length < touched.length)
    console.log(
      `touched-green: a docs-only head runs ${files.length} of ${touched.length} touched tests`,
    )
  const passed = passedAt(io.gitDir(), head)
  const rest = files.filter((f) => !passed.has(f))
  if (rest.length < files.length)
    console.log(
      `touched-green: ${files.length - rest.length} of ${files.length} touched tests passed at ${head.slice(0, 7)} already; running the other ${rest.length}`,
    )
  for (const chunk of chunksOf(rest, io.timings())) {
    const run = await io.tests(chunk, files.length)
    const code = run.code === 0 ? 0 : await retried(io, chunk, run)
    if (code !== 0) {
      console.error(`touched-green: a touched test is red at ${head.slice(0, 7)}; no mark written`)
      return code
    }
    if (io.dirty() || io.head() !== head) {
      console.error(
        `touched-green: the tree or head changed during the run at ${head.slice(0, 7)}; no chunk recorded, no mark written`,
      )
      return 1
    }
    for (const f of chunk) passed.add(f)
    await Bun.write(join(io.gitDir(), PASSED), `${[head, ...passed].join("\n")}\n`)
  }
  await Bun.write(join(io.gitDir(), MARK), `${head}\n`)
  console.log(`touched-green: ${files.length} touched tests green at ${head.slice(0, 7)}; marked`)
  return 0
}

const git = (...args: string[]): string => {
  const out = Bun.spawnSync(["git", ...args], { stderr: "inherit" })
  if (out.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed`)
  return out.stdout.toString().trim()
}

// a repo's git dir, the pushed repo's (the folder pre-push runs in) by default
const gitDir = (from = "."): string => git("-C", from, "rev-parse", "--absolute-git-dir")

// the worktree this file sits in, so a run started from another worktree's folder tests and marks its own branch (PG-3837)
export const worktree = (): string => git("-C", import.meta.dir, "rev-parse", "--show-toplevel")

if (import.meta.main) {
  const arg = process.argv[2]
  if (arg === "--push") {
    const stdin = await Bun.stdin.text()
    const mark = Bun.file(join(gitDir(), MARK))
    const refusal = pushRefusal(stdin, (await mark.exists()) ? await mark.text() : null)
    if (refusal) {
      console.error(`touched-green: ${refusal}`)
      process.exit(1)
    }
  } else if (arg && !arg.startsWith("-")) {
    const top = worktree()
    const state = join(top, "extensions/core/skills/code-review-loop/scripts/state.ts")
    process.exitCode = await markGreen({
      changed: (head) =>
        git("-C", top, "diff", "--name-only", "--no-renames", `${BASE}...${head}`)
          .split("\n")
          .filter(Boolean),
      dirty: () => git("-C", top, "status", "--porcelain") !== "",
      gitDir: () => gitDir(top),
      head: () => git("-C", top, "rev-parse", "HEAD"),
      held: () => process.env.RUN_SLOT_HELD !== undefined,
      tests: async (files, set) => {
        const child = Bun.spawn(
          [
            join(homedir(), ".playground/ops/run-slot.sh"),
            arg,
            "--",
            "bun",
            "run",
            "--cwd",
            top,
            "test:file",
            ...files,
          ],
          {
            // run-slot records its owner by the folder it starts in, so it starts in this worktree
            cwd: top,
            env: set === undefined ? process.env : { ...process.env, RUN_SLOT_FILES: String(set) },
            stderr: "pipe",
            stdout: "pipe",
          },
        )
        // shown as it runs, and kept for the retry to read
        const tee = async (stream: ReadableStream<Uint8Array>, to: NodeJS.WriteStream) => {
          const decoder = new TextDecoder()
          let text = ""
          for await (const bytes of stream) {
            to.write(bytes)
            text += decoder.decode(bytes, { stream: true })
          }
          return text
        }
        const [out, err] = await Promise.all([
          tee(child.stdout, process.stdout),
          tee(child.stderr, process.stderr),
        ])
        return { code: await child.exited, output: out + err }
      },
      text: (test) => readFileSync(join(top, test), "utf8"),
      timings: () => timingsOf(top),
      touched: (head) => {
        const out = Bun.spawnSync(["bun", state, "touched-tests", top, BASE, head], {
          cwd: top,
          stderr: "inherit",
        })
        if (out.exitCode !== 0) throw new Error("touched-tests failed, so no list to run")
        return out.stdout.toString().split("\n").filter(Boolean)
      },
    })
  } else {
    console.error(`usage: ${COMMAND}, or --push as lefthook's pre-push job`)
    process.exit(2)
  }
}
