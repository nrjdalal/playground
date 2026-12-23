// Whether a PR's review is finished: every review thread resolved, a bot's such as CodeRabbit's included, whose own review status is optional. pr:ready marks a PR ready only then, and pr:merge's threads gate reads the same.
import type { Run } from "./merge"

// more: the PR has over 100 threads, past the one page read.
export type Reviewed = {
  more: boolean
  n: number
  open: number
  repo: string
}

const QUERY = `query($owner: String!, $name: String!, $n: Int!) {
  rateLimit { cost }
  repository(owner: $owner, name: $name) {
    pullRequest(number: $n) {
      reviewThreads(first: 100) { pageInfo { hasNextPage } nodes { isResolved } }
    }
  }
}`

const READ = "the review threads read"

// Pure: why the PR is not ready to hand on, naming the command that lists what is open, or null when it is.
export function reviewedRefusal(r: Reviewed): string | null {
  const { n, repo } = r
  const [owner, name] = repo.split("/")
  if (r.more)
    return `PR #${n} has more than 100 review threads, past the one page read, so its open ones cannot be counted`
  if (r.open > 0)
    return `${r.open} review ${r.open === 1 ? "thread is" : "threads are"} open on PR #${n}; resolve each, listing them with gh api graphql -f query='{repository(owner:"${owner}",name:"${name}"){pullRequest(number:${n}){reviewThreads(first:100){nodes{isResolved path line comments(first:1){nodes{url}}}}}}}'`
  return null
}

// One GraphQL read of the PR; a read that fails, answers errors, or names no PR throws, naming the read, so every caller fails closed.
export async function reviewedOf(run: Run, repo: string, n: number): Promise<Reviewed> {
  const [owner, name] = repo.split("/")
  const result = await run([
    "api",
    "graphql",
    "-f",
    `query=${QUERY}`,
    "-f",
    `owner=${owner}`,
    "-f",
    `name=${name}`,
    "-F",
    `n=${n}`,
  ])
  if (result.code !== 0) throw new Error(`${READ} failed: ${result.stderr.trim()}`)
  let answer
  try {
    answer = JSON.parse(result.stdout)
  } catch {
    throw new Error(`${READ} failed: gh's answer is not JSON`)
  }
  if (answer.errors?.length)
    throw new Error(
      `${READ} failed: ${answer.errors.map((e: { message: string }) => e.message).join("; ")}`,
    )
  const threads = answer.data?.repository?.pullRequest?.reviewThreads
  if (!threads) throw new Error(`${READ} failed: no PR #${n} in ${repo}`)
  return {
    more: threads.pageInfo.hasNextPage,
    n,
    open: threads.nodes.filter((t: { isResolved: boolean }) => !t.isResolved).length,
    repo,
  }
}

// pr:ready: marks PR n ready once its review is finished, returning why it did not, or null once it is ready.
export async function readyOf(run: Run, repo: string, n: number): Promise<string | null> {
  let why: string | null
  try {
    why = reviewedRefusal(await reviewedOf(run, repo, n))
  } catch (error) {
    return (error as Error).message
  }
  if (why) return why
  const result = await run(["pr", "ready", String(n), "-R", repo])
  return result.code === 0 ? null : `gh pr ready exited ${result.code}: ${result.stderr.trim()}`
}
