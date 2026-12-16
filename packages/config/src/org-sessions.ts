import type { Org } from "./org"

// One stored session as a pass that sends sessions to a model reads it: its cwd and project dir with each line's cwd, its name, branch and PR URLs, its lines in order (claude_entry's kind and text), and its parent.
export type StoredSession = {
  cwds: string[]
  id: string
  kind: string
  labels: string[]
  lines: { kind: string; text: string }[]
  parentId: string | null
}

// Pure: the terms every pass that sends stored sessions to a model or a file reads, refused while an org is linked (an org scope in the data folder beside core and the login, which the pass reads with scopesIn(), or a work org in config) but neither pattern is set, since such a pass would drop none of that org's work and look the same as one with none to drop.
export const orgSessionTerms = (
  org: Pick<Org, "sessions" | "work">,
  linkedOrgs: string[],
): Org["sessions"] => {
  const linked = linkedOrgs.length > 0 || Boolean(org.work.org)
  if (linked && !org.sessions.names && !org.sessions.products) {
    throw new Error(
      "an org is linked, but PLAYGROUND_ORG_NAMES and PLAYGROUND_ORG_PRODUCTS are both empty: set them before a pass sends stored sessions to a model",
    )
  }
  return org.sessions
}

// A folder of another extension or another login's org scope, whose sessions are that org's work whether or not its terms are set.
const OTHER_SCOPE = /\/extensions\/(?!core(?:\/|$))|\/orgs\/(?!home(?:\/|$))/

const regexOf = (value: string | undefined): RegExp | null =>
  value ? new RegExp(value, "i") : null

// Pure: whether a stored session is an org's work, which a pass that sends sessions to a model or a file drops: it names the org (a cwd, a label or any line matching sessions.names), it ran under another extension or org scope, or it is headless and its first non-empty prompt matches one of the org's products (sessions.products), since a product run names no org.
export const orgSession = (session: StoredSession, terms: Org["sessions"]): boolean => {
  const names = regexOf(terms.names)
  const products = regexOf(terms.products)
  const texts = [...session.cwds, ...session.labels, ...session.lines.map((line) => line.text)]
  if (names && texts.some((text) => names.test(text))) return true
  if (session.cwds.some((cwd) => OTHER_SCOPE.test(cwd))) return true
  if (!products || session.kind !== "headless") return false
  const first = session.lines.find(
    (line) => (line.kind === "prompt" || line.kind === "human") && line.text.trim() !== "",
  )
  return Boolean(first && products.test(first.text.trim()))
}

// Pure: the ids of every org session and every session under one by parent, at any depth, so a matched run's subagents go with it; a parent missing from the list (filtered out before) carries none of its children with it, so pass every session the read holds.
export const orgSessions = (sessions: StoredSession[], terms: Org["sessions"]): Set<string> => {
  const dropped = new Set(sessions.filter((s) => orgSession(s, terms)).map((s) => s.id))
  let grew = true
  while (grew) {
    grew = false
    for (const s of sessions) {
      if (s.parentId && dropped.has(s.parentId) && !dropped.has(s.id)) {
        dropped.add(s.id)
        grew = true
      }
    }
  }
  return dropped
}
