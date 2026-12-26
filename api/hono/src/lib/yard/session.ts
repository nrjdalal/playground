import { db, session } from "@packages/db"
import { and, gt, inArray } from "drizzle-orm"

const BEAT_MS = 30_000

type Held = { close: () => void; sessionId: string }

// The connections open on this instance, each with the session it opened with.
const held = new Set<Held>()
let timer: ReturnType<typeof setInterval> | undefined

// One read for every connection held; a read that throws says nothing about a session, so it closes none and the next beat asks again.
const beat = async () => {
  const asked = [...held]
  const ids = asked.map(({ sessionId }) => sessionId)
  const rows = await db
    .select({ id: session.id })
    .from(session)
    .where(and(inArray(session.id, ids), gt(session.expiresAt, new Date())))
  const live = new Set(rows.map(({ id }) => id))
  for (const { close, sessionId } of asked) if (!live.has(sessionId)) close()
}

// Closes a connection within a beat of its session's end, read by id since the API's host never sees the web's cookie. Returns what stops the watch.
export const followSession = (sessionId: string, close: () => void) => {
  const one = { close, sessionId }
  held.add(one)
  timer ??= setInterval(
    () => void beat().catch((error) => console.error("[yard] session read failed", error)),
    BEAT_MS,
  )
  return () => {
    held.delete(one)
    if (held.size > 0) return
    clearInterval(timer)
    timer = undefined
  }
}
