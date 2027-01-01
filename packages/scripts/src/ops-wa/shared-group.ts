import { createHash } from "node:crypto"
import { join } from "node:path"

import { ownFolder, OWNER_WINDOW_MS, writeOwn } from "./habits"

// The one group that holds both ops-wa's number and the owner's, where wa send --group posts a text and wa photo --group sets the picture. No line here names the group, a member or a number.

// A group as WhatsApp lists it to a member: its members by number or LID, the number beside a LID where WhatsApp gives it.
export type GroupInfo = {
  id: string
  participants: { id: string; phoneNumber?: string | null }[]
}

// Pure: the member a group lists with this number, by the number or beside a LID.
export const memberOf = (group: GroupInfo, e164: string) => {
  const jid = `${e164.replace(/\D/g, "")}@s.whatsapp.net`
  return group.participants.find((p) => p.id === jid || p.phoneNumber === jid)
}

// Pure: the one group the owner's number is in, of those ops-wa's own number is in; a member list that does not show that number counts as one without it.
export const sharedGroup = (groups: GroupInfo[], owner: string): GroupInfo => {
  const [group, ...more] = groups.filter((g) => memberOf(g, owner))
  if (!group) throw new Error("ops-wa sees no group that holds its own number and the owner's")
  if (more.length > 0)
    throw new Error(
      "more than one group holds ops-wa's number and the owner's, so it cannot tell which one to use",
    )
  return group
}

export const UNKNOWN =
  "WhatsApp gave no answer, so the text may be in the group: look there; ops-wa refuses the same words for 24 hours"

// group-texts.json, the sender's chain's: a hash of each text claimed for the group and when, written before the text goes, so a second call after a lost answer posts nothing.
export async function claimText(io: { dir: string; now: () => number }, text: string) {
  const file = join(io.dir, "group-texts.json")
  const now = io.now()
  const hash = createHash("sha256").update(text).digest("hex")
  // no file is no text yet; one that does not read could hold these words, so nothing goes
  const { texts } = (await Bun.file(file)
    .json()
    .catch((error: { code?: string }) => {
      if (error.code === "ENOENT") return { texts: {} }
      throw new Error("ops-wa cannot read which texts it sent to the group, so it sends nothing")
    })) as { texts: Record<string, number> }
  const kept = Object.fromEntries(
    Object.entries(texts).filter(([, at]) => now - at < OWNER_WINDOW_MS),
  )
  if (kept[hash])
    throw new Error(
      `these words went to the group, or may have, at ${new Date(kept[hash]).toISOString()}: look there; ops-wa refuses the same words for 24 hours`,
    )
  await ownFolder(io.dir)
  await writeOwn(file, { texts: { ...kept, [hash]: now } })
}

// Pure: what a failed picture call says: WhatsApp's own refusal carries its code as a number, 401 and 403 for a number that may not; an error with no code can come after the picture went.
export const pictureRefusal = (error: unknown): string => {
  const code = (error as { data?: unknown } | undefined)?.data
  if (code === 401 || code === 403)
    return "WhatsApp lets only an admin of the group set its picture, and ops-wa's number is not one"
  if (typeof code === "number") return `WhatsApp refused the picture (code ${code})`
  return "WhatsApp gave no answer, so the picture may be set: look at the group"
}
