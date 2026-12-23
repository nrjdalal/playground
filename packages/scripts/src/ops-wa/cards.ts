import {
  type ChoicePreview,
  choicesOf,
  FACTORY_SCOPE,
  factoryAsk,
  multiSelect,
} from "@packages/config/inbox"
import { roleOfName } from "@packages/config/kinds"
import { hideSecrets } from "@packages/settings"

import { shownWords } from "../../../../api/hono/src/lib/dashboard/approved-words"
import { mergedBy } from "../pr-merge/merged-by"
import { type Kind, type PublicList, patterns, type Repos } from "../trace-count/kinds"

// An open Inbox item as `ask open --json` prints it, the fields a card on WhatsApp reads.
export type Card = {
  // what the owner's answer holds of the fields the waiting line reads, null before one
  answer: {
    archivedAt?: string
    choice?: string
    dismissedAt?: string
    snoozedUntil?: string
  } | null
  // when it was posted, which updatedAt equals until its poster changes it
  createdAt?: string
  from: string
  id: string
  kind: "decision" | "draft" | "update"
  preview: {
    approve?: string
    attachments?: unknown[]
    deny?: string
    // a draft's place: its thread's link, and who it goes to by a short name
    link?: string
    multiSelect?: boolean
    options?: { description?: string; label: string }[]
    questions?: unknown[]
    scope?: string
    text?: string
    to?: string
    type?: string
  }
  ref: number
  status: string
  title: string
  // when its poster last changed it, which a draft's send names so it posts only the words the owner read
  updatedAt?: string
}

// What a card that went out keeps, so a reply naming it answers the row the owner read: its id, when it went, and each row's go and label as sent.
export type Sent = {
  at: number
  id: string
  // set once the settled card's text has its ✅
  marked?: true
  // the message ids of its older copies, text and poll, so an answer to one says that a newer copy went
  past?: string[]
  // the card's poll, when one went: its message id and its secret in base64, so the owner's vote reads back as a row
  poll?: { id: string; secret: string }
  rows: { go: boolean; label: string }[]
  // the version that went (shownWords), which each answer names; none on a card sent before ops-wa kept it
  shown?: string
  // set once an answer found the card changed, so the next pass sends its newest text once
  stale?: true
  // a multiSelect poll's newest vote, by its rows and when it came, which answers the card once no newer vote comes for VOTE_SETTLE_MS
  ticked?: { at: number; rows: number[] }
  // its text's message id, which the ✅ goes on once it settles
  text?: string
  // a multiSelect ask's card, whose poll takes several answers and whose reply takes several numbers
  ticking?: true
}

// WhatsApp's poll holds 2 to 12 options.
export const POLL_MAX = 12

// Pure: a card's choices as a poll, its name the card's id and redacted title and each option a row's number and label, so every option is unique and each reads as its reply line; undefined when the rows do not fit a poll.
export const pollOf = (
  ref: number,
  title: string,
  rows: Sent["rows"],
): { name: string; values: string[] } | undefined =>
  rows.length < 2 || rows.length > POLL_MAX
    ? undefined
    : {
        name: `${tag(ref)} ${title}`.slice(0, 200),
        values: rows.map((row, i) => `${i + 1}. ${row.label}`.slice(0, 90)),
      }

// The patterns a card is read with: org, the terms that keep a whole card in the Inbox, and hide, the kinds written as [hidden] in a card that goes, tracker ids kept since the owner reads them in the Inbox too.
export type Terms = { hide: RegExp[]; org: RegExp[] }

const ORG: Kind[] = ["companies", "companyName"]
const HIDE: Kind[] = [
  // an archive link opens a private thread or file outside the factory
  "archiveLinks",
  // a company term names an org whose work stays out of the factory's posts
  "companies",
  // an email is a person's own contact
  "emails",
  // a handle names a person
  "handles",
  // a name names a person
  "names",
  // a Slack id points at a private channel, DM or person
  "slackIds",
]

export const termsOf = (list: PublicList, repos: Repos): Terms => {
  const all = patterns(list, repos)
  const of = (kinds: Kind[]) => all.filter(([kind]) => kinds.includes(kind)).map(([, re]) => re)
  return { hide: of(HIDE), org: of(ORG) }
}

