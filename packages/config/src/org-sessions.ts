import type { Org } from "./org"

// One stored session as a pass that sends sessions to a model reads it, from the claude_session row and its claude_entry lines.
export type StoredSession = {
  cwds: string[]
  id: string
  kind: string
  labels: string[]
  lines: { kind: string; text: string }[]
  parentId: string | null
}

export const orgSession = (_session: StoredSession, _terms: Org["sessions"]): boolean => false

export const orgSessions = (_sessions: StoredSession[], _terms: Org["sessions"]): Set<string> =>
  new Set()
