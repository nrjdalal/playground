import { join } from "node:path"

// The sides ops-session-resume writes at each pass: the account the workers spend and the one the pinned kinds sit on, which a resume line names in place of its record's own account.
export type Sides = { at: string; dispatcher?: string; workers?: string }

// Sides this old or more are a stopped job's, so a resume line keeps its record's account.
export const SIDES_MAX_MS = 10 * 60_000

export const sidesPath = (ops: string): string => join(ops, "session-resume", "sides.json")

export async function readSides(ops: string, now = new Date()): Promise<Sides | null> {
  try {
    const sides = JSON.parse(await Bun.file(sidesPath(ops)).text()) as Sides
    return now.getTime() - Date.parse(sides.at) < SIDES_MAX_MS ? sides : null
  } catch {
    return null
  }
}
