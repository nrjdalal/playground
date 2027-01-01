import { readFileSync } from "node:fs"

import { z } from "zod"

import { absent, detailsFile, type ItemName, saveItem } from "./secret-store"

// What the Vault app knows of an item beside its value: one file next to the store, whose reader is this user alone, and never a setting, since settings sync in plain text. It holds only what was picked by hand, so an item with no entry still reads well from its stored name.

const ENVIRONMENTS = ["production", "preview", "development"] as const
type Environment = (typeof ENVIRONMENTS)[number]

export const NAME_MAX = 80
const line = (most: number) =>
  z
    .string()
    .trim()
    .max(most)
    .regex(/^[^\r\n]*$/)

export const DETAILS = z.strictObject({
  folder: line(80).min(1),
  kind: z.enum(["key", "login", "note"]),
  login: line(200),
  name: line(NAME_MAX).min(1),
  notes: z.string().trim().max(4000),
  // opened by a click, so nothing but a web address ever gets in, by the form or by hand
  website: line(500).regex(/^(https?:\/\/[^\s/].*)?$/i),
})
export type Details = z.infer<typeof DETAILS>

const ENTRY = DETAILS.partial().extend({ account: z.string(), service: z.string() })
export type Entry = z.infer<typeof ENTRY>
const FILE = z.strictObject({ items: z.array(ENTRY), version: z.literal(1) })

// Pure: the row an item sits in, by its stored name: two names that differ in the environment's word alone are one row.
export const rowOf = (service: string): { environment: Environment | null; service: string } => {
  const words = service.split("-")
  const named = (word: string) => ENVIRONMENTS.find((environment) => environment === word)
  const at = words.findLastIndex(named)
  return at < 1 || words.length < 3 || words[1] === "login" || words[1] === "note"
    ? { environment: null, service }
    : { environment: named(words[at]!)!, service: words.toSpliced(at, 1).join("-") }
}

// Every entry, or thrown when the file is there and does not read, so a damaged one is never taken as empty and written over.
export const readDetails = (store: string): Entry[] => {
  const file = detailsFile(store)
  let text: string
  try {
    text = readFileSync(file, "utf8")
  } catch (error) {
    if (absent(error)) return []
    throw error
  }
  try {
    return FILE.parse(JSON.parse(text)).items
  } catch {
    throw new Error(`${file} does not read: mend it, or move it away to start with none`)
  }
}

// What was picked for a row, by the row's own name: a stored item asks by rowOf's.
export const entryOf = (entries: Entry[], { account, service }: ItemName): Partial<Details> => {
  const found = entries.find((entry) => entry.service === service && entry.account === account)
  if (!found) return {}
  const { account: _account, service: _service, ...details } = found
  return details
}

// The row's entry in place of the one it had, or none when nothing is left in it; the whole file is written beside its place and swapped in.
export const saveDetails = (
  store: string,
  { account, service }: ItemName,
  details: Partial<Details>,
) => {
  const others = readDetails(store).filter(
    (entry) => entry.service !== service || entry.account !== account,
  )
  const entry = ENTRY.parse({ account, service, ...details })
  const items = Object.values(details).some((value) => value !== undefined)
    ? [...others, entry]
    : others
  saveItem(detailsFile(store), `${JSON.stringify({ items, version: 1 }, null, 2)}\n`)
}
