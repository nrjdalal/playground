import { describe, expect, test } from "bun:test"

import type { Delivery } from "../../../../../../api/hono/src/lib/dashboard/deliver"
import {
  sendUpdateNow,
  updateNowText,
} from "../../../../../../api/hono/src/lib/dashboard/update-now"
import { DISPATCHER } from "../../../../../../api/hono/src/lib/dashboard/workers"

const actor = { email: "owner@example.com", id: "u1" }
const update = {
  behind: 3,
  branch: "canary",
  live: true,
  newest: { at: "2026-10-06T10:00:00.000Z", title: "feat: a new filter" },
  pulled: false,
  upstream: "canary" as const,
}
const session = (name: string, n = 1) => ({ name, sessionId: `s-${name}-${n}`, workspace: null })

const click = (workers: ReturnType<typeof session>[], behind = 3) => {
  const sent: Delivery[] = []
  const result = sendUpdateNow(actor, {
    live: async () => workers,
    roster: async () => [],
    send: async (delivery) => {
      sent.push(delivery)
      return { at: "2026-10-06T12:00:00.000Z", ok: true, sessionId: "s-1" }
    },
    update: async () => ({ ...update, behind }),
  })
  return { result, sent }
}

describe("sendUpdateNow", () => {
  test("reaches the one live Ops session, in words the server writes", async () => {
    const { result, sent } = click([session("builder"), session("ops")])
    expect(await result).toMatchObject({ name: "ops", to: "ops" })
    expect(sent).toEqual([{ actor, text: updateNowText(update)!, to: "ops" }])
  })

  test("goes to the dispatcher when no Ops session is live, or more than one", async () => {
    for (const workers of [[session("builder")], [session("ops"), session("ops", 2)]]) {
      const { result, sent } = click(workers)
      expect(await result).toMatchObject({ name: DISPATCHER, to: "dispatcher" })
      expect(sent.map((d) => d.to)).toEqual([DISPATCHER])
    }
  })

  test("a refused delivery fails the click with its reason", async () => {
    const result = sendUpdateNow(actor, {
      live: async () => [session("ops")],
      roster: async () => [],
      send: async () => ({ code: "ON_PICKER", ok: false, reason: "ops is waiting on a picker" }),
      update: async () => update,
    })
    expect(await result.catch((error: unknown) => error)).toMatchObject({
      message: "ops is waiting on a picker",
      status: 409,
    })
  })

  test("sends nothing while the build is current", async () => {
    const { result, sent } = click([session("ops")], 0)
    expect(await result.catch((error: unknown) => error)).toMatchObject({ status: 409 })
    expect(sent).toEqual([])
  })
})

describe("updateNowText", () => {
  test("asks Ops for the roll on the live dashboard, and elsewhere says how to take the update", () => {
    expect(updateNowText(update)).toBe(
      'ops, update the dashboard now: 3 new changes on canary, newest "feat: a new filter"',
    )
    expect(updateNowText({ ...update, behind: 1, live: false })).toBe(
      'ops, update available: 1 new change on canary, newest "feat: a new filter". to update: git pull, then restart.',
    )
    expect(updateNowText({ ...update, live: false, pulled: true })).toContain(
      "pulled already: restart to pick it up.",
    )
    expect(updateNowText({ ...update, behind: 0 })).toBeNull()
  })
})
