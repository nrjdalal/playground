import { createHash } from "node:crypto"
import { existsSync, readFileSync, rmSync } from "node:fs"
import { userInfo } from "node:os"
import { join } from "node:path"

import { armor, Decrypter, Encrypter, type Identity } from "age-encryption"

// By relative path, as settings.ts imports, since tests outside the package import this file.
import { accountKey, accountSettings } from "./accounts"
import { guardedOrgs } from "./ext"
import { extRepoOf } from "./extensions"
import { commitExt, extGit, scopesIn, unreadSettings, writeAtomically } from "./folder"
import { CORE, loginOf, scopeDir } from "./rendered"
import {
  absent,
  itemNames,
  type ItemName,
  readItem,
  saveItem,
  storeChangedAt,
  storeDir,
} from "./secret-store"
import { secretIn } from "./secrets"
import { resolveKey, settingsFor } from "./settings"
import { settingRows } from "./settings-folder"
import { type Details, entryOf, readDetails, rowOf } from "./vault-details"

// The locked copy of the secret store: each item that may travel, locked with age to the public half of a recovery key only the owner has, kept as one doc in the login's scope, so it syncs with the settings and `age -d` opens it. This machine never holds the recovery key: the owner's browser opens the copy's header with it and hands back that one file's own key.

export const COPY_KEY = "locked-copy"
const COPY_FILE = `docs/${COPY_KEY}.md`
export const RECIPIENT = /^age1pq1[02-9ac-hj-np-z]{1900,2000}$/
// The text is padded to steps of this many bytes, so the copy's size tells no value's length.
const PAD = 4096
// One reason for every copy, so the history names nothing that changed.
const REASON = "a new locked copy"

// An item with no details keeps the key out, and each part of a row carries the row's own.
type Item = ItemName & { details?: Partial<Details>; value: string }
type Plain = { items: Item[]; user: string; version: 1 }

// What this machine keeps of its copy, beside the store and never in a setting, since settings sync and a swapped public half would lock the next copy to a stranger's key: the public half, when it was proved, the repo read as private, the store's time and the names the copy was made at, and the locked file's own hash.
export type CopyState = {
  copiedAt: string
  copy: string
  names: string[]
  provedAt: string
  recipient: string
  repo: string
  storeAt: number
}

const statePath = (data: string) => join(data, "secrets", "vault.json")

const hashOf = (text: string) => createHash("sha256").update(text).digest("hex")

// The state of the copy in use. It is written before the file, with the one before it, so after a save cut off between the two the file's own hash says which one that is. Give the file's text when it was read already, always before this.
export const copyState = (data: string, text = readCopy(data)): CopyState | null => {
  const file = statePath(data)
  let held: (CopyState & { before?: CopyState }) | null = null
  try {
    held = JSON.parse(readFileSync(file, "utf8"))
  } catch (error) {
    if (absent(error)) return null
    if (!(error instanceof SyntaxError)) throw error
  }
  if (!held) throw new Error(`${file} does not read: move it away, then make a new recovery key`)
  const { before, ...state } = held
  return before && text !== null && hashOf(text) === before.copy ? before : state
}

export type Sorted = { left: ItemName[]; taken: ItemName[] }

const words = (text: string) => ` ${text.toLowerCase().replace(/[^a-z0-9-]+/g, " ")} `
const holds = (name: string, org: string) => new RegExp(`[ -]${org}[ -]`).test(words(name))

// Pure: which items travel, by name alone: Playground's own (playground-), that name no org ext.links guards, under an account Playground writes itself (this machine's user, or a key of usage.accounts). Any other is left, since an org's key in a personal repo cannot be taken back while a missing one can be added.
export const sortNames = (
  names: ItemName[],
  { accounts, orgs }: { accounts: string[]; orgs: string[] },
): Sorted => {
  const travels = ({ account, service }: ItemName) =>
    service.startsWith("playground-") &&
    accounts.includes(account) &&
    !orgs.some((org) => holds(service, org) || holds(account, org))
  return { left: names.filter((name) => !travels(name)), taken: names.filter(travels) }
}

export const SYNCING = "the settings are being synced: try again in a moment"

// Whether a rebase of the login's scope runs, or was cut off, which takes this machine's own commits off the files.
export const syncing = (data: string): boolean =>
  ["rebase-apply", "rebase-merge"].some((name) =>
    existsSync(join(scopeDir(data, loginOf(data)), ".git", name)),
  )

