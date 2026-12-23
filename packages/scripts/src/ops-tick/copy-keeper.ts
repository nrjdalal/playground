import { appendFile, mkdir } from "node:fs/promises"
import { join } from "node:path"

import { writeAtomic } from "../write-atomic"
import type { Context } from "./tick"

// One installed copy ops/local-builds.json lists: a clone kept at its remote branch's tip, on the machine host names over ssh, else on this one; browser names the one that loads it as an extension.
type Copy = { branch: string; browser?: string; host?: string; path: string; repo: string }
type Behind = { since: string; told?: true }

// Each value lands in a shell line, here or over ssh, so a row holds plain words alone; a leading ~ stays for the shell to open.
const PLAIN = /^[\w~./][\w~./@-]*$/
const LATE_MS = 15 * 60_000
const SHA = /^[0-9a-f]{40}$/

// The sha a command answered, whatever ssh or a git hook wrote to stderr after it.
const shaOf = (out: string): string => out.split("\n").findLast((line) => SHA.test(line)) ?? ""

// Fast-forwards each listed copy to its remote tip, never an install; Ops hears of a copy a browser loads that moved, once of one not current for 15 minutes, and of that one current again.
export const copyKeeper = async (ctx: Context) => {
  const list = Bun.file(join(ctx.ops, "local-builds.json"))
  if (!(await list.exists())) return
  const copies = (await list.json()) as Copy[]
  const path = join(ctx.ops, "tick", "copy-keeper.json")
  const before = (await Bun.file(path)
    .json()
    .catch(() => ({}))) as Record<string, Behind>
  const behind: Record<string, Behind> = {}
  const log = async (line: string) => {
    await mkdir(join(ctx.ops, "log"), { recursive: true })
    await appendFile(join(ctx.ops, "log", "copy-keeper.log"), `${ctx.now.toISOString()} ${line}\n`)
  }
  for (const { branch, browser, host, path: folder, repo } of copies) {
    const name = `${host ?? "this machine"} ${folder} (${repo})`
    const was = before[name]
    if (![branch, folder, repo, host ?? "here"].every((word) => PLAIN.test(word))) {
      await log(`${name}: skipped, a value is not a plain word`)
      continue
    }
    const tip = (
      await ctx.run([
        "env",
        "GIT_TERMINAL_PROMPT=0",
        "git",
        "ls-remote",
        `https://github.com/${repo}`,
        `refs/heads/${branch}`,
      ])
    ).out.slice(0, 40)
    if (!SHA.test(tip)) {
      if (was) behind[name] = was
      await log(`${name}: remote tip unreadable`)
      continue
    }
    const sh = async (line: string) =>
      shaOf(
        (
          await ctx.run(
            host
              ? ["ssh", "-o", "ConnectTimeout=10", "-o", "BatchMode=yes", host, line]
              : ["bash", "-c", line],
          )
        ).out,
      )
    const head = await sh(`git -C ${folder} rev-parse HEAD`)
    let current = head === tip
    if (head && !current) {
      const moved = await sh(
        `cd ${folder} && test -z "$(git status --porcelain)" && test "$(git rev-parse --abbrev-ref HEAD)" = ${branch} && git fetch -q origin ${branch} && git merge -q --ff-only --no-overwrite-ignore origin/${branch} && git rev-parse HEAD`,
      )
      current = moved !== "" && moved !== head
      if (current) {
        const step = `${name} moved ${head.slice(0, 7)} -> ${moved.slice(0, 7)}`
        await log(step)
        if (browser)
          await ctx.send(
            "ops",
            `copy-keeper: ${step}: reload the extension in ${browser} (the arrow on its card in ${browser.toLowerCase()}://extensions), then reload the tab.`,
          )
      }
    }
    if (current) {
      if (was?.told) await ctx.send("ops", `copy-keeper: ${name} is current again.`)
      continue
    }
    const { since, told } = was ?? { since: ctx.now.toISOString() }
    const late = ctx.now.getTime() - Date.parse(since) >= LATE_MS
    if (late && !told)
      await ctx.send(
        "ops",
        `copy-keeper: ${name} ${head ? "cannot fast-forward" : "cannot be reached"} since ${since.slice(11, 16)}Z: ${head ? `it holds work of its own or is off ${branch}, so ask the owner to pull it` : "ask the owner to wake its machine"}.`,
      )
    behind[name] = { since, ...(late && { told: true }) }
  }
  if (JSON.stringify(behind) !== JSON.stringify(before))
    await writeAtomic(path, JSON.stringify(behind))
}
