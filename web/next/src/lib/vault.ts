import { z } from "zod"

import { apiClient, readError, unwrap } from "@/lib/api/client"
import type { LockedCopyView } from "@/lib/locked-copy"
import { messageTime } from "@/lib/time"

export const VAULT_KEY = ["vault"] as const

export const readVault = async () => {
  const { data, error } = await unwrap(apiClient.v1.vault.$get())
  if (error) throw readError(error)
  return data
}

export type VaultItem = Awaited<ReturnType<typeof readVault>>["items"][number]
export type VaultKind = VaultItem["kind"]

// One value, for the click that asks: the caller draws it or copies it, and never keeps it in a query, whose cache outlives the page.
export const revealValue = async (account: string, service: string): Promise<string> => {
  const { data, error } = await unwrap(
    apiClient.v1.vault.reveal.$post({ json: { account, service } }),
  )
  if (error) throw readError(error)
  return data.value
}

export const detailsSchema = z.object({
  folder: z.string().trim().min(1, "Name a folder").max(80, "80 letters at most"),
  kind: z.enum(["key", "login", "note"]),
  login: z.string().trim().max(200, "200 letters at most"),
  name: z.string().trim().min(1, "Give it a name").max(80, "80 letters at most"),
  notes: z.string().trim().max(4000, "4000 letters at most"),
  website: z
    .string()
    .trim()
    .max(500, "500 letters at most")
    .regex(/^(https?:\/\/[^\s/]\S*)?$/i, "Start it with https:// or http://"),
})
export type Details = z.infer<typeof detailsSchema>

export const saveDetails = async ({ account, service }: VaultItem, details: Details) => {
  const json = { account, service, ...detailsSchema.parse(details) }
  const { error } = await unwrap(apiClient.v1.vault.details.$post({ json }))
  if (error) throw readError(error)
}

export const idOf = ({ account, service }: VaultItem) => JSON.stringify([service, account])

const LAST = ["Shared", "This computer"]

// Pure: the folders with an item in them, the owner's own first.
export const foldersIn = (items: VaultItem[]): string[] =>
  [...new Set(items.map(({ folder }) => folder))].sort(
    (a, b) => LAST.indexOf(a) - LAST.indexOf(b) || a.localeCompare(b),
  )

// Pure: the items the folder, the kind and the search leave.
export const found = (
  items: VaultItem[],
  { folder, kind, search }: { folder: string | null; kind: VaultKind | "all"; search: string },
): VaultItem[] => {
  const words = search.trim().toLowerCase()
  return items
    .filter(
      (item) =>
        (folder === null || item.folder === folder) &&
        (kind === "all" || item.kind === kind) &&
        [item.name, item.login, item.website, item.folder, item.service]
          .join(" ")
          .toLowerCase()
          .includes(words),
    )
    .sort((a, b) => a.name.localeCompare(b.name))
}

// Pure: a login's API keys, or an API key's login: in one folder, the key's name starts with the login's.
export const linkedTo = (item: VaultItem, items: VaultItem[]): VaultItem[] => {
  const under = (key: VaultItem, login: VaultItem) =>
    key.kind === "key" &&
    login.kind === "login" &&
    key.folder === login.folder &&
    `${key.name.toLowerCase()} `.startsWith(`${login.name.toLowerCase()} `)
  return items.filter((other) => under(other, item) || under(item, other))
}

// Pure: the one line at the page's foot, and whether it asks for something.
export const backedUp = (
  { copy, off }: LockedCopyView,
  now: Date,
): { needs: boolean; text: string } => {
  if (!copy) return { needs: true, text: off ? "No new backup now" : "Not backed up yet" }
  if (!copy.mine) return { needs: true, text: "Another computer keeps the backup" }
  if (off || copy.movedTo) return { needs: true, text: "No new backup now" }
  if (copy.stale) return { needs: false, text: "Changed since the last backup" }
  if (!copy.sent) return { needs: false, text: "Backup not sent yet" }
  const today = new Date(copy.at).toDateString() === now.toDateString() ? "today, " : ""
  return { needs: false, text: `Backed up ${today}${messageTime(copy.at, now)}` }
}
