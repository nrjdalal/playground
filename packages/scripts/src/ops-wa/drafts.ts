import { type Card, ownerCase, ownerStyle } from "./cards"

// What a draft that went out keeps, by the id of its WhatsApp message, so the owner's reply to that message answers the Inbox draft it shows: the draft's id and ref, when it went, and seen, the draft's updatedAt as it went, so a reply posts only those words.
export type DraftSent = { at: number; id: string; ref: number; seen?: string }

const tag = (ref: number) => `#i${ref}`

// Pure: an open draft as the owner's own chat shows it, two messages so one long-press copies its words: a one-line intro in the owner's style naming it, where it goes and how a reply answers it, then its words alone, as written.
export const draftOf = (card: Card): string[] =>
  [
    ownerStyle(
      `${tag(card.ref)} ${ownerCase(card.title)}, a draft for ${card.preview.to ?? "its thread"}${card.preview.link ? ` (${card.preview.link})` : ""}: reply send to the next message to post it as written, or reply with your own words.`,
    ),
    card.preview.text ?? "",
  ].filter(Boolean)

// Pure: the owner's reply to a draft's message, as the Inbox's Send takes it: "send" alone posts the draft as written, and any other words post in its place.
export const draftAnswerOf = (text: string): { text?: string } =>
  /^send[.!]?$/i.test(text.trim()) ? {} : { text: text.trim() }

// The lines a reply to a draft's message gets back.
export const draftSent = (ref: number, own: boolean) =>
  `sent ${tag(ref)}${own ? " with your words" : " as written"}.`
export const draftAlready = (ref: number) =>
  `${tag(ref)} is already sent or settled in the Inbox, so this posts nothing.`
export const draftNotSent = (ref: number, why: string) =>
  ownerCase(`${tag(ref)} was not sent: ${why}. Send it in the Inbox.`)
export const draftChanged = (ref: number) =>
  `${tag(ref)} changed after it came here, so this posts nothing; its new words come next.`
export const DRAFT_FILES = "it holds files, which go only from the Inbox"
