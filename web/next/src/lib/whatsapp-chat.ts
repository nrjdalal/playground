import type { ChatLine } from "@api/hono"

import { apiClient, readError, unwrap } from "@/lib/api/client"

export const WHATSAPP_QUERY_KEY = ["apps", "whatsapp", "chat"] as const

// The pane reads the chat again every 2 seconds while it is open, 30 reads a minute.
export const WHATSAPP_POLL_MS = 2000

export async function fetchChat() {
  const { data, error } = await unwrap(apiClient.v1.apps.whatsapp.chat.$get({ query: {} }))
  if (error) throw readError(error)
  return data
}

type Sender = ChatLine["from"]

export type FileInfo = Extract<ChatLine, { kind: "file" }>["file"]

type Message = Extract<ChatLine, { kind: "file" | "location" | "poll" | "text" }>

export type PollOption = { mine: boolean; value: string; votes: number }

// What one bubble draws, every update to its message folded in.
export type Bubble = {
  at: string
  body:
    | { kind: "deleted" }
    | { caption?: string; file: FileInfo; kind: "file" }
    | { kind: "location"; latitude: number; longitude: number; name?: string }
    | { kind: "poll"; name: string; options: PollOption[]; selectableCount: 0 | 1 }
    | { kind: "text"; quote?: { from?: Sender; id: string; text: string }; text: string }
  edited: boolean
  from: Sender
  id: string
  reactions: string[]
  receipt: "delivered" | "read" | null
}

// A message's own body, before any update to it.
function bodyOf(line: Message): Bubble["body"] {
  switch (line.kind) {
    case "file":
      return line.caption === undefined
        ? { file: line.file, kind: "file" }
        : { caption: line.caption, file: line.file, kind: "file" }
    case "location":
      return line.name === undefined
        ? { kind: "location", latitude: line.latitude, longitude: line.longitude }
        : { kind: "location", latitude: line.latitude, longitude: line.longitude, name: line.name }
    case "poll":
      return {
        kind: "poll",
        name: line.name,
        options: line.values.map((value) => ({ mine: false, value, votes: 0 })),
        selectableCount: line.selectableCount,
      }
    case "text":
      return line.quote
        ? { kind: "text", quote: { ...line.quote }, text: line.text }
        : { kind: "text", text: line.text }
  }
}

const isMessage = (line: ChatLine): line is Message =>
  line.kind === "file" || line.kind === "location" || line.kind === "poll" || line.kind === "text"

// Pure: the chat's bubbles, oldest first, each with every update to it folded in (an edit or delete by its sender, each sender's latest reaction and vote, the owner's best receipt on Playground's, the one receipt ops-wa records), and the pinned bubble, the latest pin still on a message not deleted; an update for a message the chat does not hold is left out.
export function bubblesOf(lines: ChatLine[]): { bubbles: Bubble[]; pinned: Bubble | null } {
  const byId = new Map<string, Bubble>()
  const reactions = new Map<string, Map<Sender, string>>()
  const votes = new Map<string, Map<Sender, string[]>>()
  let pins: string[] = []
  const sorted = lines.toSorted((a, b) => Date.parse(a.at) - Date.parse(b.at))
  for (const line of sorted) {
    if (!isMessage(line)) continue
    byId.set(line.id, {
      at: line.at,
      body: bodyOf(line),
      edited: false,
      from: line.from,
      id: line.id,
      reactions: [],
      receipt: null,
    })
  }
  for (const line of sorted) {
    if (isMessage(line)) continue
    const target = byId.get(line.of)
    if (!target) continue
    switch (line.kind) {
      case "delete":
        if (line.from !== target.from) break
        target.body = { kind: "deleted" }
        target.edited = false
        reactions.delete(target.id)
        pins = pins.filter((id) => id !== target.id)
        break
      case "edit":
        if (line.from !== target.from) break
        if (target.body.kind === "text") target.body = { ...target.body, text: line.text }
        else if (target.body.kind === "file") target.body = { ...target.body, caption: line.text }
        else break
        target.edited = true
        break
      case "pin":
        if (target.body.kind === "deleted") break
        pins = [...pins.filter((id) => id !== line.of), ...(line.on ? [line.of] : [])]
        break
      case "react": {
        const own = reactions.get(target.id) ?? new Map<Sender, string>()
        if (line.text) own.set(line.from, line.text)
        else own.delete(line.from)
        reactions.set(target.id, own)
        break
      }
      case "receipt":
        if (line.from === "owner" && target.from === "playground" && target.receipt !== "read")
          target.receipt = line.status
        break
      case "vote": {
        const own = votes.get(target.id) ?? new Map<Sender, string[]>()
        own.set(line.from, line.values)
        votes.set(target.id, own)
        break
      }
    }
  }
  for (const bubble of byId.values()) {
    if (bubble.body.kind !== "deleted") {
      bubble.reactions = [...(reactions.get(bubble.id)?.values() ?? [])]
    }
    if (bubble.body.kind === "poll") {
      const picks = votes.get(bubble.id) ?? new Map<Sender, string[]>()
      bubble.body.options = bubble.body.options.map(({ value }) => ({
        mine: picks.get("owner")?.includes(value) ?? false,
        value,
        votes: [...picks.values()].filter((values) => values.includes(value)).length,
      }))
    }
    if (bubble.body.kind === "text" && bubble.body.quote) {
      const from = byId.get(bubble.body.quote.id)?.from
      if (from) bubble.body.quote = { ...bubble.body.quote, from }
    }
  }
  const last = pins.at(-1)
  return { bubbles: [...byId.values()], pinned: last ? (byId.get(last) ?? null) : null }
}

