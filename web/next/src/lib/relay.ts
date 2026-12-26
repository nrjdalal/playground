import type { RelayStatus } from "@api/hono"
import { type AnswerCard, answerKind, RELAY_ANSWER_KINDS, RELAY_PREFIX } from "@packages/message"

import { isRefused } from "@/lib/query"
import { fullTime } from "@/lib/time"

export const RELAY_STATUS_KEY = ["relay", "status"] as const

// How often the hosted dashboard asks again whether the Mac is there.
export const RELAY_STATUS_MS = 15_000

// Pure: the one line the hosted dashboard shows while the Mac is offline.
export const offlineLine = (since: string | null): string =>
  since ? `Your computer is offline since ${fullTime(since)}` : "Your computer is offline"

// Pure: where the dashboard's reads go: on the hosted build through the relay to the owner's Mac, at the relay's prefix plus their own path; the API's own routes, the session read among them, stay on base.
export const relayedBase = (base: string, hosted: boolean): string =>
  hosted ? `${base}${RELAY_PREFIX}` : base

// The one line the hosted dashboard shows where a composer or a write button would be, and the reason on a message it drops, in a browser that keeps no paired key.
export const READ_ONLY_LINE = "Read-only on Yard: send from your computer"

// What a paired hosted page shows on an Inbox card or a session's prompt whose answer the relay does not carry, in the Mac's own words for its refusal.
export const ON_THE_MAC_LINE = "Answer it on your computer"

export type YardWrites = { answers: (card: AnswerCard) => boolean; send: boolean }

// Pure: the writes a dashboard page offers: every one on a local stack; on the hosted build, in a browser that keeps a paired key, the composer's send and a card's answer, Later and Done where its kind is on RELAY_ANSWER_KINDS, the writes the relay carries; and none in a browser that keeps no key.
export const yardWrites = ({
  hosted,
  paired,
}: {
  hosted: boolean
  paired: boolean
}): YardWrites => ({
  answers: (card) =>
    !hosted || (paired && (RELAY_ANSWER_KINDS as readonly string[]).includes(answerKind(card))),
  send: !hosted || paired,
})

// How long the hosted dashboard waits before it reads the status again, after a read that says offline or fails.
export const RELAY_CONFIRM_MS = 1000

// The status the hosted dashboard trusts: one read, and when it says offline or fails, a second read confirmMs later, so a single offline answer from an instance that is still connecting never reads as offline.
export async function confirmedStatus(
  read: () => Promise<RelayStatus>,
  confirmMs = RELAY_CONFIRM_MS,
): Promise<RelayStatus> {
  try {
    const first = await read()
    if (first.online) return first
  } catch {}
  await new Promise((resolve) => setTimeout(resolve, confirmMs))
  return read()
}

export type GateView = "dashboard" | "wait" | { line: string }

// Pure: what the hosted dashboard's gate draws: the dashboard while the Mac is online, nothing while the first read or a read since the tab came back is on its way, so an offline answer from before the tab was hidden never shows, and otherwise the offline line, or a refused read's own words.
export function gateView({
  data,
  error,
  readAt,
  visibleAt,
}: {
  data: RelayStatus | undefined
  error: unknown
  readAt: number
  visibleAt: number
}): GateView {
  if (data?.online) return "dashboard"
  if ((!data && !error) || readAt < visibleAt) return "wait"
  if (data) return { line: offlineLine(data.since) }
  return { line: isRefused(error) ? (error as Error).message : "Your computer cannot be reached" }
}

type VisibleDocument = Pick<
  Document,
  "addEventListener" | "removeEventListener" | "visibilityState"
>

// Calls onVisible with the time each time the tab becomes visible again, and returns what stops it.
export function whenVisible(doc: VisibleDocument, onVisible: (at: number) => void): () => void {
  const listener = () => {
    if (doc.visibilityState === "visible") onVisible(Date.now())
  }
  doc.addEventListener("visibilitychange", listener)
  return () => doc.removeEventListener("visibilitychange", listener)
}
