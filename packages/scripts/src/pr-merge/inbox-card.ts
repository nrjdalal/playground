// The owner's yes as a gate reads it: an approved Inbox decision, the dispatcher's on one row for ship:merge's waiver (ship-merge.ts) and pr:merge's preview gate (preview.ts), or a typed card of any session's, a delete, for playground rm --card (rm.ts).

import { rowOfAnswer } from "@packages/config/inbox"

import { approvedWords } from "../../../../api/hono/src/lib/dashboard/approved-words"
import type { Run } from "./merge"

// An Inbox item as playground ask get prints it: the fields a gate reads.
export type InboxItem = {
  answer?: {
    at?: string
    choice?: string
    option?: number
    options?: number[]
    via?: string
    words?: string
    [key: string]: unknown
  }
  from?: string
  id?: string
  kind?: string
  preview?: {
    approve?: string
    options?: { label: string }[]
    questions?: unknown[]
    text?: string
    type?: string
    what?: string
    why?: string
  }
  status?: string
  title?: string
}

// An Inbox id as playground ask get takes it, a uuid or #iN, so a body's line passes no flag to it.
export const INBOX_ID = /^(#i\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/

// Pure: why a card does not give the owner's yes to one row: the dispatcher's decision, the owner's Approve (only the owner's own answer sets approved, .agents/dashboard/asks.md), unchanged since, on the row takes accepts, or on a card whose own type is typed, which has no rows and may come from any session (no dispatcher). unnamed: what the card's words leave out, already in at's words; use: what the caller takes it for; unproven: takes a yes with no answer.words too, from a Dashboard older than that key, which cannot show whether the card changed since, but never one given on WhatsApp.
export function cardRefusals(
  at: string,
  item: InboxItem | string | null,
  {
    unnamed,
    unproven = false,
    use,
    ...yes
  }: {
    unnamed: (item: InboxItem) => string[]
    unproven?: boolean
    use: string
  } & ({ dispatcher: string; row: string; takes: (label: string) => boolean } | { typed: string }),
): string[] {
  if (item === null || typeof item === "string")
    return [`${at} did not read (${item ?? "not read"})`]
  const refusals: string[] = []
  if (item.kind !== "decision") refusals.push(`${at} is a ${item.kind}, not a decision`)
  if ("dispatcher" in yes && item.from !== yes.dispatcher)
    refusals.push(`${at} is from ${item.from}, not ${yes.dispatcher}`)
  if ("typed" in yes && item.preview?.type !== yes.typed)
    refusals.push(`${at} is no ${yes.typed} decision`)
  if (item.status !== "approved")
    refusals.push(`${at} reads ${item.status}, not approved by the owner`)
  refusals.push(...unnamed(item))
  if (item.status !== "approved") return refusals
  const { approve, options, questions, type } = item.preview ?? {}
  const { choice, option, via, words } = item.answer ?? {}
  if (words === undefined && via === "whatsapp")
    refusals.push(
      `${at} was approved on WhatsApp, which does not say which version it showed: post a new card and have it approved in the Inbox`,
    )
  else if (words === undefined && !unproven)
    refusals.push(
      `${at} does not record what the owner approved, so an edit since would not show: update the Dashboard it was answered on and post the card again`,
    )
  if (
    words !== undefined &&
    words !== approvedWords({ preview: item.preview ?? {}, title: item.title ?? "" })
  )
    refusals.push(`${at} was edited after the owner's yes: post a new card`)
  if (questions || item.answer?.options)
    refusals.push(`${at} is a multi-question ask: ${use} takes a single-question decision`)
  else if (choice !== "approve")
    refusals.push(`${at} was approved by ${choice}, whose own words name no row`)
  // The row the owner's Approve picked, read as the Inbox reads it; a decision whose rows its poster did not write names no row.
  else if ("typed" in yes) return refusals
  else if (type !== "ask" || !(options || approve))
    refusals.push(`${at} has no "${yes.row}" row: its poster wrote none`)
  else {
    const label = rowOfAnswer({ approve, options, type }, { choice, option })?.label ?? ""
    if (!yes.takes(label.trim()))
      refusals.push(`${at} approved option ${option ?? 0} "${label}", not "${yes.row}"`)
  }
  return refusals
}

// Runs playground with these arguments, whose verbs read the live Dashboard's Inbox; a test hands in a stub.
export const runPlayground: Run = async (args) => {
  const proc = Bun.spawn(["playground", ...args], {
    stderr: "pipe",
    stdin: "ignore",
    stdout: "pipe",
  })
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { code, stderr, stdout }
}

// The Inbox item playground ask get prints, else why it did not read: its stderr less bun run's own command line.
export async function readItem(ask: Run, id: string): Promise<InboxItem | string> {
  const said = `playground ask get ${id}`
  try {
    const { code, stderr, stdout } = await ask(["ask", "get", id])
    if (code !== 0) {
      const why = stderr
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith("$ "))
        .join("; ")
      return `${said} exited ${code}: ${why}`
    }
    return JSON.parse(stdout.slice(stdout.indexOf("{"))) as InboxItem
  } catch (error) {
    return `${said}: ${(error as Error).message}`
  }
}
