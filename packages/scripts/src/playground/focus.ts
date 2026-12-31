import { readdir, rename } from "node:fs/promises"
import { join } from "node:path"
import { parseArgs } from "node:util"

import { endFocus, startFocus } from "../pr-merge/held"

// playground focus: one session gets the Mac for a stretch, while every merge, every other session's heavy run and every new session but itself, its own reviewer and tester and a priority start waits, and the Inbox holds what comes in quiet; focus.json in the data folder is the one record each part reads, every part ends at its `until` by itself, and ops-tick's focus-card beat sends its card once it has.

export const MAX_MINUTES = 180
const DEFAULT_MINUTES = 120
// ops' upkeep, which focus never holds (run-slot.sh's focus_spares names the same two)
export const UPKEEP = ["ops-dashboard", "ops-tick"]

export type Focus = { by?: string; reason: string; session: string; since: string; until: string }

export type FocusDeps = {
  by: () => Promise<string>
  data: string
  heldPath: string
  now: () => Date
  runSlot: (args: string[]) => { code: number | null; err: string }
  started?: (pid: number) => number | undefined
}

// sessionName's name for a caller that runs in no Claude session: the owner at a terminal of his own
const OWNER = "shell"

// Whether the owner turned this focus on himself, so its card goes to his Inbox; any session's, or an older record with no by, goes to the dispatcher
export const ownersFocus = (focus: Focus) => focus.by === OWNER

export const focusPath = (data: string) => join(data, "focus.json")

const readFocus = async (data: string, path = focusPath(data)): Promise<Focus | undefined> => {
  const file = Bun.file(path)
  if (!(await file.exists())) return undefined
  try {
    return (await file.json()) as Focus
  } catch {
    return undefined
  }
}

// The focus standing at `now`, or undefined when none was turned on or it has lapsed
export async function standing(data: string, now: Date): Promise<Focus | undefined> {
  const focus = await readFocus(data)
  return focus && now.getTime() < Date.parse(focus.until) ? focus : undefined
}

const slotPath = (data: string) => join(data, "ops", "run-slot.focus")

// The focus run-slot.sh set turned on by itself, which writes "<who> <since> <until> <reason>" and no focus.json, while it stands
const slotFocus = async (data: string, now: Date): Promise<Focus | undefined> => {
  const file = Bun.file(slotPath(data))
  const line = (await file.exists()) ? await file.text() : ""
  const [session = "", since = "", until = "", ...reason] = line.trim().split(" ")
  const focus = { reason: reason.join(" "), session, since, until }
  return now.getTime() < Date.parse(until) ? focus : undefined
}

const stamp = (at: Date) => at.toISOString().replace(/[-:]/g, "").slice(0, 13) + "Z"

// When pid's process began, in ms, or undefined when none runs; ps runs only for a live pid
const processStart = (pid: number): number | undefined => {
  try {
    process.kill(pid, 0)
  } catch {
    return undefined
  }
  const ps = Bun.spawnSync(["ps", "-o", "lstart=", "-p", String(pid)], {
    env: { ...process.env, LC_ALL: "C" },
    stderr: "ignore",
  })
  const at = Date.parse(ps.stdout.toString().trim())
  return ps.exitCode === 0 && !Number.isNaN(at) ? at : undefined
}

// Every run but the focus session's and ops' upkeep that queued in run-slot while focus stood, read from run-slot.runs.log's ask, start and end lines: how many, and their waits' seconds inside the focus window in all; off and the focus card both count through it. An ask with neither line yet counts while its waiter still runs, one that asked before focus began included, since a killed waiter writes neither and its pid can pass to a process begun after the ask.
export function waits(
  log: string,
  focus: Focus,
  end: Date,
  started: (pid: number) => number | undefined = processStart,
): { runs: number; seconds: number } {
  const from = Date.parse(focus.since)
  const to = Math.min(end.getTime(), Date.parse(focus.until))
  const asked = new Map<string, number>()
  const waited = new Map<string, number>()
  for (const line of log.split("\n")) {
    // a power loss can leave zero bytes before a line that is whole after them
    const [iso, kind, who, pid] = line.slice(line.lastIndexOf("\0") + 1).split(" ")
    if (!iso || !who || !pid || who === focus.session || UPKEEP.includes(who)) continue
    const at = Date.parse(iso)
    if (Number.isNaN(at)) continue
    const run = `${who} ${pid}`
    if (kind === "ask") asked.set(run, at)
    else if ((kind === "start" || kind === "end") && asked.has(run) && !waited.has(run))
      waited.set(run, at)
  }
  let runs = 0
  let ms = 0
  for (const [run, at] of asked) {
    const overlap = Math.min(waited.get(run) ?? to, to) - Math.max(at, from)
    if (overlap <= 0) continue
    const began = waited.has(run) ? at : started(Number(run.split(" ")[1]))
    if (began === undefined || began > at) continue
    runs++
    ms += overlap
  }
  return { runs, seconds: Math.round(ms / 1000) }
}

