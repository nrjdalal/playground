import { join } from "node:path"

import { dispatcherSeatOf } from "@packages/config/kinds"

import { registryName } from "../../../../scripts/hooks/role"
import { claudeAbove, type Proc } from "../../../../scripts/hooks/session-state"

// Why the calling session may not use --group, or undefined: its name must be on a live roster entry that holds a dispatcher seat. The name comes from the Claude process this command runs under and that process's own registry, never from this command's environment, which a caller can set.
export async function notDispatcher(
  data: string,
  pid?: number,
  procs?: (pid: number) => Proc | undefined,
): Promise<string | undefined> {
  const above = await claudeAbove(pid, procs)
  const name =
    above?.sessionId &&
    (await registryName(above.sessionId, { CLAUDE_CONFIG_DIR: above.config }).catch(
      () => undefined,
    ))
  const { agents } = (await Bun.file(join(data, "roster.json"))
    .json()
    .catch(() => ({}))) as { agents?: unknown }
  const seats = [dispatcherSeatOf(agents, 1), dispatcherSeatOf(agents, 2)]
  if (!name || !seats.includes(name)) return "--group is for the dispatcher's session alone"
}
