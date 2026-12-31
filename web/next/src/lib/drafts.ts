import { useSyncExternalStore } from "react"

import { attachmentUrl, isAttachmentId } from "@/lib/attachments"
import type { OutboxAttachment } from "@/lib/outbox"
import { withRef } from "@/lib/reply"

// What the composer holds for a session and has not sent, its words and the files already uploaded for them, or an Inbox draft card's changed words (cardDraftKey) with base, the poster's words they were typed over; agent is the id of the session it was typed to, which stays through a new name (followNames).
export type Draft = { agent?: string; attachments: OutboxAttachment[]; base?: string; text: string }
export type Drafts = Record<string, Draft>

export const DRAFTS_KEY = "dashboard.composer.drafts.v1"

// An Inbox draft card's changed words sit in the same store under its item's own key, prefixed apart from the session names the composer keys by, so a list refresh or a shelf move that remounts the card gives them back.
export const cardDraftKey = (id: string) => `inbox:${id}`

const KINDS = new Set(["image", "pdf", "text"])
const EMPTY: Drafts = {}

const isEmpty = (draft: Draft) => !draft.text.trim() && !draft.attachments.length

// Pure: the drafts a stored value holds, keeping only a file the API would name, its preview rebuilt from its id, so a hand-edited value never points an image at another site.
export function parseDrafts(raw: string | null): Drafts {
  if (!raw) return EMPTY
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return EMPTY
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return EMPTY
  const drafts: Drafts = {}
  for (const [to, entry] of Object.entries(value)) {
    if (!entry || typeof entry !== "object") continue
    const { agent, attachments, base, text } = entry as Record<string, unknown>
    const files = (Array.isArray(attachments) ? attachments : []).flatMap((file) => {
      const { id, kind, name, size } = (file ?? {}) as Record<string, unknown>
      if (typeof id !== "string" || !isAttachmentId(id)) return []
      if (typeof kind !== "string" || !KINDS.has(kind)) return []
      if (typeof name !== "string" || typeof size !== "number") return []
      const ref: OutboxAttachment = {
        id,
        kind: kind as OutboxAttachment["kind"],
        name,
        previewUrl: kind === "image" ? attachmentUrl(id) : null,
        size,
      }
      return [ref]
    })
    const draft: Draft = {
      ...(typeof agent === "string" && { agent }),
      attachments: files,
      ...(typeof base === "string" && { base }),
      text: typeof text === "string" ? text : "",
    }
    if (!isEmpty(draft)) drafts[to] = draft
  }
  return drafts
}

// Pure: the drafts with one session's replaced, an empty one removing it.
export function putDraft(drafts: Drafts, to: string, draft: Draft): Drafts {
  const rest = { ...drafts }
  delete rest[to]
  return isEmpty(draft) ? rest : { ...rest, [to]: draft }
}

// The files a restored draft still holds, dropping only those the API answers are gone; one it cannot ask about stays, and the send then says what is missing.
export async function keptAttachments(
  refs: OutboxAttachment[],
  gone: (id: string) => Promise<boolean>,
): Promise<OutboxAttachment[]> {
  const answers = await Promise.all(refs.map((ref) => gone(ref.id).catch(() => false)))
  return refs.filter((_, i) => !answers[i])
}

// Whether the dashboard no longer keeps a file: files leave the folder a week after they arrive.
export async function attachmentGone(id: string): Promise<boolean> {
  const url = attachmentUrl(id)
  if (!url) return true
  const response = await fetch(url, { credentials: "include", method: "HEAD" })
  return response.status === 404
}

// The drafts in this tab, read from localStorage and kept here too, so a blocked or private window still keeps a draft across a session switch; another tab's write arrives through the storage event.
let current: Drafts | null = null
const listeners = new Set<() => void>()

const readStored = (): Drafts | null => {
  try {
    return parseDrafts(localStorage.getItem(DRAFTS_KEY))
  } catch {
    return null
  }
}

