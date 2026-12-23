import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { OLD } from "../session-names"
import { launchAfterRm, spawn } from "./spawn-fake"

// Every case runs spawn.sh, which starts fake processes and waits on them.
setDefaultTimeout(40_000)

const SETTINGS = JSON.stringify({
  "github.reviewerRepos": ["acme/app"],
  "github.reviewers": ["acme-checker"],
})
const pull = (repo: string) => `https://github.com/${repo}/pull/1`

const signedIn = (home: string) => {
  const dir = join(home, ".playground", "gh-reviewer")
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "hosts.yml"), "github.com:\n")
}

const review = (
  pr: string,
  settings?: string,
  setup: (home: string) => void = signedIn,
  env: Record<string, string> = {},
) =>
  spawn(
    ["column", "reviewer", "reviewer-changelog-700", OLD.builder, "w1:p2", "b.md", "--pr", pr],
    [],
    { ...env, ...(settings ? { SETTINGS_JSON: settings } : {}) },
    undefined,
    undefined,
    setup,
  )

describe("a checker's gh login", () => {
  test("on a listed repo it starts on the reviewer login's config", async () => {
    const r = await review(pull("acme/app"), SETTINGS)
    expect(r.code).toBe(0)
    expect(launchAfterRm(r)).toMatch(/ GH_CONFIG_DIR=\S+\/\.playground\/gh-reviewer /)
  })

  test("on an unlisted repo, or with the settings empty, it keeps the default login", async () => {
    for (const r of [await review(pull("acme/other"), SETTINGS), await review(pull("acme/app"))]) {
      expect(r.code).toBe(0)
      expect(launchAfterRm(r)).not.toContain("GH_CONFIG_DIR")
    }
  })

  test("on any repo the default gh login owns it starts on the reviewer login's config", async () => {
    const settings = JSON.stringify({ "github.reviewers": ["acme-checker"] })
    const env = { FAKE_GH_USER: "acme" }
    const mine = await review(pull("Acme/any-repo"), settings, signedIn, env)
    expect(mine.code).toBe(0)
    expect(launchAfterRm(mine)).toContain("GH_CONFIG_DIR")
    for (const repo of ["other/any-repo", "acme-x/any-repo"]) {
      const r = await review(pull(repo), settings, signedIn, env)
      expect(r.code).toBe(0)
      expect(launchAfterRm(r)).not.toContain("GH_CONFIG_DIR")
    }
  })

  test("a listed repo with no signed-in config refuses the start", async () => {
    const r = await review(pull("acme/app"), SETTINGS, () => {})
    expect(r.code).toBe(1)
    expect(r.err).toContain("gh-reviewer")
  })

  test("the refusal's command keeps the login in its file on Linux, whose keyring a restart locks, and in the Keychain on a Mac", async () => {
    for (const [system, command] of [
      ["LINUX_GETCONF", "gh auth login --insecure-storage, or empty"],
      ["FAKE_MAC", "gh auth login, or empty"],
    ] as const) {
      const r = await review(pull("acme/app"), SETTINGS, () => {}, { [system]: "1" })
      expect(r.code).toBe(1)
      expect(r.err).toContain(command)
    }
  })
})
