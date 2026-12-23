import { Database } from "bun:sqlite"
import { copyFileSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { parseArgs } from "node:util"

import { dataDir } from "@packages/env/data-dir"

// Relative: this file runs from packages/scripts, where @/ is not api/hono's.
import { parsePlan } from "../../../../api/hono/src/lib/apps/plan"

const USAGE = `usage: playground plan add <lane> <id> --title <title> --outcome <line> [--rank <n>]
       playground plan move <id> <lane>
       playground plan claim <id> <session>
       playground plan done <id>`

type Item = Record<string, unknown> & { id: string }
type Lane = { id: string; items: Item[] }
type File = { generatedAt: string; inFlight?: Item[]; lanes: Lane[] }
type Result = { code: number; line: string }

class Refusal extends Error {}

const laneOf = (file: File, id: string): Lane => {
  const lane = file.lanes.find((l) => l.id === id)
  if (!lane) throw new Refusal(`no lane ${id} in the plan`)
  return lane
}

const itemOf = (file: File, id: string): { item: Item; lane: Lane } => {
  for (const lane of file.lanes) {
    const item = lane.items.find((i) => i.id === id)
    if (item) return { item, lane }
  }
  throw new Refusal(`no item ${id} in the plan`)
}

// The edit the words ask for, as a function of the file and the time, with the line said once it lands; null for words that are no command.
const editOf = (words: string[]) => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    args: words,
    options: { outcome: { type: "string" }, rank: { type: "string" }, title: { type: "string" } },
  })
  const [verb, first, second, extra] = positionals
  if (!first || extra !== undefined) return null
  const { outcome, rank, title } = values
  if (verb === "add" && second && title && outcome) {
    if (rank !== undefined && !/^[1-9]\d*$/.test(rank)) return null
    return {
      id: second,
      said: `added ${second} to ${first}`,
      edit: (file: File) => {
        const lane = laneOf(file, first)
        if (file.lanes.some((l) => l.items.some((i) => i.id === second)))
          throw new Refusal(`${second} is already in the plan`)
        const at = rank === undefined ? lane.items.length : Number(rank) - 1
        lane.items.splice(at, 0, { id: second, outcome, title })
      },
    }
  }
  if (title ?? outcome ?? rank) return null
  if (verb === "move" && second)
    return {
      id: first,
      said: `moved ${first} to ${second}`,
      edit: (file: File) => {
        const { item, lane } = itemOf(file, first)
        const to = laneOf(file, second)
        lane.items.splice(lane.items.indexOf(item), 1)
        to.items.push(item)
      },
    }
  if (verb === "claim" && second)
    return {
      id: first,
      said: `${second} claimed ${first}`,
      edit: (file: File, at: string) => {
        const { item } = itemOf(file, first)
        // Only a done item's finish is past; any other is the Planner's forecast.
        if (item.status === "DONE") item.finish = null
        Object.assign(item, { start: at, status: "IN FLIGHT", worker: second })
        const rows = file.inFlight ?? []
        const row = rows.find((r) => r.id === first)
        file.inFlight = [
          ...rows.filter((r) => r.id !== first),
          { ...row, id: first, outcome: item.outcome, since: at, worker: second },
        ]
      },
    }
  if (verb === "done" && !second)
    return {
      id: first,
      said: `${first} is done`,
      edit: (file: File, at: string) => {
        Object.assign(itemOf(file, first).item, { finish: at, status: "DONE" })
        file.inFlight = (file.inFlight ?? []).filter((row) => row.id !== first)
      },
    }
  return null
}

// One writer at a time: an empty SQLite file's exclusive transaction, which the system frees when its holder ends, as roster.ts locks its own file.
const locked = <T>(path: string, run: () => T): T => {
  const db = new Database(`${path}.lock.db`)
  try {
    db.run("PRAGMA busy_timeout = 15000")
    db.run("BEGIN EXCLUSIVE")
    return run()
  } finally {
    db.close()
  }
}

// playground plan: one edit of the plan file under its lock, written by rename with the file before it kept as .bak, and only when the Dashboard's reader reads the edited item back.
export const runPlan = (
  words: string[],
  {
    now = () => new Date(),
    // The CLI's data folder, never the API's planPath(), which names the fixture's in a factory session.
    path = join(dataDir(), "bundles", "plan.json"),
  }: { now?: () => Date; path?: string } = {},
): Result => {
  let command: ReturnType<typeof editOf>
  try {
    command = editOf(words)
  } catch {
    command = null
  }
  if (!command) return { code: 2, line: USAGE }
  const { edit, id, said } = command
  try {
    // A missing plan is named by its path here, rather than as a lock file that will not open.
    readFileSync(path)
    return locked(path, () => {
      const was = readFileSync(path, "utf8")
      const file = JSON.parse(was) as File
      const time = now()
      const at = time.toISOString().replace(/\.\d{3}Z$/, "Z")
      edit(file, at)
      file.generatedAt = at
      const text = `${JSON.stringify(file, null, 2)}\n`
      const { plan, problems } = parsePlan(text, time)
      if (!plan?.lanes.some((lane) => lane.items.some((item) => item.id === id)))
        throw new Refusal(`the Dashboard would refuse it: ${problems.join("; ")}`)
      // A hand edit takes no lock, so the file is read again before it is replaced.
      if (readFileSync(path, "utf8") !== was)
        throw new Refusal("the plan file changed while this ran; run it again")
      copyFileSync(path, `${path}.bak`)
      const temp = `${path}.${process.pid}.tmp`
      writeFileSync(temp, text, { mode: 0o600 })
      renameSync(temp, path)
      return { code: 0, line: said }
    })
  } catch (error) {
    return { code: 1, line: `playground plan: ${(error as Error).message}` }
  }
}
