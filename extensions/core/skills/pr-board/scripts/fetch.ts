#!/usr/bin/env -S bun --no-env-file
import { appendFileSync, mkdirSync } from "node:fs"
import { dirname, join } from "node:path"

export type Row = {
  base: string
  code: number
  draft: boolean
  fork: boolean
  head: string
  last: string
  lastUrl: string
  merge: string
  n: number
  red: string[]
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
  ships: { at: string; name: string; repo: string; url: string }[]
}

type Json = Record<string, any>

// One search page of open PRs, 50 a page, each with what a row reads; its cost is the rateLimit it carries, about 3 points a page.
const PRS = `query($q: String!, $endCursor: String) {
  rateLimit { cost remaining }
  viewer { login }
  search(query: $q, type: ISSUE, first: 50, after: $endCursor) {
    pageInfo { hasNextPage endCursor }
    nodes { ... on PullRequest {
      number title isDraft isCrossRepository updatedAt headRefName baseRefName mergeStateStatus url
      repository { nameWithOwner gitattributes: object(expression: "HEAD:.gitattributes") { ... on Blob { text } } }
      files(first: 100) { pageInfo { hasNextPage } nodes { path additions deletions } }
      comments(last: 50) { nodes { author { login } body createdAt url } }
      commits(last: 1) { nodes { commit { oid committedDate messageHeadline statusCheckRollup { state contexts(first: 100) { nodes { ... on CheckRun { name conclusion } ... on StatusContext { context state } } } } } } }
      reviewThreads(first: 100) { nodes { isResolved } }
    } }
  }
}`

// The review and tester headers as packages/config/src/verdicts.ts reads them, copied since a skill's script imports nothing outside its folder.
const REVIEW = /^##\s*Review(?:Bot)?\s*·\s*round\s+\d+:\s*(\d)\/5\s+at\s+([0-9a-f]{7,40})/i
const TESTER = /^##\s*Tester(?:Bot)?\s*·\s*(PASS|FAIL)\s+at\s+([0-9a-f]{7,40})/i

type Verdict = { at: string; gate: "review" | "tester"; pass: boolean; word: string }

const verdictOf = (body: string): Verdict | null => {
  const line = body.trimStart().split("\n")[0]!.trim()
  const review = REVIEW.exec(line)
  if (review)
    return {
      at: review[2]!.toLowerCase(),
      gate: "review",
      pass: review[1] === "5",
      word: `review ${review[1]}/5`,
    }
  const tester = TESTER.exec(line)
  if (tester) {
    const word = tester[1]!.toUpperCase()
    return {
      at: tester[2]!.toLowerCase(),
      gate: "tester",
      pass: word === "PASS",
      word: `tester ${word}`,
    }
  }
  return null
}

// A lockfile, a shadcn registry.json or a test snapshot, which a tool writes rather than a person.
const MADE = /(^|\/)([^/]*\.(lock|lockb|snap)|package-lock\.json|pnpm-lock\.yaml|registry\.json)$/

export type Generated = { generated: boolean; pattern: string }

// Each .gitattributes line that sets linguist-generated, in order: bare or =true marks a file, and -, ! or =false unmarks it.
export const generatedOf = (gitattributes: string | null): Generated[] =>
  (gitattributes ?? "").split("\n").flatMap((line) => {
    const [pattern, ...attrs] = line.trim().split(/\s+/)
    if (!pattern || pattern.startsWith("#")) return []
    const attr = attrs.findLast((a) => /^[-!]?linguist-generated(=|$)/.test(a))
    return attr ? [{ generated: /^linguist-generated(=true)?$/.test(attr), pattern }] : []
  })

