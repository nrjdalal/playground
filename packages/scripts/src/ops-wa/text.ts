export type Part = Record<string, unknown> | undefined

export const str = (value: unknown) => (typeof value === "string" && value ? value : undefined)

// What the dispatcher hears of a file it does not read: its kind alone, never its content.
export const MEDIA: Record<string, string> = {
  audioMessage: "a voice note",
  documentMessage: "a document",
  imageMessage: "an image",
  pollUpdateMessage: "a poll vote",
  ptvMessage: "a video note",
  stickerMessage: "a sticker",
  videoMessage: "a video",
}

export const mediaOf = (message: Record<string, unknown>): string | undefined =>
  Object.keys(message)
    .map((k) => MEDIA[k])
    .find(Boolean)

// The wrappers WhatsApp puts around a message (a disappearing chat's, a view-once one's, a document's with a caption, an edit's), opened to the message inside, as Baileys' own normalizeMessageContent opens them.
const WRAPS = [
  "documentWithCaptionMessage",
  "editedMessage",
  "ephemeralMessage",
  "viewOnceMessage",
  "viewOnceMessageV2",
  "viewOnceMessageV2Extension",
]
export const unwrap = (message: Record<string, unknown>): Record<string, unknown> => {
  for (const k of WRAPS) {
    const inner = (message[k] as { message?: Record<string, unknown> | null } | undefined)?.message
    if (inner) return unwrap(inner)
  }
  return message
}

// Whether a message came in the wrapper WhatsApp puts around an edit, at any depth, which unwrap opens as if it were new.
export const isEdited = (message: Record<string, unknown>): boolean =>
  WRAPS.some((k) => {
    const inner = (message[k] as { message?: Record<string, unknown> | null } | undefined)?.message
    return !!inner && (k === "editedMessage" || isEdited(inner))
  })

export const textOf = (message: Record<string, unknown>): string | undefined => {
  if (typeof message.conversation === "string" && message.conversation) return message.conversation
  const extended = message.extendedTextMessage as { text?: unknown } | undefined
  if (typeof extended?.text === "string" && extended.text) return extended.text
}

// a photo's, video's or document's caption, the words a file carries
export const captionOf = (message: Record<string, unknown>) =>
  ["imageMessage", "videoMessage", "documentMessage"]
    .map((k) => str((message[k] as Part)?.caption))
    .find(Boolean)

// the words of the message a part quotes, when it answers one: its text, its caption or its kind
export const quoteOf = (part: Part) => {
  const quoted = (part?.contextInfo as { quotedMessage?: Part } | undefined)?.quotedMessage
  if (!quoted) return undefined
  const inner = unwrap(quoted)
  return textOf(inner) ?? captionOf(inner) ?? mediaOf(inner)
}

// WhatsApp's protocol message types for a delete and an edit
export const REVOKE = 0
export const MESSAGE_EDIT = 14