export function readDrafts(): Drafts {
  if (current === null) current = readStored() ?? EMPTY
  return current
}

type Add = (kept: Draft | undefined, box: Draft) => Draft

// Writes one session's draft over what storage holds now, so another tab's drafts for other sessions stay: where that session's draft is already, since another tab may know a newer name, else under the name it has now. A draft that left `to` since the box was drawn keeps what the box has not shown (draftSaver's add).
export function saveDraft(to: string, draft: Draft, add: Add = (_, box) => box): void {
  const drafts = readStored() ?? readDrafts()
  const holds = Object.keys(drafts).find((n) => draft.agent && drafts[n]?.agent === draft.agent)
  const at = holds ?? nameOf(draft.agent, to)
  store(putDraft(drafts, at, at === to ? draft : add(drafts[at], draft)))
}

function store(next: Drafts): void {
  if (JSON.stringify(next) === JSON.stringify(readDrafts())) return
  current = next
  try {
    if (Object.keys(current).length) localStorage.setItem(DRAFTS_KEY, JSON.stringify(current))
    else localStorage.removeItem(DRAFTS_KEY)
  } catch {}
  for (const listener of listeners) listener()
}

// Each session's newest name on a board this tab read, by its id, but a name two live sessions share, whose views have no box (noBoxWhy).
let names: ReadonlyMap<string, string> = new Map()
export const nameOf = (agent: string | undefined, name: string): string =>
  (agent && names.get(agent)) || name

// Takes each board before it is drawn: a session with a new name keeps its draft, its words and files before any that name already held, and an agent that takes the old name does not get it. A draft stays where it is while its session is not on this board, shares its name with another, or has the primary dispatcher's, whose open box would write over it.
export function followNames(workers: { name: string; sessionId: string }[], primary?: string) {
  const alone = workers.filter((w) => workers.every((o) => o === w || o.name !== w.name))
  const named = alone.filter((w) => w.name !== primary)
  const board = new Map(named.map((w) => [w.sessionId, w.name]))
  names = new Map([...names, ...board])
  const nameNow = (to: string, { agent = "" }: Draft) => board.get(agent) ?? to
  const moves = ([to, draft]: [string, Draft]) => Number(nameNow(to, draft) !== to)
  if (!Object.entries(readDrafts()).some(moves)) return
  const drafts = Object.entries(readStored() ?? readDrafts()).sort((a, b) => moves(a) - moves(b))
  const next: Drafts = {}
  for (const [to, draft] of drafts) {
    const name = nameNow(to, draft)
    const held = next[name]
    const text = [draft.text, held?.text ?? ""].filter((words) => words.trim()).join("\n")
    const attachments = draft.attachments.concat(held?.attachments ?? [])
    next[name] = { ...draft, attachments, text }
  }
  store(next)
}

const draftKey = (draft: Draft) =>
  !isEmpty(draft) &&
  JSON.stringify([draft.agent, draft.text, draft.attachments.map((file) => file.id), draft.base])

// One composer's saves: it writes only when its own words or files, or the id they are for, differ from what it last loaded or saved, and an empty box with nothing to clear never does, so a render with nothing new here (an idle tab's composer re-rendering on every dashboard frame) never writes its stale box over a draft typed in another tab. take gives the box, once it has a new name, its draft as it is stored.
export function draftSaver(to: string, initial: Draft | undefined) {
  let last = initial ?? { attachments: [], text: "" }
  let shown = to
  // the box with what a kept draft holds past the box's last save, on a new line when that save held no words
  const add: Add = (kept = last, box) => {
    const files = kept.attachments.filter((f) => last.attachments.every(({ id }) => id !== f.id))
    const base = last.text.trim() ? last.text : ""
    const words = kept.text.startsWith(base) ? kept.text.slice(base.length) : ""
    const text = box.text.trim()
      ? box.text + (base || !words ? "" : "\n") + words
      : words.replace(/^\n/, "")
    return { ...box, attachments: box.attachments.concat(files), text }
  }
  const save = (draft: Draft) => {
    if (draftKey(draft) === draftKey(last)) return
    saveDraft(shown, draft, add)
    last = draft
  }
  const take = (name: string): Draft => {
    shown = name
    last = readDrafts()[name] ?? last
    return last
  }
  return Object.assign(save, { take })
}

