import { describe, expect, test } from "bun:test"

import { bringsBack } from "../../../../../../api/hono/src/lib/dashboard/restoring"

// #1682: ops-herdr keeps <server>.restore beside the server's socket from its start until no session its restore owes waits on a gate or focus, and writes each restore's lines to <server>.restore.log, so the home reads whether this restore can still bring the dispatcher back.
describe("bringsBack", () => {
  const at = Date.parse("2026-11-10T18:14:47Z")
  const minute = 60_000
  const ran = (log: string, logAt = at + minute) =>
    bringsBack({ session: "dispatcher", log, logAt, now: logAt + 1000, owedAt: at })

  test("before the restore's first run since the owe, for up to 5 minutes, so a start or restore that never runs gives Start back", () => {
    const owed = { session: "dispatcher", log: "", logAt: null, owedAt: at }
    expect(bringsBack({ ...owed, now: at + 4 * minute })).toBe(true)
    expect(bringsBack({ ...owed, now: at + 6 * minute })).toBe(false)
    const older = { ...owed, log: "restored dispatcher\n", logAt: at - minute }
    expect(bringsBack({ ...older, now: at + minute })).toBe(true)
    expect(bringsBack({ ...older, now: at + 6 * minute })).toBe(false)
  })

  test("while the dispatcher waits, or for 2 minutes after it was restored, as its pane comes up", () => {
    expect(
      ran("waiting dispatcher: focus holds it\nwaiting a-worker: the load gate holds it\n"),
    ).toBe(true)
    expect(ran("restored dispatcher\nwaiting a-worker: the load gate holds it\n")).toBe(true)
    const restored = {
      session: "dispatcher",
      log: "restored dispatcher\n",
      logAt: at,
      owedAt: at,
    }
    expect(bringsBack({ ...restored, now: at + 3 * minute })).toBe(false)
  })

  test("never once the run failed the dispatcher, skipped it, or held no line for it, whatever else still waits", () => {
    const wait = "waiting a-worker: the load gate holds it\n"
    expect(ran(`not restored dispatcher: herdr refused\n${wait}`)).toBe(false)
    expect(ran(`skipped dispatcher: its roster row reads ended\n${wait}`)).toBe(false)
    expect(ran(wait)).toBe(false)
    expect(ran("waiting dispatcher-2: focus holds it\n")).toBe(false)
  })

  test("a run that named no session, such as another restore's lock, counts as not run yet", () => {
    const locked = {
      session: "dispatcher",
      log: "restore: another restore runs\n",
      logAt: at + minute,
      owedAt: at,
    }
    expect(bringsBack({ ...locked, now: at + 2 * minute })).toBe(true)
    expect(bringsBack({ ...locked, now: at + 6 * minute })).toBe(false)
  })
})
