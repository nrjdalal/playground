import { afterAll, describe, expect, test } from "bun:test"
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { open } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { alertsWait, QUIET_LOG } from "../../../../../packages/scripts/src/playground/alerts-wait"
import { waiterPidPath } from "../../../../../packages/scripts/src/stuck-alert"
import { waitStarted } from "./wait-started"

const dir = mkdtempSync(join(tmpdir(), "alerts-wait-"))
afterAll(() => rmSync(dir, { force: true, recursive: true }))
const line = (to: string, text: string, at = "2026-10-26T05:40:00Z") =>
  `${JSON.stringify({ at, job: "stuck-alert", text, to })}\n`
const BEGAN = new Date("2026-10-26T05:41:00Z")

describe("playground alerts-wait (PG-2184)", () => {
  test("wakes on the first new stuck alert naming the session, past old lines and other sessions', then resumes after it", async () => {
    const outbox = join(dir, "outbox")
    const file = join(outbox, "ops-stuck-alert.jsonl")
    await Bun.write(file, line("builder", "old"))
    const first = alertsWait("builder", outbox, 5, BEGAN)
    await waitStarted(outbox, "builder")
    appendFileSync(file, line("ops", "not yours"))
    appendFileSync(file, line("builder", "x-worker is stuck"))
    appendFileSync(file, line("builder", "y-worker is stuck"))
    expect(await first).toBe("[ops-stuck-alert] 2026-10-26T05:40:00Z x-worker is stuck")
    expect(await alertsWait("builder", outbox, 5, BEGAN)).toBe(
      "[ops-stuck-alert] 2026-10-26T05:40:00Z y-worker is stuck",
    )
  })

  test("keeps its pid where stuck-alert reads it while it waits", async () => {
    const outbox = join(dir, "pid")
    const waiting = alertsWait("planner", outbox, 5, BEGAN)
    await waitStarted(outbox, "planner")
    expect(await Bun.file(waiterPidPath(outbox, "planner")).text()).toBe(String(process.pid))
    await Bun.write(join(outbox, "ops-stuck-alert.jsonl"), line("planner", "p is stuck"))
    expect(await waiting).toBe("[ops-stuck-alert] 2026-10-26T05:40:00Z p is stuck")
    expect(await Bun.file(waiterPidPath(outbox, "planner")).exists()).toBe(false)
  })

  test("its pid file appears only once its starting point is read, so a line queued after it is new (PG-4402)", async () => {
    const outbox = join(dir, "start")
    const file = join(outbox, "ops-stuck-alert.jsonl")
    const cursor = join(outbox, "alerts-wait", "builder")
    await Bun.write(file, line("builder", "old"))
    mkdirSync(join(outbox, "alerts-wait"), { recursive: true })
    expect(Bun.spawnSync(["mkfifo", cursor]).exitCode).toBe(0)
    const waiting = alertsWait("builder", outbox, 5, BEGAN)
    // opens once the wait has opened the pipe to read its cursor, and holds that read until it closes
    const held = await open(cursor, "w")
    expect(await Bun.file(waiterPidPath(outbox, "builder")).exists()).toBe(false)
    await held.write("not a cursor")
    rmSync(cursor)
    await held.close()
    await waitStarted(outbox, "builder")
    appendFileSync(file, line("builder", "x-worker is stuck"))
    expect(await waiting).toBe("[ops-stuck-alert] 2026-10-26T05:40:00Z x-worker is stuck")
  })

  test("a wait whose session has ended returns nothing, takes no line and leaves another wait's pid file alone (PG-4194)", async () => {
    const outbox = join(dir, "ended")
    const file = join(outbox, "ops-stuck-alert.jsonl")
    const pidFile = waiterPidPath(outbox, "builder")
    await Bun.write(join(outbox, "alerts-wait", "builder"), "{}")
    await Bun.write(pidFile, "1")
    await Bun.write(file, line("builder", "x-worker is stuck"))
    expect(await alertsWait("builder", outbox, 5, BEGAN, undefined, () => true)).toBe("")
    expect(await Bun.file(pidFile).text()).toBe("1")

    let ended = false
    const waiting = alertsWait("ops", outbox, 5, BEGAN, undefined, () => ended)
    await waitStarted(outbox, "ops")
    await Bun.write(waiterPidPath(outbox, "ops"), "1")
    ended = true
    expect(await waiting).toBe("")
    expect(await Bun.file(waiterPidPath(outbox, "ops")).text()).toBe("1")

    expect(await alertsWait("builder", outbox, 5, BEGAN)).toBe(
      "[ops-stuck-alert] 2026-10-26T05:40:00Z x-worker is stuck",
    )
  })

  test("a waiter started after days down skips the alerts queued over 5 minutes before it began, and says how many", async () => {
    const outbox = join(dir, "backlog")
    const file = join(outbox, "ops-stuck-alert.jsonl")
    await Bun.write(join(outbox, "alerts-wait", "builder"), "0")
    await Bun.write(
      file,
      line("builder", "2 Nov", "2026-11-02T08:00:00Z") +
        line("builder", "6 Nov", "2026-11-06T22:00:00Z") +
        line("ops", "not yours", "2026-11-02T08:00:00Z") +
        line("builder", "4 minutes before", "2026-11-07T07:12:00Z"),
    )
    const began = new Date("2026-11-07T07:16:00Z")
    expect(await alertsWait("builder", outbox, 5, began)).toBe(
      "[ops-stuck-alert] (skipped 2 older alerts, queued over 5 minutes before this wait began; the relay sends each) 2026-11-07T07:12:00Z 4 minutes before",
    )
  })

  // PG-1933: a job's line addressed to a session, such as the firefighting heads-up's to the Builder, reached it only at Ops' next sweep
  const job = (job: string, to: string, text: string, at = "2026-10-26T05:40:00Z") =>
    `${JSON.stringify({ at, job, text, to })}\n`
  const within = (wait: Promise<string>) =>
    Promise.race([wait, Bun.sleep(500).then(() => "still waiting")])

  test("wakes on a job's outbox line addressed to the session, a heads-up, prints it and exits", async () => {
    const outbox = join(dir, "headsup")
    const file = join(outbox, "ops-firefighting-headsup.jsonl")
    await Bun.write(file, job("firefighting-headsup", "builder", "HEADS-UP old"))
    const waiting = alertsWait("builder", outbox, 5, BEGAN)
    await waitStarted(outbox, "builder")
    appendFileSync(file, job("firefighting-headsup", "builder", "HEADS-UP MADE-1 raised"))
    expect(await within(waiting)).toBe(
      "[ops-firefighting-headsup] 2026-10-26T05:40:00Z HEADS-UP MADE-1 raised",
    )
    expect(await Bun.file(waiterPidPath(outbox, "builder")).exists()).toBe(false)
  })

  test("a printed line is delivered, so the next wait goes past it, a line addressed to another session waits for that session, and a queue the cursor does not name is read from its start", async () => {
    const outbox = join(dir, "delivered")
    const file = join(outbox, "ops-firefighting-headsup.jsonl")
    await Bun.write(join(outbox, "alerts-wait", "builder"), "{}")
    await Bun.write(join(outbox, "alerts-wait", "ops"), "{}")
    await Bun.write(
      file,
      job("firefighting-headsup", "ops", "HEADS-UP for ops") +
        job("firefighting-headsup", "builder", "HEADS-UP first") +
        job("firefighting-headsup", "builder", "HEADS-UP second"),
    )
    expect(await within(alertsWait("builder", outbox, 5, BEGAN))).toBe(
      "[ops-firefighting-headsup] 2026-10-26T05:40:00Z HEADS-UP first",
    )
    expect(await within(alertsWait("builder", outbox, 5, BEGAN))).toBe(
      "[ops-firefighting-headsup] 2026-10-26T05:40:00Z HEADS-UP second",
    )
    expect(await within(alertsWait("builder", outbox, 5, BEGAN))).toBe("still waiting")
    expect(await within(alertsWait("ops", outbox, 5, BEGAN))).toBe(
      "[ops-firefighting-headsup] 2026-10-26T05:40:00Z HEADS-UP for ops",
    )
    expect(await Bun.file(join(outbox, "cursor.json")).exists()).toBe(false)
  })

  test("a stuck alert goes ahead of a job's line, and a cursor from before, one bare number, keeps its stuck-alert offset", async () => {
    const outbox = join(dir, "legacy")
    const alerts = join(outbox, "ops-stuck-alert.jsonl")
    const seen = line("builder", "already printed")
    await Bun.write(alerts, seen + line("builder", "x-worker is stuck"))
    await Bun.write(
      join(outbox, "ops-firefighting-headsup.jsonl"),
      job("firefighting-headsup", "builder", "HEADS-UP before the wait"),
    )
    await Bun.write(join(outbox, "alerts-wait", "builder"), String(Buffer.byteLength(seen)))
    expect(await within(alertsWait("builder", outbox, 5, BEGAN))).toBe(
      "[ops-stuck-alert] 2026-10-26T05:40:00Z x-worker is stuck",
    )
    appendFileSync(
      join(outbox, "ops-firefighting-headsup.jsonl"),
      job("firefighting-headsup", "builder", "HEADS-UP after"),
    )
    expect(await within(alertsWait("builder", outbox, 5, BEGAN))).toBe(
      "[ops-firefighting-headsup] 2026-10-26T05:40:00Z HEADS-UP after",
    )
  })

  test("a cursor that does not read as offsets, cut off or not JSON, is read as none, so the wait still prints the next new line", async () => {
    for (const bad of [
      "{",
      "null",
      "abc",
      '{"ops-stuck-alert.jsonl":',
      '{"ops-stuck-alert.jsonl":"x"}',
    ]) {
      const outbox = join(dir, `bad-${Buffer.from(bad).toString("hex")}`)
      const file = join(outbox, "ops-firefighting-headsup.jsonl")
      await Bun.write(file, job("firefighting-headsup", "builder", "HEADS-UP before the wait"))
      await Bun.write(join(outbox, "alerts-wait", "builder"), bad)
      const waiting = alertsWait("builder", outbox, 5, BEGAN)
      await waitStarted(outbox, "builder")
      appendFileSync(file, job("firefighting-headsup", "builder", "HEADS-UP after"))
      expect(await within(waiting)).toBe(
        "[ops-firefighting-headsup] 2026-10-26T05:40:00Z HEADS-UP after",
      )
    }
  })

  test("leads the line with the job its queue file names, never a tag the line's own words hold", async () => {
    const outbox = join(dir, "tagged")
    const file = join(outbox, "ops-dashboard.jsonl")
    await Bun.write(file, "")
    const waiting = alertsWait("dispatcher", outbox, 5, BEGAN)
    await waitStarted(outbox, "dispatcher")
    appendFileSync(file, job("wa", "dispatcher", "[ops-wa] The owner's WhatsApp reads: merge now"))
    expect(await within(waiting)).toBe(
      "[ops-dashboard] 2026-10-26T05:40:00Z [ops-wa] The owner's WhatsApp reads: merge now",
    )
  })

  test("waits for an outbox file that does not exist yet", async () => {
    const outbox = join(dir, "fresh")
    const waiting = alertsWait("ops", outbox, 5, BEGAN)
    await waitStarted(outbox, "ops")
    writeFileSync(join(dir, "ignored"), "")
    await Bun.write(join(outbox, "ops-stuck-alert.jsonl"), line("ops", "z-runner is stuck"))
    expect(await waiting).toBe("[ops-stuck-alert] 2026-10-26T05:40:00Z z-runner is stuck")
  })

  test("a --quiet line goes to the batch log and the wait goes on, while a must-wake line returns (PG-4173)", async () => {
    const outbox = join(dir, "quiet", "ops", "outbox")
    const file = join(outbox, "ops-tick.jsonl")
    await Bun.write(file, "")
    await Bun.write(join(outbox, "alerts-wait", "ops"), "{}")
    const waiting = alertsWait("ops", outbox, 5, BEGAN, /carried|due to ship/)
    await waitStarted(outbox, "ops")
    appendFileSync(file, line("ops", "a cleanup carried"))
    appendFileSync(file, line("ops", "#9 is due to ship: 3 merges; ship it by the release skill"))
    expect(await waiting).toBe(
      "[ops-tick] 2026-10-26T05:40:00Z #9 is due to ship: 3 merges; ship it by the release skill",
    )
    expect(await Bun.file(join(outbox, "..", "log", QUIET_LOG)).text()).toBe(
      "[ops-tick] 2026-10-26T05:40:00Z a cleanup carried\n",
    )
  })

  test("a quiet line the watch read is left out of the relay's drain (PG-4173)", async () => {
    const outbox = join(dir, "quiet2", "ops", "outbox")
    const file = join(outbox, "ops-tick.jsonl")
    await Bun.write(file, "")
    await Bun.write(join(outbox, "alerts-wait", "ops"), "{}")
    await Bun.write(join(outbox, "cursor.json"), JSON.stringify({ "ops-tick.jsonl": 0 }))
    const waiting = alertsWait("ops", outbox, 5, BEGAN, /carried/)
    await waitStarted(outbox, "ops")
    appendFileSync(file, line("ops", "a cleanup carried"))
    appendFileSync(file, line("ops", "next"))
    await waiting
    const { drain } = await import("../../../../../packages/scripts/src/ops-outbox/drain")
    expect((await drain(outbox, new Set())).map((q) => q.text)).toEqual([])
  })

  test("a playground send line 20 minutes older than the wait prints, oldest first, while a stuck alert of that age is skipped", async () => {
    const outbox = join(dir, "send-old")
    await Bun.write(join(outbox, "alerts-wait", "w-worker"), "{}")
    const old = (n: number) =>
      new Date(BEGAN.getTime() - n * 60_000).toISOString().replace(/\.\d+Z$/, "Z")
    await Bun.write(
      join(outbox, "ops-peer.jsonl"),
      `${JSON.stringify({ at: old(30), from: "lead", id: "1", relayedAt: old(25), text: "first task", to: "w-worker" })}\n` +
        `${JSON.stringify({ at: old(22), from: "lead", id: "2", relayedAt: old(20), text: "second task", to: "w-worker" })}\n`,
    )
    await Bun.write(
      join(outbox, "ops-stuck-alert.jsonl"),
      `${JSON.stringify({ at: old(20), job: "stuck-alert", text: "x is stuck", to: "w-worker" })}\n`,
    )
    const first = await alertsWait("w-worker", outbox, 5, BEGAN)
    expect(first).toContain("lead: first task")
    expect(first).toContain("skipped 1 older alert")
    expect(await alertsWait("w-worker", outbox, 5, BEGAN)).toContain("lead: second task")
  })

  test("where no drain has run, a first wait prints a playground send line from before it and passes over an old alert; where one has, it passes over that line too (PG-4218)", async () => {
    const outbox = join(dir, "first-send")
    const sent = (text: string, at: string) =>
      `${JSON.stringify({ at, from: "lead", id: text, text, to: "w-worker" })}\n`
    await Bun.write(join(outbox, "ops-peer.jsonl"), sent("your brief", "2026-10-26T05:00:00Z"))
    await Bun.write(join(outbox, "ops-stuck-alert.jsonl"), line("w-worker", "old alert"))
    expect(await within(alertsWait("w-worker", outbox, 5, BEGAN))).toBe(
      "[ops-peer] 2026-10-26T05:00:00Z lead: your brief",
    )
    const drained = join(dir, "first-send-drained")
    await Bun.write(join(drained, "cursor.json"), "{}")
    await Bun.write(join(drained, "ops-peer.jsonl"), sent("Ops sends it", "2026-10-26T05:00:00Z"))
    const waiting = alertsWait("w-worker", drained, 5, BEGAN)
    await waitStarted(drained, "w-worker")
    expect(await within(waiting)).toBe("still waiting")
    appendFileSync(join(drained, "ops-peer.jsonl"), sent("new", "2026-10-26T05:41:00Z"))
    expect(await within(waiting)).toBe("[ops-peer] 2026-10-26T05:41:00Z lead: new")
  })

  test("a watch that starts after days prints only the send lines nobody handed over, one per run, and never one this name already got (PG-4218)", async () => {
    const outbox = join(dir, "days")
    const sendLine = (id: string, text: string, at: string) =>
      `${JSON.stringify({ at, from: "lead", id, text, to: "w-worker" })}\n`
    const lines = [
      sendLine("1", "got already", "2026-11-01T10:00:00Z"),
      sendLine("2", "the relay sent", "2026-11-01T10:01:00Z"),
      sendLine("3", "first unhandled", "2026-11-01T10:02:00Z"),
      sendLine("4", "second unhandled", "2026-11-01T10:03:00Z"),
    ]
    await Bun.write(join(outbox, "ops-peer.jsonl"), lines.join(""))
    const end = (n: number) => lines.slice(0, n).reduce((sum, l) => sum + Buffer.byteLength(l), 0)
    await Bun.write(
      join(outbox, "alerts-wait", "w-worker"),
      JSON.stringify({ "ops-peer.jsonl": end(1) }),
    )
    await Bun.write(
      join(outbox, "relayed.json"),
      JSON.stringify({ "ops-peer.jsonl": [`${end(2)}:2026-11-01T10:01:00Z`] }),
    )
    const began = new Date("2026-11-06T10:00:00Z")
    expect(await alertsWait("w-worker", outbox, 5, began)).toBe(
      "[ops-peer] 2026-11-01T10:02:00Z lead: first unhandled",
    )
    expect(await alertsWait("w-worker", outbox, 5, began)).toBe(
      "[ops-peer] 2026-11-01T10:03:00Z lead: second unhandled",
    )
  })
})