const subscribe = (onChange: () => void) => {
  const onStorage = (event: StorageEvent) => {
    if (event.key !== DRAFTS_KEY && event.key !== null) return
    current = null
    onChange()
  }
  listeners.add(onChange)
  window.addEventListener("storage", onStorage)
  return () => {
    listeners.delete(onChange)
    window.removeEventListener("storage", onStorage)
  }
}

// Whether one session holds a draft, for its sidebar row's Draft mark: none on the server's first paint, then this browser's. A boolean, so a key typed into one composer re-renders no row whose mark stays as it was.
export const useDrafted = (to: string): boolean =>
  useSyncExternalStore(
    subscribe,
    () => Boolean(readDrafts()[to]),
    () => false,
  )

// One session's draft, for the line that stands in its box's place: none on the server's first paint.
export const useDraft = (to: string): Draft | null =>
  useSyncExternalStore(
    subscribe,
    () => readDrafts()[to] ?? null,
    () => null,
  )

// Pure: what that line says is kept of a draft, its words following a colon; nothing for no draft.
export const keptLine = (draft: Draft | null): string => {
  const count = draft?.attachments.length ?? 0
  const files = count > 1 ? `${count} files` : count ? "file" : ""
  if (draft?.text.trim())
    return files ? `Your words and your ${files} are kept:` : "Your words are kept:"
  return files ? `Your ${files} ${count > 1 ? "are" : "is"} kept.` : ""
}

// Pure: what the composer's box holds once it takes words handed to it (a failed message's Edit), after anything already typed, or null when it takes none: words for another session, or the very hand-off it took already, since React's development run of a new composer's effects twice would take one twice before it clears. A message of files alone hands back no words, so what is typed stays as it is. A card's Reply hands its ref alone, which goes before what is typed (withRef).
export function takeHanded<Handed extends { ref?: number; text: string; to: string }>(
  typed: string,
  handed: Handed | null,
  to: string,
  taken: Handed | null,
): string | null {
  if (!handed || handed.to !== to || handed === taken) return null
  if (handed.ref !== undefined) return withRef(typed, handed.ref)
  return typed.trim() && handed.text
    ? `${typed}\n${handed.text}`
    : typed.trim()
      ? typed
      : handed.text
}

// The owner's words a poster's edit replaced, with the poster's text they were typed over, waiting behind Restore my edit.
export type Waiting = { base: string; text: string }

// Pure: a draft card's box once its poster's words change from base to posted: the poster's words always, and the owner's own, typed over base, waiting to be restored (PG-3176).
export const posterEdit = (
  owner: string,
  base: string,
  posted: string,
): { draft: string; waiting: Waiting | null } => ({
  draft: posted,
  waiting: owner !== base && owner !== posted ? { base, text: owner } : null,
})

// Pure: a draft card's box as it mounts, from its kept copy and its poster's text: kept words typed over an older text give way to the newer one as posterEdit does, else the kept words or the poster's (PG-3230).
export const cardStart = (
  kept: Draft | undefined,
  posted: string,
): { draft: string; waiting: Waiting | null } =>
  kept?.base !== undefined && kept.base !== posted
    ? posterEdit(kept.text, kept.base, posted)
    : { draft: kept?.text ?? posted, waiting: null }

// Pure: what a draft card keeps: words waiting to be restored while the box holds the poster's text, so a remount gives them back, else the box's own words over the poster's text, none when they match it.
export const cardKept = (draft: string, posted: string, waiting: Waiting | null): Draft =>
  waiting && draft === posted
    ? { attachments: [], base: waiting.base, text: waiting.text }
    : { attachments: [], base: posted, text: draft === posted ? "" : draft }
