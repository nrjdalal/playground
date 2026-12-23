import { expect, test } from "bun:test"

import {
  mergeClear,
  notGreenIn,
} from "../../../../../../extensions/core/skills/pr-board/scripts/go"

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
