import { afterAll, describe, expect, test } from "bun:test"
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import { storeWith } from "../../../scripts/hooks/render-set"

const SCRIPT = resolve(import.meta.dir, "../../../../packages/scripts/src/ci-green.ts")
const dir = mkdtempSync(join(tmpdir(), "ci-green-"))
const bin = join(dir, "bin")
const data = join(dir, "data")
mkdirSync(bin)
storeWith(data, {}, { "factory.repo": "acme/factory" })
afterAll(() => rmSync(dir, { force: true, recursive: true }))

type Row = [name: string, conclusion: string | null]

// the script's exit code on a pull request of repo whose head holds these check runs, the later one the newer
const green = (repo: string, rows: Row[]): number | null => {
  const runs = rows.map(([name, conclusion], id) => ({
    conclusion,
    id,
    name,
    status: conclusion ? "completed" : "in_progress",
  }))
  writeFileSync(
    join(bin, "gh"),
    `#!/bin/bash\ncase "$2" in\n  repos/${repo}/pulls/5) echo abc ;;\n  repos/${repo}/commits/abc/check-runs*) echo '${JSON.stringify(runs)}' ;;\n  *) exit 1 ;;\nesac\n`,
  )
  chmodSync(join(bin, "gh"), 0o755)
  return Bun.spawnSync([process.execPath, SCRIPT, `https://github.com/${repo}/pull/5`], {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, PLAYGROUND_DATA_DIR: data },
  }).exitCode
}

// the checks of a green ZeroStarter head, by the names its jobs have
const HEAD: Row[] = [
  ["cli-check", "success"],
  ["auto-test-result", "success"],
  ["Audit, Lint, and Build", "success"],
  ["auto-e2e-result", "success"],
]

describe("a pull request on a repo other than the factory's own", () => {
  const there = (rows: Row[]) => green("acme/starter", rows)

  test("is green when each check at its head passed, whatever its name", () => {
    expect(there(HEAD)).toBe(0)
  })

  test("a skipped check neither holds it back nor stands in for one", () => {
    expect(there([...HEAD, ["Canary Release", "skipped"]])).toBe(0)
    expect(
      there([["auto-test-result", "failure"], ...HEAD.slice(2), ["auto-test-result", "skipped"]]),
    ).toBe(1)
    expect(there([["cli-check", "skipped"]])).toBe(1)
  })

  test("is not green while one check still runs, or when one failed", () => {
    expect(there([...HEAD, ["auto-e2e-result", null]])).toBe(1)
    expect(there([...HEAD, ["auto-test-result", "failure"]])).toBe(1)
  })

  test("a rerun that passed answers for the older run that failed", () => {
    expect(there([["auto-test-result", "failure"], ...HEAD])).toBe(0)
  })

  test("is not green with no check at its head", () => {
    expect(there([])).toBe(1)
  })
})

describe("a pull request on the factory's own repo", () => {
  const own = (rows: Row[]) => green("Acme/Factory", rows)

  test("asks for pr:merge's two checks and no other", () => {
    expect(
      own([
        ["Audit, Lint, and Build", "success"],
        ["test", "success"],
        ["Shards", "failure"],
      ]),
    ).toBe(0)
    expect(own(HEAD)).toBe(1)
  })

  test("still takes a skipped one of the two as passed", () => {
    expect(
      own([
        ["Audit, Lint, and Build", "success"],
        ["test", "skipped"],
      ]),
    ).toBe(0)
  })
})
