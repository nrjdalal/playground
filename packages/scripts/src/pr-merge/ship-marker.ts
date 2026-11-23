// The ship marker: the repository's Actions variable SHIP_MARKER on GitHub, `{"machine","since","version"}` as JSON, which ship:freeze sets and --end deletes, so every install reads the one ship under way, and factory.shipper, the one install that ships.
import { hostname } from "node:os"
import { join } from "node:path"

import { dataDir } from "@packages/env/data-dir"
import { factorySettings, readPolicyOrDefaults } from "@packages/settings"

import { writeAtomic } from "../write-atomic"
import { endFreeze, FREEZE_LAPSE_MS, startFreeze } from "./held"
import type { Run } from "./merge"

export type Marker = { machine: string; since: string; version: string }

const NAME = "SHIP_MARKER"
const variable = (repo: string) => `repos/${repo}/actions/variables/${NAME}`
const notFound = (stderr: string) => /\bHTTP 404\b/.test(stderr)

// This machine's name, the one the marker carries and factory.shipper names: its short hostname, as `hostname -s` prints it.
export const thisMachine = (): string => hostname().split(".")[0]!

// factory.shipper as the data folder's store sets it, empty for any install; a store that does not read throws its refusal.
export const shipperOf = (
  environment: Record<string, string | undefined> = process.env,
): string => {
  const read = readPolicyOrDefaults(dataDir(environment))
  if (read.refusal !== undefined) throw new Error(read.refusal)
  return factorySettings.get(read.settings, "factory.shipper")
}

// Pure: why this machine does not ship, naming the install that does, or null when it may.
export const notShipper = (shipper: string, machine: string): string | null =>
  shipper && shipper !== machine
    ? `${shipper} ships (factory.shipper), not ${machine}: put the ship-now label on the newest merged PR the ship is for, and ${shipper}'s Ops ships it`
    : null

// Pure: the line a ship-now PR merged on an install factory.shipper does not name prints, in place of a ship here.
export const shipsElsewhere = (n: number, sha: string, shipper: string): string =>
  `#${n} carries ship-now and merged at ${sha}: ${shipper} ships it (factory.shipper), whose sweep reads the label on GitHub, so no ship starts here.`

// The marker on GitHub, null when none is set (a 404); any other failed read, or a value that does not read, throws, naming why.
export async function readMarker(run: Run, repo: string): Promise<Marker | null> {
  const read = await run(["api", variable(repo), "--jq", ".value"])
  if (read.code !== 0) {
    if (notFound(read.stderr)) return null
    throw new Error(
      `the ship marker on GitHub does not read: ${read.stderr.trim() || `gh exited ${read.code}`}`,
    )
  }
  let value: Partial<Marker> | null = null
  try {
    value = JSON.parse(read.stdout) as Partial<Marker> | null
  } catch {}
  if (
    typeof value?.machine !== "string" ||
    typeof value.version !== "string" ||
    typeof value.since !== "string" ||
    Number.isNaN(Date.parse(value.since))
  )
    throw new Error(`the ship marker on GitHub does not read: ${read.stdout.trim().slice(0, 200)}`)
  return { machine: value.machine, since: value.since, version: value.version }
}

// Pure: whether a marker still stands at `now`, short of its lapse, as a local freeze's line lapses.
export const stands = (marker: Marker | null, now: number): marker is Marker =>
  marker !== null && now - Date.parse(marker.since) < FREEZE_LAPSE_MS

// Pure: the hold a standing marker puts on every canary merge, naming the shipping machine.
const holdOf = (marker: Marker) =>
  `${marker.machine} is shipping ${marker.version} (the ship marker on GitHub, since ${marker.since}): canary is frozen until its tag lands`

// pr:merge's read: the hold a standing marker puts on every merge, else null; a read that fails for any reason but a 404 holds every merge too, naming why, since a marker nobody can read may stand.
export async function shipHold(run: Run, repo: string, now: number): Promise<string | null> {
  try {
    const marker = await readMarker(run, repo)
    return stands(marker, now) ? holdOf(marker) : null
  } catch (error) {
    return (error as Error).message
  }
}

