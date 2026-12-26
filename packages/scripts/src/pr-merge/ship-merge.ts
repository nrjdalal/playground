// ship:merge <n>: merges the ship PR into main with a merge commit at its head, only on the install factory.shipper names (any, when it is empty) with no other machine's ship marker standing, when its body holds the pin's gate line (or its waiver by the owner's Inbox go) and rehearsal line, a PASS naming a box ship:rehearsal new made, both gate checks' full runs passed there, and the ship's freeze names the next version.

import { dataDir } from "@packages/env/data-dir"
import { readSessionNames } from "@packages/settings"

import { factoryRepoOf } from "../playground/setting"
import { rehearsalBoxRefusal } from "../ship/rehearsal"
import { REQUIRED_CHECKS } from "./gates"
import { freezeLine, freezeStatus, heldPath } from "./held"
import { cardRefusals, INBOX_ID, readItem, runPlayground, type InboxItem } from "./inbox-card"
import { gh, runGh, type Run } from "./merge"
import { shipChecks, type ShipCheck } from "./ship-checks"
import { gateLine, REHEARSAL_SKIPPED, rehearsalLine, WAIVER_LABEL, waiverLine } from "./ship-lines"
import {
  type Marker,
  markerRefusal,
  notShipper,
  readMarker,
  shipperOf,
  stands,
  thisMachine,
} from "./ship-marker"

export { runPlayground, type InboxItem } from "./inbox-card"

export type ShipFacts = {
  base: string
  body: string
  // Each required check's full run at the head (shipChecks).
  checks: ShipCheck[]
  // The Inbox decision the body's waiver line for the head names, or why it did not read; null when the body holds no such line.
  decision: InboxItem | string | null
  // The dispatcher's session name, sessions.names' own, the one sender a waiver's decision may come from.
  dispatcher: string
  // The `"*"` line while it holds, null when none is set or it has lapsed.
  freeze: string | null
  head: string
  // This machine's name, and factory.shipper, the install that ships, empty for any.
  machine: string
  // The ship marker on GitHub while it stands, null when none is set or it has lapsed.
  marker: Marker | null
  // Why the box the PASS line names is not one ship:rehearsal new made, null when it is or no PASS line names one.
  rehearsalBoxRefusal: string | null
  shipper: string
  state: string
  // The version this ship tags: the last tag's patch plus one.
  version: string
}

const bodyLines = (body: string) => new Set(body.split(/\r?\n/).map((line) => line.trim()))

// Pure: the Inbox id the body's waiver line for this head names, else null.
export function waiverId(body: string, head: string): string | null {
  const prefix = waiverLine(head, "")
  for (const line of bodyLines(body)) {
    const id = line.startsWith(prefix) ? line.slice(prefix.length) : ""
    if (INBOX_ID.test(id)) return id
  }
  return null
}

// Pure: why the decision a waiver names does not skip this ship's gate: the dispatcher's card, approved by the owner on the row labelled WAIVER_LABEL, for this version.
const waiverRefusals = (
  id: string,
  item: InboxItem | string | null,
  version: string,
  dispatcher: string,
): string[] => {
  const at = `gate: Inbox ${id}`
  const named = new RegExp(`(?<![\\w.])${version.replaceAll(".", "\\.")}(?!\\w|\\.\\d)`)
  return cardRefusals(at, item, {
    dispatcher,
    row: WAIVER_LABEL,
    takes: (label) => label === WAIVER_LABEL,
    unnamed: (card) =>
      named.test(`${card.title ?? ""}\n${card.preview?.text ?? ""}`)
        ? []
        : [`${at} names no ${version} in its title or text`],
    // the ship that brings answer.words to the Dashboard may itself need a waiver
    unproven: true,
    use: "a waiver",
  })
}

