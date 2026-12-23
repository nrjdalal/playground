import { createHash } from "node:crypto"

// Pure: the fingerprint of a card's title and preview, its files by their ids, that the owner's Approve keeps as answer.words, so a gate that reads the yes (packages/scripts/src/pr-merge/inbox-card.ts) sees any later edit. Keys are sorted, since jsonb keeps no order; the owner's own Plan mark is left out.
export const approvedWords = ({ preview, title }: { preview: object; title: string }): string => {
  const { planned: _, ...shown } = preview as { planned?: boolean }
  const text = JSON.stringify({ preview: shown, title }, (_key, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
      : value,
  )
  return createHash("sha256").update(text).digest("hex")
}
