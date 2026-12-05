import { existsSync } from "node:fs"
import { appendFile, mkdir, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"

import { dataDirOf } from "@packages/env/data-dir"

import { ghDown } from "../gh-read"
import { dashboardRun, scheduled } from "../ops-job/job"
import type { Beat, Context } from "../ops-tick/tick"

const LOG = join(dataDirOf(process.env), "dashboard-changelog.log")

// Run from the live dashboard's checkout; a seed running there holds the sync quietly.
const sync = dashboardRun(
  "Changelog sync",
  ["changelog", "sync"],
  LOG,
  /changelog\/cli\.ts seed|changelog seed/,
)

// The sync reads GitHub through gh, so it waits while ghDown names why gh fails, as ghRead skips, since every gh start reaches a locked keyring; its log takes one line per outage, a marker in the ops folder holding that it has.
const changelog = async (ctx: Context) => {
  const marker = join(ctx.ops, "changelog", "gh-skipped")
  const down = ghDown(join(ctx.ops, "tick", "gh-auth.json"), ctx.now.getTime())
  if (!down) {
    await rm(marker, { force: true })
    return sync(ctx)
  }
  if (existsSync(marker)) return
  await mkdir(dirname(LOG), { recursive: true })
  await appendFile(LOG, `${ctx.now.toISOString()} sync waits: gh unreachable: ${down}\n`)
  await mkdir(dirname(marker), { recursive: true })
  await writeFile(marker, `${ctx.now.toISOString()}\n`)
}

export const BEATS: Beat[] = [
  {
    cron: "4-59/5 * * * *",
    name: "changelog",
    run: changelog,
    to: "ops on a failure or a load skip",
  },
]

if (import.meta.main) scheduled("ops-changelog", BEATS)
