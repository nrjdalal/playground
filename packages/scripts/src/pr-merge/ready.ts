// Merge-on-ready: a PR ready before another merges straight away, so each gated PR, in queue order, merges at once through pr:merge when every gate passes, GitHub's checks at its head included, and the call goes on down the list it read until the list or its time budget ends or a no-ready file pauses it. Each call first writes every read PR's failing gates to gates.json, which the Dashboard's Ready reads.
import { gatesOf, marksReady } from "./gates"
import { gatesFile, writeGates } from "./gates-file"
import { gateOptions, prMerge, repoOf, runGh, trainPaused, type Outcome, type Run } from "./merge"
import { gatedOf, resolve, type TrainLocal } from "./train"
import { TYPES_BUDGET_MS } from "./types"

type Merged = { n: number; sha: string; why: string }

// merges: every PR the call merged, in order. merged: the first of them, which a run.py older than merges reads, since the job's run.py comes from the main checkout, behind canary, while the pr:train it calls is canary's.
export type Readied = {
  merged?: Merged
  merges: Merged[]
  refused: { n: number; why: string }[]
  unreadable: { n: number; why: string }[]
}

// merge: how one PR merges, given what is left of the call's types budget: pr:merge's own path unless a test hands its own.
export type ReadyLocal = TrainLocal & {
  merge?: (n: number, typesBudgetMs: number) => Promise<Outcome>
}

const refusal = (outcome: Outcome): string =>
  outcome.kind === "locked"
    ? `the merge lock is held by ${outcome.holder}`
    : outcome.kind === "failed"
      ? outcome.reason
      : `has not passed ${outcome.gates
          .filter((gate) => !gate.ok)
          .map((gate) => gate.name)
          .join(", ")}`

export async function mergeReady(
  { repo }: { repo?: string },
  run: Run = runGh,
  local: ReadyLocal = {},
): Promise<Readied> {
  const { facts, gates, queue } = resolve(local)
  const name = await repoOf(run, repo)
  const options = await gateOptions(name)
  // every types gate in one call shares one budget, and no merge starts after another once it is spent, so a call still ends inside the merge train's 900s
  const deadline = Date.now() + TYPES_BUDGET_MS
  const merge =
    local.merge ??
    ((n: number, typesBudgetMs: number) => prMerge(n, { repo: name }, run, { typesBudgetMs }))
  const { held, order, reads } = await gatedOf(run, name, facts, queue)
  // a file it cannot write costs the Dashboard's read, never this cycle's merge
  if (gates)
    await writeGates(gates, gatesFile(name, reads, new Date().toISOString())).catch(
      (err: unknown) =>
        console.error(
          `pr:train ready: gates.json not written: ${err instanceof Error ? err.message : String(err)}`,
        ),
    )
  const unreadable = held.filter(({ why }) => why.startsWith("not gated: facts unreadable"))
  const readied: Readied = { merges: [], refused: [], unreadable }
  for (const { facts: pr, n } of order) {
    if (readied.merged && (Date.now() >= deadline || trainPaused())) break
    const all = gatesOf(pr, options)
    // a draft is marked ready on every other gate, as gatedOf does
    const marked = marksReady(pr, all)
    const failing = all.filter((gate) => !gate.ok && !(marked && gate.name === "ready"))
    if (failing.length > 0) continue
    const why = all.find((gate) => gate.name === "ci")?.detail ?? ""
    // a throw from pr:merge after a merge is listed as that PR's refusal, though its squash may have landed, so the merges before it are still reported
    const outcome = await merge(n, deadline - Date.now()).catch((err: unknown): Outcome => {
      if (!readied.merged) throw err
      return { gates: [], kind: "failed", reason: err instanceof Error ? err.message : String(err) }
    })
    if (outcome.kind === "merged") {
      readied.merges.push({ n, sha: outcome.sha, why })
      readied.merged ??= readied.merges[0]
      continue
    }
    readied.refused.push({ n, why: refusal(outcome) })
    // canary's gate code moved past this checkout's, which refuses every PR left, so the next call, from a synced checkout, goes on
    if (outcome.gates.some((gate) => gate.name === "code" && !gate.ok)) break
  }
  return readied
}

// What pr:train ready prints: its lines, each unreadable PR as an error line, and exit 1 when one was unreadable and nothing merged, so the merge train's log, which keeps a failing run, keeps the error as canary's throw did
export const readyReport = (readied: Readied) => ({
  code: readied.unreadable.length > 0 && !readied.merged ? 1 : 0,
  errors: readied.unreadable.map(({ n, why }) => `✗ #${n} ${why}`),
  lines: [
    ...(readied.merged
      ? readied.merges.map(({ n, sha, why }) => `Merged #${n} on ready at ${sha}: ${why}`)
      : ["Nothing merged on ready."]),
    ...readied.refused.map((r) => `- #${r.n} refused: ${r.why}`),
  ],
})
