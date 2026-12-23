import { appendFile, mkdir } from "node:fs/promises"
import { dirname, join } from "node:path"

import { prBoardSettings, readPolicyOrDefaults } from "@packages/settings"

import { ghDown } from "../gh-read"
import { writeAtomic } from "../write-atomic"
import type { Context } from "./tick"

// The beat leaves the last points of the hour to the account's other callers, until GitHub's reset.
const FLOOR = 50

// The PR board card kept fresh by the pr-board skill's own two scripts, which edit it only when its words changed; nothing runs while prBoard.card is unset, or while the gh-auth beat reads gh as failing. Ops hears of the second failure in a row, and once when it works again. Every run logs one line, since an unchanged card keeps its old time and shows nothing of a beat that has stopped.
export const prBoard = async (ctx: Context) => {
  const read = readPolicyOrDefaults(dirname(ctx.ops))
  if (read.refusal !== undefined) throw new Error(read.refusal)
  if (!prBoardSettings.get(read.settings, "prBoard.card")) return
  const log = async (line: string) => {
    await mkdir(join(ctx.ops, "log"), { recursive: true })
    await appendFile(join(ctx.ops, "log", "pr-board.log"), `${ctx.now.toISOString()} ${line}\n`)
  }
  const down = ghDown(join(ctx.ops, "tick", "gh-auth.json"), ctx.now.getTime())
  if (down) return log(`waits: ${down}`)
  const left = await ctx.run(
    ["gh", "api", "rate_limit", "--jq", ".resources.graphql.remaining"],
    30_000,
  )
  if (/^\d+\s*$/.test(left.out) && Number(left.out) < FLOOR)
    return log(`waits: ${left.out.trim()} GraphQL points left`)
  const scripts = join(ctx.repo, "extensions", "core", "skills", "pr-board", "scripts")
  let pass = await ctx.run(["bun", "--no-env-file", join(scripts, "fetch.ts")])
  if (pass.code === 0)
    pass = await ctx.run(["bun", "--no-env-file", join(scripts, "render.ts"), "--edit"])
  const lines = pass.out.trim().split("\n")
  // A script that throws ends on Bun's version, its error line above that.
  const why = pass.code === 0 ? undefined : lines.findLast((line) => line.startsWith("error:"))
  const last = why ?? lines.at(-1) ?? ""
  const path = join(ctx.ops, "tick", "pr-board.json")
  const { fails } = (await Bun.file(path)
    .json()
    .catch(() => ({ fails: 0 }))) as { fails: number }
  const now = pass.code === 0 ? 0 : fails + 1
  if (now === 2)
    await ctx.send("ops", `the PR board refresh failed twice in a row (exit ${pass.code}): ${last}`)
  if (now === 0 && fails >= 2) await ctx.send("ops", `the PR board refresh works again: ${last}`)
  if (now !== fails) await writeAtomic(path, JSON.stringify({ fails: now }))
  await log(last)
}
