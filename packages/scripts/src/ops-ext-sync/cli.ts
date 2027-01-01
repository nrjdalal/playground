import { appendFile, mkdir } from "node:fs/promises"
import { dirname, join } from "node:path"

import { dataDir } from "@packages/env/data-dir"
import { extGit, scopeDir, scopesIn, Unread, unreadFiles } from "@packages/settings"
import { refreshCopy } from "@packages/settings/locked-copy"

import { run, scheduled } from "../ops-job/job"
import type { Beat, Context } from "../ops-tick/tick"
import { syncPeerScopes } from "./peers"
import { remoteOf, syncExtensions, SyncError } from "./sync"

// Each scope holding commits its origin/main does not, with their times and messages, which a rebase keeps where it changes their shas, by git alone and no network; one never pushed has no origin/main and waits for the nightly beat.
const aheadOf = (data: string): string[] =>
  scopesIn(data).flatMap((scope) => {
    const { out } = extGit(scopeDir(data, scope), ["log", "--format=%at %B", "origin/main..HEAD"])
    return out ? [`${scope} ${out}`] : []
  })

// A run's result, a line each with its time, kept in log/ops-ext-sync.log for the next day; one that cannot be written is said in the pane, since the sync itself is done.
const keep = async ({ now, ops }: Context, lines: string[]) => {
  try {
    await mkdir(join(ops, "log"), { recursive: true })
    const text = lines.map((line) => `${now.toISOString()} ${line.replace(/\s+/g, " ")}\n`)
    await appendFile(join(ops, "log", "ops-ext-sync.log"), text.join(""))
  } catch (error) {
    console.error(`ext sync: its result was not kept: ${(error as Error).message}`)
  }
}

// This machine's sync, then each peer's; the result is kept first, then each problem is one line to ops, and all of them are thrown as one. What the commits it brought in hold is a line to ops too, and fails no beat.
const syncAll = async (ctx: Context) => {
  const problems: string[] = []
  const told: string[] = []
  let lines: string[]
  try {
    const tell = (line: string) => void told.push(line)
    lines = await syncExtensions({ data: dirname(ctx.ops), run: ctx.run, tell })
  } catch (error) {
    problems.push((error as Error).message)
    lines = error instanceof SyncError ? error.lines : []
  }
  for (const line of lines) console.log(line)
  // a find is named once, so it is kept and sent before the peers' syncs, which can take minutes
  if (told.length) await keep(ctx, told)
  for (const line of told) await ctx.send("ops", line)
  const peers = await syncPeerScopes(ctx, lines)
  problems.push(...peers.problems)
  await keep(ctx, [...lines, ...peers.synced, ...problems])
  for (const problem of problems) await ctx.send("ops", problem)
  if (problems.length) throw new Error(problems.join("; "))
}

// The locked copy of the secret store made again when the store changed, so the sync that follows carries it. A failure is one line to ops, sent again only once it reads otherwise, and stops no sync; it names no item, which the Vault app does. A copy that waits for a settings file is a line of the run alone, since the watch tells ops of the file.
const copyStore = () => {
  let said = ""
  return async (ctx: Context) => {
    let problem = ""
    let waits = false
    try {
      await refreshCopy(dirname(ctx.ops), async (repo) => "url" in (await remoteOf(ctx.run, repo)))
    } catch (error) {
      waits = error instanceof Unread
      problem = waits
        ? `the locked copy waits, and no new one was made: ${(error as Error).message}`
        : "the locked copy of the secret store was not renewed: open Vault and press the line at its foot"
    }
    if (problem && problem !== said) {
      if (waits) {
        console.log(problem)
        await keep(ctx, [problem])
      } else if (!(await ctx.send("ops", problem).catch(() => false))) return
    }
    said = problem
  }
}

// Nightly at 02:30 machine time, and every 5 minutes for a scope holding a commit no run has tried, so one that cannot push sends ops its line once and then waits for the nightly run, a new commit, or a file that did not read to read again. The two beats share one chain, so they never sync at once.
export const beats = (): Beat[] => {
  let tried: string[] = []
  let unread = ""
  // one line to ops when the files that do not read changed, and one when all read again; a line that did not go out is tried at the next beat
  const watch = async (ctx: Context) => {
    const now = unreadFiles(dirname(ctx.ops)).join("; ")
    if (now === unread) return
    const line = now
      ? `tell the dispatcher; nobody else edits it: ${now}`
      : "every settings file and list reads again"
    if (!(await ctx.send("ops", line, true))) return
    unread = now
    // what waited for a file goes with this beat, once every file reads again
    if (!now) tried = []
  }
  let last: Promise<void> = Promise.resolve()
  const renewCopy = copyStore()
  const queued = (soon: boolean) => (ctx: Context) => {
    const done = last.then(async () => {
      await watch(ctx)
      await renewCopy(ctx)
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
