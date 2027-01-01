import { stat } from "node:fs/promises"
import { join } from "node:path"

import { type GroupInfo, memberOf } from "./shared-group"
import { captionOf, mediaOf, type Part, textOf } from "./text"

const FILE = "wa/group-names.json"
const WORD = String.raw`[\p{L}\p{M}\p{N}]+(?:[._-][\p{L}\p{M}\p{N}]+)*`
// every @word, but for one right after a letter, a digit or one of . + - /, or after a word's _, as an email address's and a link's are; the _ that opens WhatsApp's italics stops none, nor does the invisible mark (U+FE0F) that ends many an emoji
const TAG = new RegExp(
  String.raw`(?<![\p{L}\p{N}.+/-]\p{M}*)(?<![\p{L}\p{N}.+/-]\p{M}*_+)@(\+?${WORD})`,
  "gu",
)
const NAME = new RegExp(`^${WORD}$`, "u")
const keyOf = (name: string) => name.normalize("NFC").toLowerCase()
// a name with 5 digits or more could be a number, so the file holds none and no line shows one
const numeric = (name: string) => name.replace(/\P{N}/gu, "").length >= 5
const shown = (names: string[]) =>
  names.map((name) => `@${numeric(name) ? "..." : name}`).join(", ")

// group-names.json, the dispatcher's to fill: each short name's number in E.164, read for a text that tags someone alone. No error here shows what it holds.
async function namesOf(data: string): Promise<Map<string, string>> {
  const path = join(data, FILE)
  const mode = await stat(path).then(
    (file) => file.mode,
    () => undefined,
  )
  if (mode === undefined)
    throw new Error(`there is no ${FILE} that ops-wa can read, so nothing went`)
  if (mode & 0o077)
    throw new Error(`others on this machine can read ${FILE}, so nothing went: give it mode 600`)
  const written = await Bun.file(path)
    .text()
    .catch(() => "")
  const held: unknown = (() => {
    try {
      return JSON.parse(written)
    } catch {
      return undefined
    }
  })()
  // JSON keeps the last of two equal names, so the names are counted as written
  const keys = written.match(/"(?:[^"\\]|\\.)*"\s*:/g) ?? []
  const entries = Object.entries(held && typeof held === "object" ? held : { "": "" })
  const names = new Map(entries.map(([name, number]) => [keyOf(name), number as string]))
  if (
    names.size !== keys.length ||
    entries.some(([name]) => !NAME.test(name) || numeric(name)) ||
    entries.some(([, number]) => !/^\+[1-9]\d{7,14}$/.test(String(number)))
  )
    throw new Error(
      `${FILE} does not read as short names, each once and with fewer than 5 digits, with a number in E.164, so nothing went`,
    )
  return names
}

// A text for the group with each @name as WhatsApp's own mention: the id the group lists that member by, in mentions, and that id's part before its @ in the text. A name it cannot place refuses the whole text.
export async function tagged(data: string, text: string, group: GroupInfo) {
  const tags = [...new Set([...text.matchAll(TAG)].map(([, name]) => keyOf(name!)))]
  if (tags.length === 0) return { tags, text }
  const names = await namesOf(data)
  const unknown = tags.filter((tag) => !names.has(tag))
  if (unknown.length > 0)
    throw new Error(`${FILE} does not hold ${shown(unknown)}, so nothing went`)
  const ids = new Map(tags.map((tag) => [tag, memberOf(group, names.get(tag)!)?.id]))
  const absent = tags.filter((tag) => !ids.get(tag))
  if (absent.length > 0)
    throw new Error(`the group's member list does not show ${shown(absent)}, so nothing went`)
  return {
    mentions: [...new Set(ids.values())] as string[],
    tags,
    text: text.replace(TAG, (_, name: string) => `@${ids.get(keyOf(name))!.split("@")[0]}`),
  }
}

const TEXT_MAX = 2_000
const ID_MAX = 64
// an id without its device
const bare = (id: unknown) => String(id).replace(/:\d+(?=@)/, "")
type Heard = {
  context: { mentionedJid?: unknown; participant?: unknown; stanzaId?: unknown }
  ours: string[]
  quotes: boolean
}

// Pure: whether a group message, unwrapped, tags ops-wa's own number or quotes one of its messages, by the number or its LID; undefined when it does neither.
export const toUs = (
  message: Record<string, unknown>,
  me: { id?: string; lid?: string } | null | undefined,
): Heard | undefined => {
  const ours = [me?.id, me?.lid].filter(Boolean).map(bare)
  const context = Object.values(message)
    .map((part) => (part as Part)?.contextInfo as Heard["context"] | undefined)
    .find(Boolean)
  if (!context) return undefined
  const quotes = ours.includes(bare(context.participant))
  const tags =
    Array.isArray(context.mentionedJid) &&
    context.mentionedJid.some((id) => ours.includes(bare(id)))
  return quotes || tags ? { context, ours, quotes } : undefined
}

// That message as the dispatcher reads it: the sender's short name, its id, its text with each tag as a name, a file by its kind, and the id alone of the message of ours it quotes, with no number; undefined for a sender group-names.json does not name, so only people the owner knows put words in front of the dispatcher.
export async function heard(
  data: string,
  group: GroupInfo,
  message: Record<string, unknown>,
  { context, ours, quotes }: Heard,
  key: { id?: string | null; participant?: string | null; participantAlt?: string | null },
) {
  const names = [...(await namesOf(data).catch(() => new Map<string, string>()))]
  const nameOf = (ids: string[]) => {
    const member = group.participants.find(
      (p) => ids.includes(p.id) || ids.includes(p.phoneNumber ?? ""),
    )
    const all = [...ids, member?.id, member?.phoneNumber]
    return names.find(([, e164]) => all.includes(`${e164.slice(1)}@s.whatsapp.net`))?.[0]
  }
  const from = nameOf([bare(key.participant), bare(key.participantAlt)])
  if (!from) return undefined
  const text = (textOf(message) ?? captionOf(message))?.replace(/@(\d{5,})/g, (_, digits) => {
    const ids = [`${digits}@lid`, `${digits}@s.whatsapp.net`]
    return `@${ids.some((id) => ours.includes(id)) ? "factory" : (nameOf(ids) ?? "someone")}`
  })
  const holds = mediaOf(message) ?? (text ? undefined : "a kind ops-wa does not read")
  return {
    ...(text && text.length > TEXT_MAX && { cut: text.length - TEXT_MAX }),
    from,
    ...(holds && { holds }),
    id: String(key.id).slice(0, ID_MAX),
    ...(quotes && { quotes: String(context.stanzaId).slice(0, ID_MAX) }),
    ...(text && { text: text.slice(0, TEXT_MAX) }),
  }
}
