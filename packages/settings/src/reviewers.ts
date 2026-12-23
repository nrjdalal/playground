import { spawnSync } from "node:child_process"

import { z } from "zod"

// By relative path, as settings.ts imports, so a test outside the package type-checks it.
import { readPolicyOrDefaults } from "./rendered"
import { defineSettings, type Settings, settingValue } from "./settings"

// The logins besides the gh account that reviewer and tester sessions post verdicts from, and the other owners' repos they count on; with no login, only the gh account's count.
export const reviewerSettings = defineSettings({
  "github.reviewerRepos": {
    default: [],
    description:
      "Repos of other owners, as owner/name, on which a login in github.reviewers counts as it does on every repo the gh account owns. A guard key, set by the owner alone.",
    schema: z.array(z.string().regex(/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/, "a repo as owner/name")),
  },
  "github.reviewers": {
    default: [],
    description:
      "GitHub logins, besides the gh account's own, whose verdict headers count on every repo the gh account owns and the repos in github.reviewerRepos, where a reviewer's or tester's start posts as one. A guard key, set by the owner alone.",
    schema: z.array(z.string().regex(/^[A-Za-z0-9-]+$/, "a GitHub login")),
  },
})

// Pure: whether github.reviewers count on a repo, one me owns or github.reviewerRepos lists, in any case.
export const countsOn = (listed: string[], me: string, repo: string): boolean => {
  const name = repo.toLowerCase()
  return (
    name.startsWith(`${me.toLowerCase()}/`) || listed.some((entry) => entry.toLowerCase() === name)
  )
}

// Pure: the reviewer logins trusted on a repo, owner asked only when a login is set.
export const reviewersFor = (settings: Settings, repo: string, owner: () => string): string[] => {
  const logins = (settingValue(settings, "github.reviewers")?.value ?? []) as string[]
  const listed = (settingValue(settings, "github.reviewerRepos")?.value ?? []) as string[]
  return logins.length && countsOn(listed, owner(), repo) ? logins : []
}

let own = ""
// The default config's gh login, which a reviewer session's GH_CONFIG_DIR hides, read once per process; empty when it cannot be read.
export const ownLogin = (): string => {
  if (!own) {
    const { GH_CONFIG_DIR: _, ...env } = process.env
    const run = spawnSync("gh", ["api", "user", "--jq", ".login"], {
      encoding: "utf8",
      env,
      timeout: 10_000,
    })
    own = run.status === 0 ? run.stdout.trim() : ""
  }
  return own
}

// The repo's reviewer logins from a data folder's settings, none when they cannot be read.
export const readReviewers = (data: string, repo: string, me = ownLogin): string[] => {
  const read = readPolicyOrDefaults(data)
  return read.refusal === undefined ? reviewersFor(read.settings, repo, me) : []
}

// The logins a verdict reader outside pr:merge trusts on any repo: its owner, the gh account, which posts the verdicts on another owner's repo, and the repo's reviewer logins.
export const verdictLogins = (data: string, repo: string, me = ownLogin): string[] => [
  repo.split("/")[0]!,
  me(),
  ...readReviewers(data, repo, me),
]

// Pure: whether a comment's verdict header counts: its author is one of the trusted logins, in any case; a deleted account's comment names no author, so it never counts.
export const trustedAuthor = (trusted: string[], author: string | null | undefined): boolean =>
  Boolean(author) && trusted.some((login) => login.toLowerCase() === author!.toLowerCase())
