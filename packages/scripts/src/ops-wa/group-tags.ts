import { stat } from "node:fs/promises"
import { join } from "node:path"

import { type GroupInfo, memberOf } from "./shared-group"

const FILE = "wa/group-names.json"
const WORD = String.raw`[\p{L}\p{M}\p{N}]+(?:[._-][\p{L}\p{M}\p{N}]+)*`
// every @word, but for one right after a letter, a digit or one of . _ + - /, as an email address's and a link's are
const TAG = new RegExp(String.raw`(?<![\p{L}\p{M}\p{N}._+/-])@(${WORD})`, "gu")
const NAME = new RegExp(`^${WORD}$`, "u")
const keyOf = (name: string) => name.normalize("NFC").toLowerCase()
// a tag typed as a number shows none of it
const shown = (names: string[]) =>
  names.map((name) => `@${name.replace(/\d{5,}/g, "...")}`).join(", ")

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
  const held: unknown = await Bun.file(path)
    .json()
    .catch(() => undefined)
  const entries = Object.entries(held && typeof held === "object" ? held : { "": "" })
  const names = new Map(entries.map(([name, number]) => [keyOf(name), number as string]))
  if (
    names.size !== entries.length ||
    entries.some(([name, number]) => !NAME.test(name) || !/^\+[1-9]\d{7,14}$/.test(String(number)))
  )
    throw new Error(
      `${FILE} does not read as short names, each once, with a number in E.164, so nothing went`,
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
