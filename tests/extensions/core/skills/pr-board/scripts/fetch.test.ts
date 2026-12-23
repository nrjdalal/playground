import { expect, test } from "bun:test"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  codeOf,
  generatedOf,
  rowOf,
} from "../../../../../../extensions/core/skills/pr-board/scripts/fetch"
import { scratchEnv } from "../../../../../scratch-env"

const node = (over: Record<string, any> = {}): Record<string, any> => ({
  baseRefName: "canary",
  comments: { nodes: [] },
  commits: {
    nodes: [
      {
        commit: {
          committedDate: "2026-12-11T10:00:00Z",
          messageHeadline: "fix: a thing",
          oid: "abc1234",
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

const comment = (body: string, createdAt = "2026-12-11T10:30:00Z", login = "me") => ({
  author: { login },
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

test("codeOf leaves out lockfiles and generated files, a .gitattributes linguist-generated pattern included", () => {
  expect(
    codeOf(
      [
        { lines: 10, path: "src/a.ts" },
        { lines: 100, path: "bun.lock" },
        { lines: 100, path: "web/yarn.lock" },
        { lines: 100, path: "package-lock.json" },
        { lines: 100, path: "pkg/pnpm-lock.yaml" },
        { lines: 817, path: "web/public/r/registry.json" },
        { lines: 100, path: "src/__snapshots__/a.test.ts.snap" },
        { lines: 100, path: "src/gen/api.ts" },
        { lines: 100, path: "deep/dir/schema.generated.ts" },
        { lines: 5, path: "src/e.tsx" },
      ],
      [
        { generated: true, pattern: "src/gen/**" },
        { generated: true, pattern: "*.generated.ts" },
      ],
    ),
  ).toBe(15)
})

// git's last matching line wins, so a later -, ! or =false line unmarks a file an earlier line marked (git check-attr)
test("generatedOf and codeOf let the last .gitattributes line that matches a file decide it", () => {
  const generated = generatedOf(
    [
      "# generated code",
      "api/** linguist-generated",
      "api/keep.ts -linguist-generated",
      "api/also.ts !linguist-generated",
      "api/false.ts linguist-generated=false",
      "*.lock -diff",
    ].join("\n"),
  )
  expect(generated).toEqual([
    { generated: true, pattern: "api/**" },
    { generated: false, pattern: "api/keep.ts" },
    { generated: false, pattern: "api/also.ts" },
    { generated: false, pattern: "api/false.ts" },
  ])
  expect(
    codeOf(
      [
        { lines: 100, path: "api/gen.ts" },
        { lines: 1, path: "api/keep.ts" },
        { lines: 2, path: "api/also.ts" },
        { lines: 4, path: "api/false.ts" },
      ],
      generated,
    ),
  ).toBe(7)
})

test("rowOf counts no file the repo's .gitattributes marks linguist-generated", () => {
  const gitattributes = {
    text: "*.lock -diff\napi/openapi.json linguist-generated=true\nsrc/b.ts -linguist-generated\n",
  }
  const files = {
    nodes: [
      { additions: 4, deletions: 1, path: "src/a.ts" },
      { additions: 500, deletions: 0, path: "api/openapi.json" },
      { additions: 2, deletions: 0, path: "src/b.ts" },
    ],
  }
  const row = rowOf(node({ files, repository: { gitattributes, nameWithOwner: "acme/app" } }), "me")
  expect(row.code).toBe(7)
})

const withComments = (...nodes: ReturnType<typeof comment>[]) => node({ comments: { nodes } })
const web = { files: { nodes: [{ additions: 1, deletions: 0, path: "web/next/src/page.tsx" }] } }

test("rowOf reads a review header after the last commit as the last event", () => {
  const row = rowOf(withComments(comment("## ReviewBot · round 2: 5/5 at abc1234")), "me")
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
        nodes: [comment("## ReviewBot · round 1: 5/5 at abc0000", "2026-12-11T09:00:00Z")],
      },
      ...web,
    }),
    "me",
  )
  expect(row).toMatchObject({ last: "pushed", scored: false, tested: false })
})

test("rowOf reads a tester PASS and a merge of canary", () => {
  expect(rowOf(withComments(comment("## TesterBot · PASS at abc1234")), "me").last).toBe(
    "tester PASS",
  )
  const merged = node()
  merged.commits.nodes[0].commit.messageHeadline = "Merge remote-tracking branch 'origin/canary'"
  expect(rowOf(merged, "me").last).toBe("canary in")
})

test("rowOf scores only the newest review, and only at the head commit", () => {
  const lower = withComments(
    comment("## ReviewBot · round 2: 5/5 at abc1234"),
    comment("## ReviewBot · round 3: 4/5 at abc1234", "2026-12-11T10:40:00Z"),
    comment("a plain note", "2026-12-11T10:50:00Z"),
  )
  expect(rowOf(lower, "me")).toMatchObject({ last: "comment", scored: false })
  const oldHead = withComments(comment("## ReviewBot · round 2: 5/5 at aaaaaaa"))
  expect(rowOf(oldHead, "me").scored).toBe(false)
})

test("rowOf reads a verdict from the gh account's own login alone", () => {
  const other = withComments(
    comment("## ReviewBot · round 9: 5/5 at abc1234", "2026-12-11T10:30:00Z", "someone-else"),
  )
  expect(rowOf(other, "me")).toMatchObject({ last: "comment", scored: false })
  const tester = node({
    comments: {
      nodes: [
        comment("## ReviewBot · round 2: 5/5 at abc1234"),
        comment("## TesterBot · PASS at abc1234", "2026-12-11T10:40:00Z", "someone-else"),
      ],
    },
    ...web,
  })
  expect(rowOf(tester, "me")).toMatchObject({ scored: true, tested: false })
})

test("rowOf takes a web diff's tester word at the head: a PASS passes, a FAIL holds it", () => {
  const at = (word: string) =>
    rowOf(
      node({
        comments: {
          nodes: [
            comment("## ReviewBot · round 2: 5/5 at abc1234"),
            comment(`## TesterBot · ${word} at abc1234`, "2026-12-11T10:40:00Z"),
          ],
        },
        ...web,
      }),
      "me",
    )
  expect(at("PASS")).toMatchObject({ last: "tester PASS", tested: true })
  expect(at("FAIL")).toMatchObject({ last: "tester FAIL", tested: false })
})

test("fetch reads no prBoard.hide, so a hidden repo's PRs still land in board.json", async () => {
  const fetch = new URL(
    "../../../../../../extensions/core/skills/pr-board/scripts/fetch.ts",
    import.meta.url,
  )
  expect(await Bun.file(fetch).text()).not.toContain("prBoard.hide")
})

test("rowOf counts a listed reviewer login's verdict beside the gh account's, and no other's", () => {
  const scored = withComments({
    ...comment("## ReviewBot · round 1: 5/5 at abc1234"),
    author: { login: "acme-checker" },
  })
  expect(rowOf(scored, "me").scored).toBe(false)
  expect(rowOf(scored, "me", undefined, ["someone"]).scored).toBe(false)
  expect(rowOf(scored, "me", undefined, ["acme-checker"]).scored).toBe(true)
})

test("rowOf names each check that is not green, a check run and a commit status alike", () => {
  const nodes = [
    { conclusion: "SUCCESS", name: "lint", status: "COMPLETED" },
    { conclusion: "SKIPPED", name: "deploy", status: "COMPLETED" },
    { conclusion: null, name: "test", status: "IN_PROGRESS" },
    { context: "CodeRabbit", state: "PENDING" },
    { context: "preview", state: "SUCCESS" },
  ]
  const { commit } = node().commits.nodes[0]
  const statusCheckRollup = { contexts: { nodes }, state: "PENDING" }
  const commits = { nodes: [{ commit: { ...commit, statusCheckRollup } }] }
  expect(rowOf(node({ commits }), "me").red).toEqual(["test", "CodeRabbit"])
})

test("rowOf reads a draft's gates as any PR's, which a manual repo's draft is ready on", () => {
  const row = rowOf(
    node({
      comments: { nodes: [comment("## ReviewBot · round 2: 5/5 at abc1234")] },
      isDraft: true,
      reviewThreads: { nodes: [{ isResolved: true }] },
    }),
    "me",
  )
  expect(row).toMatchObject({ draft: true, scored: true, tested: true, threads: 0 })
})

test("a run adds its points to the spend log, and a log it cannot write never fails the board", () => {
  const dir = mkdtempSync(join(tmpdir(), "pr-board-fetch-"))
  const bin = join(dir, "bin")
  mkdirSync(bin)
  const files = Array.from({ length: 150 }, (_, i) => `src/${i}.ts\\t2`).join("\\n")
  const pull = node({
    files: { nodes: [], pageInfo: { hasNextPage: true } },
    repository: { gitattributes: null, nameWithOwner: "me/app" },
  })
  const page = JSON.stringify([
    { data: { rateLimit: { cost: 3 }, search: { nodes: [pull] }, viewer: { login: "me" } } },
  ])
  writeFileSync(join(dir, "page.json"), page)
  writeFileSync(
    join(bin, "gh"),
    `#!/bin/sh\ncase "$2" in graphql) cat '${dir}/page.json' ;; *) printf '${files}\\n' ;; esac\n`,
  )
  writeFileSync(join(bin, "playground"), `#!/bin/sh\necho '{"value":[]}'\n`)
  for (const name of ["gh", "playground"]) chmodSync(join(bin, name), 0o755)
  const fetch = (data: string) =>
    Bun.spawnSync(
      [
        process.execPath,
        "--no-env-file",
        join(import.meta.dir, "../../../../../../extensions/core/skills/pr-board/scripts/fetch.ts"),
      ],
      {
        env: scratchEnv(dir, { PATH: `${bin}:${process.env.PATH}`, PLAYGROUND_DATA_DIR: data }),
        stderr: "pipe",
        timeout: 30_000,
      },
    )
  const data = join(dir, "data")
  const run = fetch(data)
  expect([run.stderr.toString(), run.exitCode]).toEqual(["", 0])
  const log = readFileSync(join(data, "ops/log/gh-spend.jsonl"), "utf8")
  const { at, ...line } = JSON.parse(log)
  expect(Date.parse(at)).toBeGreaterThan(0)
  expect(line).toEqual({ caller: "pr-board", core: 2, graphql: 3, login: "me" })
  const blocked = join(dir, "blocked")
  mkdirSync(blocked)
  writeFileSync(join(blocked, "ops"), "a file where the folder goes")
  expect(fetch(blocked).exitCode).toBe(0)
  const failing = join(dir, "failing")
  writeFileSync(
    join(bin, "gh"),
    `#!/bin/sh\ncase "$2 $*" in *mergedAt*latestRelease*) echo 'HTTP 502' >&2; exit 1 ;; graphql*) cat '${dir}/page.json' ;; *) printf '${files}\\n' ;; esac\n`,
  )
  writeFileSync(
    join(bin, "playground"),
    `#!/bin/sh\ncase "$3" in prBoard.repos) echo '{"value":["me/app"]}' ;; *) echo '{"value":[]}' ;; esac\n`,
  )
  expect(fetch(failing).exitCode).toBe(1)
  expect(JSON.parse(readFileSync(join(failing, "ops/log/gh-spend.jsonl"), "utf8"))).toMatchObject({
    caller: "pr-board",
    core: 2,
    graphql: 6,
  })
})
