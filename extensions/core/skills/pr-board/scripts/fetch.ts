#!/usr/bin/env -S bun --no-env-file
import { mkdirSync } from "node:fs"
import { join } from "node:path"

export type Row = {
  base: string
  code: number
  draft: boolean
  head: string
  last: string
  lastUrl: string
  merge: string
  n: number
  repo: string
  rollup: string | null
  scored: boolean
  tested: boolean
  threads: number
  title: string
  updated: string
}

export type Board = {
  merged: { mergedAt: string; n: number; repo: string }[]
  rows: Row[]
  ship: { at: string; name: string; url: string } | null
}

type Json = Record<string, any>

// One search page of open PRs, 50 a page, each with what a row reads; its cost is the rateLimit it carries, about 3 points a page.
const PRS = `query($q: String!, $endCursor: String) {
  rateLimit { cost remaining }
  search(query: $q, type: ISSUE, first: 50, after: $endCursor) {
    pageInfo { hasNextPage endCursor }
    nodes { ... on PullRequest {
      number title isDraft updatedAt headRefName baseRefName mergeStateStatus url
      repository { nameWithOwner }
      files(first: 100) { pageInfo { hasNextPage } nodes { path additions deletions } }
      comments(last: 50) { nodes { body createdAt url } }
      commits(last: 1) { nodes { commit { oid committedDate messageHeadline statusCheckRollup { state } } } }
      reviewThreads(first: 100) { nodes { isResolved } }
    } }
  }
}`

const REVIEW = /^## (?:ReviewBot|Review) · round \d+: (\d\/5)/
const PASS = /^## (?:TesterBot|Tester) · PASS/
const ADD_ON = "## TesterBot · e2e add-on to the PASS"

// Code lines alone: a test or a doc file's lines leave the size square as they are.
export const codeOf = (files: { lines: number; path: string }[]): number =>
  files
    .filter(
      ({ path }) =>
        !/^\.?tests?\//.test(path) &&
        !/\.(md|mdx)$/.test(path) &&
        !path.includes("/test/") &&
        !/\.test\.[jt]sx?$/.test(path),
    )
    .reduce((sum, { lines }) => sum + lines, 0)

const passed = (body: string): boolean =>
  PASS.test(body) || (body.startsWith(ADD_ON) && !body.split("\n")[0]!.includes("· FAIL"))