// Pure: the box the body's rehearsal PASS line for this head names, else null.
export function rehearsalBoxOf(body: string, head: string): string | null {
  const prefix = `${rehearsalLine(head, "PASS")} in `
  for (const line of bodyLines(body))
    if (line.startsWith(prefix)) return line.slice(prefix.length).trim() || null
  return null
}

// Pure: why the ship PR may not merge, one line each; none means it may.
export function shipRefusals(facts: ShipFacts): string[] {
  const refusals: string[] = []
  if (facts.state !== "OPEN" || facts.base !== "main")
    refusals.push(
      `pr: it is ${facts.state.toLowerCase()} into ${facts.base}: ship:merge merges an open ship PR into main`,
    )
  const lines = bodyLines(facts.body)
  const pass = gateLine(facts.head, "PASS")
  const held = (["FAIL", "INCONCLUSIVE"] as const)
    .map((word) => gateLine(facts.head, word))
    .find((line) => lines.has(line))
  if (held)
    refusals.push(
      `gate: the body holds "${held}": a gate that did not pass holds the ship, by the ship skill's step 1 line for a ship that stops`,
    )
  else if (!lines.has(pass)) {
    const id = waiverId(facts.body, facts.head)
    if (id) refusals.push(...waiverRefusals(id, facts.decision, facts.version, facts.dispatcher))
    else
      refusals.push(
        `gate: the body holds no "${pass}" line nor a "${waiverLine(facts.head, "<id>")}" line: run bun run gate:new-user ${facts.head} --slot <your name> and write its last line into the body on a line of its own, or name the owner's approved Inbox decision that skips it`,
      )
  }
  const box = rehearsalBoxOf(facts.body, facts.head)
  const bare = rehearsalLine(facts.head, "PASS")
  const skipped = lines.has(rehearsalLine(facts.head, REHEARSAL_SKIPPED))
  if (!skipped && box && facts.rehearsalBoxRefusal)
    refusals.push(
      `rehearsal: the PASS line's box ${box} is not one bun run ship:rehearsal new made: ${facts.rehearsalBoxRefusal}; rehearse in a box it makes (the ship skill's Rehearse an invitee's update)`,
    )
  else if (!skipped && !box)
    refusals.push(
      lines.has(bare)
        ? `rehearsal: "${bare}" names no box: write "${rehearsalLine(facts.head, "PASS", "<box>")}", <box> the folder bun run ship:rehearsal new printed (the ship skill's Rehearse an invitee's update)`
        : `rehearsal: the body holds no "${rehearsalLine(facts.head, "PASS", "<box>")}" or "${rehearsalLine(facts.head, REHEARSAL_SKIPPED)}" line, on a line of its own`,
    )
  for (const name of REQUIRED_CHECKS) {
    const check = facts.checks.find((c) => c.name === name)
    if (!check || check.state === "missing")
      refusals.push(
        `ci: ${name} has no full run at ${facts.head}: go back to the ship skill's step 1, whose bun run ship:freeze ${facts.version} starts it on canary's tip`,
      )
    else if (check.state !== "green") refusals.push(`ci: ${check.detail}`)
  }
  const shipper = notShipper(facts.shipper, facts.machine)
  if (shipper) refusals.push(`shipper: ${shipper}`)
  const marker = markerRefusal(facts.marker, facts.machine)
  if (marker) refusals.push(`marker: ${marker}`)
  if (facts.freeze !== freezeLine(facts.version))
    refusals.push(
      `freeze: ${facts.freeze ? `the "*" line reads "${facts.freeze}"` : 'no "*" line holds'}, so run bun run ship:freeze ${facts.version} (the ship skill's step 1)`,
    )
  return refusals
}

// Pure: the version after a tag, its patch plus one.
export function nextVersion(tag: string): string {
  const match = /^v(\d+)\.(\d+)\.(\d+)$/.exec(tag.trim())
  if (!match) throw new Error(`the last tag ${tag || "(none)"} is not vX.Y.Z`)
  return `v${match[1]}.${match[2]}.${Number(match[3]) + 1}`
}

