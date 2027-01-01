import { existsSync, renameSync } from "node:fs"
import { hostname, userInfo } from "node:os"
import { join } from "node:path"

import type { Result } from "@packages/settings"
import {
  compareCopy,
  copyIsOld,
  copyRepo,
  copySent,
  copyState,
  headerOf,
  label,
  type Locked,
  lockStore,
  openCopy,
  ownsCopy,
  readCopy,
  saveCopy,
  sortStore,
  SYNCING,
  syncing,
} from "@packages/settings/locked-copy"
import { itemFile, saveItem, storeChangedAt, storeDir } from "@packages/settings/secret-store"
import { type Details, saveDetails } from "@packages/settings/vault-details"

// Relative, not @/: the web's tests type-check this file under web/next's own @/ paths.
import { provenSource } from "../dashboard/fixture"
import { dataDir } from "../sessions/paths"
import { NOT_SET_UP } from "./app-words"
import { checkSettings, hasLogin } from "./extensions"

// The Vault app's backup: what travels and what stays, by name alone, and the two steps that prove a recovery key: lock the store in memory to its public half, then open that same text with the file key the owner's browser unwrapped, compare, and only then save it. The recovery key itself never reaches this process.

// An unproved copy is refused after this long.
const PENDING_MS = 10 * 60_000

const LUMEN = {
  folder: "Harbour Notes",
  login: "lumen@harbour.example",
  notes: "The database. Two-step codes are on the phone.",
  website: "https://lumen.example",
}
const POSTBOX = { login: "postbox@harbour.example", website: "https://postbox.example" }
const TICKETBAY = {
  folder: "Tidepool",
  login: "ticketbay@tidepool.example",
  website: "https://ticketbay.example",
}

// The made-up store a stack that does not read this machine shows, so no test or picture holds a real name.
const FIXTURE: [string, string, string, Partial<Details>?][] = [
  ["playground-atlas-maps", "taylor", "made-up-value-one"],
  ["playground-brook-models", "taylor", "made-up-value-two"],
  ["playground-login-harbour-notes-lumen", "taylor", "made-up-password-one", LUMEN],
  ["playground-login-harbour-notes-postbox", "taylor", "made-up-password-two", POSTBOX],
  ["playground-login-tidepool-ticketbay", "taylor", "made-up-password-three", TICKETBAY],
  ["playground-lumen-database-harbour-notes-development", "taylor", "made-up-value-three"],
  ["playground-lumen-database-harbour-notes-preview", "taylor", "made-up-value-four"],
  ["playground-lumen-database-harbour-notes-production", "taylor", "made-up-value-five"],
  ["playground-mcp", "made-up-server", "made-up-value-six"],
  ["playground-note-harbour-notes-skylark-codes", "taylor", "made-up-0001\nmade-up-0002"],
  ["playground-postbox-sending-harbour-notes-preview", "taylor", "made-up-value-seven"],
  ["playground-postbox-sending-harbour-notes-production", "taylor", "made-up-value-eight"],
  ["playground-ticketbay-payments-tidepool-production", "taylor", "made-up-value-nine"],
  ["made-up-tracker", "taylor", "made-up-value-ten"],
]

export type Source = { store: string; user: string }

// The store a read goes to, or thrown while this stack's own set-up does not say which, so made-up items never stand in for the real ones.
export const sourceOf = (data: string): Source => {
  const source = provenSource()
  if (source.kind === "live") return { store: storeDir(data), user: userInfo().username }
  if (source.kind !== "fixture") throw new Error("This computer's secrets cannot be read now")
  const store = join(data, "fixture-store")
  if (!existsSync(store)) {
    // moved in whole, so a read from another process never finds half of it; one that came second leaves its own to go with the fixture's folder
    const made = `${store}.${process.pid}`
    for (const [service, account, value, details] of FIXTURE) {
      saveItem(itemFile(made, { account, service }), value)
      if (details) saveDetails(store, { account, service }, details)
    }
    try {
      renameSync(made, store)
    } catch (error) {
      if (!existsSync(store)) throw error
    }
  }
  return { store, user: "taylor" }
}

export const live = () => provenSource().kind === "live"

// The name this computer takes in the recovery key's file.
export const computerName = () => (live() ? hostname().split(".")[0]! : "made-up-computer")

const refuse = (message: string): { message: string; ok: false; status: 409 } => ({
  message,
  ok: false,
  status: 409,
})
const why = (error: unknown) => (error instanceof Error ? error.message : "it could not be read")

export type CopyView = {
  // mine: false for a copy another computer made last, which this one cannot read
  copy:
    | { mine: false }
    | {
        at: string
        mine: true
        // the repo the settings moved to since, until the copy's next save reads it as private
        movedTo: string | null
        provedAt: string
        recipient: string
        sent: boolean
        stale: boolean
      }
    | null
  // why no copy can be made now, or null
  off: string | null
  stays: string[]
  travels: string[]
}