export const HIDDEN = "[hidden]"

const wordsOf = (card: Card): string =>
  [
    card.title,
    card.preview.text ?? "",
    card.preview.approve ?? "",
    card.preview.deny ?? "",
    ...(card.preview.options ?? []).flatMap((o) => [o.label, o.description ?? ""]),
  ].join("\n")

const holds = (text: string, res: RegExp[]) =>
  res.some((re) => {
    re.lastIndex = 0
    return re.test(text)
  })

// Pure: whether a card goes to WhatsApp, door 2's allowlist, failing closed: an open single-question ask decision or an update, posted by a factory session with the factory's scope, holding no org's term; every other card stays in the Inbox.
export const goesOut = (card: Card, terms: Terms): boolean =>
  card.status === "open" &&
  roleOfName(card.from) !== "" &&
  (card.kind === "update" ? card.preview.scope === FACTORY_SCOPE : factoryAsk(card)) &&
  !holds(wordsOf(card), terms.org)

// Pure: whether a kept card still asks of the owner now, the Inbox tab's test: open, not answered with replied, and awake, neither put away until a time nor archived with no dismissal since.
export const waits = (card: Card, now: number): boolean =>
  card.status === "open" &&
  card.answer?.choice !== "replied" &&
  !(card.answer?.snoozedUntil !== undefined && Date.parse(card.answer.snoozedUntil) > now) &&
  !(card.answer?.archivedAt !== undefined && card.answer.dismissedAt === undefined)

// Pure: the text with every HIDE term and every secret or token shape written as [hidden].
export const redact = (text: string, terms: Terms): string =>
  terms.hide.reduce((said, re) => said.replace(re, HIDDEN), hideSecrets(text, HIDDEN))

const tag = (ref: number) => `#i${ref}`

