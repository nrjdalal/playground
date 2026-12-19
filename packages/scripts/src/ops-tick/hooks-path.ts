import { unlink } from "node:fs/promises"
import { join } from "node:path"

import { writeAtomic } from "../write-atomic"
import type { Context } from "./tick"

// A core.hooksPath saved in any git config the checkout reads (its shared config, which every worktree reads, the global or the system one), so no worktree's git hooks run: Ops is told once a change of what they hold, with the unset for each file --show-origin names, the state kept in tick/hooks-path.json, and none held clears it. git config exits 1 when the key is unset; any other failure throws, so the heartbeat names it.
export const hooksPath = async (ctx: Context) => {
  const statePath = join(ctx.ops, "tick", "hooks-path.json")
  const { code, out } = await ctx.run([
    "git",
    "-C",
    ctx.repo,
    "config",
    "--show-origin",
    "--get-all",
    "core.hooksPath",
  ])
  if (code !== 0 && code !== 1)
    throw new Error(`git config --get-all core.hooksPath: ${out.trim()}`)
  const told = (await Bun.file(statePath)
    .json()
    .catch(() => null)) as { text?: string } | null
  const saved = code === 0 ? out.trim().split("\n").filter(Boolean) : []
  if (!saved.length) {
    if (told) await unlink(statePath)
    return
  }
  const files = [...new Set(saved.map((line) => line.split("\t")[0]!.replace(/^file:/, "")))]
  const fix = files
    .map((file) => `git -C ${ctx.repo} config --file ${file} --unset-all core.hooksPath`)
    .join("; ")
  const text = `core.hooksPath is saved in git config (${saved.map((line) => line.replace(/\s+/g, " ")).join("; ")}), so no worktree's git hooks run: no pre-commit, no pre-push. Fix: ${fix}, then find the session that saved it.`
  if (told?.text === text) return
  if (await ctx.send("ops", text, true)) await writeAtomic(statePath, JSON.stringify({ text }))
}
