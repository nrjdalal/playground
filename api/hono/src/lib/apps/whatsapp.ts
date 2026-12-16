import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { z } from "zod"

import { currentSource, type DashboardSource } from "../dashboard/fixture"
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

// The chat a stack shows: a fixture stack reads its fixture's made-up record, and any other stack an empty chat, since this machine's record is read by ops-wa's own reader alone.
export async function readChat(
  since?: string,
  source: DashboardSource = currentSource(),
  dir: () => string = dataDir,
): Promise<Chat> {
  if (source.kind !== "fixture") return { lines: [] }
  const text = await readFile(join(dir(), "whatsapp", "chat.jsonl"), "utf8").catch(() => "")
  return { lines: chatOf(text, since) }
}
