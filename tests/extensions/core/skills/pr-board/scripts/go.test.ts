import { expect, test } from "bun:test"
import { join } from "node:path"

import {
  draftClear,
  mergeClear,
  notGreenIn,
} from "../../../../../../extensions/core/skills/pr-board/scripts/go"

const GO = join(
  import.meta.dir,
  "..",
  "..",
  "..",
  "..",
  "..",
  "..",
  "extensions",
  "core",
  "skills",
  "pr-board",
  "scripts",
  "go.ts",
)
const checks = (pairs: [string, string, string][]) => pairs.map((p) => p.join("\t")).join("\n")
const done = (name: string): [string, string, string] => [name, "completed", "success"]

test("PG-4091 an UNSTABLE head with only CodeRabbit pending, as a commit status, is clear for the go check", () => {
  const status = ["CodeRabbit", "completed", "pending"] as [string, string, string]
  const tsv = checks([done("test"), status])
  expect(notGreenIn(tsv)).toEqual(["CodeRabbit"])
  expect(mergeClear("UNSTABLE", notGreenIn(tsv))).toBe(true)
  expect(
    mergeClear(
      "UNSTABLE",
      notGreenIn(checks([done("test"), ["CodeRabbit", "completed", "success"]])),
    ),
  ).toBe(false)
})

test("PG-4091 the go check holds on any other check not green, a CLEAN merge with a failing check, or no failing check at all", () => {
  expect(mergeClear("UNSTABLE", ["CodeRabbit", "test"])).toBe(false)
  expect(mergeClear("UNSTABLE", [])).toBe(false)
  expect(mergeClear("BLOCKED", ["CodeRabbit"])).toBe(false)
  expect(mergeClear("UNKNOWN", [])).toBe(false)
  expect(mergeClear("CLEAN", [])).toBe(true)
  expect(mergeClear("CLEAN", ["test"])).toBe(false)
  expect(mergeClear("CLEAN", ["CodeRabbit"])).toBe(true)
  expect(notGreenIn(checks([done("test"), ["lint", "completed", "failure"]]))).toEqual(["lint"])
  expect(
    notGreenIn(
      checks([
        ["a", "completed", "skipped"],
        ["b", "completed", "neutral"],
      ]),
    ),
  ).toEqual([])
})

test("PG-4284 a draft passes the go check only where prBoard.manual holds it", () => {
  expect(draftClear(true, true)).toBe(true)
  expect(draftClear(true, false)).toBe(false)
  expect(draftClear(false, false)).toBe(true)
  expect(draftClear(false, true)).toBe(true)
})

test("PG-4284 the go.ts command line blocks a draft outside prBoard.manual and clears one inside it", async () => {
  const run = async (
    flags: string[] = [],
    merge = "CLEAN",
    rows = [done("test")] as Parameters<typeof checks>[0],
  ) => {
    const proc = Bun.spawn(["bun", "--no-env-file", GO, merge, ...flags], {
      stdin: new Blob([checks(rows)]),
      stdout: "pipe",
    })
    return [await proc.exited, (await new Response(proc.stdout).text()).trim()] as const
  }
  expect(await run()).toEqual([0, "clear: CLEAN"])
  expect(await run(["--draft", "--manual"])).toEqual([0, "clear: CLEAN"])
  const [code, line] = await run(["--draft"])
  expect(code).toBe(1)
  expect(line).toContain("a draft outside prBoard.manual")
  const short = await run(["--draft", "--manual"], "UNSTABLE", [["test", "completed", "failure"]])
  expect(short).toEqual([1, "blocked: UNSTABLE, not green: test"])
  expect(await run(["--drafts"])).toEqual([1, "blocked: unknown flag --drafts"])
})
