import { parseArgs } from "node:util"

import { factoryRepoOf } from "../playground/setting"
import { heldPath } from "./held"
import { runGh } from "./merge"
import { type Done, hold, lift, targetsOf } from "./shared-hold"

const USAGE = `Usage: bun run pr:hold <n> [<n> ...] "<reason>"
       bun run pr:hold <n> [<n> ...] --lift

Holds each PR at pr:merge and merge-on-ready until it is lifted: a PR of factory.repo on every
machine, by the repository variable HOLD_PR_<n> on GitHub, which shows the number and the time and
never the reason; the reason stays in this machine's held-prs.json
(${heldPath()}).

  <n>       a PR of factory.repo, or <owner>/<name>#<n> for another repo's, which is held on this
            machine alone
  <reason>  one quoted word; a PR held already keeps its first hold and reason
  --lift    lifts each PR's hold, on every machine for factory.repo

It works through every number, names each one GitHub refused, and then exits 1. The variable needs
admin rights on factory.repo for this gh account.`

const usage = (code: number): never => {
  console.log(USAGE)
  process.exit(code)
}

try {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { help: { short: "h", type: "boolean" }, lift: { type: "boolean" } },
  })
  if (values.help) usage(0)
  const reason = values.lift ? "" : (positionals.at(-1) ?? "").trim()
  const words = values.lift ? positionals : positionals.slice(0, -1)
  const factory = await factoryRepoOf()
  const targets = targetsOf(words, factory)
  if (!targets?.length || (!values.lift && (!reason || targetsOf([reason], factory)))) usage(1)
  const path = heldPath()
  const fresh: string[] = []
  const failed: string[] = []
  for (const [i, target] of targets!.entries()) {
    const done: Done = values.lift
      ? await lift(runGh, target, path)
      : await hold(runGh, target, reason, { now: Date.now(), path })
    const word = target.shared ? String(target.n) : `${target.repo}#${target.n}`
    if (done.kind === "held") fresh.push(word)
    if (done.kind === "failed") failed.push(word)
    ;(done.kind === "failed" ? console.error : console.log)(`pr:hold: ${done.line}`)
    if (i === targets!.length - 1 && fresh.length)
      console.log(`pr:hold: to lift these alone: bun run pr:hold ${fresh.join(" ")} --lift`)
  }
  if (failed.length) {
    console.error(`pr:hold: failed for ${failed.join(" ")}`)
    process.exit(1)
  }
} catch (error) {
  console.error(`pr:hold: ${(error as Error).message}`)
  process.exit(1)
}
