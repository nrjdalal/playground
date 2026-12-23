import { defaultUrlTransform, type UrlTransform } from "streamdown"

import { linkMatches, type MdNode } from "./md-links"

// The images a transcript may load: a file the dashboard keeps, served at this path by our own API (its /api/v1 path, or the old one a transcript written before the move holds) under the only names it gives an image (a random UUID and an image extension, as api/hono's attachments.ts names them), and a preview image an agent made, by a name the Previews app serves (as api/hono's previews.ts checks them, with no ..); a test holds each to the API's. Any other URL would be a request the page makes on a session's say, which can carry data out in its URL or tell whoever serves it that the page was opened.
const ATTACHMENT_PATH =
  /^\/api\/(?:v1|desk)\/attachments\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:gif|jpg|png|webp)$/
const PREVIEW_PATH =
  /^\/api\/(?:v1\/)?apps\/previews\/[A-Za-z0-9][A-Za-z0-9._-]{0,199}\.(?:gif|png|webp)$/

const isOwnImagePath = (path: string): boolean =>
  ATTACHMENT_PATH.test(path) || (PREVIEW_PATH.test(path) && !path.includes(".."))

// src as an absolute URL when it names one of our own attachments or preview images on one of our origins, else null. A relative src resolves against the first origin.
export function ownImageSrc(src: string, origins: string[]): string | null {
  const base = origins[0]
  if (!base) return null
  let url: URL
  try {
    url = new URL(src, base)
  } catch {
    return null
  }
  if (!origins.some((origin) => new URL(origin).origin === url.origin)) return null
  if (url.username || url.password || url.search || url.hash) return null
  return isOwnImagePath(url.pathname) ? url.href : null
}

export type TranscriptLink = { external: boolean; href: string }

