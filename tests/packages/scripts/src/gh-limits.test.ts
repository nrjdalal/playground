import { afterAll, beforeAll, expect, test } from "bun:test"
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { ghCall, ghTimedOut } from "../../../../packages/scripts/src/gh-read"
import { ghIn, squashAt, type Run } from "../../../../packages/scripts/src/pr-merge/merge"

const ROOT = join(import.meta.dir, "..", "..", "..", "..")
const dir = mkdtempSync(join(tmpdir(), "gh-limits-"))
const saved = { data: process.env.PLAYGROUND_DATA_DIR, path: process.env.PATH }
const fakeGh = (body: string) => {
  writeFileSync(join(dir, "gh"), `#!/bin/sh\n${body}\n`)
  chmodSync(join(dir, "gh"), 0o755)
}

beforeAll(() => {
  mkdirSync(join(dir, "data"))
  process.env.PATH = `${dir}:${process.env.PATH}`
  process.env.PLAYGROUND_DATA_DIR = join(dir, "data")
})
afterAll(() => {
  process.env.PATH = saved.path
  if (saved.data === undefined) delete process.env.PLAYGROUND_DATA_DIR
  else process.env.PLAYGROUND_DATA_DIR = saved.data
  rmSync(dir, { force: true, recursive: true })
})

// The text of the call that opens at <at>, up to the bracket that closes it.
const callAt = (text: string, at: number): string => {
  let depth = 0
  for (let i = text.indexOf("(", at); i < text.length; i++) {
    if (text[i] === "(") depth++
    if (text[i] === ")" && --depth === 0) return text.slice(at, i + 1)
  }
  return text.slice(at)
}

// Each gh a script starts by Bun, node or Python with no timeout in the call; Bun's shell form takes none, so it always counts.
const STARTS =
  /\b(?:(?:spawn|spawnSync|execFile|execFileSync)\(\s*(?:\{\s*cmd:\s*)?|subprocess\.(?:run|Popen|call|check_call|check_output)\(\s*)\[?\s*["']gh["']/g
const unlimited = (text: string): string[] => [
  ...[...text.matchAll(STARTS)]
    .map((m) => callAt(text, m.index))
    .filter((call) => !/\btimeout\b/.test(call)),
  ...(text.match(/\$`\s*gh\s/g) ?? []),
]

// On a locked keyring gh waits forever, so a spawn with no limit hangs whatever started it (#3782).
test("every script that starts gh itself gives it a time limit", async () => {
  expect(unlimited('Bun.spawnSync(["gh", ...args], { stderr: "pipe" })')).toHaveLength(1)
  expect(unlimited('Bun.spawnSync({ cmd: ["gh", "api"], stderr: "pipe" })')).toHaveLength(1)
  expect(unlimited("await Bun.$`gh api user`")).toHaveLength(1)
  expect(unlimited('subprocess.run(["gh", "pr", "list"], text=True)')).toHaveLength(1)
  expect(unlimited('Bun.spawnSync(["gh", f(x)], { timeout: 5 })')).toEqual([])
  expect(unlimited('subprocess.run(["gh", "pr", "list"], text=True, timeout=60)')).toEqual([])
  const listed = Bun.spawnSync(
    ["git", "-C", ROOT, "ls-files", "packages/scripts/src", "scripts", "extensions/core/skills"],
    { stdout: "pipe" },
  )
  const files = listed.stdout
    .toString()
    .split("\n")
    .filter((f) => /\.(ts|tsx|js|mjs|py)$/.test(f) && !f.startsWith("scripts/hooks/bundled/"))
  expect(files.length).toBeGreaterThan(100)
  const found: string[] = []
  for (const f of files)
    if (unlimited(await Bun.file(join(ROOT, f)).text()).length > 0) found.push(f)
  expect(found).toEqual([])
})

test("ghCall and pr:merge's gh stop one that hangs at their limit, and say so on stderr", async () => {
  fakeGh("echo part; exec sleep 30")
  const why = `gh unreachable: ${ghTimedOut(300)}`
  const start = Date.now()
  expect(ghCall(["api", "x"], { timeoutMs: 300 })).toMatchObject({ code: 1, stderr: why })
  expect(await ghIn(["api", "x"], process.env, 300)).toEqual({ code: 1, stderr: why, stdout: "" })
  expect(Date.now() - start).toBeLessThan(5_000)
})

test("ghCall and pr:merge's gh pass on a gh that answers, its stderr and exit code included", async () => {
  fakeGh("echo out; echo err >&2; exit 3")
  const call = ghCall(["api", "x"])
  expect([call.code, call.stderr, call.stdout.toString()]).toEqual([3, "err\n", "out\n"])
  expect(await ghIn(["api", "x"], process.env)).toEqual({
    code: 3,
    stderr: "err\n",
    stdout: "out\n",
  })
})

test("a squash cut at the limit that GitHub did land still returns its sha", async () => {
  const run: Run = async (args) => {
    if (args[1] === "merge") {
      fakeGh("exec sleep 30")
      return ghIn(args, process.env, 200)
    }
    const stdout = args.includes("mergeCommit,state")
      ? JSON.stringify({ mergeCommit: { oid: "abc1234def" }, state: "MERGED" })
      : JSON.stringify({ body: "Closes #1", title: "fix(PG-1): x" })
    return { code: 0, stderr: "", stdout }
  }
  expect(await squashAt(run, "acme/app", 1, "f".repeat(40))).toEqual({ sha: "abc1234def" })
})