const on = async (args: string[], deps: FocusDeps): Promise<number> => {
  let values: { for?: string; reason?: string; session?: string }
  try {
    values = parseArgs({
      args,
      options: { for: { type: "string" }, reason: { type: "string" }, session: { type: "string" } },
    }).values
  } catch (error) {
    return fail((error as Error).message)
  }
  const session = values.session ?? ""
  const reason = (values.reason ?? "").trim()
  const minutes = Number(values.for ?? DEFAULT_MINUTES)
  if (!/^[A-Za-z0-9._#-]+$/.test(session)) return fail("focus on takes --session <name>")
  if (!reason) return fail('focus on takes --reason "<why>"')
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_MINUTES)
    return fail(`focus on takes --for 1 to ${MAX_MINUTES} minutes`)
  const now = deps.now()
  const held = await standing(deps.data, now)
  if (held && held.session !== session)
    return fail(
      `focus stands for ${held.session} until ${held.until}; playground focus off ends it`,
    )
  // read before any part is set, so a caller's name that does not read leaves nothing standing
  let by: string
  try {
    by = await deps.by()
  } catch (error) {
    return fail(
      `focus is off, since who turned it on could not be read: ${(error as Error).message}`,
      1,
    )
  }
  const until = new Date(now.getTime() + minutes * 60_000)
  // a lapsed focus whose card has not posted yet is set aside for the beat, so a new focus never overwrites it
  const lapsed = held ? undefined : await readFocus(deps.data)
  if (lapsed)
    await rename(
      focusPath(deps.data),
      `${focusPath(deps.data)}.uncarded-${lapsed.since.replace(/[-:.]/g, "")}`,
    )
  const slot = deps.runSlot(["set", session, "focus", "--reason", reason, "--for", `${minutes}m`])
  if (slot.code !== 0) return fail(`run-slot.sh set refused focus: ${slot.err.trim()}`)
  let merges: { kept: boolean; line: string }
  try {
    merges = await startFocus(deps.heldPath, session, until)
  } catch (error) {
    await lift(deps.data, now)
    return fail(`focus is off, since merges could not be held: ${(error as Error).message}`, 1)
  }
  // the same session's on extends its focus, so what came in since it began stays quiet and its card counts from the start
  const since = held?.since ?? now.toISOString()
  const focus: Focus = { by, reason, session, since, until: until.toISOString() }
  try {
    await Bun.write(focusPath(deps.data), `${JSON.stringify(focus, null, 2)}\n`)
  } catch (error) {
    await lift(deps.data, now)
    if (!merges.kept) await endFocus(deps.heldPath)
    return fail(
      `focus is off, since focus.json could not be written: ${(error as Error).message}`,
      1,
    )
  }
  console.log(
    `focus: ${session} until ${focus.until}: merges wait (${merges.line}), other sessions' heavy runs wait, new sessions are refused`,
  )
  return 0
}

// run-slot.focus lifted through the .lifted move, when it stands
const lift = async (data: string, now: Date) => {
  const path = slotPath(data)
  if (await Bun.file(path).exists()) await rename(path, `${path}.lifted-${stamp(now)}`)
}

// The measured line for a focus that ended at end, from run-slot.runs.log
const summary = async (
  data: string,
  focus: Focus,
  end: Date,
  started?: (pid: number) => number | undefined,
) => {
  const log = Bun.file(join(data, "ops", "run-slot.runs.log"))
  const { runs, seconds } = waits((await log.exists()) ? await log.text() : "", focus, end, started)
  return `${runs} runs queued while it stood, ${Math.floor(seconds / 60)}m${seconds % 60}s in all`
}

// off ends a standing focus at now, so its record lapses and the focus-card beat posts its card
const off = async (deps: FocusDeps): Promise<number> => {
  const now = deps.now()
  const own = await standing(deps.data, now)
  const set = await slotFocus(deps.data, now)
  // a set gives focus to another session and leaves the earlier one's focus.json standing
  const focus = set && set.session !== own?.session ? set : own
  await lift(deps.data, now)
  if (own)
    await Bun.write(
      focusPath(deps.data),
      `${JSON.stringify({ ...own, until: now.toISOString() }, null, 2)}\n`,
    )
  let merges: "kept" | "none" | "removed"
  try {
    merges = await endFocus(deps.heldPath)
  } catch (error) {
    return fail(`focus's merge hold stays: ${(error as Error).message}`, 1)
  }
  if (merges === "kept")
    console.log(`focus: merges stay held by another "*" line in ${deps.heldPath}`)
  if (!focus) {
    console.log("focus: none stands")
    return 0
  }
  console.log(
    `focus ended for ${focus.session}: ${await summary(deps.data, focus, now, deps.started)} (measured from run-slot.runs.log)`,
  )
  return 0
}

export type FocusCard = {
  kind: "update"
  preview: { outcome: "finding"; text: string }
  title: string
}

// The focus-card beat: once a focus has lapsed, by off or at its end, post gets one card naming what queued while it stood, and its record is set aside as .ended so the card posts once; that is focus.json and each .uncarded record a later on set aside. post throws when a card did not post, which leaves its record for the next beat.
export async function focusCard(
  data: string,
  now: Date,
  post: (card: FocusCard, focus: Focus) => Promise<void>,
  started?: (pid: number) => number | undefined,
): Promise<"none" | "posted" | "standing"> {
  const names = (await readdir(data).catch(() => [] as string[])).filter(
    (name) => name === "focus.json" || name.startsWith("focus.json.uncarded-"),
  )
  const records: { focus: Focus; path: string }[] = []
  for (const name of names) {
    const focus = await readFocus(data, join(data, name))
    if (focus) records.push({ focus, path: join(data, name) })
  }
  let result: "none" | "posted" | "standing" = "none"
  // oldest first, so the cards read in the order the focuses stood
  for (const { focus, path } of records.sort((a, b) =>
    a.focus.since.localeCompare(b.focus.since),
  )) {
    if (now.getTime() < Date.parse(focus.until)) {
      if (result === "none") result = "standing"
      continue
    }
    await postCard(focus, data, post, started)
    await rename(
      path,
      `${focusPath(data)}.ended-${stamp(now)}-${focus.since.replace(/[-:.]/g, "")}`,
    )
    result = "posted"
  }
  return result
}

const postCard = async (
  focus: Focus,
  data: string,
  post: (card: FocusCard, focus: Focus) => Promise<void>,
  started?: (pid: number) => number | undefined,
) =>
  post(
    {
      kind: "update",
      preview: {
        outcome: "finding",
        text: `Focus was for: ${focus.reason}\nMeasured from run-slot.runs.log.\nWhat came into the Inbox while it stood counts again.`,
      },
      title: `Focus for ${focus.session} ended: ${await summary(data, focus, new Date(focus.until), started)}`,
    },
    focus,
  )

const fail = (why: string, code = 2) => {
  console.error(`playground: ${why}`)
  return code
}

export async function runFocus([verb, ...args]: string[], deps: FocusDeps): Promise<number> {
  if (verb === "on") return on(args, deps)
  if (verb === "off") return off(deps)
  if (verb !== undefined) return fail(`no focus ${verb}; playground focus on, off, or bare`)
  const focus = await standing(deps.data, deps.now())
  console.log(
    focus
      ? `focus: ${focus.session} until ${focus.until}, since ${focus.since}: ${focus.reason}`
      : "focus: none stands",
  )
  return 0
}
