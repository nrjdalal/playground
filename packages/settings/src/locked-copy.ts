import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { userInfo } from "node:os"
import { join } from "node:path"

import { armor, Decrypter, Encrypter, type Identity } from "age-encryption"

// By relative path, as settings.ts imports, since tests outside the package import this file.
import { accountKey, accountSettings } from "./accounts"
import { guardedOrgs } from "./ext"
import { extRepoOf } from "./extensions"
import { extGit } from "./folder"
import { putItem } from "./items"
import { loginOf, readPolicyOrDefaults, scopeDir } from "./rendered"
import {
  itemNames,
  type ItemName,
  readItem,
  saveItem,
  storeChangedAt,
  storeDir,
} from "./secret-store"
import { secretIn } from "./secrets"

// The locked copy of the secret store: each item that may travel, locked with age to the public half of a recovery key only the owner has, kept as one doc in the login's scope, so it syncs with the settings and `age -d` opens it. This machine never holds the recovery key: the owner's browser opens the copy's header with it and hands back that one file's own key.

export const COPY_KEY = "locked-copy"
const COPY_FILE = `docs/${COPY_KEY}.md`
export const RECIPIENT = /^age1pq1[02-9ac-hj-np-z]{1900,2000}$/
// The text is padded to steps of this many bytes, so the copy's size tells no value's length.
const PAD = 4096
// One reason for every copy, so the history names nothing that changed.
const REASON = "a new locked copy"

type Item = ItemName & { value: string }
type Plain = { items: Item[]; user: string; version: 1 }

// What this machine keeps of its copy, beside the store and never in a setting, since settings sync and a swapped public half would lock the next copy to a stranger's key: the public half, when it was proved, the repo read as private, the store's time the copy was made at and the locked file's own hash.
export type CopyState = {
  copiedAt: string
  copy: string
  provedAt: string
  recipient: string
  repo: string
  storeAt: number
}

const statePath = (data: string) => join(data, "secrets", "vault.json")

export const copyState = (data: string): CopyState | null => {
  try {
    return JSON.parse(readFileSync(statePath(data), "utf8"))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null
    throw error
  }
}

const hashOf = (text: string) => createHash("sha256").update(text).digest("hex")

export type Sorted = { taken: ItemName[]; left: ItemName[] }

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

// The store's items sorted by this machine's settings, or thrown when those cannot be read, so nothing travels on a guess.
export const sortStore = (
  data: string,
  { store = storeDir(data), user = userInfo().username } = {},
): Sorted => {
  const policy = readPolicyOrDefaults(data)
  if (policy.refusal !== undefined) throw new Error(policy.refusal)
  const { settings } = policy
  const login = loginOf(data).toLowerCase()
  return sortNames(itemNames(store), {
    accounts: [user, ...accountSettings.get(settings, "usage.accounts").map(accountKey)],
    orgs: guardedOrgs(settings.values).filter((org) => org !== login),
  })
}

const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })

export const label = ({ account, service }: ItemName) => `${service} (${account})`

const itemsOf = (store: string, names: ItemName[]): Item[] =>
  names.map((name) => {
    const bytes = readItem(store, name)
    try {
      return { ...name, value: UTF8.decode(bytes) }
    } catch {
      throw new Error(`${label(name)} is not text, so no copy was made`)
    }
  })

const padded = (plain: Plain) => {
  const text = JSON.stringify(plain, null, 2)
  return `${text}${" ".repeat((PAD - ((Buffer.byteLength(text) + 1) % PAD)) % PAD)}\n`
}

export type Locked = { count: number; storeAt: number; text: string }

