import { type ApiError, apiClient, readError, unwrap } from "@/lib/api/client"

export const LOCKED_COPY_KEY = ["locked-copy"] as const

export const readLockedCopy = async () => {
  const { data, error } = await unwrap(apiClient.v1["locked-copy"].$get())
  if (error) throw readError(error)
  return data
}

export type LockedCopyView = Awaited<ReturnType<typeof readLockedCopy>>

// Pure: the section from the moment a copy is saved, so the copy before it stands no longer, even when the next read fails.
export const justSaved =
  (recipient: string, now: Date) =>
  (view: LockedCopyView | undefined): LockedCopyView | undefined => {
    const at = now.toISOString()
    const copy = { at, movedTo: null, provedAt: at, recipient, sent: false, stale: false }
    return view && { ...view, copy: { ...copy, mine: true } }
  }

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

const KEY_FILE = "playground-recovery-key.txt"

// Pure: the key as a file, made in this browser alone: age reads it as it is, since it skips each line that starts with #.
export const keyFile = (key: string, computer: string, now: Date) => {
  const made = now.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })
  const text = `# Your Playground recovery key, made ${made} on ${computer}
# To open a copy, in a clone of your settings repo with age 1.3 or newer: age -d -i ../${KEY_FILE} docs/locked-copy.md
${key}
`
  return { name: KEY_FILE, text }
}

// Pure: the key as typed or pasted, its whole file too: spaces, line breaks, dashes and small letters make no difference, and the fixed start may be left out.
export const typedKey = (typed: string) => {
  const letters = typed.toUpperCase().replace(/[^A-Z0-9]/g, "")
  const start = PREFIX.replace(/-/g, "")
  const at = letters.lastIndexOf(start)
  return PREFIX + (at < 0 ? letters : letters.slice(at + start.length))
}

const NO_KEY = "That is no recovery key: look for a slip in one of the groups"
const OTHER_KEY = "That is another recovery key, not the one this copy is for"

const NO_ANSWER =
  "No answer came back. The copy may be saved: keep every recovery key and press Check again."

// The API's own words, or those for an answer that was lost, since the copy may be saved by then, in this check or in the one before.
const refused = ({ code, message }: ApiError) => {
  const lost = code === "NETWORK_ERROR" || code === "UNKNOWN_ERROR"
  return readError({ code, message: lost ? NO_ANSWER : message })
}

// Proves the typed key: this machine locks a copy to its public half, this browser opens that copy's header with the key and hands back the one file's own key, and the machine compares and saves. The recovery key goes into no request and no error.
export const checkKey = async (typed: string, expected: string) => {
  const { Decrypter, identityToRecipient } = await age()
  const key = typedKey(typed)
  const recipient = await identityToRecipient(key).catch(() => {
    throw new Error(NO_KEY)
  })
  if (recipient !== expected) throw new Error(OTHER_KEY)
  const locked = await unwrap(apiClient.v1["locked-copy"].lock.$post({ json: { recipient } }))
  if (locked.error) throw refused(locked.error)
  const opener = new Decrypter()
  opener.addIdentity(key)
  const opened = await opener
    .decryptHeader(new TextEncoder().encode(locked.data.header))
    .catch(() => {
      throw new Error("The copy did not open with that key, so nothing was saved")
    })
  const fileKey = Array.from(opened, (byte) => byte.toString(16).padStart(2, "0")).join("")
  const json = { fileKey, id: locked.data.id }
  const proved = await unwrap(apiClient.v1["locked-copy"].prove.$post({ json }))
  if (proved.error) throw refused(proved.error)
  return proved.data
}
