// The check bun run ask runs on a preview card before it asks for the owner's yes (previewCardRefusal in api/hono/src/lib/dashboard/preview-card.ts): `bun --no-env-file packages/scripts/src/pr-merge/card-ready.ts <text> <go row>...` exits 2 printing the refusal while a PR a row merges lacks the 5/5, or the tester's PASS where the tester gate asks for one, at the sha beside its link, has no full sha there, or cannot be read from GitHub, and 0 when none does.

import { dataDir } from "@packages/env/data-dir"
import { ownLogin, readReviewers } from "@packages/settings"

import { factoryRepoOf } from "../playground/setting"
import { reviewGate, testerGate } from "./gates"
import { commentsOf, filesOf, type Run, runGh } from "./merge"
import { mergedBy } from "./merged-by"
import { linesNaming, linkOf } from "./preview"

type Shown = { n: number; shas: string[] }
// The reviewer logins the gates trust, read once GitHub has answered for a PR, since the read can call GitHub too.
type Logins = () => string[]

// Why one PR is not ready to show, by the merge gate's own review and tester gates at each sha its card names; a failed read is a reason too.
async function unready(
  run: Run,
  repo: string,
  { n, shas }: Shown,
  logins: Logins,
): Promise<string[]> {
  try {
    const [comments, { files }] = await Promise.all([
      commentsOf(run, repo, n),
      filesOf(run, repo, n),
    ])
    const reviewers = logins()
    return shas.flatMap((head) => {
      const facts = { comments, files, head, owner: repo.split("/")[0] ?? "", reviewers }
      return [reviewGate(facts), testerGate(facts)].flatMap((gate) =>
        gate && !gate.ok ? [`#${n} at ${head.slice(0, 7)}: ${gate.detail}`] : [],
      )
    })
  } catch (error) {
    return [`#${n}: the read of GitHub failed: ${(error as Error).message.replace(/\s+/g, " ")}`]
  }
}

// Why the owner is not asked yet about the PRs a card's rows merge, on one line, or null; a PR with no full sha beside its link is refused before any call to GitHub.
export async function cardRefusal(
  run: Run,
  repo: string,
  text: string,
  rows: string[],
  logins: Logins = () => [],
): Promise<string | null> {
  const prs = [...new Set(rows.flatMap((row) => mergedBy(row)))].map((n): Shown => {
    const beside = linesNaming(text, linkOf(repo, n)).join("\n")
    return { n, shas: beside.match(/\b[0-9a-f]{40}\b/g) ?? [] }
  })
  const unnamed = prs.flatMap(({ n, shas }) =>
    shas.length > 0
      ? []
      : [`#${n}: no line holds ${linkOf(repo, n)} beside the full sha its shots were taken at`],
  )
  const why =
    unnamed.length > 0
      ? unnamed
      : (await Promise.all(prs.map((pr) => unready(run, repo, pr, logins)))).flat()
  return why.length > 0
    ? `a preview card asks for the owner's yes once each PR it merges is reviewed and tested at the sha beside its link (.agents/shipping.md): ${why.join("; ")}`
    : null
}

if (import.meta.main) {
  const [text = "", ...rows] = process.argv.slice(2)
  if (rows.some((row) => mergedBy(row).length > 0)) {
    const repo = await factoryRepoOf()
    const me = () => {
      const login = ownLogin()
      if (!login) throw new Error("gh api user gave no login")
      return login
    }
    const refusal = await cardRefusal(runGh, repo, text, rows, () =>
      readReviewers(dataDir(), repo, me),
    )
    if (refusal) {
      console.log(refusal)
      process.exitCode = 2
    }
  }
}