export async function shipFactsOf(
  run: Run,
  repo: string,
  n: number,
  now = Date.now(),
  ask: Run = runPlayground,
  // The temp folders a box may sit in, nightly-clean's tempFolders() unless a test hands in its own.
  temps?: string[],
): Promise<ShipFacts> {
  const view = JSON.parse(
    await gh(run, [
      "pr",
      "view",
      String(n),
      "-R",
      repo,
      "--json",
      "baseRefName,body,headRefOid,state",
    ]),
  ) as {
    baseRefName: string
    body: string | null
    headRefOid: string
    state: string
  }
  const tag = await gh(run, ["api", `repos/${repo}/releases/latest`, "--jq", ".tag_name"])
  const status = await freezeStatus(heldPath(), now)
  const marker = await readMarker(run, repo)
  const id = waiverId(view.body ?? "", view.headRefOid)
  const box = rehearsalBoxOf(view.body ?? "", view.headRefOid)
  return {
    base: view.baseRefName,
    body: view.body ?? "",
    checks: await shipChecks(run, repo, view.headRefOid),
    decision: id ? await readItem(ask, id) : null,
    dispatcher: readSessionNames(dataDir()).names.dispatcher,
    freeze: status && !status.lapsed ? status.line : null,
    head: view.headRefOid,
    machine: thisMachine(),
    marker: stands(marker, now) ? marker : null,
    rehearsalBoxRefusal: box ? rehearsalBoxRefusal(box, temps) : null,
    shipper: shipperOf(),
    state: view.state,
    version: nextVersion(tag),
  }
}

// Reads the ship PR, and merges it at exactly the head it read when nothing refuses: `--match-head-commit` refuses if the head moved since.
export async function shipMerge(
  run: Run,
  repo: string,
  n: number,
  ask: Run = runPlayground,
  temps?: string[],
): Promise<{ refusals: string[] } | { sha: string }> {
  const facts = await shipFactsOf(run, repo, n, Date.now(), ask, temps)
  const refusals = shipRefusals(facts)
  if (refusals.length > 0) return { refusals }
  await gh(run, [
    "pr",
    "merge",
    String(n),
    "-R",
    repo,
    "--merge",
    "--match-head-commit",
    facts.head,
  ])
  const sha = await gh(run, [
    "pr",
    "view",
    String(n),
    "-R",
    repo,
    "--json",
    "mergeCommit",
    "--jq",
    ".mergeCommit.oid",
  ])
  return { sha }
}

const USAGE = `Usage: bun run ship:merge <n>

Merges ship PR <n> into main with a merge commit at its head, the ship skill's step 3, and refuses,
naming each reason, unless its body holds the new-user gate's PASS line (or its waiver line naming
an Inbox decision the owner approved to skip it for this version) and the invitee rehearsal's line
for that head, not needed or a PASS naming a box bun run ship:rehearsal new made, the full runs of
Audit, Lint, and Build and test that ship:freeze started passed at that head, and ship:freeze holds
the next version. It refuses on an install factory.shipper does not name, and while another
machine's ship marker stands on GitHub.`

if (import.meta.main) {
  const [arg = "", ...rest] = process.argv.slice(2)
  if (!/^\d+$/.test(arg) || rest.length > 0) {
    console.log(USAGE)
    process.exit(arg === "-h" || arg === "--help" ? 0 : 1)
  }
  try {
    const repo = await factoryRepoOf()
    const outcome = await shipMerge(runGh, repo, Number(arg))
    if ("refusals" in outcome) {
      console.error(
        `ship:merge: #${arg} not merged:\n${outcome.refusals.map((r) => `- ${r}`).join("\n")}`,
      )
      process.exit(1)
    }
    console.log(`ship:merge: merged #${arg} at ${outcome.sha}`)
  } catch (error) {
    console.error(`ship:merge: ${(error as Error).message}`)
    process.exit(1)
  }
}