export type Run =
  | string
  | { children: Run[]; style: "bold" | "code" | "italic" | "mono" | "strike" }

const MARKS = { "*": "bold", _: "italic", "`": "code", "~": "strike" } as const

// A marker opens after the text's start, a space or punctuation, and before a letter; it closes after a letter and before the end, a space or punctuation, on the same line.
const EDGE_BEFORE = /[\s\p{P}\p{S}\uFE0F]$/u
const EDGE_AFTER = /^[\s\p{P}\p{S}]/u

const opens = (text: string, i: number) =>
  (i === 0 || EDGE_BEFORE.test(text.slice(0, i))) && i + 1 < text.length && !/\s/.test(text[i + 1]!)

function closing(text: string, i: number): number {
  const mark = text[i]
  for (let j = i + 2; j < text.length && text[j] !== "\n"; j++) {
    if (
      text[j] === mark &&
      !/\s/.test(text[j - 1]!) &&
      (j + 1 === text.length || EDGE_AFTER.test(text.slice(j + 1)))
    ) {
      return j
    }
  }
  return -1
}

// Pure: text as WhatsApp formats it: *bold*, _italic_, ~strike~, `code` and ```monospace```, nested but for code, a marker inside a word, before a space or across a line left as typed.
export function runsOf(text: string): Run[] {
  const runs: Run[] = []
  let plain = ""
  const push = (run: Run) => {
    if (plain) runs.push(plain)
    plain = ""
    runs.push(run)
  }
  let i = 0
  while (i < text.length) {
    if (text.startsWith("```", i)) {
      const end = text.indexOf("```", i + 3)
      if (end > i + 3) {
        push({ children: [text.slice(i + 3, end)], style: "mono" })
        i = end + 3
        continue
      }
    }
    const style = MARKS[text[i] as keyof typeof MARKS]
    const end = style && opens(text, i) ? closing(text, i) : -1
    if (style && end !== -1) {
      const inner = text.slice(i + 1, end)
      push({ children: style === "code" ? [inner] : runsOf(inner), style })
      i = end + 1
      continue
    }
    plain += text[i]
    i++
  }
  if (plain) runs.push(plain)
  return runs
}

const words = (runs: Run[]): string =>
  runs.map((run) => (typeof run === "string" ? run : words(run.children))).join("")

// Pure: one line for a bubble, as the pin bar shows it: a message's first line in plain words, a poll's question, a file's caption or name, a location's name.
export function previewOf(bubble: Bubble): string {
  const { body } = bubble
  const line = (text: string) => words(runsOf(text.split("\n")[0] ?? ""))
  switch (body.kind) {
    case "deleted":
      return "This message was deleted"
    case "file":
      return body.caption ? line(body.caption) : body.file.name
    case "location":
      return body.name ?? "Location"
    case "poll":
      return body.name
    case "text":
      return line(body.text)
  }
}

// Pure: the chip over a day's bubbles: Today, Yesterday, else the date, its year only when not this one.
export function dayLabel(at: string, now: Date, locale?: string): string {
  const day = new Date(at)
  if (day.toDateString() === now.toDateString()) return "Today"
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (day.toDateString() === yesterday.toDateString()) return "Yesterday"
  return day.toLocaleDateString(locale, {
    day: "numeric",
    month: "long",
    ...(day.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  })
}

// Pure: a file's size as the phone shows it: bytes, then kB, then MB with one decimal.
export const sizeLabel = (bytes: number): string =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 ** 2
      ? `${Math.round(bytes / 1024)} kB`
      : `${(bytes / 1024 ** 2).toFixed(1)} MB`