// The accounts Playground writes and each org a link names, from every scope's own file at this moment, or thrown naming the file that does not read.
const travelRule = (data: string): { accounts: string[]; orgs: string[] } => {
  const login = loginOf(data)
  const scopes = scopesIn(data).filter((scope) => scope !== CORE)
  if (!scopes.includes(login)) throw new Error(`${login}'s settings are not here`)
  const unread = unreadSettings(data)
  if (unread) throw unread
  const rows = settingRows(data)
  if (syncing(data)) throw new Error(SYNCING)
  const links = rows.filter(({ key }) => resolveKey(key) === "ext.links")
  const orgs = links.flatMap(({ scope, value }) => {
    try {
      // null is no list of links either
      return guardedOrgs({ "ext.links": value ?? "" })
    } catch {
      throw new Error(`${scope}'s settings.json does not read: ext.links is not a list of links`)
    }
  })
  return {
    accounts: accountSettings.get(settingsFor(rows, login), "usage.accounts").map(accountKey),
    orgs: orgs.filter((org) => org !== login.toLowerCase()),
  }
}

// The store's items sorted by this machine's settings, or thrown when those cannot be read, so nothing travels on a guess.
export const sortStore = (
  data: string,
  { store = storeDir(data), user = userInfo().username } = {},
): Sorted => {
  const { accounts, orgs } = travelRule(data)
  return sortNames(itemNames(store), { accounts: [user, ...accounts], orgs })
}

const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })

export const label = ({ account, service }: ItemName) => `${service} (${account})`

const itemsOf = (store: string, names: ItemName[]): Item[] => {
  const entries = readDetails(store)
  return names.map((name) => {
    const bytes = readItem(store, name)
    const details = entryOf(entries, { ...name, service: rowOf(name.service).service })
    try {
      const value = UTF8.decode(bytes)
      return Object.keys(details).length ? { ...name, details, value } : { ...name, value }
    } catch {
      throw new Error(`${label(name)} is not text, so no copy was made`)
    }
  })
}

const padded = (plain: Plain) => {
  const text = JSON.stringify(plain, null, 2)
  return `${text}${" ".repeat((PAD - ((Buffer.byteLength(text) + 1) % PAD)) % PAD)}\n`
}

export type Locked = { names: string[]; storeAt: number; text: string }

// The store locked to the public half, in memory: its time is read first, so a change while it reads gives one more copy and never a missed one. A locked text that happens to look like a secret would stop the sync, so it is locked again, which gives another text.
export const lockStore = async (
  data: string,
  recipient: string,
  { store = storeDir(data), user = userInfo().username } = {},
): Promise<Locked> => {
  const storeAt = storeChangedAt(store)
  const { taken } = sortStore(data, { store, user })
  const items = itemsOf(store, taken)
  if (!items.length) throw new Error("the secret store holds nothing that travels yet")
  const encrypter = new Encrypter()
  encrypter.addRecipient(recipient)
  const plain = padded({ items, user, version: 1 })
  for (;;) {
    const text = armor.encode(await encrypter.encrypt(plain))
    if (!secretIn(text)) return { names: taken.map(label), storeAt, text }
  }
}

// The copy's outer lock alone, age's own text up to its MAC line, which the owner's browser opens with the recovery key.
export const headerOf = (text: string): string => {
  const file = Buffer.from(armor.decode(text)).toString("latin1")
  const mac = file.indexOf("\n--- ") + 1
  return file.slice(0, file.indexOf("\n", mac) + 1)
}

// The copy opened with its own file key, which age checks against the header; a wrong key throws.
export const openCopy = async (text: string, fileKey: Uint8Array): Promise<Plain> => {
  const decrypter = new Decrypter()
  decrypter.addIdentity({ unwrapFileKey: () => fileKey } satisfies Identity)
  return JSON.parse(await decrypter.decrypt(armor.decode(text), "text"))
}

// How many of the store's travelling items the opened copy holds with the same value and details, of how many: an item on one side alone counts as no match.
export const compareCopy = (
  data: string,
  plain: Plain,
  { store = storeDir(data), user = userInfo().username } = {},
): { match: number; total: number } => {
  const now = itemsOf(store, sortStore(data, { store, user }).taken)
  const key = (item: Item) => JSON.stringify([item.service, item.account, item.value, item.details])
  const held = new Set(plain.items.map(key))
  const match = now.filter((item) => held.has(key(item))).length
  return { match, total: now.length + plain.items.length - match }
}