// Pure: text in the owner's chat casing: a word that opens a line, a list item, an emoji's line or a sentence, after an emoji too, is lowercased, unless it is I or holds a capital past its first letter (PR, GitHub); a word inside a sentence keeps its casing, as a name or a product name does, and code and links stay as written.
export const ownerCase = (text: string): string =>
  text.replace(
    /(```[\s\S]*?```|`[^`\n]*`|https?:\/\/\S+)|(^[ \t]*(?:[-*>][ \t]+|\d+\.[ \t]+)?(?:\p{Extended_Pictographic}\uFE0F?[ \t]+)?(?:\*{1,2}|_)?|[.!?:][ \t]+(?:\p{Extended_Pictographic}\uFE0F?[ \t]+)?(?:\*{1,2}|_)?)([A-Z][a-z']*)(?![A-Za-z])/gmu,
    (all, code: string | undefined, lead: string, word: string) =>
      code !== undefined || word === "I" || word.startsWith("I'") ? all : lead + word.toLowerCase(),
  )

const EMOJI =
  /[ \t]?\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic}|[\u{1F3FB}-\u{1F3FF}])*/gu

// Pure: text with its first emoji alone kept, the owner's one emoji at most.
export const oneEmoji = (text: string): string => {
  let seen = false
  return text.replace(EMOJI, (emoji) => (seen ? "" : ((seen = true), emoji)))
}

// Pure: text as the owner's chat writes it, cased and with one emoji at most.
export const ownerStyle = (text: string): string => oneEmoji(ownerCase(text))

// Pure: a card as WhatsApp shows it, redacted, then in the owner's chat style: its text of title, words and a line for its files; its replies, one numbered line per choice or for an update that it asks nothing, which the text holds unless a poll goes, since the poll shows the choices; and the rows a reply picks from.
export function cardOf(
  card: Card,
  terms: Terms,
): {
  poll: ReturnType<typeof pollOf>
  replies: string
  rows: Sent["rows"]
  shown: string
  text: string
  ticking?: true
} {
  // redacted again once cased, since lowercasing can turn a word into a token's shape
  const said = (text: string) => redact(ownerStyle(redact(text, terms)), terms)
  const ticking = card.kind === "decision" && multiSelect(card.preview as ChoicePreview)
  const files = card.preview.attachments?.length ?? 0
  const lines = [card.title, card.preview.text ?? ""]
  if (files > 0)
    lines.push(`it holds ${files === 1 ? "a file" : `${files} files`}: open it in the Inbox.`)
  const rows =
    card.kind === "decision"
      ? (choicesOf(card.preview as ChoicePreview)?.rows ?? []).map((row) => ({
          go: row.go,
          label: said(row.label),
        }))
      : []
  const answers = rows.length
    ? rows.map((row, i) => `reply ${i + 1} ${tag(card.ref)} to ${row.label}`)
    : [`${tag(card.ref)} is an update: it asks nothing.`]
  if (ticking)
    answers.push(`reply several numbers, as 1 2 ${tag(card.ref)}, to pick more than one.`)
  const poll = pollOf(card.ref, said(card.title), rows)
  if (!poll) lines.push(...answers)
  return {
    ...(ticking && { ticking: true as const }),
    poll,
    replies: said(answers.join("\n")),
    rows,
    shown: shownWords(card),
    text: said(lines.filter(Boolean).join("\n")),
  }
}

export const WAITING_SHOWN = 5

// Pure: the live status's waiting part, the cards kept in the Inbox as one line with no emoji: their count, then each card's #iN and its title alone, redacted and in the owner's casing, never its text or files, at most WAITING_SHOWN, then +N for the rest and every card whose title holds a term goesOut() keeps back; while the terms cannot be read, the count alone; empty with no card kept.
export const waitingLine = (
  cards: Pick<Card, "ref" | "title">[],
  terms: Terms | undefined,
): string => {
  if (cards.length === 0) return ""
  const shown = terms
    ? cards
        .filter((card) => !holds(card.title, terms.org))
        .slice(0, WAITING_SHOWN)
        .map((card) => `${tag(card.ref)} ${redact(ownerCase(redact(card.title, terms)), terms)}`)
    : []
  const rest = cards.length - shown.length
  const count = `${cards.length} in the Inbox`
  if (shown.length === 0) return count
  return `${count}: ${[...shown, ...(rest > 0 ? [`+${rest}`] : [])].join(", ")}`
}

// What a message is, read as an answer to a card: a number and a card's id in either order, a number alone, or an id alone; null for any other message, which goes to the dispatcher.
export type Reply = { number?: number; numbers?: number[]; ref?: number }

export const replyOf = (text: string): Reply | null => {
  const t = text.trim()
  // several numbers name one card's id, before or after them, so a bare "1 2" stays the owner's own words
  const many =
    /^(\d{1,2}(?:[\s,]+\d{1,2})+)\s*#i(\d{1,9})$/i.exec(t) ??
    /^#i(\d{1,9})\s+(\d{1,2}(?:[\s,]+\d{1,2})+)$/i.exec(t)
  if (many) {
    const [numbers, ref] = t.startsWith("#") ? [many[2]!, many[1]!] : [many[1]!, many[2]!]
    return { numbers: numbers.split(/[\s,]+/).map(Number), ref: Number(ref) }
  }
  const both = /^(\d{1,2})\s*#i(\d{1,9})$/i.exec(t) ?? /^#i(\d{1,9})\s+(\d{1,2})$/i.exec(t)
  if (both) {
    const [a, b] = [Number(both[1]), Number(both[2])]
    return t.startsWith("#") ? { number: b, ref: a } : { number: a, ref: b }
  }
  if (/^\d{1,2}$/.test(t)) return { number: Number(t) }
  const id = /^#i(\d{1,9})$/i.exec(t)
  if (id) return { ref: Number(id[1]) }
  return null
}

// Pure: the row a quoted yes or no picks, on a card of one go row and one no-go row; undefined for any other words or card.
export const yesNoOf = (text: string, rows: Sent["rows"]): number | undefined => {
  const word = /^(yes|no)[.!]?$/i.exec(text.trim())?.[1]?.toLowerCase()
  if (!word || rows.length !== 2 || rows.filter((row) => row.go).length !== 1) return undefined
  return rows.findIndex((row) => row.go === (word === "yes"))
}

// Pure: the pull request a typed `<number> lgtm` names, the line's only words; undefined for any other words.
export const lgtmOf = (text: string): number | undefined => {
  const number = /^#?([1-9]\d{0,8})\s+lgtm[.!]?$/i.exec(text.trim())?.[1]
  return number ? Number(number) : undefined
}

// Pure: the row a typed lgtm approves: the one for that pull request alone, on the one open preview card that names its number, a card whose every go row reads `Merge #<n> as shown` (pr-merge's README, The preview card). Another card with the number, on any repo, makes it a guess, so it gives none, as a card from another session than the dispatcher or outside the factory's scope does.
export function lgtmRow(
  open: Card[],
  n: number,
): { card: Card; repo: string; row: number; rows: Sent["rows"] } | undefined {
  const named = open.flatMap((card) => {
    if (card.kind !== "decision") return []
    const rows = choicesOf(card.preview as ChoicePreview)?.rows ?? []
    const merges = rows.filter((row) => row.go).map((row) => mergedBy(row.label.trim()))
    if (merges.length === 0 || merges.some((numbers) => numbers.length === 0)) return []
    const links = (card.preview.text ?? "").matchAll(
      /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/gi,
    )
    const repos = new Set(
      [...links].filter((link) => Number(link[2]) === n).map((link) => link[1]!.toLowerCase()),
    )
    if (repos.size === 0 && !merges.some((numbers) => numbers.includes(n))) return []
    const alone = merges.flatMap((numbers, i) =>
      numbers.length === 1 && numbers[0] === n ? [i] : [],
    )
    return [{ alone, card, repos: [...repos], rows }]
  })
  const [hit] = named
  if (!hit || named.length > 1 || hit.repos.length !== 1 || hit.alone.length !== 1) return undefined
  const { card, rows } = hit
  if (roleOfName(card.from) !== "dispatcher" || !factoryAsk(card)) return undefined
  return { card, repo: hit.repos[0]!, row: hit.alone[0]!, rows }
}

// Pure: the line a typed lgtm gets back, naming what it approved, the repo redacted; a yes that names no version (a card ops-wa never sent) on a card changed since its post says that it does not count for the merge.
export const lgtmLine = (
  card: Card,
  repo: string,
  n: number,
  { shown, terms }: { shown: string | undefined; terms: Terms | undefined },
): string => {
  const pr = terms ? redact(`${repo}#${n}`, terms) : `#${n}`
  return shown !== undefined || card.updatedAt === card.createdAt
    ? `approved ${pr} on ${tag(card.ref)}.`
    : `your yes to ${pr} is recorded on ${tag(card.ref)}, but that card changed after it was posted, so the merge does not count it: the card must be posted again.`
}

// The lines a reply gets back when it answers nothing, and when it answers.
export const NO_ID =
  "that reply names no card, so it answers nothing: reply with the number and the card's id, as 1 #i12."
export const notSent = (ref: number) =>
  `${tag(ref)} is no card I sent here, so this answers nothing: answer it in the Inbox.`
export const noRow = (ref: number, rows: number) =>
  rows === 0
    ? `${tag(ref)} asks nothing, so this answers nothing.`
    : `${tag(ref)} has no choice like that, so this answers nothing: reply with 1 to ${rows} and its id.`
export const answered = (ref: number, label: string) => `answered ${tag(ref)}: ${label}.`
export const olderCopy = (ref: number) =>
  `${tag(ref)} changed after this copy went out, so this answers nothing: while it still waits, answer its newest one, here or in the Inbox.`
export const oneRow = (ref: number) =>
  `${tag(ref)} takes one choice, so this answers nothing: reply with one number and its id.`
export const noneAlone = (ref: number, label: string) =>
  `${tag(ref)} takes ${label} on its own, so this answers nothing: reply with it alone, or with the rows you pick.`
export const notAnswered = (ref: number, why: string) =>
  ownerCase(`${tag(ref)} was not answered: ${why}. Answer it in the Inbox.`)

// Pure: the Inbox answer a row picks: a go row approves, the first of several go rows by its place, a no-go row denies.
export const answerOf = (
  rows: Sent["rows"],
  index: number,
): { action: "approve" | "deny"; option?: number } => {
  const row = rows[index]!
  if (!row.go) return { action: "deny" }
  return rows.filter((r) => r.go).length > 1
    ? { action: "approve", option: index }
    : { action: "approve" }
}
