import { describe, expect, test } from "bun:test"

import { approvedWords } from "../../../../../api/hono/src/lib/dashboard/approved-words"
import { extMerge } from "../../../../../packages/scripts/src/ext-merge/merge"
import { type Run, type RunResult } from "../../../../../packages/scripts/src/pr-merge/merge"

// Made-up values: the account quillco and PR 3 of its extension repository quillco/acme-skills.
const REPO = "quillco/acme-skills"
const HEAD = "69a6a4c5e6caf46c4abda6a89de4ce6f3b309e88"
const URL = `https://github.com/${REPO}/pull/3`
const AGENTS = [
  { kind: "worker", name: "ab12cd-worker", pr: URL },
  { kind: "reviewer", name: "ef34gh-reviewer", prs: [URL] },
]
const ok = (stdout: string): RunResult => ({ code: 0, stderr: "", stdout })

const BASE = "2".repeat(40)
const lines = (...rows: object[]) => ok(rows.map((row) => JSON.stringify(row)).join("\n"))
const entry = (path: string, sha: string, mode = "100644") => ({ mode, path, sha })
const DOC = entry("docs/a.md", "a1")

// A stub gh: the PR, the repository, the account and one 5/5 comment; workflows answers the contents read, and every call is recorded.
function stub(
  workflows: RunResult,
  checks: unknown[] = [],
  {
    blobs: given = {},
    body = "",
    cut = false,
    from = [DOC],
    to = [entry("docs/a.md", "a2")],
  }: {
    blobs?: Record<string, string>
    body?: string
    cut?: boolean
    from?: object[]
    to?: object[]
  } = {},
) {
  const blobs: Record<string, string> = { a1: "a", a2: "b", l1: "[]", s1: "", ...given }
  const calls: string[][] = []
  let merged = false
  const run: Run = async (args) => {
    calls.push(args)
    const line = args.join(" ")
    if (line.startsWith("pr view 3") && line.includes("mergeCommit"))
      return ok(
        JSON.stringify({
          mergeCommit: merged ? { oid: "abc1234" } : null,
          state: merged ? "MERGED" : "OPEN",
        }),
      )
    if (line.startsWith("pr view 3") && line.includes("body,title"))
      return ok(JSON.stringify({ body: "Fix the export.", title: "fix: the export" }))
    if (line.startsWith("pr view 3"))
      return ok(
        JSON.stringify({
          author: { login: "quillco" },
          baseRefName: "main",
          body,
          headRefOid: HEAD,
          isCrossRepository: false,
          isDraft: false,
          mergeable: "MERGEABLE",
          state: "OPEN",
          statusCheckRollup: checks,
          url: URL,
        }),
      )
    if (line.startsWith(`repo view ${REPO}`)) return ok("main")
    if (line.startsWith("api user")) return ok("quillco")
    if (line.startsWith(`api repos/${REPO}/issues/3/comments`))
      return ok(
        JSON.stringify({
          author: "quillco",
          body: `## ReviewBot · round 1: 5/5 at ${HEAD.slice(0, 7)}`,
          createdAt: "2026-11-12T01:00:00Z",
        }),
      )
    if (line.startsWith(`api repos/${REPO}/contents/.github/workflows`)) return workflows
    if (line.startsWith(`api repos/${REPO}/compare/main...${HEAD}`)) return ok(BASE)
    if (line.startsWith(`api repos/${REPO}/git/trees/${BASE}`))
      return lines({ truncated: false }, ...from)
    if (line.startsWith(`api repos/${REPO}/git/trees/${HEAD}`))
      return lines({ truncated: cut }, ...to)
    const blob = /git\/blobs\/(\w+)/.exec(line)?.[1]
    if (blob) return blob in blobs ? ok(blobs[blob]!) : { code: 1, stderr: "HTTP 502", stdout: "" }
    if (line.startsWith("pr merge 3")) {
      merged = true
      return ok("")
    }
    throw new Error(`unexpected gh ${line}`)
  }
  return { calls, run }
}
const options = (run: Run) => ({ agents: AGENTS, repos: new Set([REPO]), run })
const NOT_FOUND: RunResult = { code: 1, stderr: "gh: Not Found (HTTP 404)", stdout: "" }

