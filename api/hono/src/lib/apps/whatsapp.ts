import { constants } from "node:fs"
import { lstat, open } from "node:fs/promises"
import { join } from "node:path"

import { readChat as readRecord } from "@packages/scripts/ops-wa/chat"
import { mediaDir, outboxDir } from "@packages/scripts/ops-wa/folders"
import { z } from "zod"

import { contentType, isOwnFolder, sniff } from "../dashboard/attachments"
import { currentSource, type DashboardSource } from "../dashboard/fixture"
import { ApiError } from "../error"
import { dataDir } from "../sessions/paths"

const at = z.iso.datetime({ offset: true })
const id = z.string().min(1).max(200)
// Who sent it: the owner, from their phone, or Playground, ops-wa's own number.
const base = { at, from: z.enum(["owner", "playground"]), id }

// One line of ops-wa's chat record, chat.jsonl in its folder: a message or an update between ops-wa and the owner's number, by its WhatsApp id, time and sender, its content kept as WhatsApp's shape without bytes, a file by its kind, name and size alone.
export const chatLineSchema = z.discriminatedUnion("kind", [
  z.object({ ...base, kind: z.literal("delete"), of: id }),
  z.object({ ...base, kind: z.literal("edit"), of: id, text: z.string() }),
  z.object({
    ...base,
    caption: z.string().optional(),
    file: z.object({
      kind: z.enum(["image", "pdf", "video", "voice"]),
      name: z.string().min(1).max(255),
      size: z.number().int().nonnegative(),
    }),
    kind: z.literal("file"),
  }),
  z.object({
    ...base,
    kind: z.literal("location"),
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
    name: z.string().optional(),
  }),
  z.object({ ...base, kind: z.literal("pin"), of: id, on: z.boolean() }),
  z.object({
    ...base,
    kind: z.literal("poll"),
    name: z.string(),
    selectableCount: z.union([z.literal(0), z.literal(1)]),
    values: z.array(z.string()).min(1),
  }),
  z.object({ ...base, kind: z.literal("react"), of: id, text: z.string() }),
  z.object({
    ...base,
    kind: z.literal("receipt"),
    of: id,
    status: z.enum(["delivered", "read"]),
  }),
  z.object({
    ...base,
    kind: z.literal("text"),
    quote: z.object({ id, text: z.string() }).optional(),
    text: z.string(),
  }),
  z.object({ ...base, kind: z.literal("vote"), of: id, values: z.array(z.string()) }),
])

export type ChatLine = z.infer<typeof chatLineSchema>

export const chatSchema = z.object({ lines: z.array(chatLineSchema) })

export type Chat = z.infer<typeof chatSchema>

// The record's lines after since, oldest first; a line that does not read is left out, so one bad line never hides the chat.
export function chatOf(text: string, since?: string): ChatLine[] {
  const after = since ? Date.parse(since) : Number.NEGATIVE_INFINITY
  return text
    .split("\n")
    .flatMap((raw) => {
      if (!raw.trim()) return []
      try {
        const line = chatLineSchema.safeParse(JSON.parse(raw))
        return line.success && Date.parse(line.data.at) > after ? [line.data] : []
      } catch {
        return []
      }
    })
    .toSorted((a, b) => Date.parse(a.at) - Date.parse(b.at))
}

// Read-only, never following a symlink, and never waiting on a FIFO's writer.
const READ_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK

// ops-wa's record, through one handle checked after it opens: a regular file of this user's alone, mode 600, with one link, so a swapped-in symlink, FIFO, hard link or wider file is refused before a byte is read; a missing record is no chat yet.
export const openRecord =
  (uid = process.getuid?.()) =>
  async (path: string): Promise<string> => {
    const refused = new ApiError(
      409,
      "CONFLICT",
      "ops-wa's chat record is not a regular file of this user's alone with mode 600, so it is not read",
    )
    const handle = await open(path, READ_FLAGS).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null
      throw refused
    })
    if (!handle) return ""
    try {
      const info = await handle.stat()
      if (!info.isFile() || info.uid !== uid || (info.mode & 0o777) !== 0o600 || info.nlink !== 1)
        throw refused
      return await handle.readFile("utf8")
    } finally {
      await handle.close()
    }
  }

// The chat a stack shows: a fixture stack reads its fixture's made-up record, a stack that reads this machine ops-wa's own record through ops-wa's reader and openRecord, and any other an empty chat.
export async function readChat(
  since?: string,
  source: DashboardSource = currentSource(),
  dir: () => string = dataDir,
  read = openRecord(),
): Promise<Chat> {
  if (source.kind === "fixture") {
    const text = await Bun.file(join(dir(), "whatsapp", "chat.jsonl"))
      .text()
      .catch(() => "")
    return { lines: chatOf(text, since) }
  }
  if (source.kind !== "live") return { lines: [] }
  const lines = await readRecord(
    join(dir(), "whatsapp"),
    since ?? new Date(0).toISOString(),
    Date.now(),
    read,
  )
  return {
    lines: lines.flatMap((line) => {
      const parsed = chatLineSchema.safeParse(line)
      return parsed.success ? [parsed.data] : []
    }),
  }
}

// A file name the record gives: any bare name, with no slash, backslash, NUL or leading dot, an image's or a PDF's by its extension, since a session names its own outbox files.
const FILE_NAME = /^[^./\\\0][^/\\\0]{0,254}\.(?:gif|jpe?g|pdf|png|webp)$/i

export type ChatFile = { bytes: Uint8Array<ArrayBuffer>; type: string }

// A file the chat names, from ops-wa's media and outbox folders alone, by the attachments' own checks: a folder this user owns, a regular file with one link opened with O_NOFOLLOW and checked again, and its bytes, never its name, deciding it is an image or a PDF; null for anything else.
export async function readChatFile(
  name: string,
  source: DashboardSource = currentSource(),
  dir: () => string = dataDir,
  uid = process.getuid?.(),
): Promise<ChatFile | null> {
  if (!FILE_NAME.test(name) || (source.kind !== "fixture" && source.kind !== "live")) return null
  for (const folder of [mediaDir(dir()), outboxDir(dir())]) {
    const path = join(folder, name)
    if (!(await isOwnFolder(folder))) continue
    const found = await lstat(path).catch(() => null)
    if (!found?.isFile() || found.nlink !== 1) continue
    const handle = await open(path, READ_FLAGS).catch(() => null)
    if (!handle) continue
    try {
      const info = await handle.stat()
      if (!info.isFile() || info.nlink !== 1 || info.uid !== uid) continue
      const bytes = Uint8Array.from(await handle.readFile())
      const kind = sniff(bytes, name)
      if (!kind || !["gif", "jpg", "pdf", "png", "webp"].includes(kind)) return null
      return { bytes, type: contentType(`file.${kind}`) }
    } finally {
      await handle.close()
    }
  }
  return null
}
