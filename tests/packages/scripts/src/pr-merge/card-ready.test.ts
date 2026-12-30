import { describe, expect, test } from "bun:test"
import { chmodSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { cardRefusal } from "../../../../../packages/scripts/src/pr-merge/card-ready"
import type { Comment } from "../../../../../packages/scripts/src/pr-merge/gates"
import type { Run } from "../../../../../packages/scripts/src/pr-merge/merge"
import { extensionsDir } from "../../../../../packages/settings/src/rendered"
import { storeWith } from "../../../../scripts/hooks/render-set"
import "./scratch-config"

const SHOT = "5740ceaa347f9c0f4e5a2f109f433e7838468b1f"
const NEWER = "69a6a4c5e6caf46c4abda6a89de4ce6f3b309e88"
const REPO = "acme/factory"
const ROW = "Merge #12 as shown"
const link = (n: number, repo = REPO) => `https://github.com/${repo}/pull/${n}`
const TEXT = `The new page.\n\n- ${link(12)} at ${SHOT}`

let clock = 0
const said = (body: string, author = "acme"): Comment => ({
  author,
  body,
  createdAt: new Date(Date.UTC(2026, 11, 22, 19, 0, clock++)).toISOString(),
})
const review = (sha = SHOT, score = 5, author?: string) =>
  said(`## ReviewBot · round 1: ${score}/5 at ${sha.slice(0, 7)} · 0 blocking`, author)
const drive = (sha = SHOT, word = "PASS", rest = "both shots attached") =>
  said(`## TesterBot · ${word} at ${sha.slice(0, 7)} · ${rest}`)

type Pr = { comments: Comment[]; files?: string[] }
// A made-up GitHub holding these PRs, each read of it recorded; a PR it does not hold answers as a failed read.
const github = (prs: Record<number, Pr>) => {
  const calls: string[] = []
  const run: Run = async (args) => {
    const path = args[1] ?? ""
    calls.push(path)
    const [, n, what] = /^repos\/acme\/factory\/(?:issues|pulls)\/(\d+)\/(\w+)$/.exec(path) ?? []
    const pr = prs[Number(n)]
    if (!pr) return { code: 1, stderr: "gh: Bad Gateway\n(HTTP 502)", stdout: "" }
    const rows =
      what === "comments"
        ? pr.comments.map((comment) => JSON.stringify(comment))
        : (pr.files ?? ["web/next/src/app/page.tsx"]).map((file) => `${file}\t\t0\tmodified`)
    return { code: 0, stderr: "", stdout: rows.join("\n") }
  }
  return { calls, run }
}
const refusal = (prs: Record<number, Pr>, text = TEXT, rows = [ROW]) =>
  cardRefusal(github(prs).run, REPO, text, rows)

describe("a preview card waits for each PR's review and test at the sha beside its link", () => {
  test("a 5/5 and a PASS at the card's sha pass it, a PASS that says no visible change included", async () => {
    expect(await refusal({ 12: { comments: [review(), drive()] } })).toBeNull()
    expect(
      await refusal({ 12: { comments: [review(), drive(SHOT, "PASS", "no visible change")] } }),
    ).toBeNull()
  })

  test("no 5/5 at the sha refuses, naming the PR, the sha and the 5/5", async () => {
    const none = await refusal({ 12: { comments: [drive()] } })
    expect(none).toContain(`#12 at ${SHOT.slice(0, 7)}: missing 5/5 review`)
    expect(none).not.toContain("waits for its tester")
    expect(await refusal({ 12: { comments: [review(SHOT, 3), drive()] } })).toContain(
      "newest review is not a pass",
    )
  })

  test("no PASS at the sha refuses a web/next diff alone, as the merge gate's tester rule does", async () => {
    const none = await refusal({ 12: { comments: [review()] } })
    expect(none).toContain(`#12 at ${SHOT.slice(0, 7)}: a web/next diff waits for its tester`)
    expect(none).not.toContain("missing 5/5")
    expect(await refusal({ 12: { comments: [review(), drive(SHOT, "FAIL")] } })).toContain(
      "newest tester verdict is not a pass",
    )
    expect(
      await refusal({ 12: { comments: [review()], files: ["api/hono/src/index.ts"] } }),
    ).toBeNull()
  })

  test("a verdict at another sha counts for nothing, and a newer head leaves the card's own sha standing", async () => {
    const elsewhere = await refusal({ 12: { comments: [review(NEWER), drive(NEWER)] } })
    expect(elsewhere).toContain("missing 5/5 review")
    expect(elsewhere).toContain("waits for its tester")
    expect(await refusal({ 12: { comments: [review(), drive(), review(NEWER, 3)] } })).toBeNull()
  })

  test("a 5/5 counts from the repo's owner and its reviewer logins alone", async () => {
    const { run } = github({ 12: { comments: [review(SHOT, 5, "acme-reviews"), drive()] } })
    expect(await cardRefusal(run, REPO, TEXT, [ROW])).toContain("missing 5/5 review")
    expect(await cardRefusal(run, REPO, TEXT, [ROW], () => ["acme-reviews"])).toBeNull()
  })

  test("a batch is refused for the one PR that is not ready, and names that one alone", async () => {
    const text = `${TEXT}\n- ${link(13)} at ${NEWER}`
    const ready = { comments: [review(), drive()] }
    for (const rows of [["Merge #12, #13 as shown"], [ROW, "Merge #13 as shown"]]) {
      const refused = await refusal({ 12: ready, 13: { comments: [review(NEWER)] } }, text, rows)
      expect(refused).toContain(`#13 at ${NEWER.slice(0, 7)}`)
      expect(refused).not.toContain("#12")
    }
    const both = { 12: ready, 13: { comments: [review(NEWER), drive(NEWER)] } }
    expect(await refusal(both, text, ["Merge #12, #13 as shown"])).toBeNull()
    // a PR that two rows name is read once: its comments and its files
    const { calls, run } = github(both)
    await cardRefusal(run, REPO, text, ["Merge #12, #13 as shown", "Merge #13 as shown"])
    expect(calls).toHaveLength(4)
  })

  test("a row that ends (Recommended) is read as the row it is", async () => {
    expect(await refusal({ 12: { comments: [] } }, TEXT, [`${ROW} (Recommended)`])).toContain(
      "missing 5/5 review",
    )
  })

  test("a link in another letter case is the PR's own, as the merge gate reads it", async () => {
    const prs = { 12: { comments: [review(), drive()] } }
    expect(await refusal(prs, `- ${link(12, "Acme/Factory")} at ${SHOT}`)).toBeNull()
  })

  test("each sha beside the link is held, since the merge gate takes any of them", async () => {
    const refused = await refusal(
      { 12: { comments: [review(), drive()] } },
      `${TEXT}\n- ${link(12)} at ${NEWER}`,
    )
    expect(refused).toContain(`#12 at ${NEWER.slice(0, 7)}`)
    expect(refused).not.toContain(`#12 at ${SHOT.slice(0, 7)}`)
  })

  test("a PR with no full sha beside its own link refuses, with no call to GitHub", async () => {
    for (const text of [
      "The new page.",
      `- ${link(12)}\n- shots at ${SHOT}`,
      `- ${link(12)} at ${SHOT.slice(0, 7)}`,
      `- ${link(123)} at ${SHOT}`,
      `- ${link(12, "acme/app")} at ${SHOT}`,
    ]) {
      const { calls, run } = github({ 12: { comments: [review(), drive()] } })
      expect(await cardRefusal(run, REPO, text, [ROW])).toContain(`#12: no line holds ${link(12)}`)
      expect(calls).toEqual([])
    }
  })

  test("a failed read refuses, on one line, and says that the read failed", async () => {
    const refused = await refusal({})
    expect(refused).toContain("#12: the read of GitHub failed")
    expect(refused).toContain("HTTP 502")
    expect(refused).not.toContain("\n")
  })
})

describe("card-ready as bun run ask starts it", () => {
  const SCRIPT = join(import.meta.dir, "../../../../../packages/scripts/src/pr-merge/card-ready.ts")
  // Runs the child on a store that names a reviewer login, with a gh that records each path it is asked for and answers these alone.
  const child = async (
    rows: string[],
    {
      answers = {},
      policy,
      text = TEXT,
    }: { answers?: Record<string, string>; policy?: string; text?: string } = {},
  ) => {
    const dir = mkdtempSync(join(tmpdir(), "card-ready-"))
    try {
      const data = storeWith(
        join(dir, "data"),
        {},
        { "factory.repo": REPO, "github.reviewers": ["acme-reviews"] },
      )
      if (policy) await Bun.write(join(extensionsDir(data), "policy.json"), policy)
      const cases = await Promise.all(
        Object.entries(answers).map(async ([path, answer], i) => {
          await Bun.write(join(dir, `answer-${i}`), answer)
          return `${path}) cat "${dir}/answer-${i}" ;;`
        }),
      )
      await Bun.write(
        join(dir, "gh"),
        [
          "#!/bin/sh",
          `echo "$2" >> "${dir}/calls"`,
          'case "$2" in',
          ...cases,
          "*) exit 1 ;;",
          "esac",
        ].join("\n"),
      )
      chmodSync(join(dir, "gh"), 0o755)
      const proc = Bun.spawn([process.execPath, "--no-env-file", SCRIPT, text, ...rows], {
        env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, PLAYGROUND_DATA_DIR: data },
        stderr: "pipe",
        stdout: "pipe",
      })
      const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited])
      const calls = Bun.file(join(dir, "calls"))
      return { calls: (await calls.exists()) ? await calls.text() : "", code, out }
    } finally {
      rmSync(dir, { force: true, recursive: true })
    }
  }

  test("a refusal exits 2 with its words on stdout", async () => {
    const refused = await child([ROW])
    expect(refused.code).toBe(2)
    expect(refused.out).toContain("#12: the read of GitHub failed")
  })

  test("a row in any other words exits 0 with no call to GitHub, on settings that do not read too", async () => {
    for (const row of [
      "Merge #39, then #37 when its checks are green",
      "Merge #12 as shown later",
      "Merge #12 and #13 as shown",
    ])
      expect(await child([row], { policy: "{ not json" })).toEqual({ calls: "", code: 0, out: "" })
  })

  test("a PR with no full sha beside its link is refused with no call to GitHub, a reviewer's login read included", async () => {
    const refused = await child([ROW], { text: "The new page." })
    expect(refused).toMatchObject({ calls: "", code: 2 })
    expect(refused.out).toContain("#12: no line holds")
  })

  test("a login that does not read is a failed read, never a missing verdict", async () => {
    const answers = {
      "*/comments": [review(SHOT, 5, "acme-reviews"), drive()]
        .map((one) => JSON.stringify(one))
        .join("\n"),
      "*/files": "web/next/src/app/page.tsx\t\t0\tmodified",
    }
    const refused = await child([ROW], { answers })
    expect(refused.code).toBe(2)
    expect(refused.out).toContain("#12: the read of GitHub failed: gh api user gave no login")
    expect(refused.out).not.toContain("missing 5/5")
    expect(await child([ROW], { answers: { ...answers, user: "acme" } })).toMatchObject({
      code: 0,
      out: "",
    })
  })
})