describe("ext:merge", () => {
  test("the author is held to the main login, read apart from a reviewer session's own", async () => {
    const { run } = stub(NOT_FOUND)
    const checker: Run = async (args) =>
      args.join(" ").startsWith("api user") ? ok("acme-checker") : run(args)
    const outcome = await extMerge(REPO, 3, { ...options(checker), explain: true, main: run })
    expect(outcome.gates.filter((gate) => !gate.ok)).toEqual([])
  })

  test("a repository with no workflow folder and no checks merges at its head", async () => {
    const { calls, run } = stub(NOT_FOUND)
    const outcome = await extMerge(REPO, 3, options(run))
    expect(outcome).toMatchObject({ kind: "merged", sha: "abc1234" })
    const merge = calls.find((args) => args[0] === "pr" && args[1] === "merge")
    expect(merge).toContain("--match-head-commit")
    expect(merge).toContain(HEAD)
  })

  test("a repository whose workflows have not reported waits, and merges nothing", async () => {
    const { calls, run } = stub(ok("1"))
    const outcome = await extMerge(REPO, 3, options(run))
    expect(outcome.kind).toBe("refused")
    expect(calls.some((args) => args[1] === "merge")).toBe(false)
  })

  test("a workflow read that fails for another reason throws", async () => {
    const { run } = stub({ code: 1, stderr: "HTTP 502", stdout: "" })
    await expect(extMerge(REPO, 3, options(run))).rejects.toThrow(
      "could not read the workflow files",
    )
  })

  test("--explain merges nothing", async () => {
    const { calls, run } = stub(NOT_FOUND)
    const outcome = await extMerge(REPO, 3, { ...options(run), explain: true })
    expect(outcome.kind).toBe("explained")
    expect(calls.some((args) => args[1] === "merge")).toBe(false)
  })

  const ownerOf = ({ gates }: Awaited<ReturnType<typeof extMerge>>) =>
    gates.find((gate) => gate.name === "owner")!

  test("each changed file is read at both ends, and no other", async () => {
    const { calls, run } = stub(NOT_FOUND, [], {
      blobs: { r1: "no-stash refuses it", r2: "Set it aside." },
      from: [entry("docs/a.md", "a1"), entry("rules/a.md", "r1"), entry("rules/b.md", "b1")],
      to: [entry("docs/a.md", "a2"), entry("rules/a.md", "r2"), entry("rules/b.md", "b1")],
    })
    const outcome = await extMerge(REPO, 3, options(run))
    expect(outcome.kind).toBe("refused")
    expect(ownerOf(outcome).detail).toContain("the owner alone accepts rules/a.md:")
    const read = calls.map((args) => /git\/blobs\/(\w+)/.exec(args.join(" "))?.[1]).filter(Boolean)
    expect(read.sort()).toEqual(["a1", "a2", "r1", "r2"])
  })

  test("an image outside a skill's folder, whose bytes are no text, merges", async () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0xd8])
    const shot = await new Response(bytes).text()
    const { run } = stub(NOT_FOUND, [], {
      blobs: { p1: shot },
      to: [DOC, entry("docs/a.png", "p1")],
    })
    expect(await extMerge(REPO, 3, options(run))).toMatchObject({ kind: "merged" })
  })

  test("a body line whose id the Inbox does not hold merges nothing", async () => {
    const { calls, run } = stub(NOT_FOUND, [], {
      body: `Owner yes at ${HEAD}: Inbox #i7`,
      to: [DOC, entry("scripts/a.ts", "s1")],
    })
    const ask: Run = async () => ({ code: 1, stderr: "ask: no item #i7", stdout: "" })
    const outcome = await extMerge(REPO, 3, { ...options(run), ask })
    expect(outcome.kind).toBe("refused")
    expect(ownerOf(outcome).detail).toContain("Inbox #i7 did not read")
    expect(calls.some((args) => args[1] === "merge")).toBe(false)
  })

  test("a skill is judged whole, so a plain edit asks when another of its files names a guard", async () => {
    const skill = (sha: string, ref: string) => [
      entry("skills/tidy/SKILL.md", sha),
      entry("skills/tidy/refs/a.md", ref),
      entry("skills/other/SKILL.md", "g1"),
    ]
    const blobs = { g1: "see no-raw-delete" }
    const asks = stub(NOT_FOUND, [], { blobs, from: skill("a1", "g1"), to: skill("a2", "g1") })
    expect(ownerOf(await extMerge(REPO, 3, options(asks.run))).detail).toContain(
      "accepts skills/tidy/SKILL.md:",
    )
    const none = stub(NOT_FOUND, [], { blobs, from: skill("a1", "l1"), to: skill("a2", "l1") })
    expect(await extMerge(REPO, 3, options(none.run))).toMatchObject({ kind: "merged" })
  })

  test("a renamed file is read by both paths", async () => {
    const { run } = stub(NOT_FOUND, [], {
      from: [entry("lists/a.json", "l1")],
      to: [entry("docs/a.json", "l1")],
    })
    expect(ownerOf(await extMerge(REPO, 3, options(run))).detail).toContain("accepts lists/a.json:")
  })

  test("a file list cut short, or a text that does not read, is refused", async () => {
    const cut = await extMerge(REPO, 3, options(stub(NOT_FOUND, [], { cut: true }).run))
    expect(ownerOf(cut)).toMatchObject({ detail: expect.stringContaining("short"), ok: false })
    const unread = stub(NOT_FOUND, [], { to: [DOC, entry("rules/a.md", "r1")] })
    expect(ownerOf(await extMerge(REPO, 3, options(unread.run)))).toMatchObject({
      detail: expect.stringContaining("HTTP 502"),
      ok: false,
    })
  })

  test("the card the body names is read, and its yes merges the script", async () => {
    const text = `${URL} at ${HEAD}`
    const item = {
      from: "dispatcher",
      kind: "decision",
      preview: { approve: `Merge ${REPO}#3 as shown`, text, type: "ask" },
      status: "approved",
      title: "Merge it?",
    }
    const card = { ...item, answer: { choice: "approve", words: approvedWords(item) } }
    const asked: string[] = []
    const ask: Run = async (args) => {
      asked.push(args.join(" "))
      return ok(JSON.stringify(card))
    }
    const { run } = stub(NOT_FOUND, [], {
      body: `Owner yes at ${HEAD}: Inbox #i7`,
      to: [DOC, entry("scripts/a.ts", "s1")],
    })
    expect(await extMerge(REPO, 3, { ...options(run), ask })).toMatchObject({ kind: "merged" })
    expect(asked).toEqual(["ask get #i7"])
  })

  test("a gate code file that differs from canary's is refused", async () => {
    const git: Run = async (args) =>
      ok(args[0] === "diff" ? "packages/scripts/src/ext-merge/owner.ts\n" : "")
    const outcome = await extMerge(REPO, 3, { ...options(stub(NOT_FOUND).run), git })
    expect(outcome.gates.filter((gate) => !gate.ok).map((gate) => gate.name)).toEqual(["code"])
  })
})
