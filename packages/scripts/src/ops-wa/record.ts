import { type ChatLine, writeChat } from "./chat"
import type { Content } from "./outbound"

type Part = Record<string, unknown> | undefined
type Message = Record<string, unknown>
type Line = ChatLine
type Who = Line["from"]

const str = (value: unknown) => (typeof value === "string" && value ? value : undefined)
const num = (value: unknown) => {
  const n = typeof value === "number" ? value : Number(value)
  return Number.isFinite(n) ? n : undefined
}
const stamp = (ms: number) => new Date(ms).toISOString()
const EXTENSION: Record<string, string> = {
  "application/pdf": "pdf",
  "audio/ogg": "ogg",
  "image/gif": "gif",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "video/mp4": "mp4",
}
const named = (id: string, mimetype: string | undefined) =>
  `${id}.${EXTENSION[mimetype ?? ""] ?? "bin"}`

// The chat record's lines for one message ops-wa sent to the owner, once WhatsApp gave its id: a text, a location, a file, a poll, an edit, a delete, a reaction or a pin, each the kind it went out as; none for a content with no kind of the record's.
export function sentLines(content: Content, id: string, at: number): Line[] {
  const base = { at: stamp(at), from: "playground" as const, id }
  const c = content as Record<string, unknown>
  if (c.delete) return [{ ...base, kind: "delete", of: (c.delete as { id: string }).id }]
  if (c.edit && str(c.text))
    return [{ ...base, kind: "edit", of: (c.edit as { id: string }).id, text: c.text as string }]
  if (c.react)
    return [
      {
        ...base,
        kind: "react",
        of: (c.react as { key: { id: string } }).key.id,
        text: (c.react as { text: string }).text,
      },
    ]
  if (c.pin) return [{ ...base, kind: "pin", of: (c.pin as { id: string }).id, on: c.type === 1 }]
  if (c.poll) {
    const { name, selectableCount, values } = c.poll as Extract<Line, { kind: "poll" }>
    return [{ ...base, kind: "poll", name, selectableCount, values }]
  }
  if (c.location) {
    const place = c.location as { degreesLatitude: number; degreesLongitude: number; name?: string }
    return [
      {
        ...base,
        kind: "location",
        latitude: place.degreesLatitude,
        longitude: place.degreesLongitude,
        ...(place.name ? { name: place.name } : {}),
      },
    ]
  }
  const file =
    c.image && !c.document
      ? { bytes: c.image, kind: "image" as const }
      : c.video
        ? { bytes: c.video, kind: "video" as const }
        : c.audio
          ? { bytes: c.audio, kind: "voice" as const }
          : c.document && c.mimetype === "application/pdf"
            ? { bytes: c.document, kind: "pdf" as const }
            : undefined
  if (file) {
    const name = str(c.fileName) ?? named(id, str(c.mimetype))
    return [
      {
        ...base,
        ...(str(c.caption) ? { caption: c.caption as string } : {}),
        file: { kind: file.kind, name, size: (file.bytes as Uint8Array).length },
        kind: "file",
      },
    ]
  }
  if (typeof c.text === "string" && c.text) {
    const quoted = c.contextInfo as { quotedMessage?: { conversation?: string }; stanzaId?: string }
    const quote = quoted?.stanzaId
      ? { id: quoted.stanzaId, text: quoted.quotedMessage?.conversation ?? "" }
      : undefined
    return [{ ...base, kind: "text", ...(quote ? { quote } : {}), text: c.text }]
  }
  return []
}

const textOf = (message: Message) =>
  str(message.conversation) ?? str((message.extendedTextMessage as Part)?.text)

// The words of a message a reply quotes, a text's or a caption's.
const quotedText = (message: Message) => {
  const quoted = (message.extendedTextMessage as Part)?.contextInfo as
    | { quotedMessage?: Message; stanzaId?: string | null }
    | undefined
  const inner = quoted?.quotedMessage
  if (!inner || !quoted?.stanzaId) return undefined
  const words =
    textOf(inner) ??
    ["imageMessage", "videoMessage", "documentMessage"]
      .map((k) => str((inner[k] as Part)?.caption))
      .find(Boolean) ??
    ""
  return { id: quoted.stanzaId, text: words }
}

const REVOKE = 0
const MESSAGE_EDIT = 14

