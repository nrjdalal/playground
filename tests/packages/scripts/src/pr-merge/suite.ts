import { REQUIRED_CHECKS, type Check } from "../../../../../packages/scripts/src/pr-merge/gates"

// GitHub's required jobs, each one finished green on the head: the ci gate needs them all.
export const greenChecks = (): Check[] =>
  REQUIRED_CHECKS.map((name) => ({
    conclusion: "SUCCESS",
    name,
    startedAt: "2026-10-30T00:00:00Z",
    status: "COMPLETED",
    workflowName: name,
  }))

// reviewedOf's one GraphQL answer for a PR: its threads resolved but open.
export const reviewedAnswer = (open = 0): string =>
  JSON.stringify({
    data: {
      repository: {
        pullRequest: {
          reviewThreads: {
            nodes: [
              { isResolved: true },
              ...Array.from({ length: open }, () => ({ isResolved: false })),
            ],
            pageInfo: { hasNextPage: false },
          },
        },
      },
    },
  })