// The locked text saved as the login's doc, one commit as putItem writes one, with this machine's state beside the store, both under the one lock. A renewal gives the copy it began from, and saves nothing (null) once that is no longer the one in use, so it never undoes a key proved meanwhile. A new key's copy is saved once both are written: when the commit alone fails, the next beat makes it again, while a renewal throws. When the file cannot be written, or does not read back, the earlier state and copy go back.
export const saveCopy = (
  data: string,
  { names, storeAt, text }: Locked,
  { provedAt, recipient, repo }: Pick<CopyState, "provedAt" | "recipient" | "repo">,
  from?: CopyState,
): CopyState | null => {
  const copiedAt = new Date().toISOString()
  const copy = hashOf(text)
  const state = { copiedAt, copy, names, provedAt, recipient, repo, storeAt }
  let saved = false
  try {
    commitExt(
      data,
      loginOf(data),
      {
        author: "Playground",
        reason: REASON,
        trailers: [
          ["Item", `doc ${COPY_KEY}`],
          ["Actor", "playground"],
          ["State", "accepted"],
        ],
      },
      (dir) => {
        const file = join(dir, COPY_FILE)
        const earlier = readCopy(data)
        const before = copyState(data, earlier)
        if (from && (before?.copy !== from.copy || !ownsCopy(data, from, earlier))) return
        const keep = (held: object) =>
          saveItem(statePath(data), `${JSON.stringify(held, null, 2)}\n`)
        keep(before ? { ...state, before } : state)
        try {
          writeAtomically(file, text)
          if (readCopy(data) !== text) throw new Error("it does not read back")
          // the save is whole, so a sync that shows the copy before it for a moment never passes that one off as the newest
          if (before) keep(state)
        } catch (error) {
          if (before) keep(before)
          else rmSync(statePath(data))
          if (earlier === null) rmSync(file, { force: true })
          else if (readCopy(data) !== earlier) writeAtomically(file, earlier)
          throw error
        }
        saved = true
      },
      false,
    )
  } catch (error) {
    if (!saved || from) throw error
  }
  return saved ? state : null
}

const copyPath = (data: string) => join(scopeDir(data, loginOf(data)), COPY_FILE)

// The locked text the login's scope holds, or null.
export const readCopy = (data: string): string | null =>
  existsSync(copyPath(data)) ? readFileSync(copyPath(data), "utf8") : null

// Whether the scope's copy is the one this machine saved last, one whose file is gone included: another machine that proved the key since keeps it now, so this one stops.
export const ownsCopy = (data: string, state: CopyState, text = readCopy(data)): boolean =>
  text === null || hashOf(text) === state.copy

// Whether the store, or which of its items travel, changed since this machine's last copy.
export const copyIsOld = (state: CopyState, store: string, taken: ItemName[]): boolean =>
  storeChangedAt(store) !== state.storeAt || String(taken.map(label)) !== String(state.names)

// Whether a ref of the login's scope holds the copy of this hash, which a commit that failed leaves in none. The file on disk has no say, since a rebase shows the repo's own for a moment.
const holdsCopy = (data: string, ref: string, copy: string): boolean => {
  const args = ["cat-file", "blob", `${ref}:${COPY_FILE}`]
  return hashOf(extGit(scopeDir(data, loginOf(data)), args, {}, { raw: true }).out) === copy
}

// Whether the repo holds the copy of this hash, by the last sync's read of its main.
export const copySent = (data: string, copy: string): boolean =>
  holdsCopy(data, "refs/remotes/origin/main", copy)

// Why a copy that waits for its push cannot go now, or null: none is sent while a settings file does not read.
export const copyHold = (data: string, scope: string): string | null => {
  const text = scope === loginOf(data) ? readCopy(data) : null
  if (text === null || copySent(data, hashOf(text))) return null
  try {
    travelRule(data)
    return null
  } catch (error) {
    return `the locked copy waits: ${(error as Error).message}`
  }
}

export const copyRepo = (data: string): string => {
  const login = loginOf(data)
  return extRepoOf(data, login, login)
}

// A new copy when the store, or what travels, changed since the last one, or when its commit failed, for the sync's beat: true when it saved one. A machine whose key was never proved, or whose copy another machine now keeps, does nothing, and a scope that moved to another repo is read as private again first.
export const refreshCopy = async (
  data: string,
  isPrivate: (repo: string) => Promise<boolean>,
  { store = storeDir(data), user = userInfo().username } = {},
): Promise<boolean> => {
  const state = copyState(data)
  if (!state || !ownsCopy(data, state)) return false
  const { taken } = sortStore(data, { store, user })
  const repo = copyRepo(data)
  const kept = readCopy(data) !== null && holdsCopy(data, "HEAD", state.copy)
  if (!copyIsOld(state, store, taken) && repo === state.repo && kept) return false
  if (repo !== state.repo && !(await isPrivate(repo)))
    throw new Error("the settings' repo is not private")
  const locked = await lockStore(data, state.recipient, { store, user })
  return saveCopy(data, locked, { ...state, repo }, state) !== null
}
