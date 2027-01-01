import { statSync } from "node:fs"

import type { Result } from "@packages/settings"
import { itemFile, itemNames, type ItemName, readItem } from "@packages/settings/secret-store"
import {
  type Details,
  entryOf,
  type Entry,
  NAME_MAX,
  readDetails,
  rowOf,
  saveDetails,
} from "@packages/settings/vault-details"

import { dataDir } from "../sessions/paths"
import { live, type Source, sourceOf } from "./locked-copy"

// The Vault app's list: Playground's own items of the secret store by name alone, each with what the stored name says of it and what was picked by hand, and the one value a click asks for.

export const COMPUTER_FOLDER = "This computer"
export const SHARED_FOLDER = "Shared"
// What Playground itself runs on, by the word after playground- in a stored name.
const RUNS_ON = ["bot", "claude", "glm", "mcp", "slack"]
const VALUE = { key: "Key", login: "Password", note: "Note" } as const
const SPLIT = [
  ["Production", "production"],
  ["Preview", "preview"],
  ["Development", "development"],
] as const

export type VaultItem = Details & {
  account: string
  changedAt: string
  service: string
  // one value each: its label, and the stored name its value is under, or null for an environment that has none
  values: { label: string; service: string | null }[]
}
export type VaultView = { items: VaultItem[]; off: string | null }

const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")

const foldersOf = (entries: Entry[]) =>
  [...new Set(entries.flatMap(({ folder }) => folder ?? []))].filter(
    (folder) => folder !== COMPUTER_FOLDER && folder !== SHARED_FOLDER && slug(folder),
  )

// Pure: what a row reads as with nothing picked by hand but the folders that are there; given is the row's own picks, since its name leaves out the folder it sits in.
const readAs = (
  { account, service }: ItemName,
  folders: string[],
  user: string,
  given: Partial<Details> = {},
): Details => {
  const words = service.split("-").slice(1)
  const kind = words[0] === "login" || words[0] === "note" ? words[0] : "key"
  const named = folders
    .filter((folder) => `${service}-`.includes(`-${slug(folder)}-`))
    .sort((a, b) => slug(b).length - slug(a).length || a.localeCompare(b))[0]
  const folder = named ?? (RUNS_ON.includes(words[0] ?? "") ? COMPUTER_FOLDER : SHARED_FOLDER)
  const bare = `-${(kind === "key" ? words : words.slice(1)).join("-")}-`
  const short = slug(bare.replace(`-${slug(given.folder ?? folder)}-`, "-")) || slug(bare)
  const plain = (short || service)
    .replaceAll("-", " ")
    .replace(/^(glm|mcp)\b/, (word) => word.toUpperCase())
  return {
    folder,
    kind,
    login: account === user ? "" : account,
    name: (plain[0]!.toUpperCase() + plain.slice(1)).slice(0, NAME_MAX).trim(),
    notes: "",
    website: "",
  }
}

const rowsOf = ({ store, user }: Source): VaultItem[] => {
  const entries = readDetails(store)
  const folders = foldersOf(entries)
  const rows = Map.groupBy(
    itemNames(store).filter(({ service }) => service.startsWith("playground-")),
    ({ account, service }) => JSON.stringify([rowOf(service).service, account]),
  )
  return [...rows.values()].flatMap((parts) => {
    const row = { account: parts[0]!.account, service: rowOf(parts[0]!.service).service }
    const saved = parts.flatMap(
      (part) => statSync(itemFile(store, part), { throwIfNoEntry: false })?.mtimeMs ?? [],
    )
    if (!saved.length) return []
    const given = entryOf(entries, row)
    const details = { ...readAs(row, folders, user, given), ...given }
    const partsOf = (environment: string | null) =>
      parts.filter(({ service }) => rowOf(service).environment === environment)
    const whole = partsOf(null)
    return [
      {
        ...row,
        ...details,
        changedAt: new Date(Math.max(...saved)).toISOString(),
        values: [
          ...whole.map(({ service }) => ({ label: VALUE[details.kind], service })),
          ...(whole.length < parts.length
            ? SPLIT.flatMap(([label, environment]) => {
                const named: VaultItem["values"] = partsOf(environment).map(({ service }) => ({
                  label,
                  service,
                }))
                return named.length ? named : [{ label, service: null }]
              })
            : []),
        ],
      },
    ]
  })
}

// A details file that does not read comes back as the error it is, by its own path.
const unread = (error: unknown) => ({
  message: error instanceof Error ? error.message : "The list could not be read",
  ok: false as const,
  status: 409 as const,
})

const NO_LIST = "On a Mac the secrets sit in its Keychain, and the list is not there yet"
const offOn = (platform: string) => (platform === "darwin" && live() ? NO_LIST : null)

export const vaultView = (
  source = sourceOf(dataDir()),
  platform: string = process.platform,
): Result<VaultView> => {
  const off = offOn(platform)
  try {
    return { items: off ? [] : rowsOf(source), off, ok: true }
  } catch (error) {
    return unread(error)
  }
}

const gone = { message: "That item is not in the store any more", ok: false, status: 404 } as const

// One item's value, for the owner's click alone; a refusal names neither the item nor its value.
export const revealItem = (
  { account, service }: ItemName,
  source = sourceOf(dataDir()),
  platform: string = process.platform,
): Result<{ value: string }> => {
  const off = offOn(platform)
  if (off) return { message: off, ok: false, status: 409 }
  if (
    !service.startsWith("playground-") ||
    !itemNames(source.store).some((item) => item.service === service && item.account === account)
  )
    return gone
  try {
    const bytes = readItem(source.store, { account, service })
    return { ok: true, value: new TextDecoder("utf-8", { fatal: true }).decode(bytes) }
  } catch {
    return { message: "Its value does not read as text", ok: false, status: 409 }
  }
}

// What the form sent, kept where it differs from what the row reads as by itself, so an item nobody sorted still falls into a folder made later. A field left as it was shown keeps what it had.
export const saveItemDetails = (
  { account, service }: ItemName,
  sent: Details,
  source = sourceOf(dataDir()),
): Result<object> => {
  try {
    const item = { account, service }
    const shown = rowsOf(source).find((row) => row.service === service && row.account === account)
    if (!shown) return gone
    const entries = readDetails(source.store)
    const given = entryOf(entries, item)
    const others = entries.filter((entry) => entry.service !== service || entry.account !== account)
    const itself = readAs(item, foldersOf(others), source.user, { folder: sent.folder })
    const keep = <K extends keyof Details>(field: K): Partial<Details> => {
      if (sent[field] === shown[field]) return { [field]: given[field] }
      return { [field]: sent[field] === itself[field] ? undefined : sent[field] }
    }
    // a project picked by hand stays picked, though another item's pick makes the same folder now
    const picked =
      sent.folder !== shown.folder && ![COMPUTER_FOLDER, SHARED_FOLDER].includes(sent.folder)
    saveDetails(source.store, item, {
      ...(picked ? { folder: sent.folder } : keep("folder")),
      ...keep("kind"),
      ...keep("login"),
      ...keep("name"),
      ...keep("notes"),
      ...keep("website"),
    })
    return { ok: true }
  } catch (error) {
    return unread(error)
  }
}
