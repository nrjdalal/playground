import { dirname } from "node:path"

import { dataDir } from "@packages/env/data-dir"
import { extGit, scopeDir, scopesIn } from "@packages/settings"

import { run, scheduled } from "../ops-job/job"
import type { Beat, Context } from "../ops-tick/tick"
import { syncPeerScopes } from "./peers"
import { syncExtensions, SyncError } from "./sync"

// Each scope holding commits its origin/main does not, with their times and messages, which a rebase keeps where it changes their shas, by git alone and no network; one never pushed has no origin/main and waits for the nightly beat.
const aheadOf = (data: string): string[] =>
  scopesIn(data).flatMap((scope) => {
    const { out } = extGit(scopeDir(data, scope), ["log", "--format=%at %B", "origin/main..HEAD"])
    return out ? [`${scope} ${out}`] : []
  })

// This machine's sync, then each peer's; each problem is one line to ops, and all of them are thrown as one.
const syncAll = async (ctx: Context) => {
  const problems: string[] = []
  let lines: string[]
  try {
    lines = await syncExtensions({ data: dirname(ctx.ops), run: ctx.run })
  } catch (error) {
    problems.push((error as Error).message)
    lines = error instanceof SyncError ? error.lines : []
  }
  for (const line of lines) console.log(line)
  problems.push(...(await syncPeerScopes(ctx, lines)))
  for (const problem of problems) await ctx.send("ops", problem)
  if (problems.length) throw new Error(problems.join("; "))
}

// Nightly at 02:30 machine time, and every 5 minutes for a scope holding a commit no run has tried, so one that cannot push sends ops its line once and then waits for the nightly run or a new commit. The two beats share one chain, so they never sync at once.
export const beats = (): Beat[] => {
  let tried: string[] = []
  let last: Promise<void> = Promise.resolve()
  const queued = (soon: boolean) => (ctx: Context) => {
    const done = last.then(async () => {
      const ahead = aheadOf(dirname(ctx.ops))
      if (soon && ahead.every((commits) => tried.includes(commits))) return
      tried = ahead
      await syncAll(ctx)
    })
    last = done.catch(() => {})
    return done
  }
  const to = "ops on a refusal, a failure or a peer that did not sync"
  return [
    { cron: "30 2 * * *", name: "ext-sync", run: queued(false), to },
    { cron: "*/5 * * * *", name: "ext-sync-soon", run: queued(true), to },
  ]
}

if (import.meta.main) {
  const at = process.argv.indexOf("--once")
  if (at !== -1) {
    try {
      const only = process.argv[at + 1]
      for (const line of await syncExtensions({ data: dataDir(), only, run })) console.log(line)
    } catch (error) {
      console.error((error as Error).message)
      process.exit(1)
    }
  } else scheduled("ops-ext-sync", beats())
}
