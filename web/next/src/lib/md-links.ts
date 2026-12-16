export type MdNode = { children?: MdNode[]; type: string; url?: string; value?: string }

// A link a match makes: where in the text node it starts, the words it shows and its URL.
export type MatchLink = { at: number; text: string; url: string }

// Turns each match of pattern in a markdown tree's text into a link, outside code and the text of a link, where link names one for it; a match it gives none for stays text. The walk remarkMentions and remarkInboxRefs share.
export function linkMatches(
  tree: MdNode,
  pattern: RegExp,
  link: (match: RegExpExecArray) => MatchLink | null,
): void {
  if (!tree.children || tree.type === "link" || tree.type === "linkReference") return
  tree.children = tree.children.flatMap((child): MdNode[] => {
    if (child.type !== "text") {
      linkMatches(child, pattern, link)
      return [child]
    }
    const value = child.value ?? ""
    const parts: MdNode[] = []
    let last = 0
    for (const match of value.matchAll(pattern)) {
      const made = link(match)
      if (!made) continue
      if (made.at > last) parts.push({ type: "text", value: value.slice(last, made.at) })
      parts.push({ children: [{ type: "text", value: made.text }], type: "link", url: made.url })
      last = made.at + made.text.length
    }
    if (!parts.length) return [child]
    if (last < value.length) parts.push({ type: "text", value: value.slice(last) })
    return parts
  })
}
