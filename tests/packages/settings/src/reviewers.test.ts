import { expect, test } from "bun:test"

import { reviewersFor } from "../../../../packages/settings/src/reviewers"

const settings = (values: Record<string, unknown>) => ({ schemaVersion: 1 as const, values })
const set = settings({ "github.reviewerRepos": ["Acme/App"], "github.reviewers": ["acme-checker"] })

test("a listed login counts on a listed repo, in any case", () => {
  expect(reviewersFor(set, "acme/app")).toEqual(["acme-checker"])
})

test("no login counts on an unlisted repo, or with either setting empty", () => {
  expect(reviewersFor(set, "acme/other")).toEqual([])
  expect(reviewersFor(settings({}), "acme/app")).toEqual([])
  expect(reviewersFor(settings({ "github.reviewers": ["acme-checker"] }), "acme/app")).toEqual([])
  expect(reviewersFor(settings({ "github.reviewerRepos": ["acme/app"] }), "acme/app")).toEqual([])
})
