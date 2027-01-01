import { createHash } from "node:crypto"
import { join } from "node:path"

import { ownFolder, OWNER_WINDOW_MS, readOwn, writeOwn } from "./habits"
import { within } from "./media"

// The groups that hold both ops-wa's number and the owner's, where wa send --group posts a text, a quoted answer or a file and wa photo --group sets the picture. No line here names a group, a member or a number.

// A group as WhatsApp lists it to a member: its members by number or LID, the number beside a LID where WhatsApp gives it, and who created it, by LID, by number or not at all.
export type GroupInfo = {
  id: string
  owner?: string
  ownerPn?: string
  participants: { admin?: string | null; id: string; phoneNumber?: string | null }[]
  subject?: string
}

// Pure: the member a group lists with this number, by the number or beside a LID.
export const memberOf = (group: GroupInfo, e164: string) => {
  const jid = `${e164.replace(/\D/g, "")}@s.whatsapp.net`
  return group.participants.find((p) => p.id === jid || p.phoneNumber === jid)
}

// Pure: whether the member with this number created the group; undefined when WhatsApp gives no creator, or one by an id of another kind than it gives that member by.
export const createdBy = (group: GroupInfo, e164: string): boolean | undefined => {
  const kind = (id: string) => id.split("@")[1]
  const ids = [`${e164.replace(/\D/g, "")}@s.whatsapp.net`, memberOf(group, e164)?.id ?? ""]
  const creator = [group.owner, group.ownerPn].filter((id) => id !== undefined)
  if (creator.some((id) => ids.includes(id))) return true
  return creator.some((id) => ids.some((one) => kind(one) === kind(id))) ? false : undefined
}

// Pure: the groups the owner's number is in, of those ops-wa's own number is in; a member list that does not show that number counts as one without it.
export const sharedGroups = (groups: GroupInfo[], owner: string): GroupInfo[] =>
  groups.filter((g) => memberOf(g, owner))

const LIST_MS = 10_000
const LIST_KEPT_MS = 5 * 60_000
const LIST_SKIP_MS = 10_000
// The list of groups as a message needs it, asked of WhatsApp once in 5 minutes at most and again after changed, and not for 10 seconds after a look that failed, which gives undefined.
export const groupList = (now: () => number, fetch: () => Promise<Record<string, GroupInfo>>) => {
  let last: { at: number; groups?: GroupInfo[] } | undefined
  return {
    changed: () => void (last = undefined),
    groups: async () => {
      if (last && now() - last.at < (last.groups ? LIST_KEPT_MS : LIST_SKIP_MS)) return last.groups
      const mine: { at: number; groups?: GroupInfo[] } = { at: now() }
      last = mine
      const groups = await within(LIST_MS, fetch()).catch(() => undefined)
      mine.groups = groups && Object.values(groups)
      return mine.groups
    },
  }
}

export const UNKNOWN =
  "WhatsApp gave no answer, so the text may be in the group: look there; ops-wa refuses the same words for 24 hours"
export const UNKNOWN_FILE =
  "WhatsApp gave no answer, so the file may be in the group: look there; ops-wa refuses the same file with the same words for 24 hours"
export const UNKNOWN_DELETE =
  "WhatsApp gave no answer, so the message may be gone: look at the group"
export const UNKNOWN_EDIT = "WhatsApp gave no answer, so the edit may have gone: look at the group"

// group-own.json, the sender's chain's: each of our posts in a group for 24 hours, by its id, its group, its time and its kind, with its words as typed, which a quote shows, each tag a short name and never a number, for a file its path and a hash of its bytes, which an edit of its caption needs again, and the message it quotes. An older post leaves with the next change.
export type Post = {
  at: number
  file?: { hash: string; path: string }
  group: string
  id: string
  kind: "audio" | "document" | "image" | "text" | "video"
  quote?: string
  text?: string
}
const postsFile = (dir: string) => join(dir, "group-own.json")
export const groupPosts = async (io: { dir: string; now: () => number }): Promise<Post[]> =>
  ((await readOwn<{ posts?: Post[] }>(postsFile(io.dir), {})).posts ?? []).filter(
    (post) => io.now() - post.at < OWNER_WINDOW_MS,
  )
export const keepPosts = async (dir: string, posts: Post[]) => {
  await ownFolder(dir)
  await writeOwn(postsFile(dir), { posts })
}
export const hashOf = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")

// group-texts.json, the sender's chain's: a hash of each text, and of the file it goes with, with the group it is claimed for, and when, written before the text goes, so a second call after a lost answer posts nothing. With again, words that may be claimed already are claimed with no refusal, as a deleted post's last ones are.
export async function claimText(
  io: { dir: string; now: () => number },
  group: string,
  text: string,
  // what goes beside the text, a file by its hash, so a short answer can go to two messages
  { again, file, quote }: { again?: true; file?: string; quote?: string } = {},
) {
  const path = join(io.dir, "group-texts.json")
  const now = io.now()
  const hash = createHash("sha256")
    .update(`${group}\n${text}`)
    .update(file ? `\n${file}` : "")
    .update(quote ? `\n${quote}` : "")
    .digest("hex")
  // no file is no text yet; one that does not read could hold these words, so nothing goes
  const { texts } = (await Bun.file(path)
    .json()
    .catch((error: { code?: string }) => {
      if (error.code === "ENOENT") return { texts: {} }
      throw new Error("ops-wa cannot read which texts it sent to the group, so it sends nothing")
    })) as { texts: Record<string, number> }
  const kept = Object.fromEntries(
    Object.entries(texts).filter(([, at]) => now - at < OWNER_WINDOW_MS),
  )
  if (kept[hash] && again) return
  if (kept[hash])
    throw new Error(
      `${file ? "this file with these words" : "these words"} went to the group, or may have, at ${new Date(kept[hash]).toISOString()}: look there; ops-wa refuses the same ${file ? "file with the same words" : "words"} for 24 hours`,
    )
  await ownFolder(io.dir)
  await writeOwn(path, { texts: { ...kept, [hash]: now } })
}

// Pure: what a failed picture call says: WhatsApp's own refusal carries its code as a number, 401 and 403 for a number that may not; an error with no code can come after the picture went.
export const pictureRefusal = (error: unknown): string => {
  const code = (error as { data?: unknown } | undefined)?.data
  if (code === 401 || code === 403)
    return "WhatsApp lets only an admin of the group set its picture, and ops-wa's number is not one"
  if (typeof code === "number") return `WhatsApp refused the picture (code ${code})`
  return "WhatsApp gave no answer, so the picture may be set: look at the group"
}
