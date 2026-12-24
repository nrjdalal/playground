import { join } from "node:path"

import { factorySettings, gateSettings, readPolicyOrDefaults } from "@packages/settings"

import { dataDir } from "../../../env/src/data-dir"
import { ghCall } from "../gh-read"
import { heldPath, ownHold } from "../pr-merge/held"

// One GitHub page, the one call a count makes, and how long the count is kept.
const PAGE = 100
export const FRESH_MS = 5 * 60_000

type Pull = { base: string; head: string; number: number }
export type Listed = { at: string; pulls: Pull[]; repo: string }

// The number of the pull request on repo a start takes over, or null when its row names none there.
const takenOver = (takes: string, repo: string): number | null => {
  const [, slug, number] = /github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)$/.exec(takes) ?? []
  return slug?.toLowerCase() === repo ? Number(number) : null
}

// Whether pull request n is on a list, or may be, since a full page can leave it out.
const mayList = (pulls: Pull[], n: number): boolean =>
  pulls.length >= PAGE || pulls.some(({ number }) => number === n)

export const cachePath = (data: string): string => join(data, "ops", "open-prs.json")

// Pure: why a start waits, or null when it goes on: as many pull requests open as the cap or more, less the ship's (canary into main) and the held ones, and none of them the one the start takes over. A full page may leave some out, so its count reads "at least" and a pull request it does not hold still counts as open.
export const refusalOf = (
  { pulls, repo }: Pick<Listed, "pulls" | "repo">,
  held: ReadonlySet<number>,
  cap: number,
  takes: string,
): string | null => {
  const full = pulls.length >= PAGE
  const count = pulls.filter(
    ({ base, head, number }) => !(head === "canary" && base === "main") && !held.has(number),
  ).length
  if (count < cap) return null
  const taken = takenOver(takes, repo)
  if (taken !== null && mayList(pulls, taken)) return null
  return `${full ? "at least " : ""}${count} open pull requests, the cap is ${cap}. Merge or close some first.`
}

// The repo's open pull requests, from the list kept in the data folder while it is fresh and holds the one the start takes over, which may have opened since, else from GitHub.
export const listed = async (
  data: string,
  repo: string,
  now: number,
  takes = "",
): Promise<Listed> => {
  const file = Bun.file(cachePath(data))
  const kept = (await file.json().catch(() => null)) as Listed | null
  const age = now - Date.parse(kept?.at ?? "")
  const taken = takenOver(takes, repo)
  if (
    kept?.repo === repo &&
    Array.isArray(kept.pulls) &&
    age >= 0 &&
    age < FRESH_MS &&
    (taken === null || mayList(kept.pulls, taken))
  )
    return kept
  const { code, stderr, stdout } = ghCall([
    "api",
    `repos/${repo}/pulls?state=open&per_page=${PAGE}`,
    "--jq",
    "[.[] | {base: .base.ref, head: .head.ref, number}]",
  ])
  if (code !== 0) throw new Error(stderr.trim().split("\n")[0] || `gh exited ${code}`)
  const pulls = JSON.parse(stdout.toString()) as Pull[]
  const fresh = { at: new Date(now).toISOString(), pulls, repo }
  await Bun.write(file, JSON.stringify(fresh)).catch(() => {})
  return fresh
}

// spawn.sh's cap on new build work: `bun open-prs.ts <the start's roster pr>` exits 0 when the start goes on, else prints why it waits, refusalOf's words or a count that does not read, and exits 1.
if (import.meta.main) {
  try {
    const data = dataDir()
    const { refusal: unread, settings } = readPolicyOrDefaults(data)
    if (!settings) throw new Error(unread)
    // never the checkout's origin while it is unset: a fresh install's origin is the repo it was cloned from, whose pull requests are not its own to merge
    const repo = factorySettings.get(settings, "factory.repo").toLowerCase()
    if (!repo) process.exit(0)
    const takes = process.argv[2] ?? ""
    const list = await listed(data, repo, Date.now(), takes)
    const held = new Set<number>()
    for (const { number } of list.pulls)
      if (await ownHold(heldPath(), `${list.repo}#${number}`)) held.add(number)
    const refusal = refusalOf(list, held, gateSettings.get(settings, "gates.openPrCap"), takes)
    if (refusal) {
      console.log(refusal)
      process.exitCode = 1
    }
  } catch (error) {
    console.log(
      `it could not count the open pull requests, so no new build work starts: ${(error as Error).message}. Fix that read and start it again; a --priority start still passes.`,
    )
    process.exitCode = 1
  }
}
