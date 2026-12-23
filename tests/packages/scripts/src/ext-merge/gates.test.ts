import { describe, expect, test } from "bun:test"

import { approvedWords } from "../../../../../api/hono/src/lib/dashboard/approved-words"
import {
  gatesOf,
  reviewersOf,
  type Agent,
  type ExtFacts,
} from "../../../../../packages/scripts/src/ext-merge/gates"
import {
  ownerGate,
  type Change,
  type Owner,
} from "../../../../../packages/scripts/src/ext-merge/owner"
import { type Comment } from "../../../../../packages/scripts/src/pr-merge/gates"
import { type InboxItem } from "../../../../../packages/scripts/src/pr-merge/inbox-card"

// Made-up values: the account quillco, its extension repository quillco/acme-skills, and PR 3 there.
const HEAD = "69a6a4c5e6caf46c4abda6a89de4ce6f3b309e88"
const URL = "https://github.com/quillco/acme-skills/pull/3"
const said = (body: string, author = "quillco"): Comment => ({
  author,
  body,
  createdAt: "2026-11-12T01:00:00Z",
})
const FIVE = said(`## ReviewBot · round 1: 5/5 at ${HEAD.slice(0, 7)} · 0 blocking`)
const PASSED = { conclusion: "SUCCESS", name: "test", status: "COMPLETED", workflowName: "ci" }
const WORKER: Agent = { kind: "worker", name: "ab12cd-worker", pr: URL }
const REVIEWER: Agent = { kind: "reviewer", name: "ef34gh-reviewer", pr: URL, prs: [URL] }

const facts = (over: Partial<ExtFacts> = {}): ExtFacts => ({
  author: "quillco",
  base: "main",
  checks: [PASSED],
  comments: [FIVE],
  crossRepo: false,
  defaultBranch: "main",
  draft: false,
  guarded: true,
  head: HEAD,
  mergeable: "MERGEABLE",
  n: 3,
  owner: { body: "", changes: [], dispatcher: "dispatcher" },
  repo: "quillco/acme-skills",
  reviewers: reviewersOf([WORKER, REVIEWER], URL),
  state: "OPEN",
  viewer: "quillco",
  workflows: 1,
  ...over,
})
const failing = (f: ExtFacts) =>
  gatesOf(f)
    .filter((gate) => !gate.ok)
    .map((gate) => gate.name)

describe("ext:merge's gates", () => {
  test("a reviewed, green, clean PR into the default passes every gate", () => {
    expect(failing(facts())).toEqual([])
  })

  test("a plain Review 5/5 at the head passes the review gate", () => {
    const plain = said(`## Review · round 1: 5/5 at ${HEAD.slice(0, 7)} · 0 blocking`)
    expect(failing(facts({ comments: [plain] }))).toEqual([])
  })

  test("a 5/5 from a reviewer login of the repo counts, and from any other it does not", () => {
    const comments = [{ ...FIVE, author: "Acme-Checker" }]
    expect(failing(facts({ comments, logins: ["acme-checker"] }))).toEqual([])
    expect(failing(facts({ comments }))).toEqual(["review"])
  })

  test.each<[string, Partial<ExtFacts>, string]>([
    ["a repository the hook does not guard", { guarded: false }, "extension"],
    ["a closed PR", { state: "CLOSED" }, "open"],
    ["a PR another account opened", { author: "mallory" }, "author"],
    ["a draft", { draft: true }, "ready"],
    ["a base other than the default", { base: "dev" }, "base"],
    ["a head in a fork", { crossRepo: true }, "head"],
    ["no review", { comments: [] }, "review"],
    ["a 4/5", { comments: [said(`## ReviewBot · round 2: 4/5 at ${HEAD.slice(0, 7)}`)] }, "review"],
    [
      "a 5/5 at an older head",
      { comments: [said("## ReviewBot · round 1: 5/5 at 5740cea")] },
      "review",
    ],
    ["a 5/5 from another account", { comments: [said(FIVE.body, "mallory")] }, "review"],
    ["a failed check", { checks: [{ ...PASSED, conclusion: "FAILURE" }] }, "ci"],
    ["a pending check", { checks: [{ ...PASSED, conclusion: null, status: "IN_PROGRESS" }] }, "ci"],
    ["a conflict", { mergeable: "CONFLICTING" }, "mergeable"],
    ["a merge GitHub has not worked out", { mergeable: "UNKNOWN" }, "mergeable"],
  ])("%s is refused", (_, over, gate) => {
    expect(failing(facts(over))).toEqual([gate])
  })

  test("a head with no checks passes when the repository has no workflow file", () => {
    expect(failing(facts({ checks: [], workflows: 0 }))).toEqual([])
  })

  test("a head with no checks waits while the repository has a workflow file", () => {
    const gate = gatesOf(facts({ checks: [], workflows: 2 })).find((g) => g.name === "ci")
    expect(gate?.ok).toBe(false)
    expect(gate?.detail).toContain("2 workflow files: wait for them to report")
  })
})

