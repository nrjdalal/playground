import type { Shelf } from "@/lib/inbox"

// How the owner left the Inbox in this browser: each card he collapsed (false) or opened (the shelf he opened it on, since a card that moves to another arrives folded), by its id, the latest change last, and the ids of the list's cards he has seen, null before a first visit.
export type Look = { folds: Record<string, Shelf | false>; seen: string[] | null }

export const LOOK_KEY = "dashboard.inbox.look.v1"

// The list leaves old cards out, so a card missing from it may come back: the cap, not the list, keeps the store small.
export const LOOK_CAP = 500

// Pure: the look a stored value holds, less what a hand-edit malformed.
export function parseLook(raw: string | null): Look {
  let value: Partial<Record<keyof Look, unknown>> | null = null
  try {
    value = JSON.parse(raw ?? "null")
  } catch {}
  const folds = Object.entries(value?.folds ?? {}).filter(
    ([, fold]) => fold === false || typeof fold === "string",
  )
  const seen = value?.seen
  return {
    folds: Object.fromEntries(folds),
    seen: Array.isArray(seen) ? seen.filter((id) => typeof id === "string") : null,
  }
}

// What storage held when last read or written, and the look kept here too, so a blocked or full storage still gives it back across a remount.
let stored: string | null = null
let current: Look = { folds: {}, seen: null }

// Reads storage each time, since another tab may have written it, and parses it only once it changed.
export function readLook(): Look {
  try {
    const raw = localStorage.getItem(LOOK_KEY)
    if (raw !== stored) {
      stored = raw
      current = parseLook(raw)
    }
  } catch {}
  return current
}

const save = (look: Look) => {
  current = look
  try {
    const raw = JSON.stringify(look)
    localStorage.setItem(LOOK_KEY, raw)
    stored = raw
  } catch {}
}

// A card's kept look on its shelf, as its toggle holds it: collapsed on every shelf, opened on the one he opened it on alone, null for its default.
export const keptFold = (id: string, shelf: Shelf): boolean | null => {
  const fold = readLook().folds[id]
  return fold === false ? false : fold === shelf ? true : null
}

export function saveFold(id: string, shelf: Shelf, open: boolean): void {
  if (keptFold(id, shelf) === open) return
  const look = readLook()
  const rest = Object.entries(look.folds).filter(([key]) => key !== id)
  const folds = Object.fromEntries([...rest, [id, open && shelf] as const].slice(-LOOK_CAP))
  save({ ...look, folds })
}

export const saveSeen = (seen: string[]): void => save({ ...readLook(), seen })
