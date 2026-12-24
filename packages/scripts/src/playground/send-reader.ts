// Who reads a playground send line. It is a file of its own, since ops-peer-relay's agent.ts loads send.ts in a checkout with no install.
import { kindOfName } from "@packages/config/kinds"

type Row = { kind?: unknown; machine?: unknown; name?: unknown; status?: unknown }

// Pure: who reads a line for a name, or why nobody would. here: this machine's registry names. drains: Ops' drain has run here (its cursor.json exists), so only a session another machine started is unknown here. waits: that name's alerts-wait is live here. wrote: a line of its own came from another machine. An --ssh probe's row names no machine, so it reads as one of this machine that has gone, and a worker on another machine starts its own checkers there, which have no row here at all.
export const readerOf = (
  to: string,
  {
    drains,
    here,
    roster,
    waits,
    wrote,
  }: { drains: boolean; here: Set<string>; roster: Row[]; waits: boolean; wrote: boolean },
): { reader: string } | { error: string } => {
  if (here.has(to)) {
    if (drains) return { reader: "Ops' sweep sends it to this machine's session" }
    if (waits) return { reader: "its alerts-wait on this machine prints it" }
    return {
      error: `${to} runs on this machine with no alerts-wait, and no Ops sweep sends it here`,
    }
  }
  const row = roster.find((r) => r.name === to)
  if (row?.status === "ended") return { error: `${to} has ended (its roster row reads ended)` }
  if (row?.machine || wrote)
    return { reader: `its alerts-wait on ${row?.machine ?? "the other machine"} prints it` }
  const checker = ["reviewer", "tester"].includes(kindOfName(to) ?? "")
  if (!drains || row?.kind === "probe" || (!row && checker))
    return {
      reader: "this machine does not know where it runs; its alerts-wait there prints the line",
    }
  return {
    error: `no session named ${to} is in this machine's registry or on a peer in the roster, so nothing would read the line`,
  }
}
