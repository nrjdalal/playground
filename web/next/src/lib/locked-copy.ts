import { apiClient, readError, unwrap } from "@/lib/api/client"

export const LOCKED_COPY_KEY = ["locked-copy"] as const

export const readLockedCopy = async () => {
  const { data, error } = await unwrap(apiClient.v1["locked-copy"].$get())
  if (error) throw readError(error)
  return data
}

export type LockedCopyView = Awaited<ReturnType<typeof readLockedCopy>>

const PREFIX = "AGE-SECRET-KEY-PQ-1"

// Loaded only once a key is made or checked, since no other page needs age.
const age = () => import("age-encryption")

// A new recovery key and its public half, made in this browser.
export const makeKey = async () => {
  const { generateHybridIdentity, identityToRecipient } = await age()
  const key = await generateHybridIdentity()
  return { key, recipient: await identityToRecipient(key) }
}

// Pure: the key as a hand copies it, its fixed start and then groups of four.
export const keyGroups = (key: string) => ({
  groups: key.slice(PREFIX.length).match(/.{1,4}/g) ?? [],
  start: PREFIX,
})

// Pure: the key as typed from the paper: spaces, line breaks, dashes and small letters make no difference, and the fixed start may be left out.
export const typedKey = (typed: string) => {
  const letters = typed.toUpperCase().replace(/[^A-Z0-9]/g, "")
  const start = PREFIX.replace(/-/g, "")
  return PREFIX + (letters.startsWith(start) ? letters.slice(start.length) : letters)
}

const NO_KEY = "That is no recovery key: look for a slip in one of the groups"
const OTHER_KEY = "That is another recovery key, not the one this copy is for"

// Proves the typed key: this machine locks a copy to its public half, this browser opens that copy's header with the key and hands back the one file's own key, and the machine compares and saves. The recovery key goes into no request and no error.
export const checkKey = async (typed: string, expected: string) => {
  const { Decrypter, identityToRecipient } = await age()
  const key = typedKey(typed)
  const recipient = await identityToRecipient(key).catch(() => {
    throw new Error(NO_KEY)
  })
  if (recipient !== expected) throw new Error(OTHER_KEY)
  const locked = await unwrap(apiClient.v1["locked-copy"].lock.$post({ json: { recipient } }))
  if (locked.error) throw new Error(locked.error.message)
  const opener = new Decrypter()
  opener.addIdentity(key)
  const opened = await opener
    .decryptHeader(new TextEncoder().encode(locked.data.header))
    .catch(() => {
      throw new Error("The copy did not open with that key, so nothing was saved")
    })
  const fileKey = Array.from(opened, (byte) => byte.toString(16).padStart(2, "0")).join("")
  const proved = await unwrap(apiClient.v1["locked-copy"].prove.$post({ json: { fileKey } }))
  if (proved.error) throw new Error(proved.error.message)
  return proved.data
}
