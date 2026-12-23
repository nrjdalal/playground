import { createHash } from "node:crypto"

import { PROGRESS_LANGUAGE, progressItems } from "@packages/config/inbox"

// Keys are sorted, since jsonb keeps no order; the owner's own Plan mark is left out.
const fingerprint = ({ preview, title }: { preview: object; title: string }): string => {
  const { planned: _, ...shown } = preview as { planned?: boolean }
  const text = JSON.stringify({ preview: shown, title }, (_key, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
      : value,
  )
  return createHash("sha256").update(text).digest("hex")
}

// Pure: the fingerprint of a card's title and preview that the owner's Approve keeps as answer.words, so a gate that reads the yes (packages/scripts/src/pr-merge/inbox-card.ts) sees any later edit. Each file counts by its bytes' hash, since an edit copies it in again under a new id.
export const approvedWords = ({ preview, title }: { preview: object; title: string }): string => {
  const { attachments } = preview as { attachments?: { id: string; sha256?: string }[] }
  const files = attachments?.map(({ id, ...file }) => (file.sha256 ? file : { ...file, id }))
  return fingerprint({ preview: { ...preview, ...(files && { attachments: files }) }, title })
}

// Pure: whether the card still reads as the owner approved it; the second form is a yes kept when files counted by their ids.
export const stillApproved = (card: { preview: object; title: string }, words: string): boolean =>
  words === approvedWords(card) || words === fingerprint(card)

// Pure: a card's text without the rows of each progress block, the fences kept, so a block added or taken out still shows; a block with a line that is no progress row stays whole, and so does every block of a text whose longer or tilde fences could hold one as plain code.
const withoutProgress = (text: string): string => {
  if (/^\s*(?:`{4,}|~{3,})/m.test(text)) return text
  const kept: string[] = []
  let rows: string[] = []
  let fence: string | undefined
  for (const line of text.split("\n")) {
    const kind = /^ {0,3}```[ \t]*([^\s`]*)[^`]*$/.exec(line)?.[1]
    // an open block ends only at a bare fence, as the page draws it, so a fence with a word after it is a line of the block
    if (fence === undefined) fence = kind
    else if (kind === "") {
      if (!progressItems(rows.join("\n")).ok) kept.push(...rows)
      rows = []
      fence = undefined
    } else if (fence === PROGRESS_LANGUAGE) {
      rows.push(line)
      continue
    }
    kept.push(line)
  }
  return [...kept, ...rows].join("\n")
}

// Pure: the version of a card WhatsApp showed: approvedWords but for its progress rows, which the poster moves while the card waits. ops-wa keeps it for each card it sends, and each answer names it.
export const shownWords = ({ preview, title }: { preview: object; title: string }): string => {
  const { text } = preview as { text?: string }
  return approvedWords({
    preview: { ...preview, text: text && withoutProgress(text) },
    title,
  })
}

// Why an answer that names an older version records nothing, the words ops-wa knows it by.
export const CARD_CHANGED = "the card changed since WhatsApp showed it"
