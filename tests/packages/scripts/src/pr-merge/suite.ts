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

// GitHub's answer to ship-checks.ts's reads, both workflows' full run at `head` green, or none for an empty `head`; null for any other call.
export const shipRunsAnswer = (joined: string, head: string): string | null => {
  const file = /actions\/workflows\/(auto-[a-z-]+\.yml)\/runs\?/.exec(joined)?.[1]
  if (file)
    return JSON.stringify({
      workflow_runs: head
        ? [
            {
              conclusion: "success",
              event: "workflow_dispatch",
              head_branch: "canary",
              head_sha: head,
              html_url: "https://github.com/run/1",
              id: 1,
              path: `.github/workflows/${file}`,
              status: "completed",
            },
          ]
        : [],
    })
  if (joined.includes("/actions/runs/1/jobs"))
    return JSON.stringify({
      jobs: REQUIRED_CHECKS.map((name) => ({ conclusion: "success", name })),
    })
  return null
}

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