// One search node as a board row: its last event since its last commit, and whether that commit has its 5/5 and, for a web diff, its tester's PASS.
export const rowOf = (node: Json, files?: { lines: number; path: string }[]): Row => {
  const repo: string = node.repository.nameWithOwner
  const commit: Json | undefined = node.commits.nodes.at(-1)?.commit
  const since: string = commit?.committedDate ?? ""
  const comments: Json[] = node.comments.nodes
  const after = comments.filter((c) => c.createdAt >= since)
  const paths =
    files ?? node.files.nodes.map((f: Json) => ({ lines: f.additions + f.deletions, path: f.path }))
  const c = comments.at(-1)
  let last = "pushed"
  let lastUrl = commit ? `${node.url}/commits/${commit.oid}` : node.url
  if (c && c.createdAt >= since) {
    lastUrl = c.url
    const review = REVIEW.exec(c.body)
    last = review
      ? `review ${review[1]}`
      : passed(c.body)
        ? "tester PASS"
        : c.body.startsWith("## TesterBot · FAIL")
          ? "tester FAIL"
          : "comment"
  } else if (commit?.messageHeadline.startsWith("Merge ")) {
    last = commit.messageHeadline.includes("canary") ? "canary in" : "base in"
  }
  const web = paths.some(({ path }: { path: string }) => path.startsWith("web/next/"))
  return {
    base: node.baseRefName,
    code: codeOf(paths),
    draft: node.isDraft,
    head: node.headRefName,
    last,
    lastUrl,
    merge: node.mergeStateStatus ?? "",
    n: node.number,
    repo,
    rollup: commit?.statusCheckRollup?.state ?? null,
    scored: after.some((x) => /^## (?:ReviewBot|Review) · round \d+: 5\/5/.test(x.body)),
    tested: !web || after.some((x) => PASS.test(x.body)),
    threads: node.reviewThreads.nodes.filter((t: Json) => !t.isResolved).length,
    title: node.title,
    updated: node.updatedAt,
  }
}

const gh = (...args: string[]): string => {
  const run = Bun.spawnSync(["gh", ...args], { stderr: "pipe" })
  if (run.exitCode !== 0) throw new Error(`gh ${args[0]} failed: ${run.stderr.toString().trim()}`)
  return run.stdout.toString()
}

const setting = (key: string): any => {
  const run = Bun.spawnSync(["playground", "settings", "get", key], { stderr: "pipe" })
  if (run.exitCode !== 0) throw new Error(`playground settings get ${key}: ${run.stderr}`)
  return JSON.parse(run.stdout.toString()).value
}

// The GraphQL points a run spends, summed from each page's rateLimit, which the run prints.
let spent = 0

const search = (q: string): Json[] =>
  (
    JSON.parse(
      gh("api", "graphql", "--paginate", "--slurp", "-f", `query=${PRS}`, "-f", `q=${q}`),
    ) as Json[]
  ).flatMap((page) => {
    spent += page.data.rateLimit.cost
    return page.data.search.nodes
  })

// A PR with over 100 files reads its whole list through REST, as GITHUB-BULK-READS.md's step 3 says.
const allFiles = (repo: string, n: number) =>
  gh(
    "api",
    "--paginate",
    `repos/${repo}/pulls/${n}/files?per_page=100`,
    "--jq",
    '.[] | .filename + "\\t" + ((.additions + .deletions) | tostring)',
  )
    .split("\n")
    .filter((line) => line.includes("\t"))
    .map((line) => {
      const at = line.lastIndexOf("\t")
      return { lines: Number(line.slice(at + 1)), path: line.slice(0, at) }
    })

// The notes' facts: the configured repos' merges in the last 26 hours, which holds any zone's today, and their newest release.
const notesOf = (repos: string[], now: Date): Pick<Board, "merged" | "ship"> => {
  if (!repos.length) return { merged: [], ship: null }
  const since = new Date(now.getTime() - 26 * 3600_000).toISOString().slice(0, 19)
  const q = `is:pr is:merged merged:>=${since}Z ${repos.map((r) => `repo:${r}`).join(" ")}`
  const releases = repos
    .map((r, i) => {
      const [owner, name] = r.split("/")
      return `r${i}: repository(owner: "${owner}", name: "${name}") { latestRelease { tagName url publishedAt } }`
    })
    .join("\n")
  const query = `query($q: String!) {
    rateLimit { cost }
    merged: search(query: $q, type: ISSUE, first: 100) { nodes { ... on PullRequest { number mergedAt repository { nameWithOwner } } } }
    ${releases}
  }`
  const data = JSON.parse(gh("api", "graphql", "-f", `query=${query}`, "-f", `q=${q}`)).data
  spent += data.rateLimit.cost
  const ship = repos
    .map((_, i) => data[`r${i}`]?.latestRelease)
    .filter(Boolean)
    .sort((a: Json, b: Json) => b.publishedAt.localeCompare(a.publishedAt))[0]
  return {
    merged: data.merged.nodes.map((m: Json) => ({
      mergedAt: m.mergedAt,
      n: m.number,
      repo: m.repository.nameWithOwner,
    })),
    ship: ship ? { at: ship.publishedAt, name: ship.tagName, url: ship.url } : null,
  }
}

export const boardPath = (): string =>
  join(
    process.env.PLAYGROUND_DATA_DIR || join(process.env.HOME!, ".playground"),
    "pr-board",
    "board.json",
  )

const main = async () => {
  const repos: string[] = setting("prBoard.repos")
  const nodes = [
    ...search("is:pr is:open author:@me archived:false"),
    ...(repos.length
      ? search(`is:pr is:open archived:false ${repos.map((r) => `repo:${r}`).join(" ")}`)
      : []),
  ]
  const seen = new Set<string>()
  const rows = nodes
    .filter((node) => {
      const key = `${node.repository.nameWithOwner}#${node.number}`
      return !seen.has(key) && seen.add(key)
    })
    .map((node) =>
      rowOf(
        node,
        node.files.pageInfo.hasNextPage
          ? allFiles(node.repository.nameWithOwner, node.number)
          : undefined,
      ),
    )
  const board: Board = { rows, ...notesOf(repos, new Date()) }
  mkdirSync(join(boardPath(), ".."), { recursive: true })
  await Bun.write(boardPath(), JSON.stringify(board, null, 1))
  console.log(
    `${rows.length} open PRs, ${board.merged.length} merged lately, ${spent} GraphQL points: ${boardPath()}`,
  )
}

if (import.meta.main) await main()
