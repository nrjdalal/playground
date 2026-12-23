import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { hideSecrets } from "@packages/settings"

import { writeAtomic } from "../write-atomic"
import { OWNER_WINDOW_MS } from "./habits"

// One line of ops-wa's chat record, chat.jsonl: every message and update between ops-wa and the owner, as the WhatsApp panel's chat route reads it field for field (its schema in api/hono), so the panel draws the chat as the phone shows it; a file is kept by its kind, name and size, never its bytes.
type Base = { at: string; from: "owner" | "playground"; id: string }
export type ChatLine = Base &
  (
    | { kind: "delete"; of: string }
    | { kind: "edit"; of: string; text: string }
    | {
        caption?: string
        file: { kind: "image" | "pdf" | "video" | "voice"; name: string; size: number }
        kind: "file"
      }
    | { kind: "location"; latitude: number; longitude: number; name?: string }
    | { kind: "pin"; of: string; on: boolean }
    | { kind: "poll"; name: string; selectableCount: 0 | 1; values: string[] }
    | { kind: "react"; of: string; text: string }
    | { kind: "receipt"; of: string; status: "delivered" | "read" }
    | { kind: "text"; quote?: { id: string; text: string }; text: string }
    | { kind: "vote"; of: string; values: string[] }
  )

// The record keeps the owner's 24 hours, the span messages.json keeps the owner's words for (ADR 0037), so no word stays longer than a day.
export const CHAT_KEEP_MS = OWNER_WINDOW_MS

export const chatFile = (dir: string) => join(dir, "chat.jsonl")

// Every string in a line, a key's value or a list's item, with each secret shape in it hidden, so no token, key or password reaches the record whoever wrote it, the owner included.
const hidden = (value: unknown): unknown =>
  typeof value === "string"
    ? hideSecrets(value)
    : Array.isArray(value)
      ? value.map(hidden)
      : value && typeof value === "object"
        ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, hidden(item)]))
        : value

// The fields each kind keeps beside at, from, id and kind; any other a caller hands in, a file's bytes or a thumbnail among them, is left out.
const KEYS: { [K in ChatLine["kind"]]: string[] } = {
  delete: ["of"],
  edit: ["of", "text"],
  file: ["caption"],
  location: ["latitude", "longitude", "name"],
  pin: ["of", "on"],
  poll: ["name", "selectableCount", "values"],
  react: ["of", "text"],
  receipt: ["of", "status"],
  text: ["text"],
  vote: ["of", "values"],
}

const shapeOf = (line: ChatLine): ChatLine => {
  const kept: Record<string, unknown> = {
    at: line.at,
    from: line.from,
    id: line.id,
    kind: line.kind,
  }
  for (const key of KEYS[line.kind]) {
    const value = (line as Record<string, unknown>)[key]
    if (value !== undefined) kept[key] = value
  }
  if (line.kind === "file")
    kept.file = { kind: line.file.kind, name: line.file.name, size: line.file.size }
  if (line.kind === "text" && line.quote) kept.quote = { id: line.quote.id, text: line.quote.text }
  return hidden(kept) as ChatLine
}

// The record's text, empty while it is missing.
const readText = (path: string) => readFile(path, "utf8").catch(() => "")

// Each line that parses as one record line; a torn or foreign one is skipped, so it never hides the rest.
const linesOf = async (path: string, read = readText): Promise<ChatLine[]> =>
  (await read(path)).split("\n").flatMap((text) => {
    try {
      const line = JSON.parse(text) as ChatLine
      return typeof line?.at === "string" && !Number.isNaN(Date.parse(line.at)) ? [line] : []
    } catch {
      return []
    }
  })

// The send and receive paths both write, so writes to one record run one after another, each whole (writeAtomic's 600) and each dropping the lines a day old; a line already there with the same id and kind is not written twice, so a message that arrives again after a reconnect stays one line.
const queues = new Map<string, Promise<unknown>>()
// the writes of each record not yet settled, so a write that hangs holds a count and never a growing queue: past QUEUE_MAX a line is refused, and a refused line is only a missing line in the record
const pending = new Map<string, number>()
export const QUEUE_MAX = 200

export function writeChat(
  dir: string,
  line: ChatLine,
  now = Date.now(),
  write: (path: string, text: string) => Promise<unknown> = writeAtomic,
  max = QUEUE_MAX,
): Promise<void> {
  const path = chatFile(dir)
  const waiting = pending.get(path) ?? 0
  if (waiting >= max)
    return Promise.reject(
      Object.assign(new Error("the chat record's queue is full"), { code: "EQUEUE" }),
    )
  pending.set(path, waiting + 1)
  const run = (queues.get(path) ?? Promise.resolve()).then(async () => {
    const all = await linesOf(path)
    if (all.some((old) => old.id === line.id && old.kind === line.kind)) return
    const kept = all.filter((old) => now - Date.parse(old.at) < CHAT_KEEP_MS)
    await write(path, [...kept, shapeOf(line)].map((l) => `${JSON.stringify(l)}\n`).join(""))
  })
  const settled = run.then(
    () => {},
    () => {},
  )
  void settled.then(() => pending.set(path, (pending.get(path) ?? 1) - 1))
  queues.set(path, settled)
  return run
}

// The record's lines after since and inside the last 24 hours, oldest first, so no word shows past its day while the file waits for its next write; it parses the file and nothing else. A caller's read (the dashboard's checked open) takes the file's place, its refusal thrown on.
export async function readChat(
  dir: string,
  since: string,
  now = Date.now(),
  read = readText,
): Promise<ChatLine[]> {
  const after = Math.max(Date.parse(since), now - CHAT_KEEP_MS)
  return (await linesOf(chatFile(dir), read))
    .filter((line) => Date.parse(line.at) > after)
    .toSorted((a, b) => Date.parse(a.at) - Date.parse(b.at))
}