// The chat record's lines for one message the owner sent (its content already unwrapped), by the kind it is: a text with its quote, a location, a photo, video, voice note or PDF, an edit, a delete, a reaction or a pin; none for any other kind, a sticker, a contact or a document that is no PDF among them. A poll vote is read apart, since only its decrypting gives the picks.
export function incomingLines(message: Message, id: string, at: number): Line[] {
  const base = { at: stamp(at), from: "owner" as Who, id }
  const protocol = message.protocolMessage as
    | { editedMessage?: Message; key?: { id?: string | null } | null; type?: number | null }
    | undefined
  const target = str(protocol?.key?.id)
  if (protocol?.type === REVOKE && target) return [{ ...base, kind: "delete", of: target }]
  if (protocol?.type === MESSAGE_EDIT && target) {
    const inner = protocol.editedMessage
    const words =
      textOf(inner ?? {}) ??
      ["imageMessage", "videoMessage", "documentMessage"]
        .map((k) => str(((inner ?? {})[k] as Part)?.caption))
        .find(Boolean)
    return words ? [{ ...base, kind: "edit", of: target, text: words }] : []
  }
  const reaction = message.reactionMessage as
    | { key?: { id?: string | null } | null; text?: string | null }
    | undefined
  if (str(reaction?.key?.id))
    return [{ ...base, kind: "react", of: reaction!.key!.id!, text: reaction?.text ?? "" }]
  const pin = message.pinInChatMessage as
    | { key?: { id?: string | null } | null; type?: number | null }
    | undefined
  if (str(pin?.key?.id)) return [{ ...base, kind: "pin", of: pin!.key!.id!, on: pin?.type === 1 }]
  const place = (message.locationMessage ?? message.liveLocationMessage) as Part
  if (
    place &&
    num(place.degreesLatitude) !== undefined &&
    num(place.degreesLongitude) !== undefined
  )
    return [
      {
        ...base,
        kind: "location",
        latitude: num(place.degreesLatitude)!,
        longitude: num(place.degreesLongitude)!,
        ...(str(place.name) ? { name: str(place.name)! } : {}),
      },
    ]
  for (const [key, kind] of [
    ["imageMessage", "image"],
    ["videoMessage", "video"],
    ["audioMessage", "voice"],
    ["documentMessage", "pdf"],
  ] as const) {
    const part = message[key] as Part
    if (!part) continue
    if (key === "documentMessage" && part.mimetype !== "application/pdf") return []
    const caption = str(part.caption)
    return [
      {
        ...base,
        ...(caption ? { caption } : {}),
        file: {
          kind,
          name: str(part.fileName) ?? named(id, str(part.mimetype)),
          size: num(part.fileLength) ?? 0,
        },
        kind: "file",
      },
    ]
  }
  const words = textOf(message)
  if (words) {
    const quote = quotedText(message)
    return [{ ...base, kind: "text", ...(quote ? { quote } : {}), text: words }]
  }
  return []
}

// The record's line for the owner's receipt of a message ops-wa sent: read once it was read, else delivered; its id names the message and the status, so a repeated receipt is one line.
export const receiptLine = (of: string, status: "delivered" | "read", at: number): Line => ({
  at: stamp(at),
  from: "owner",
  id: `${of}:${status}`,
  kind: "receipt",
  of,
  status,
})

// The record's line for the owner's vote on a poll: the values it picks, none when the vote was taken back.
export const voteLine = (id: string, of: string, values: string[], at: number): Line => ({
  at: stamp(at),
  from: "owner",
  id,
  kind: "vote",
  of,
  values,
})

export type Keeping = {
  // the chat record's writer, writeChat on the data folder's whatsapp folder unless a test hands in another
  chat?: (line: Line) => Promise<void>
  dir: string
  log?: (line: string) => void
}

// Writes each line to the record without waiting for it: nothing a message passes through reads the write's result, a throw or a hang stays in the record's own queue, and a failure is logged by the line's kind and the error's code, never its words.
export function recordLines(io: Keeping, lines: Line[]): void {
  for (const line of lines) {
    let written: Promise<void>
    try {
      written = (io.chat ?? ((l: Line) => writeChat(io.dir, l)))(line)
    } catch (error) {
      written = Promise.reject(error)
    }
    written.catch((error: { code?: string }) =>
      io.log?.(`ops-wa: the chat record missed a ${line.kind} (${error?.code ?? "error"})`),
    )
  }
}
