import { z } from "zod"

// By relative path, as settings.ts imports, so a test outside the package type-checks it.
import { readPolicyOrDefaults } from "./rendered"
import { defineSettings, type Settings, settingValue } from "./settings"

// The logins besides the gh account that reviewer and tester sessions post verdicts from, and the repos they count on; both empty, only the gh account's count.
export const reviewerSettings = defineSettings({
  "github.reviewerRepos": {
    default: [],
    description:
      "Repos as owner/name on which a login in github.reviewers counts: its verdict headers are trusted, and a reviewer's or tester's start posts as it. A guard key, set by the owner alone.",
    schema: z.array(z.string().regex(/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/, "a repo as owner/name")),
  },
  "github.reviewers": {
    default: [],
    description:
      "GitHub logins, besides the gh account's own, whose verdict headers count on the repos in github.reviewerRepos. A guard key, set by the owner alone.",
    schema: z.array(z.string().regex(/^[A-Za-z0-9-]+$/, "a GitHub login")),
  },
})

// Pure: the reviewer logins trusted on a repo, none unless github.reviewerRepos names it in any case.
export const reviewersFor = (settings: Settings, repo: string): string[] => {
  const repos = (settingValue(settings, "github.reviewerRepos")?.value ?? []) as string[]
  return repos.some((listed) => listed.toLowerCase() === repo.toLowerCase())
    ? ((settingValue(settings, "github.reviewers")?.value ?? []) as string[])
    : []
}

// The repo's reviewer logins from a data folder's settings, none when they cannot be read.
export const readReviewers = (data: string, repo: string): string[] => {
  const read = readPolicyOrDefaults(data)
  return read.refusal === undefined ? reviewersFor(read.settings, repo) : []
}
