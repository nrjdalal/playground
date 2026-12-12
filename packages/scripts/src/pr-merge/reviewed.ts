// Whether a PR's review is finished at its head: every review thread resolved, and, where its base holds .coderabbit.yaml, CodeRabbit's newest status at the head a finished review. pr:ready marks a PR ready only then, and pr:merge's threads gate reads the same.
import type { Run } from "./merge"

// coderabbit: the base branch holds .coderabbit.yaml; more: the PR has over 100 threads, past the one page read; rabbit: CodeRabbit's newest status text at the head, null with none.
export type Reviewed = {
  coderabbit: boolean
  head: string
  more: boolean
  n: number
  open: number
  rabbit: string | null
  repo: string
}

const QUERY = `query($owner: String!, $name: String!, $n: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $n) {
      headRefOid
      baseRef { target { ... on Commit { tree { entries { name } } } } }
      commits(last: 1) { nodes { commit { oid status { context(name: "CodeRabbit") { description } } } } }
      reviewThreads(first: 100) { pageInfo { hasNextPage } nodes { isResolved } }
    }
  }
}`

const READ = "the review threads and CodeRabbit read"

// CodeRabbit's status is a success whatever it did, so only its text tells a finished review: "Review completed", or a path-filter note in its place; "Review skipped", "Review rate limited" and "Review in progress" are not one.
export const rabbitDone = (text: string | null): boolean =>
  text === "Review completed" || (text?.startsWith("Path filters excluded") ?? false)

// Pure: why the PR is not ready to hand on, naming the command that lists what is open, or null when it is.
export function reviewedRefusal(r: Reviewed): string | null {
  const { n, repo } = r
  const [owner, name] = repo.split("/")
  if (r.more)
    return `PR #${n} has more than 100 review threads, past the one page read, so its open ones cannot be counted`
  if (r.open > 0)
    return `${r.open} review ${r.open === 1 ? "thread is" : "threads are"} open on PR #${n}; resolve each, listing them with gh api graphql -f query='{repository(owner:"${owner}",name:"${name}"){pullRequest(number:${n}){reviewThreads(first:100){nodes{isResolved path line comments(first:1){nodes{url}}}}}}}'`
  if (!r.coderabbit || rabbitDone(r.rabbit)) return null
  const reads =
    r.rabbit === null ? "there is no CodeRabbit status" : `CodeRabbit's status reads "${r.rabbit}"`
  const ask =
    r.rabbit === "Review in progress"
      ? ""
      : `; CodeRabbit skips a draft until asked, so comment @coderabbitai review on PR #${n}, wait for "Review completed" at ${r.head.slice(0, 7)}, then run pr:ready again`
  return `CodeRabbit has not reviewed ${r.head.slice(0, 7)}: ${reads} at the head, and ${repo}'s base holds .coderabbit.yaml; read it with gh api repos/${repo}/commits/${r.head}/statuses --jq '.[] | select(.context == "CodeRabbit")'${ask}`
}

// One GraphQL read of the PR; a read that fails, answers errors, or whose last commit is not the head throws, naming the read, so every caller fails closed.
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
  const pr = answer.data?.repository?.pullRequest
  const entries = pr?.baseRef?.target?.tree?.entries
  const commit = pr?.commits?.nodes?.[0]?.commit
  if (!pr || !entries || !commit)
    throw new Error(`${READ} failed: no PR #${n}, base or head in ${repo}`)
  if (commit.oid !== pr.headRefOid)
    throw new Error(`${READ} failed: the last commit ${commit.oid.slice(0, 7)} is not the head`)
  return {
    coderabbit: entries.some((entry: { name: string }) => entry.name === ".coderabbit.yaml"),
    head: pr.headRefOid,
    more: pr.reviewThreads.pageInfo.hasNextPage,
    n,
    open: pr.reviewThreads.nodes.filter((t: { isResolved: boolean }) => !t.isResolved).length,
    rabbit: commit.status?.context?.description ?? null,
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
