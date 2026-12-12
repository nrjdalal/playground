import { expect, test } from "bun:test"

import { codeOf, rowOf } from "../../../../../../extensions/core/skills/pr-board/scripts/fetch"

const node = (over: Record<string, any> = {}): Record<string, any> => ({
  baseRefName: "canary",
  comments: { nodes: [] },
  commits: {
    nodes: [
      {
        commit: {
          committedDate: "2026-12-11T10:00:00Z",
          messageHeadline: "fix: a thing",
          oid: "abc123",
          statusCheckRollup: { state: "SUCCESS" },
        },
      },
    ],
  },
  files: { nodes: [{ additions: 4, deletions: 1, path: "src/a.ts" }] },
  headRefName: "fix-a-thing",
  isDraft: false,
  mergeStateStatus: "CLEAN",
  number: 9,
  repository: { nameWithOwner: "acme/app" },
  reviewThreads: { nodes: [{ isResolved: true }, { isResolved: false }] },
  title: "fix: a thing",
  updatedAt: "2026-12-11T11:00:00Z",
  url: "https://github.com/acme/app/pull/9",
  ...over,
})

const comment = (body: string, createdAt = "2026-12-11T10:30:00Z") => ({
  body,
  createdAt,
  url: "https://github.com/acme/app/pull/9#issuecomment-1",
})

test("codeOf counts code lines alone, leaving out tests and docs", () => {
  expect(
    codeOf([
      { lines: 10, path: "src/a.ts" },
      { lines: 20, path: "tests/a.test.ts" },
      { lines: 30, path: "test/b.ts" },
      { lines: 40, path: "docs/page.mdx" },
      { lines: 50, path: "README.md" },
      { lines: 60, path: "pkg/test/c.ts" },
      { lines: 70, path: "src/d.test.tsx" },
      { lines: 5, path: "src/e.tsx" },
    ]),
  ).toBe(15)
})

test("rowOf reads a review header after the last commit as the last event", () => {
  const row = rowOf(
    node({ comments: { nodes: [comment("## ReviewBot · round 2: 5/5 at abc123")] } }),
  )
  expect(row).toMatchObject({
    code: 5,
    last: "review 5/5",
    lastUrl: "https://github.com/acme/app/pull/9#issuecomment-1",
    n: 9,
    repo: "acme/app",
    rollup: "SUCCESS",
    scored: true,
    tested: true,
    threads: 1,
  })
})

test("rowOf reads a push after the last comment as pushed, and a web diff waits on its tester", () => {
  const row = rowOf(
    node({
      comments: {
        nodes: [comment("## ReviewBot · round 1: 5/5 at abc000", "2026-12-11T09:00:00Z")],
      },
      files: { nodes: [{ additions: 1, deletions: 0, path: "web/next/src/page.tsx" }] },
    }),
  )
  expect(row).toMatchObject({ last: "pushed", scored: false, tested: false })
})

test("rowOf reads a tester PASS and a merge of canary", () => {
  expect(
    rowOf(node({ comments: { nodes: [comment("## TesterBot · PASS at abc123")] } })).last,
  ).toBe("tester PASS")
  const merged = node()
  merged.commits.nodes[0].commit.messageHeadline = "Merge remote-tracking branch 'origin/canary'"
  expect(rowOf(merged).last).toBe("canary in")
})
