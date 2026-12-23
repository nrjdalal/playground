import { env } from "@packages/env/api-hono"

import { matchAgents } from "@/lib/dashboard/agents"
import {
  deliver,
  FAILURE_STATUS,
  type Delivery,
  type DeliveryResult,
} from "@/lib/dashboard/deliver"
import { dashboardHub } from "@/lib/dashboard/hub"
import { readRoster, type RosterAgent } from "@/lib/dashboard/roster"
import type { Update } from "@/lib/dashboard/update"
import { DISPATCHER, kindOf, listLive, type Worker } from "@/lib/dashboard/workers"
import { ApiError } from "@/lib/error"
import { systemReport } from "@/lib/system/sampler"

// Pure: the words Update now sends, or null while the build is current. They open with `ops, `, which a session that is not Ops reads as a click to route there.
export const updateNowText = (update: Update | null): string | null => {
  if (!update || update.behind < 1) return null
  const changes = `${update.behind} new ${update.behind === 1 ? "change" : "changes"} on ${update.upstream}, newest "${update.newest.title}"`
  if (update.live) return `ops, update the dashboard now: ${changes}`
  const hint = update.pulled
    ? "pulled already: restart to pick it up"
    : "to update: git pull, then restart"
  return `ops, update available: ${changes}. ${hint}.`
}

type Session = Pick<Worker, "name" | "sessionId" | "workspace">

type Deps = {
  live: () => Promise<Session[]>
  roster: () => Promise<RosterAgent[]>
  send: (delivery: Delivery) => Promise<DeliveryResult>
  update: () => Promise<Update | null>
}

const DEPS: Deps = {
  live: async () => (dashboardHub.snapshot ?? (await listLive())).workers,
  roster: async () => (await readRoster().catch(() => null))?.roster?.agents ?? [],
  send: deliver,
  update: async () => (await systemReport()).update,
}

// The owner's Update now click, the one send that types into Ops: the server picks the session and writes the words, and with no single live Ops session, or on a stack redirected to a test probe, the dispatcher takes it.
export async function sendUpdateNow(
  actor: Delivery["actor"],
  { live, roster, send, update }: Deps = DEPS,
): Promise<{ at: string; name: string; sessionId: string; to: "dispatcher" | "ops" }> {
  const text = updateNowText(await update())
  if (!text) throw new ApiError(409, "CONFLICT", "This build is already current")
  const ops = env.PLAYGROUND_DISPATCHER
    ? []
    : matchAgents(await roster(), await live()).filter(
        (m) => m.live && kindOf(m.live.name, m.roster ?? undefined) === "ops",
      )
  const single = ops.length === 1 ? ops[0]!.live!.name : null
  const name = single ?? DISPATCHER
  const result = await send({ actor, text, to: name })
  if (!result.ok) {
    const [status, code] = FAILURE_STATUS[result.code]
    throw new ApiError(status, code, result.reason, { delivery: result.code })
  }
  return { at: result.at, name, sessionId: result.sessionId, to: single ? "ops" : "dispatcher" }
}
