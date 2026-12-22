import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { countsOn as inState } from "../../../../extensions/core/skills/code-review-loop/scripts/state"
import { countsOn as inFetch } from "../../../../extensions/core/skills/pr-board/scripts/fetch"
import {
  countsOn,
  reviewersFor,
  trustedAuthor,
  verdictLogins,
} from "../../../../packages/settings/src/reviewers"

const settings = (values: Record<string, unknown>) => ({ schemaVersion: 1 as const, values })
const set = settings({ "github.reviewerRepos": ["Org/App"], "github.reviewers": ["acme-checker"] })
const me = () => "Acme"

test("a set login counts on an owned or a listed repo, in any case", () => {
  expect(reviewersFor(set, "acme/any-repo", me)).toEqual(["acme-checker"])
  expect(reviewersFor(set, "org/app", me)).toEqual(["acme-checker"])
})

test("no login counts on another owner's unlisted repo, or with no login set", () => {
  expect(reviewersFor(set, "org/other", me)).toEqual([])
  expect(reviewersFor(set, "acme/app", () => "")).toEqual([])
  const unasked = () => {
    throw new Error("no login set, so no gh call")
  }
  const none = settings({ "github.reviewerRepos": ["org/app"] })
  expect(reviewersFor(none, "org/app", unasked)).toEqual([])
})

test("a verdict's author is trusted by its login in any case, and a comment with no author never is", () => {
  expect(trustedAuthor(["Acme", "acme-checker"], "acme")).toBe(true)
  expect(trustedAuthor(["acme"], "ACME")).toBe(true)
  expect(trustedAuthor(["acme"], "acme-x")).toBe(false)
  for (const none of ["", null, undefined]) expect(trustedAuthor(["acme", ""], none)).toBe(false)
})

test("the readers outside pr:merge trust the repo's owner, the gh account and the reviewer logins that count there", () => {
  const box = mkdtempSync(join(tmpdir(), "reviewers-"))
  mkdirSync(join(box, "extensions"))
  writeFileSync(join(box, "extensions", "policy.json"), JSON.stringify(set))
  expect(verdictLogins(box, "acme/app", me)).toEqual(["acme", "Acme", "acme-checker"])
  expect(verdictLogins(box, "org/app", me)).toEqual(["org", "Acme", "acme-checker"])
  expect(verdictLogins(box, "org/other", me)).toEqual(["org", "Acme"])
})

// spawn.sh's own Python, cut from the script: it exits 0 when the reviewer logins count on the pull request's repo.
const SPAWN = readFileSync(join(import.meta.dir, "../../../../scripts/spawn.sh"), "utf8")
const PYTHON = /"\$reviewers" "\$\(setting github\.reviewerRepos\)".*<<'PY'\n([\s\S]*?)\nPY\n/.exec(
  SPAWN,
)![1]!
const inSpawn = (listed: string[], owner: string, repo: string): boolean => {
  const args = [["acme-checker"], listed].map((v) => JSON.stringify(v))
  const url = `https://github.com/${repo}/pull/1`
  return Bun.spawnSync(["python3", "-I", "-c", PYTHON, ...args, "", url, owner]).exitCode === 0
}

// state.ts and fetch.ts keep a copy, since a skill's script imports nothing outside its folder, and spawn.sh its Python.
test.each([
  ["settings", countsOn],
  ["code-review-loop", inState],
  ["pr-board", inFetch],
  ["spawn.sh", inSpawn],
])("%s: the logins count on an owned or an exactly listed repo alone", (_, counts) => {
  expect(counts([], "Acme", "acme/any-repo")).toBe(true)
  expect(counts(["Org/App"], "acme", "org/app")).toBe(true)
  expect(counts(["org/app"], "acme", "org/other")).toBe(false)
  expect(counts([], "acme", "other/any-repo")).toBe(false)
  expect(counts([], "acme", "acme-x/any-repo")).toBe(false)
  expect(counts([], "acme", "x-acme/any-repo")).toBe(false)
  expect(counts([], "", "acme/app")).toBe(false)
})

test("readReviewers asks the default config's login, never a reviewer session's", () => {
  const box = mkdtempSync(join(tmpdir(), "reviewers-"))
  mkdirSync(join(box, "extensions"))
  writeFileSync(join(box, "extensions", "policy.json"), JSON.stringify(set))
  const gh = '#!/bin/sh\n[ -z "$GH_CONFIG_DIR" ] && echo acme || echo acme-checker\n'
  writeFileSync(join(box, "gh"), gh, { mode: 0o755 })
  const module = join(import.meta.dir, "../../../../packages/settings/src/reviewers")
  const code = `import { readReviewers } from ${JSON.stringify(module)}
console.log(JSON.stringify(readReviewers(${JSON.stringify(box)}, "acme/any-repo")))`
  const env = { ...process.env, GH_CONFIG_DIR: box, PATH: `${box}:${process.env.PATH}` }
  const run = Bun.spawnSync([process.execPath, "-e", code], { env })
  expect(run.stdout.toString().trim()).toBe('["acme-checker"]')
})
