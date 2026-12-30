import { homedir } from "node:os"

import { peersOf } from "../ops-tick/peers"
import type { Context } from "../ops-tick/tick"
import { LAUNCH_PATH } from "../playground/peer-check"
import { ssh } from "../playground/peer-sync"

const SCOPE_MS = 5 * 60_000
// a scope's name goes into the peer's shell, so only a plain one is read
const SYNCED = /^(\w[\w.-]*) synced with /

// Each scope these lines of this machine's sync say it synced, synced on every peer by its own playground ext sync <scope>, the peers all at once; one problem for each peer that did not sync them all, and one line for each that did. A peer that never had a repository for a scope syncs nothing and still exits 0, so its lines are read, never its exit alone.
export const syncPeerScopes = async (
  ctx: Context,
  here: string[],
): Promise<{ problems: string[]; synced: string[] }> => {
  const scopes = here.flatMap((line) => SYNCED.exec(line)?.[1] ?? [])
  const synced: string[] = []
  if (!scopes.length) return { problems: [], synced }
  const cluster = await peersOf(ctx.repo, process.env.HOME || homedir())
  if ("why" in cluster) return { problems: [`ext sync: no peer synced: ${cluster.why}`], synced }
  const problems = await Promise.all(
    cluster.peers.map(async ({ name, target }) => {
      const whys: string[] = []
      for (const scope of scopes) {
        const words = ["env", LAUNCH_PATH, "playground", "ext", "sync", scope]
        const { code, out } = await ctx.run(ssh(cluster.key, target, words), SCOPE_MS)
        const lines = out.split("\n").filter((line) => line.trim())
        // ssh exits 255 for its own failures, so the next scope would meet the same one
        if (code === 255) return `${name} not reached: ${lines.at(-1) ?? "ssh exited 255"}`
        if (lines.some((line) => SYNCED.exec(line)?.[1] === scope)) continue
        // the command's own line, since a locked root's notes name the scope's path ahead of it
        const why =
          lines.find((l) => l.startsWith(`${scope} `) || l.startsWith("playground ext: ")) ??
          lines.at(-1)
        whys.push(why ?? `${scope}: exit ${code}`)
      }
      if (whys.length) return `${name} did not sync: ${whys.join("; ")}`
      synced.push(`peer ${name} synced ${scopes.join(", ")}`)
      return null
    }),
  )
  return {
    problems: problems.flatMap((problem) => (problem ? [`ext sync: peer ${problem}`] : [])),
    synced,
  }
}