describe("the independence gate", () => {
  test("an author's own 5/5, with no reviewer session listing the PR, is refused", () => {
    expect(failing(facts({ reviewers: reviewersOf([WORKER], URL) }))).toEqual(["independent"])
  })

  test("a reviewer row that lists another PR does not count", () => {
    const other = { ...REVIEWER, pr: `${URL}0`, prs: [`${URL}0`] }
    expect(reviewersOf([WORKER, other], URL)).toEqual([])
  })

  test("a session that lists the PR as its own work never counts as its reviewer", () => {
    const both: Agent = { kind: "reviewer", name: "ab12cd-worker", prs: [URL] }
    expect(reviewersOf([WORKER, both], URL)).toEqual([])
  })

  test("a reviewer session listing the PR by prs alone counts", () => {
    expect(reviewersOf([WORKER, { ...REVIEWER, pr: null }], URL)).toEqual(["ef34gh-reviewer"])
  })
})

describe("ext:merge asks for the owner's yes", () => {
  const ROW = "Merge quillco/acme-skills#3 as shown"
  const YES = `Fix it.\n\nOwner yes at ${HEAD}: Inbox #i7\n`
  const card = (over: Partial<InboxItem> = {}, text = `${URL} at ${HEAD}`): InboxItem => {
    const item = {
      from: "dispatcher",
      kind: "decision",
      preview: { approve: ROW, text, type: "ask" },
      status: "approved",
      title: "Merge it?",
      ...over,
    }
    return { answer: { choice: "approve", words: approvedWords(item) }, ...item }
  }
  const file = (text = "", mode = "100644") => ({ mode, text })
  const change = (path: string, before: string | null, after: string | null): Change => ({
    after: after === null ? null : file(after),
    before: before === null ? null : file(before),
    path,
  })
  const settings = (values: object) => JSON.stringify(values)
  const failingOf = (changes: Owner["changes"], over: Partial<Owner> = {}) =>
    failing(facts({ owner: { body: "", changes, dispatcher: "dispatcher", ...over } }))

  test.each<[string, Change]>([
    ["a script", change("scripts/watch/cli.ts", null, "")],
    ["a script's data file", change("scripts/watch/config.json", "{}", "{ }")],
    ["a script, by another spelling (1)", change("Scripts/watch/notes.md", null, "")],
    [
      "a script, by another spelling (2; its effect on a Mac is reasoned, not measured)",
      change("\u017Fcripts/watch/notes.md", null, ""),
    ],
    [
      "a script, by another spelling (3; its effect on a Mac is reasoned, not measured)",
      change("scr\u200Cipts/watch/notes.md", null, ""),
    ],
    [
      "a list, by another spelling (its effect on a Mac is reasoned, not measured)",
      change("li\uFB06s/words.json", null, "[]"),
    ],
    ["a proposal's folder, by another spelling", change("Proposed/a.sh", null, "")],
    ["a list", change("lists/words.json", "[]", null)],
    ["a workflow", change(".github/workflows/ci.yml", "a", "b")],
    [
      "a setting a guard reads",
      change("settings.json", "{}", settings({ "live.branch": { value: "x" } })),
    ],
    [
      "a dropped setting a guard reads",
      change("settings.json", settings({ "owner.names": { value: [] } }), "{}"),
    ],
    [
      "a job's setting",
      change(
        "settings.json",
        settings({ "jobs.opsWatch": { value: { enabled: false } } }),
        settings({ "jobs.opsWatch": { value: { enabled: true } } }),
      ),
    ],
    ["a settings.json that does not parse", change("settings.json", "{}", "{")],
    ["a rule that names a guard", change("rules/aside.md", null, "no-stash refuses it")],
    [
      "a rule that drops a guard's name",
      change("rules/aside.md", "no-stash refuses it", "Set it aside."),
    ],
    ["a rule whose file names a guard", change("rules/no-stash.md", null, "Set it aside.")],
    ["a skill that names a guard", change("skills/tidy/refs/a.md", "a", "see no-raw-delete")],
    ["a skill's own code", change("skills/tidy/run.sh", "a", "b")],
    ["a skill's dropped code", change("skills/tidy/run.py", "a", null)],
    [
      "a file that turns executable",
      { after: file("", "100755"), before: file(), path: "docs/run" },
    ],
    ["a link", { after: file("", "120000"), before: null, path: "rules" }],
    ["a skill's data file", change("skills/tidy/refs/a.json", "{}", "[]")],
    ["a skill's file with no ending", change("skills/tidy/run", null, "#!/bin/sh")],
    ["a skill's text that starts as a script", change("skills/tidy/a.md", "a", "#!/bin/sh")],
    [
      "a skill's text that turns executable",
      { after: file("a", "100755"), before: file("a"), path: "skills/tidy/a.md" },
    ],
    ["a skill's file, by another spelling", change("skills/tidy/run.\uFF4D\uFF44", null, "a")],
    ["a new skill that brings code", change("skills/new/run.sh", null, "a")],
    ["a file elsewhere that starts as a script", change("docs/run", null, "#!/bin/sh")],
    ...["bash", "cjs", "cts", "js", "jsx", "mjs", "mts", "py", "sh", "ts", "tsx", "zsh"].map(
      (ending): [string, Change] => [
        `a .${ending} file elsewhere`,
        change(`tests/a.${ending}`, null, ""),
      ],
    ),
  ])("%s asks for it, and merges with it", (_name, asks) => {
    expect(failingOf([asks])).toEqual(["owner"])
    expect(failingOf([change("docs/a.md", null, "a"), asks], { body: YES, card: card() })).toEqual(
      [],
    )
  })

  test.each<[string, Change]>([
    ["a doc that names a guard", change("docs/a.md", null, "no-stash refuses it")],
    ["a learning", change("learnings/a.md", null, "a")],
    ["a template", change("templates/a.md", "a", "b")],
    ["an attachment", change("attachments/0a.png", null, "")],
    ["a plain rule", change("rules/short.md", "The guards and rules.", "Keep it short.")],
    ["a new skill of text alone", change("skills/new/SKILL.md", null, "a")],
    ["a skill's image", change("skills/tidy/a.png", null, "a")],
    ["an image elsewhere", change("docs/a.png", null, "\uFFFDPNG\r\n\u001A\n")],
    ["a data file elsewhere", change("docs/a.json", "{}", "[]")],
    ["a plain skill's text", change("skills/tidy/SKILL.md", "a", "b")],
    [
      "any other setting",
      change(
        "settings.json",
        settings({ "live.branch": { value: "x", at: 1 } }),
        settings({ "clock.ownerZone": { value: "UTC" }, "live.branch": { at: 1, value: "x" } }),
      ),
    ],
    ["a proposed script", change("proposed/scripts/watch/cli.ts", null, "")],
  ])("%s asks for none", (_name, change) => {
    expect(failingOf([change])).toEqual([])
  })

  const asks = [change("scripts/watch/cli.ts", null, "")]
  const detailOf = (body: string, item?: InboxItem | string) =>
    ownerGate({
      head: HEAD,
      n: 3,
      owner: { body, card: item, changes: asks, dispatcher: "dispatcher" },
      repo: "quillco/acme-skills",
    }).detail

  test("a scripts folder's file moved out of proposed/ asks for it by where it lands", () => {
    expect(
      failingOf([change("proposed/rules/a.md", "a", null), change("scripts/a", null, "a")]),
    ).toEqual(["owner"])
  })

  test("the refusal names the file, the card's form and the body's line", () => {
    const said = detailOf("")
    for (const part of [
      "scripts/watch/cli.ts",
      `"${URL} at ${HEAD}" on one line`,
      `git diff origin/<default>...${HEAD} > 3.diff`,
      `"${ROW}"`,
      `"Owner yes at ${HEAD}: Inbox <id>"`,
    ])
      expect(said).toContain(part)
  })

  test("a yes at another head, or two of them, is no yes", () => {
    const older = "1".repeat(40)
    expect(detailOf(`Owner yes at ${older}: Inbox #i7`, card())).toContain("given at 1111111")
    expect(detailOf(`${YES}${YES}`, card())).toContain('2 "Owner yes at" lines')
  })

  test.each<[string, InboxItem | string | undefined, string]>([
    [
      "an unanswered card",
      card({ answer: undefined, status: "open" }),
      "not approved by the owner",
    ],
    ["a denied card", card({ status: "denied" }), "not approved by the owner"],
    ["a card a session settled", card({ status: "settled" }), "not approved by the owner"],
    [
      "an update a session resolved",
      card({ kind: "update", status: "resolved" }),
      "not approved by the owner",
    ],
    [
      "another repository's card",
      card({}, `${URL.replace("acme-skills", "other-skills")} at ${HEAD}`),
      "names no",
    ],
    ["a card from another session", card({ from: "a-worker" }), "not dispatcher"],
    ["another pull request's card", card({}, `${URL}4 at ${HEAD}`), "names no"],
    ["a card at an older head", card({}, `${URL} at ${"1".repeat(40)}`), "names no"],
    [
      "another row's yes",
      card({ preview: { approve: "Merge #3 as shown", text: `${URL} at ${HEAD}`, type: "ask" } }),
      "approved option 0",
    ],
    ["a card edited after its yes", { ...card(), title: "Merge that?" }, "edited after"],
    [
      "a line whose id names no card",
      "playground ask get #i7 exited 1: no such item",
      "did not read",
    ],
    ["a card that was not read", undefined, "did not read"],
  ])("%s is no yes", (_name, item, why) => {
    expect(detailOf(YES, item)).toContain(why)
  })

  test("changes that do not read are refused, a yes in hand or not", () => {
    expect(failingOf("HTTP 502", { body: YES, card: card() })).toEqual(["owner"])
  })

  test("a checkout whose gate code is not canary's is refused, naming the command", () => {
    const f = facts({ gateCode: ["packages/scripts/src/ext-merge/owner.ts"] })
    expect(failing(f)).toEqual(["code"])
    expect(gatesOf(f).find((gate) => gate.name === "code")?.detail).toContain(
      "bun run ext:merge quillco/acme-skills 3 there",
    )
    expect(failing(facts({ gateCode: [] }))).toEqual([])
  })
})
