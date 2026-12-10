// A worker's touched tests, run green, mark its head: `<session>` runs code-review-loop's touched-tests list for HEAD against origin/canary through run-slot, a docs-only head only the tests on it that read docs, and, only when every file passes, writes HEAD's sha to `touched-green` in this worktree's git dir; `--push`, lefthook's pre-push job, reads that mark alone and refuses a push of a PG- branch whose pushed sha it does not name.

import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"

import {
  chunksOf,
  GIT_GREP,
  mirrors,
  SCANS_THROUGH_SOURCE,
  timingsOf,
  WALKS_REPO,
} from "../../../extensions/core/skills/code-review-loop/scripts/state"

export const MARK = "touched-green"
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
  tests: (files: string[]) => Run | Promise<Run>
  text: (test: string) => string
  timings: () => Record<string, number>
  touched: (head: string) => string[]
}

// Runs the head's touched tests in chunks cut by expected time (state.ts's chunksOf over its timings), so each fits the test sandbox's 1200 s deadline, stopping at the first red one, and marks the head once every chunk is green, its exit code; a docs-only head runs only those that can read a doc (readsDocs), since no other test reads its text; a tree with uncommitted edits or an untracked file runs nothing, since its run would not be the head's.
export const markGreen = async (io: MarkIo): Promise<number> => {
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
  for (const chunk of chunksOf(files, io.timings())) {
    const { code } = await io.tests(chunk)
    if (code !== 0) {
      console.error(`touched-green: a touched test is red at ${head.slice(0, 7)}; no mark written`)
      return code
    }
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

const gitDir = (): string => resolve(git("rev-parse", "--git-dir"))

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
    const top = git("rev-parse", "--show-toplevel")
    const state = join(top, "extensions/core/skills/code-review-loop/scripts/state.ts")
    process.exitCode = await markGreen({
      changed: (head) =>
        git("-C", top, "diff", "--name-only", "--no-renames", `${BASE}...${head}`)
          .split("\n")
          .filter(Boolean),
      dirty: () => git("-C", top, "status", "--porcelain") !== "",
      gitDir,
      head: () => git("-C", top, "rev-parse", "HEAD"),
      tests: (files) => ({
        code:
          Bun.spawnSync(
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
            { stdout: "inherit", stderr: "inherit" },
          ).exitCode ?? 1,
        output: "",
      }),
      text: (test) => readFileSync(join(top, test), "utf8"),
      timings: () => timingsOf(top),
      touched: (head) => {
        const out = Bun.spawnSync(["bun", state, "touched-tests", top, BASE, head], {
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
