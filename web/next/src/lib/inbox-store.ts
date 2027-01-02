import type { Shelf } from "@/lib/inbox"

// How the owner left the Inbox in this browser: each card he collapsed (false) or opened (the shelf he opened it on, since a card that moves to another arrives folded), by its id, the latest change last, and the ids of the list's cards he has seen, null before a first visit.
export type InboxStore = { folds: Record<string, Shelf | false>; seen: string[] | null }

export const INBOX_STORE_KEY = "dashboard.inbox.store.v1"

// The list leaves old cards out, so a card missing from it may come back: the cap, not the list, keeps the store small.
export const FOLDS_CAP = 500

// Pure: what a stored value holds, less what a hand-edit malformed.
export function parseInboxStore(raw: string | null): InboxStore {
  let value: Partial<Record<keyof InboxStore, unknown>> | null = null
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

// What storage held when last read or written, and the store kept here too, so a blocked or full storage still gives it back across a remount.
let stored: string | null = null
let current: InboxStore = { folds: {}, seen: null }

// Reads storage each time, since another tab may have written it, and parses it only once it changed.
export function readInboxStore(): InboxStore {
  try {
    const raw = localStorage.getItem(INBOX_STORE_KEY)
    if (raw !== stored) {
      stored = raw
      current = parseInboxStore(raw)
    }
  } catch {}
  return current
}

const save = (store: InboxStore) => {
  current = store
  try {
    const raw = JSON.stringify(store)
    localStorage.setItem(INBOX_STORE_KEY, raw)
    stored = raw
  } catch {}
}

// A card's kept look on its shelf, as its toggle holds it: collapsed on every shelf, opened on the one he opened it on alone, null for its default.
export const keptFold = (id: string, shelf: Shelf): boolean | null => {
  const fold = readInboxStore().folds[id]
  return fold === false ? false : fold === shelf ? true : null
}

export function saveFold(id: string, shelf: Shelf, open: boolean): void {
  if (keptFold(id, shelf) === open) return
  const store = readInboxStore()
  const rest = Object.entries(store.folds).filter(([key]) => key !== id)
  const folds = Object.fromEntries([...rest, [id, open && shelf] as const].slice(-FOLDS_CAP))
  save({ ...store, folds })
}

export const saveSeen = (seen: string[]): void => save({ ...readInboxStore(), seen })