// Pure: the refusal ship:freeze and ship:merge give while another machine's marker stands, else null.
export const markerRefusal = (standing: Marker | null, machine: string): string | null =>
  standing && standing.machine !== machine
    ? `${standing.machine} is shipping ${standing.version} since ${standing.since}, by the ship marker on GitHub: wait for its tag, or its lapse ${FREEZE_LAPSE_MS / 3_600_000} hours after that time`
    : null

// ship:freeze <version>: refuses on an install factory.shipper does not name and while another machine's marker stands; else sets the marker naming this machine, then the local `"*"` line. A write GitHub refuses refuses the freeze, so a ship never runs unmarked.
export async function freeze(
  run: Run,
  repo: string,
  version: string,
  { machine, now, path, shipper }: { machine: string; now: number; path: string; shipper: string },
): Promise<{ refusal: string } | { kept: boolean; line: string }> {
  const not = notShipper(shipper, machine)
  if (not) return { refusal: not }
  let marker: Marker | null
  try {
    marker = await readMarker(run, repo)
  } catch (error) {
    return { refusal: `${(error as Error).message}, so no freeze is written` }
  }
  const other = markerRefusal(stands(marker, now) ? marker : null, machine)
  if (other) return { refusal: other }
  const value = JSON.stringify({ machine, since: new Date(now).toISOString(), version })
  const write = await run(
    marker
      ? ["api", "-X", "PATCH", variable(repo), "-f", `name=${NAME}`, "-f", `value=${value}`]
      : [
          "api",
          "-X",
          "POST",
          `repos/${repo}/actions/variables`,
          "-f",
          `name=${NAME}`,
          "-f",
          `value=${value}`,
        ],
  )
  if (write.code !== 0)
    return {
      refusal: `GitHub refused the ship marker's write (${write.stderr.trim() || `gh exited ${write.code}`}): setting the repository variable ${NAME} needs admin rights on ${repo} for this gh account, so no freeze is written`,
    }
  return startFreeze(path, version, new Date(now))
}

// ship:freeze --end: the local `"*"` line goes first, as endFreeze says, so the held PRs merge again here even while GitHub does not answer; then this machine's marker is deleted, and another machine's is kept. What each found.
export async function unfreeze(
  run: Run,
  repo: string,
  { machine, path }: { machine: string; path: string },
): Promise<{ freeze: "kept" | "none" | "removed"; marker: "cleared" | "kept" | "none" }> {
  const local = await endFreeze(path)
  const marker = await readMarker(run, repo)
  if (!marker) return { freeze: local, marker: "none" }
  if (marker.machine !== machine) return { freeze: local, marker: "kept" }
  const deleted = await run(["api", "-X", "DELETE", variable(repo)])
  if (deleted.code !== 0 && !notFound(deleted.stderr))
    throw new Error(
      `GitHub refused the ship marker's delete (${deleted.stderr.trim()}), so it stands until its lapse`,
    )
  return { freeze: local, marker: "cleared" }
}

// The ship-now PRs whose line has gone to Ops, by number, which pr:merge and the shipping install's sweep both write, so neither sends one twice.
export const shipNowSeenPath = (data = dataDir()): string =>
  join(data, "ops", "report", "ship-now-seen.json")

export async function readShipNowSeen(path: string): Promise<number[]> {
  try {
    const seen = (JSON.parse(await Bun.file(path).text()) as { seen?: unknown }).seen
    return Array.isArray(seen) ? seen.filter((n): n is number => Number.isInteger(n)) : []
  } catch {
    return []
  }
}

// Adds each number once, sorted, the file written whole.
export async function markShipNowSeen(path: string, numbers: number[]): Promise<void> {
  const seen = [...new Set([...(await readShipNowSeen(path)), ...numbers])].sort((a, b) => a - b)
  await writeAtomic(path, `${JSON.stringify({ seen })}\n`)
}
