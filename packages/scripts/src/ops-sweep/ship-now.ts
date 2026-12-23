import { appendFile } from "node:fs/promises"
import { join } from "node:path"

import { factoryRepoOf } from "../playground/setting"
import { shipNowLine } from "../pr-merge/merge"
import {
  markShipNowSeen,
  readShipNowSeen,
  shipNowSeenPath,
  shipperOf,
  thisMachine,
} from "../pr-merge/ship-marker"
import type { Context } from "./sweep"

type Pr = {
  body?: string
  mergeCommit?: { oid?: string } | null
  mergedAt?: string
  number?: number
  title?: string
}

// On the install factory.shipper names alone: the PRs merged into canary since main's tip that carry ship-now, whichever install merged them, read in one GraphQL query (20 PRs, 1 point a pass); each one no pass and no pr:merge here has sent yet goes to Ops as the release rule's line (shipNowLine), as ops-ship, and is kept by number in the seen file, so it is never sent twice. A pass that cannot read GitHub sends nothing and logs why in sweep.log, its finding `ship-now-unreadable`.
export async function shipNowSweep(ctx: Context): Promise<string[]> {
  const unreadable = async (why: string) => {
    await appendFile(
      join(ctx.ops, "sweep", "sweep.log"),
      `${new Date(ctx.now()).toISOString().slice(0, 19)}Z ship-now-unreadable: ${why}\n`,
    )
    return ["ship-now-unreadable"]
  }
  let shipper: string
  try {
    shipper = shipperOf({ PLAYGROUND_DATA_DIR: ctx.data })
  } catch (err) {
    return unreadable((err as Error).message)
  }
  if (!shipper || shipper !== thisMachine()) return []
  let repo: string
  try {
    repo = await (ctx.factory ?? (() => factoryRepoOf()))()
  } catch (err) {
    return unreadable((err as Error).message)
  }
  const [owner, name] = repo.split("/")
  const query = `{ rateLimit { cost } repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { main: ref(qualifiedName: "refs/heads/main") { target { ... on Commit { committedDate } } } pullRequests(baseRefName: "canary", labels: ["ship-now"], states: MERGED, first: 20, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { number title body mergedAt mergeCommit { oid } } } } }`
  const r = await ctx.run(["gh", "api", "graphql", "-f", `query=${query}`], { timeoutMs: 60_000 })
  if (r.code !== 0) return unreadable(r.err.trim() || `gh exited ${r.code}`)
  let tip: number
  let prs: Pr[]
  try {
    const data = JSON.parse(r.out).data.repository
    tip = Date.parse(data.main.target.committedDate)
    prs = data.pullRequests.nodes
    if (!Array.isArray(prs) || Number.isNaN(tip)) throw new Error("no main tip or no nodes")
  } catch (err) {
    return unreadable(`the answer does not read: ${(err as Error).message}`)
  }
  const path = shipNowSeenPath(ctx.data)
  const seen = new Set(await readShipNowSeen(path))
  const fresh = prs
    .filter((pr) => typeof pr.number === "number" && !seen.has(pr.number))
    .filter((pr) => Date.parse(pr.mergedAt ?? "") > tip && pr.mergeCommit?.oid)
    .sort((a, b) => a.number! - b.number!)
  const sent: number[] = []
  for (const pr of fresh) {
    const { line } = shipNowLine(pr.number!, pr.mergeCommit!.oid!, pr)
    const notified = await ctx.run(
      ["bash", join(ctx.repo, "scripts", "ops", "notify.sh"), "ship", line],
      { timeoutMs: 60_000 },
    )
    if (notified.code === 0) sent.push(pr.number!)
  }
  try {
    if (sent.length) await markShipNowSeen(path, sent)
  } catch (err) {
    return unreadable(
      `sent ${sent.map((n) => `#${n}`).join(", ")} but the seen file does not write: ${(err as Error).message}`,
    )
  }
  return []
}
