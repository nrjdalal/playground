import { join } from "node:path"

import { dispatcherSeatOf, seatOf } from "@packages/config/kinds"

import { registryName } from "../../../../scripts/hooks/role"
import { claudeAbove, type Proc } from "../../../../scripts/hooks/session-state"

type Procs = (pid: number) => Proc | undefined

// Whether the calling session's name is on a live roster entry that holds one of these seats. The name comes from the Claude process this command runs under and that process's own registry, never from this command's environment, which a caller can set.
async function holdsSeat(
  seatsOf: (agents: unknown) => (string | undefined)[],
  data: string,
  pid?: number,
  procs?: Procs,
): Promise<boolean> {
  const above = await claudeAbove(pid, procs)
  const name =
    above?.sessionId &&
    (await registryName(above.sessionId, { CLAUDE_CONFIG_DIR: above.config }).catch(
      () => undefined,
    ))
  const { agents } = (await Bun.file(join(data, "roster.json"))
    .json()
    .catch(() => ({}))) as { agents?: unknown }
  return !!name && seatsOf(agents).includes(name)
}
const dispatchers = (agents: unknown) => [dispatcherSeatOf(agents, 1), dispatcherSeatOf(agents, 2)]

// Why the calling session may not use --group, or undefined for a dispatcher.
export const notDispatcher = async (data: string, pid?: number, procs?: Procs) =>
  (await holdsSeat(dispatchers, data, pid, procs))
    ? undefined
    : "--group is for the dispatcher's session alone"

// Why the calling session may not list the groups, or undefined for Ops and a dispatcher.
export const notReader = async (data: string, pid?: number, procs?: Procs) =>
  (await holdsSeat((agents) => [...dispatchers(agents), seatOf(agents, "ops")], data, pid, procs))
    ? undefined
    : "the list of groups is for Ops' and the dispatcher's sessions alone"