// Code lines alone: a test, a doc, a lockfile or a generated file's lines leave the size square as they are; a generated pattern matches as git's does, one with no slash on any file's name, one with a slash from the repo's root, and the last line that matches a file decides it.
export const codeOf = (
  files: { lines: number; path: string }[],
  generated: Generated[] = [],
): number => {
  const globs = generated.map(({ generated, pattern }) => ({
    generated,
    glob: new Bun.Glob(pattern.includes("/") ? pattern.replace(/^\//, "") : `**/${pattern}`),
  }))
  const made = (path: string) => globs.findLast(({ glob }) => glob.match(path))?.generated ?? false
  return files
    .filter(
      ({ path }) =>
        !/^\.?tests?\//.test(path) &&
        !/\.(md|mdx)$/.test(path) &&
        !path.includes("/test/") &&
        !/\.test\.[jt]sx?$/.test(path) &&
        !MADE.test(path) &&
        !made(path),
    )
    .reduce((sum, { lines }) => sum + lines, 0)
}

// One search node as a board row: its last event since its last commit, and, as pr:merge reads them, whether the newest review by the gh account's own login (me) or one of the repo's reviewer logins reads 5/5 at the head commit, and the newest tester's word there a PASS, which a web diff needs.
export const rowOf = (
  node: Json,
  me: string,
  files?: { lines: number; path: string }[],
  reviewers: string[] = [],
): Row => {
  const repo: string = node.repository.nameWithOwner
  const commit: Json | undefined = node.commits.nodes.at(-1)?.commit
  const since: string = commit?.committedDate ?? ""
  const comments: Json[] = node.comments.nodes
  const trusted = [me, ...reviewers].map((login) => login.toLowerCase())
  const mine = (c: Json) =>
    trusted.includes(c.author?.login.toLowerCase()) ? verdictOf(c.body) : null
  const newest = (gate: Verdict["gate"]) =>
    comments
      .map(mine)
      .filter((v): v is Verdict => v?.gate === gate)
      .at(-1)
  const atHead = (v?: Verdict): v is Verdict => Boolean(v && commit?.oid.startsWith(v.at))
  const review = newest("review")
  const tester = newest("tester")
  const paths =
    files ?? node.files.nodes.map((f: Json) => ({ lines: f.additions + f.deletions, path: f.path }))
  const c = comments.at(-1)
  let last = "pushed"
  let lastUrl = commit ? `${node.url}/commits/${commit.oid}` : node.url
  if (c && c.createdAt >= since) {
    lastUrl = c.url
    last = mine(c)?.word ?? "comment"
  } else if (commit?.messageHeadline.startsWith("Merge ")) {
    last = commit.messageHeadline.includes("canary") ? "canary in" : "base in"
  }
  const web = paths.some(({ path }: { path: string }) => path.startsWith("web/next/"))
  return {
    base: node.baseRefName,
    code: codeOf(paths, generatedOf(node.repository.gitattributes?.text ?? null)),
    draft: node.isDraft,
    fork: Boolean(node.isCrossRepository),
    head: node.headRefName,
    last,
    lastUrl,
    merge: node.mergeStateStatus ?? "",
    n: node.number,
    red: (commit?.statusCheckRollup?.contexts?.nodes ?? [])
      .filter((c: Json) => !["NEUTRAL", "SKIPPED", "SUCCESS"].includes(c.state ?? c.conclusion))
      .map((c: Json) => c.name ?? c.context),
    repo,
    rollup: commit?.statusCheckRollup?.state ?? null,
    scored: atHead(review) && review.pass,
    tested: atHead(tester) ? tester.pass : !web,
    threads: node.reviewThreads.nodes.filter((t: Json) => !t.isResolved).length,
    title: node.title,
    updated: node.updatedAt,
  }
}

// GH_LONG_MS in packages/scripts/src/gh-read.ts, copied since a skill's script imports nothing outside its folder: on a locked keyring gh waits forever.
const GH_LONG_MS = 60_000

const gh = (...args: string[]): string => {
  const run = Bun.spawnSync(["gh", ...args], { stderr: "pipe", timeout: GH_LONG_MS })
  if (run.exitedDueToTimeout)
    throw new Error(`gh ${args[0]} failed: gh timed out after ${GH_LONG_MS / 1000} s`)
  if (run.exitCode !== 0) throw new Error(`gh ${args[0]} failed: ${run.stderr.toString().trim()}`)
  return run.stdout.toString()
}

const setting = (key: string): any => {
  const run = Bun.spawnSync(["playground", "settings", "get", key], { stderr: "pipe" })
  if (run.exitCode !== 0) throw new Error(`playground settings get ${key}: ${run.stderr}`)
  return JSON.parse(run.stdout.toString()).value
}

// The GraphQL points a run spends, summed from each page's rateLimit, which the run prints, and the gh account's own login, whose verdicts count beside the reviewer logins'.
let spent = 0
let rest = 0
let me = ""

const search = (q: string): Json[] =>
  (
    JSON.parse(
      gh("api", "graphql", "--paginate", "--slurp", "-f", `query=${PRS}`, "-f", `q=${q}`),
    ) as Json[]
  ).flatMap((page) => {
    spent += page.data.rateLimit.cost
    me = page.data.viewer.login
    return page.data.search.nodes
  })

// A PR with over 100 files reads its whole list through REST, as GITHUB-BULK-READS.md's step 3 says.
const allFiles = (repo: string, n: number) => {
  const rows = gh(
    "api",
    "--paginate",
    `repos/${repo}/pulls/${n}/files?per_page=100`,
    "--jq",
    '.[] | .filename + "\\t" + ((.additions + .deletions) | tostring)',
  )
    .split("\n")
    .filter((line) => line.includes("\t"))
  rest += Math.max(1, Math.ceil(rows.length / 100))
  return rows.map((line) => {
    const at = line.lastIndexOf("\t")
    return { lines: Number(line.slice(at + 1)), path: line.slice(0, at) }
  })
}

// The notes' facts: the configured repos' merges in the last 26 hours, which holds any zone's today, and each one's newest release with its repo.
const notesOf = (repos: string[], now: Date): Pick<Board, "merged" | "ships"> => {
  if (!repos.length) return { merged: [], ships: [] }
  const since = new Date(now.getTime() - 26 * 3600_000).toISOString().slice(0, 19)
  const q = `is:pr is:merged merged:>=${since}Z ${repos.map((r) => `repo:${r}`).join(" ")}`
  const releases = repos
    .map((r, i) => {
      const [owner, name] = r.split("/")
      return `r${i}: repository(owner: "${owner}", name: "${name}") { nameWithOwner latestRelease { tagName url publishedAt } }`
    })
    .join("\n")
  const query = `query($q: String!) {
    rateLimit { cost }
    merged: search(query: $q, type: ISSUE, first: 100) { nodes { ... on PullRequest { number mergedAt repository { nameWithOwner } } } }
    ${releases}
  }`
  const data = JSON.parse(gh("api", "graphql", "-f", `query=${query}`, "-f", `q=${q}`)).data
  spent += data.rateLimit.cost
  return {
    merged: data.merged.nodes.map((m: Json) => ({
      mergedAt: m.mergedAt,
      n: m.number,
      repo: m.repository.nameWithOwner,
    })),
    ships: repos.flatMap((_, i) => {
      const ship = data[`r${i}`]?.latestRelease
      return ship
        ? [
            {
              at: ship.publishedAt,
              name: ship.tagName,
              repo: data[`r${i}`].nameWithOwner,
              url: ship.url,
            },
          ]
        : []
    }),
  }
}

const dataPath = (...parts: string[]): string =>
  join(process.env.PLAYGROUND_DATA_DIR || join(process.env.HOME!, ".playground"), ...parts)

export const boardPath = (): string => dataPath("pr-board", "board.json")

// The run's points as one line of the gh account's spend log, packages/scripts/src/gh-spend.ts's shape, copied since a skill's script imports nothing outside its folder; a log that cannot be written never fails the board.
export const logSpent = (login: string, core: number, graphql: number) => {
  const path = dataPath("ops", "log", "gh-spend.jsonl")
  try {
    mkdirSync(dirname(path), { recursive: true })
    appendFileSync(
      path,
      `${JSON.stringify({ at: new Date().toISOString(), caller: "pr-board", login, core, graphql })}\n`,
    )
  } catch {}
}

// packages/settings/src/reviewers.ts's countsOn, copied since a skill's script imports nothing outside its folder.
export const countsOn = (listed: string[], me: string, repo: string): boolean => {
  const name = repo.toLowerCase()
  return (
    name.startsWith(`${me.toLowerCase()}/`) || listed.some((entry) => entry.toLowerCase() === name)
  )
}

const main = async () => {
  const repos: string[] = setting("prBoard.repos")
  const nodes = [
    ...search("is:pr is:open author:@me archived:false"),
    ...(repos.length
      ? search(`is:pr is:open archived:false ${repos.map((r) => `repo:${r}`).join(" ")}`)
      : []),
  ]
  const reviewers: string[] = setting("github.reviewers")
  const listed: string[] = setting("github.reviewerRepos")
  const reviewersOf = (repo: string) => (countsOn(listed, me, repo) ? reviewers : [])
  const seen = new Set<string>()
  const rows = nodes
    .filter((node) => {
      const key = `${node.repository.nameWithOwner}#${node.number}`
      return !seen.has(key) && seen.add(key)
    })
    .map((node) =>
      rowOf(
        node,
        me,
        node.files.pageInfo.hasNextPage
          ? allFiles(node.repository.nameWithOwner, node.number)
          : undefined,
        reviewersOf(node.repository.nameWithOwner),
      ),
    )
  const board: Board = { rows, ...notesOf(repos, new Date()) }
  await Bun.write(boardPath(), JSON.stringify(board, null, 1))
  console.log(
    `${rows.length} open PRs, ${board.merged.length} merged lately, ${spent} GraphQL points: ${boardPath()}`,
  )
}

// A run that fails partway logs what it had spent too.
if (import.meta.main)
  try {
    await main()
  } finally {
    if (spent + rest > 0)
      logSpent(process.env.GH_TOKEN || process.env.GITHUB_TOKEN ? "env token" : me, rest, spent)
  }