// A link in transcript text is a fragment, kept as it is, or opens only over http or https, resolved the way the browser would against the page's own origin (app), so "//host" and "/\host" read as the other host they reach; anything else (javascript:, data:, file:, mailto:, a URL with credentials, one that does not parse) is null. external is true unless it lands on app's own origin.
export function transcriptLink(href: string, app: string): TranscriptLink | null {
  if (href.startsWith("#")) return { external: false, href }
  let url: URL
  try {
    url = new URL(href, app)
  } catch {
    return null
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null
  if (url.username || url.password) return null
  return { external: url.origin !== new URL(app).origin, href: url.href }
}

// Streamdown's urlTransform for transcript text: an image's or a <source>'s URL passes only when it is one of our own attachments or preview images, any href only through transcriptLink, and every other URL goes through Streamdown's own check. It sees src but not srcset, so a renderer also takes TRANSCRIPT_COMPONENTS (components/transcript-markdown.tsx).
export const transcriptUrls =
  (origins: string[], app: string): UrlTransform =>
  (url, key, node) => {
    if (node.tagName === "img" || node.tagName === "source") return ownImageSrc(url, origins)
    if (key === "href") return transcriptLink(url, app)?.href ?? null
    return defaultUrlTransform(url, key, node)
  }

// The HTML tree as rehype hands it over, as far as rehypeCallouts reads it.
type HastNode = {
  children?: HastNode[]
  properties?: Record<string, unknown>
  tagName?: string
  type: string
  value?: string
}

// GitHub's callout markers, each opening a quote's first line (> [!NOTE]), as a transcript may write them.
const CALLOUT_MARKER = /^\s*\[!(CAUTION|IMPORTANT|NOTE|TIP|WARNING)\][ \t]*/

function markCallout(quote: HastNode): void {
  const first = quote.children?.find((child) => child.type === "element")
  const kids = first?.tagName === "p" ? (first.children ?? []) : []
  const lead = kids[0]
  const match = lead?.type === "text" ? CALLOUT_MARKER.exec(lead.value ?? "") : null
  if (!lead || !match?.[1]) return
  lead.value = (lead.value ?? "").slice(match[0].length)
  if (!lead.value) {
    kids.shift()
    if (kids[0]?.tagName === "br") kids.shift()
    if (kids[0]?.type === "text") kids[0].value = kids[0].value?.trimStart()
  }
  if (!kids.some((kid) => kid.type !== "text" || kid.value?.trim()))
    quote.children = quote.children?.filter((child) => child !== first)
  quote.properties = { ...quote.properties, dataCallout: match[1].toLowerCase() }
}

function walkCallouts(node: HastNode): void {
  for (const child of node.children ?? []) {
    if (child.tagName === "blockquote") {
      delete child.properties?.dataCallout
      markCallout(child)
    }
    walkCallouts(child)
  }
}

// A rehype step run after Streamdown's sanitising: a quote whose first line is a callout marker loses the marker and the line break after it, and is marked data-callout with its kind in lowercase. Every other quote is left as it is, and no quote keeps a data-callout it did not earn here.
export const rehypeCallouts = () => (tree: HastNode) => walkCallouts(tree)

// A run of a code line as drawn: its own text, a word that links to a page or to an Inbox item by its ref, or a black square kept as a blank.
export type CodePart =
  | string
  | { blank: string }
  | { href: string; text: string }
  | { ref: number; text: string }

const LINKED_WORD = /(?<!!)\[`?([^\]\s`]+)`?\]\(([^)\s]+)\)/g

// Pure: each one-word label a card's markdown links, `[label](https://...)`, to the first page it links, so the card's code blocks can link the same word.
export function cardLinks(markdown: string): Map<string, string> {
  const links = new Map<string, string>()
  for (const [, label = "", href = ""] of markdown.matchAll(LINKED_WORD))
    if (!links.has(label)) links.set(label, href)
  return links
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

// Pure: a code line cut into its own text, the words that link (and, on a line holding an anchor of scoped whole, that anchor's own texts, multi-word or emoji, over a card-wide link, from its place to the next anchor's, the first anchor's from the line's start), each a word the card links (cardLinks) or an Inbox ref (#iN), and only whole, so a longer number that starts the same never takes a shorter one's link, and each black square (U+2B1B), a poster's blank the width of an emoji that lines up an emoji column; the text is kept as written, so a column stays where it was.
export function codeLinkParts(
  line: string,
  flat: ReadonlyMap<string, string>,
  scoped: ReadonlyMap<string, ReadonlyMap<string, string>> = new Map(),
): CodePart[] {
  const anchors = [...scoped]
    .flatMap(([anchor, own]) =>
      [...line.matchAll(new RegExp(`(?<![\\w#])${escaped(anchor)}(?!\\w)`, "g"))].map(
        ({ index }) => ({ index, own }),
      ),
    )
    .sort((a, b) => a.index - b.index)
  const parts: CodePart[] = []
  let last = 0
  // the next anchor that starts a part: one inside a text that linked starts none
  const after = (i: number) => anchors.findIndex(({ index }, j) => j > i && index >= last)
  for (let i = 0; i !== -1; i = after(i)) {
    const links = new Map([...flat, ...(anchors[i]?.own ?? [])])
    const words = [...links.keys()].sort((a, b) => b.length - a.length).map(escaped)
    const word = new RegExp(
      `(?<![\\w#])(?:${[...words, "#i(\\d{1,9})"].join("|")})(?!\\w)|\u2B1B\uFE0F?`,
      "g",
    )
    word.lastIndex = i ? anchors[i]!.index : 0
    for (const match of line.matchAll(word)) {
      if (match.index >= (anchors[after(i)]?.index ?? line.length)) break
      const text = match[0]
      const href = links.get(text)
      if (match.index > last) parts.push(line.slice(last, match.index))
      parts.push(
        href ? { href, text } : match[1] ? { ref: Number(match[1]), text } : { blank: text },
      )
      last = match.index + text.length
    }
  }
  if (last < line.length) parts.push(line.slice(last))
  return parts
}

const INBOX_REF = /(?<![\w#])#i(\d{1,9})(?!\w)/g

// Pure: where each Inbox ref (#iN) a card's text names opens, as href gives it, keyed by its number; a ref href gives none for is left out.
export function refHrefs(
  markdown: string,
  href: (ref: number) => string | null,
): Record<string, string> {
  const hrefs: Record<string, string> = {}
  for (const [, ref = ""] of markdown.matchAll(INBOX_REF)) {
    const url = href(Number(ref))
    if (url) hrefs[ref] = url
  }
  return hrefs
}

// A remark step for a card's words, given as [remarkInboxRefs, { hrefs }] since Streamdown keys its parser by a step's name and options: each Inbox ref (#iN) in its text, outside a link and code, links to its place in hrefs (refHrefs); one hrefs does not hold stays text.
export function remarkInboxRefs({ hrefs }: { hrefs: Record<string, string> }) {
  return (tree: MdNode) =>
    linkMatches(tree, INBOX_REF, (match) => {
      const url = hrefs[match[1] ?? ""]
      return url ? { at: match.index, text: match[0], url } : null
    })
}
