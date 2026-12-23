// playground alerts-wait <name>: a session's background wait on the outbox, so it wakes within a second or two rather than after the relay's own turn (74s measured on 26 Oct, against the owner's 30s). It reads every job queue in the outbox (ops-<job>.jsonl, where notify.sh and each job queue their lines, a session's own hook its stuck alerts and ops-tick's relay watch its late-stop line), the stuck alerts first, from byte cursors of its own per name, prints the first new line addressed to the name (with --quiet <pattern>, a line it matches that is not on the must-wake list goes to ops/log/alerts-quiet.log and the wait goes on), led by its queue's `[ops-<job>]` tag as the drain's is, and exits; Ops' drain sends each line from its own cursor.json that this watch did not hand over, as the backstop, and the watch passes over each line the drain sent. It keeps its pid in alerts-wait/<name>.pid while it waits, written once its starting point is read, so stuck-alert can tell a manager with no waiter from one with. Once the session it runs under has ended (session-above.ts) it takes no line, and returns nothing.
import { appendFile, mkdir, readdir, unlink } from "node:fs/promises"
import { join } from "node:path"

import { mustWake } from "../must-wake"
import {
  handedPath,
  lineKey,
  type LineKeys,
  readKeys,
  relayedPath,
  said,
  tagged,
} from "../ops-outbox/drain"
import { ALERT_JOB, WAITER_GRACE_MS, waiterPidPath } from "../stuck-alert"
import { writeAtomic } from "../write-atomic"
import { PEER_QUEUE } from "./send"

const ALERTS = `ops-${ALERT_JOB}.jsonl`

// The batch log of a --quiet wait's lines, in ops/log of the data folder.
export const QUIET_LOG = "alerts-quiet.log"

// The queues in the outbox, the stuck alerts first, since a prompt times out in 120s.
const queues = async (outbox: string): Promise<string[]> =>
  (await readdir(outbox).catch(() => []))
    .filter((f) => /^ops-.+\.jsonl$/.test(f))
    .sort((a, b) => Number(b === ALERTS) - Number(a === ALERTS) || a.localeCompare(b))

// alerts-wait/<name> holds a byte offset per queue, each queue the outbox held when it was written, so a queue it does not name was made since and is read from its start; a bare number, from when the waiter read the stuck alerts alone, is that queue's offset, and the other queues start at their end, as every queue does on a first wait, but the send queue where no Ops drain has run.
const readCursor = async (
  path: string,
): Promise<{ at: Record<string, number>; whole: boolean }> => {
  const raw = await Bun.file(path)
    .text()
    .catch(() => undefined)
  if (raw === undefined) return { at: {}, whole: false }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw.trim() || "0")
  } catch {}
  if (typeof parsed === "number") return { at: { [ALERTS]: parsed }, whole: false }
  // a cursor that does not read as offsets (cut off, or not JSON) is none, so the wait still runs
  if (
    parsed &&
    typeof parsed === "object" &&
    !Array.isArray(parsed) &&
    Object.values(parsed).every((n) => typeof n === "number")
  )
    return { at: parsed as Record<string, number>, whole: true }
  return { at: {}, whole: false }
}

// The line is recorded in alerts-wait/<name>.handed, after the cursor, so a watch that dies before it records leaves the line to the relay, which leaves it out once recorded; entries the relay's cursor has passed are dropped, since the relay no longer reads them.
async function recordHanded(
  outbox: string,
  name: string,
  file: string,
  key: string,
): Promise<void> {
  const kept = await readKeys(handedPath(outbox, name))
  const passed = (
    await Bun.file(join(outbox, "cursor.json"))
      .json()
      .catch(() => ({}))
  )[file]
  const next: LineKeys = {}
  for (const [f, keys] of Object.entries({ ...kept, [file]: [...(kept[file] ?? []), key] })) {
    const live = keys.filter((k) => k === key || f !== file || !(Number.parseInt(k) <= passed))
    if (live.length > 0) next[f] = live
  }
  await writeAtomic(handedPath(outbox, name), JSON.stringify(next))
}

// An alert queued WAITER_GRACE_MS before the wait began is past answering, since a prompt times out in 120s: a waiter started after days down skips its backlog rather than replaying it one run at a time (62 alerts on 7 Nov). A `playground send` line (ops-peer.jsonl) never goes stale, so it prints at any age, oldest first, since no relay sends it on the second machine.

export async function alertsWait(
  name: string,
  outbox: string,
  pollMs = 1000,
  began = new Date(),
  quiet?: RegExp,
  ended = (): boolean => false,
): Promise<string> {
  if (ended()) return ""
  const cursorPath = join(outbox, "alerts-wait", name)
  await mkdir(join(outbox, "alerts-wait"), { recursive: true })
  const { at, whole } = await readCursor(cursorPath)
  if (!whole) {
    // where no Ops drain has run, nothing else sends a playground send line from before this wait
    if (!(await Bun.file(join(outbox, "cursor.json")).exists())) at[PEER_QUEUE] ??= 0
    for (const file of await queues(outbox)) at[file] ??= Bun.file(join(outbox, file)).size
  }
  const pidPath = waiterPidPath(outbox, name)
  await Bun.write(pidPath, String(process.pid))
  let skipped = 0
  while (!ended()) {
    for (const file of await queues(outbox)) {
      const path = join(outbox, file)
      const size = Bun.file(path).size
      let from = at[file] ?? 0
      if (size < from) from = 0
      if (size <= from) continue
      const chunk = await Bun.file(path).slice(from, size).text()
      const whole = chunk.slice(0, chunk.lastIndexOf("\n") + 1)
      let offset = from
      for (const line of whole.split("\n").slice(0, -1)) {
        offset += Buffer.byteLength(line) + 1
        let entry: { at?: string; from?: string; text?: string; to?: string }
        try {
          entry = JSON.parse(line)
        } catch {
          continue
        }
        if (entry.to !== name) continue
        const relayed = await readKeys(relayedPath(outbox))
        if (relayed[file]?.includes(lineKey(offset, entry.at ?? ""))) continue
        if (file !== PEER_QUEUE && began.getTime() - Date.parse(entry.at ?? "") > WAITER_GRACE_MS) {
          skipped++
          continue
        }
        const printed = tagged(file, `${entry.at ?? ""} ${said(entry)}`)
        at[file] = offset
        await Bun.write(cursorPath, JSON.stringify(at))
        await recordHanded(outbox, name, file, lineKey(offset, entry.at ?? ""))
        if (quiet && quiet.test(printed) && !mustWake(file, printed)) {
          await mkdir(join(outbox, "..", "log"), { recursive: true })
          await appendFile(join(outbox, "..", "log", QUIET_LOG), `${printed}\n`)
          continue
        }
        await unlink(pidPath).catch(() => {})
        const note = skipped
          ? `(skipped ${skipped} older alert${skipped === 1 ? "" : "s"}, queued over ${WAITER_GRACE_MS / 60_000} minutes before this wait began; the relay sends each) `
          : ""
        return tagged(file, `${note}${entry.at ?? ""} ${said(entry)}`)
      }
      at[file] = offset
      if (skipped) await Bun.write(cursorPath, JSON.stringify(at))
    }
    await Bun.sleep(pollMs)
  }
  const held = await Bun.file(pidPath)
    .text()
    .catch(() => "")
  if (held === String(process.pid)) await unlink(pidPath).catch(() => {})
  return ""
}