// The store locked to the public half, in memory: its time is read first, so a change while it reads gives one more copy and never a missed one. A locked text that happens to look like a secret would stop the sync, so it is locked again, which gives another text.
export const lockStore = async (
  data: string,
  recipient: string,
  { store = storeDir(data), user = userInfo().username } = {},
): Promise<Locked> => {
  const storeAt = storeChangedAt(store)
  const items = itemsOf(store, sortStore(data, { store, user }).taken)
  if (!items.length) throw new Error("the secret store holds nothing that travels yet")
  const encrypter = new Encrypter()
  encrypter.addRecipient(recipient)
  const plain = padded({ items, user, version: 1 })
  for (;;) {
    const text = armor.encode(await encrypter.encrypt(plain))
    if (!secretIn(text)) return { count: items.length, storeAt, text }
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

// How many of the store's travelling items the opened copy holds with the same value, of how many: an item on one side alone counts as no match.
export const compareCopy = (
  data: string,
  plain: Plain,
  { store = storeDir(data), user = userInfo().username } = {},
): { match: number; total: number } => {
  const now = itemsOf(store, sortStore(data, { store, user }).taken)
  const key = (item: Item) => JSON.stringify([item.service, item.account, item.value])
  const held = new Set(plain.items.map(key))
  const match = now.filter((item) => held.has(key(item))).length
  return { match, total: now.length + plain.items.length - match }
}

// The locked text saved as the login's doc, one commit, with this machine's state beside the store written after it.
export const saveCopy = (
  data: string,
  { storeAt, text }: Locked,
  kept: Pick<CopyState, "provedAt" | "recipient" | "repo">,
  now = new Date(),
): CopyState => {
  const saved = putItem(
    data,
    { key: COPY_KEY, kind: "doc", scope: loginOf(data) },
    { attachments: [], body: text, files: null, value: null },
    { actor: "playground", author: "Playground", inboxRef: null, reason: REASON },
    true,
  )
  if (!saved.ok) throw new Error(saved.message)
  const { provedAt, recipient, repo } = kept
  const state: CopyState = {
    copiedAt: now.toISOString(),
    copy: hashOf(text),
    provedAt,
    recipient,
    repo,
    storeAt,
  }
  saveItem(statePath(data), `${JSON.stringify(state, null, 2)}\n`)
  return state
}

const copyPath = (data: string) => join(scopeDir(data, loginOf(data)), COPY_FILE)

// The locked text the login's scope holds, or null.
export const readCopy = (data: string): string | null =>
  existsSync(copyPath(data)) ? readFileSync(copyPath(data), "utf8") : null

// Whether the scope's copy is the one this machine saved last: another machine that proved the key since keeps it now, so this one stops.
export const ownsCopy = (data: string, state: CopyState): boolean => {
  const text = readCopy(data)
  return text === null || hashOf(text) === state.copy
}

// Whether the repo holds this copy, by the last sync's read of its main.
export const copySent = (data: string): boolean => {
  const blob = (ref: string) =>
    extGit(scopeDir(data, loginOf(data)), ["rev-parse", "-q", "--verify", `${ref}:${COPY_FILE}`])
      .out
  const here = blob("HEAD")
  return here !== "" && here === blob("refs/remotes/origin/main")
}

export const copyRepo = (data: string): string => {
  const login = loginOf(data)
  return extRepoOf(data, login, login)
}

// A new copy when the store changed since the last one, for the sync's beat: true when it saved one. A machine whose key was never proved, or whose copy another machine now keeps, does nothing, and a scope that moved to another repo is read as private again first.
export const refreshCopy = async (
  data: string,
  isPrivate: (repo: string) => Promise<boolean>,
  { store = storeDir(data), user = userInfo().username } = {},
): Promise<boolean> => {
  const state = copyState(data)
  if (!state || !ownsCopy(data, state)) return false
  const repo = copyRepo(data)
  if (storeChangedAt(store) === state.storeAt && repo === state.repo && readCopy(data)) return false
  if (repo !== state.repo && !(await isPrivate(repo)))
    throw new Error("the settings' repo is not private")
  saveCopy(data, await lockStore(data, state.recipient, { store, user }), { ...state, repo })
  return true
}
