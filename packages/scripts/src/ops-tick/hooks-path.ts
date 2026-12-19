import { unlink } from "node:fs/promises"
import { join } from "node:path"

import { writeAtomic } from "../write-atomic"
import type { Context } from "./tick"

// A core.hooksPath saved in the checkout's shared git config, which every worktree reads, so no worktree's git hooks run: Ops is told once a change of what it holds, the state kept in tick/hooks-path.json, and a config that holds none clears it. git config exits 1 when the key is unset; any other failure throws, so the heartbeat names it.
export const hooksPath = async (ctx: Context) => {
  const statePath = join(ctx.ops, "tick", "hooks-path.json")
  const { code, out } = await ctx.run([
    "git",
    "-C",
    ctx.repo,
    "config",
    "--local",
    "--show-origin",
    "--get-all",
    "core.hooksPath",
  ])
  if (code !== 0 && code !== 1)
    throw new Error(`git config --get-all core.hooksPath: ${out.trim()}`)
  const told = (await Bun.file(statePath)
    .json()
    .catch(() => null)) as { text?: string } | null
  const saved = code === 0 ? out.trim().replace(/\s+/g, " ") : ""
  if (!saved) {
    if (told) await unlink(statePath)
    return
  }
  const text = `core.hooksPath is saved in the shared git config (${saved}), so no worktree's git hooks run: no pre-commit, no pre-push. Fix: git -C ${ctx.repo} config --unset-all core.hooksPath, then find the session that saved it.`
  if (told?.text === text) return
  if (await ctx.send("ops", text, true)) await writeAtomic(statePath, JSON.stringify({ text }))
}
