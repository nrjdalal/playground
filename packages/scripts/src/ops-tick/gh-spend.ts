import { appendFile, mkdir } from "node:fs/promises"
import { dirname, join } from "node:path"

import { ghDown } from "../gh-read"
import { ghLogin, lineOf, readingOf, spendLog } from "../gh-spend"
import { writeAtomic } from "../write-atomic"
import type { Context } from "./tick"

const DAY_MS = 24 * 3600_000
const KEEP_DAYS = 7

// One line an hour of GitHub's own count of the gh account's points, a read that costs none; skipped while the gh-auth beat reads gh as failing. Once the log's first line is a day past KEEP_DAYS or cut short, every such line and those past KEEP_DAYS go.
export const ghSpend =
  (login = ghLogin) =>
  async (ctx: Context) => {
    if (ghDown(join(ctx.ops, "tick", "gh-auth.json"), ctx.now.getTime())) return
    const { code, out } = await ctx.run(["gh", "api", "rate_limit"], 30_000)
    if (code !== 0) throw new Error(`gh api rate_limit: ${out.trim().split("\n").at(-1)}`)
    const path = spendLog(dirname(ctx.ops))
    await mkdir(dirname(path), { recursive: true })
    await appendFile(path, `${JSON.stringify(readingOf(out, ctx.now.toISOString(), login()))}\n`)
    const lines = (await Bun.file(path).text()).split("\n").filter(Boolean)
    const age = (line: string) => ctx.now.getTime() - Date.parse(lineOf(line)?.at ?? "1970-01-01")
    if (age(lines[0]!) > (KEEP_DAYS + 1) * DAY_MS)
      await writeAtomic(
        path,
        lines
          .filter((line) => age(line) <= KEEP_DAYS * DAY_MS)
          .map((line) => `${line}\n`)
          .join(""),
      )
  }