// One copy waits at a time, so another tab's check, a second click or a restart of this process leaves the earlier check with none.
const REPLACED =
  "This check no longer stands, since another one began or the Dashboard started again: press Check again"

const NOTHING = { copy: null, stays: [], travels: [] }

// What the backup window shows: names alone, and how the last copy stands. A stale copy is tried in memory, so the window says why the job could not renew it.
export const copyView = async (
  data = dataDir(),
  source = sourceOf(data),
  platform: string = process.platform,
): Promise<CopyView> => {
  if (platform === "darwin" && live())
    return {
      ...NOTHING,
      off: "On a Mac the secrets sit in its Keychain, and the copy is not there yet",
    }
  if (!hasLogin(data))
    return { ...NOTHING, off: `The copy sits beside your settings, which are ${NOT_SET_UP}` }
  let copy: CopyView["copy"] = null
  try {
    const text = readCopy(data)
    const state = copyState(data, text)
    if (text !== null)
      copy =
        state && ownsCopy(data, state, text)
          ? {
              at: state.copiedAt,
              mine: true,
              movedTo: null,
              provedAt: state.provedAt,
              recipient: state.recipient,
              sent: copySent(data, state.copy),
              stale: false,
            }
          : { mine: false }
    // a sync's rebase shows the copy before this one for a moment, and can end before the next line
    if (syncing(data)) {
      copy = null
      throw new Error(SYNCING)
    }
    // the store's time needs no settings, so it is told even when they do not read
    if (state && copy?.mine) copy.stale = storeChangedAt(source.store) !== state.storeAt
    const { left, taken } = sortStore(data, source)
    if (state && copy?.mine) {
      const repo = copyRepo(data)
      copy.movedTo = repo === state.repo ? null : repo
      copy.stale = copyIsOld(state, source.store, taken)
    }
    const off =
      copy?.mine && copy.stale
        ? await lockStore(data, copy.recipient, source).then(() => null, why)
        : null
    return { copy, off, stays: left.map(label), travels: taken.map(label) }
  } catch (error) {
    return { ...NOTHING, copy, off: syncing(data) ? SYNCING : why(error) }
  }
}

type Pending = Locked & { id: string; recipient: string; repo: string; until: number }

export type Check = typeof checkSettings

// The two steps, with the one copy that waits for its proof held in memory between them.
export const copyProof = (
  check: Check = checkSettings,
  { data = dataDir, now = Date.now, source = sourceOf } = {},
) => {
  let pending: Pending | null = null
  return {
    // Locks the store to the public half and gives the text's header for the browser to open, with the check's id; the settings' repo must be there and read as private first.
    lock: async (recipient: string): Promise<Result<{ header: string; id: string }>> => {
      pending = null
      const at = data()
      const { off } = await copyView(at, source(at))
      if (off) return refuse(off)
      const repo = await check()
      if (!repo.ok) return repo
      if (!repo.exists) return refuse(`There is no ${repo.repo} yet, so the copy has nowhere to go`)
      try {
        const locked = await lockStore(at, recipient, source(at))
        const id = crypto.randomUUID()
        pending = { ...locked, id, recipient, repo: repo.repo, until: now() + PENDING_MS }
        return { header: headerOf(locked.text), id, ok: true }
      } catch (error) {
        return refuse(why(error))
      }
    },
    // Opens the waiting text with its own file key, compares it with the store as it is now, and saves those very bytes when every item matches.
    prove: async ({
      fileKey,
      id,
    }: {
      fileKey: Uint8Array
      id: string
    }): Promise<Result<{ match: number; saved: boolean; total: number }>> => {
      const held = pending
      if (held?.id !== id) return refuse(REPLACED)
      if (now() > held.until) return refuse("That took too long: press Check again")
      const at = data()
      const plain = await openCopy(held.text, fileKey).catch(() => null)
      if (!plain) return refuse("The copy did not open with that key")
      let counts: { match: number; total: number }
      try {
        counts = compareCopy(at, plain, source(at))
      } catch (error) {
        return refuse(why(error))
      }
      // one proof saves one copy, whichever of two clicks came first
      if (pending !== held) return refuse(REPLACED)
      pending = null
      if (counts.match !== counts.total) return { ...counts, ok: true, saved: false }
      try {
        const { recipient, repo } = held
        saveCopy(at, held, { provedAt: new Date(now()).toISOString(), recipient, repo })
      } catch (error) {
        return refuse(`No copy was saved, so keep an old key: ${why(error)}`)
      }
      return { ...counts, ok: true, saved: true }
    },
  }
}
