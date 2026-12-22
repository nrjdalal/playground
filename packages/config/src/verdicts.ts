// The verdicts a Playground PR's gates and the Dashboard read, in one module both import, so a format change or a stricter reading cannot leave one reader behind. Every verdict comment is posted as the repo's owner, or from a reviewer login on a repo the gh account owns or github.reviewerRepos lists. Three kinds, each a comment's first line: the reviewer's score, which pr:merge gates on, the tester's word on its drive, which pr:merge gates a web/next diff on and the Dashboard shows, and the new-user gate's word, which pr:merge gates an installer or first-run diff on.

export type GateName = "new-user" | "review" | "tester"

// round and score: a review's.
export type Verdict = {
  at: string
  createdAt?: string
  gate: GateName
  pass: boolean
  round?: number
  score?: number
  text: string
  url?: string
}

// ## ReviewBot · round 2: 5/5 at 69a6a4c · 0 blocking, ... or ZeroStarter's plain ## Review · round 2: ...
const REVIEW = /^##\s*Review(?:Bot)?\s*·\s*round\s+(\d+):\s*(\d)\/5\s+at\s+([0-9a-f]{7,40})/i

// A review header's opening alone, which REVIEW must then read whole: ## ReviewBot · round 3 with its score on the next line is malformed.
const REVIEW_HEAD = /^##\s*(Review(?:Bot)?)\s*·\s*round\s+(\d+)/i

// ## TesterBot · PASS at 69a6a4c · ... or ZeroStarter's plain ## Tester · PASS at ...
const TESTER = /^##\s*Tester(?:Bot)?\s*·\s*(PASS|FAIL)\s+at\s+([0-9a-f]{7,40})/i

// ## NewUserGate · INCONCLUSIVE at 69a6a4c · 6 of 7 passed, 1 inconclusive; 7. Usage: ...
const NEW_USER = /^##\s*NewUserGate\s*·\s*(PASS|FAIL|INCONCLUSIVE)\s+at\s+([0-9a-f]{7,40})/i

// Pure: the verdict a comment's first line carries, a review, a tester's word or the new-user gate's, null for any other comment.
export function verdictOf(body: string): Verdict | null {
  const line = body.trimStart().split("\n")[0]?.trim() ?? ""
  const review = REVIEW.exec(line)
  if (review) {
    const [, round, score, at = ""] = review
    return {
      at: at.toLowerCase(),
      gate: "review",
      pass: score === "5",
      round: Number(round),
      score: Number(score),
      text: line,
    }
  }
  const newUser = NEW_USER.exec(line)
  if (newUser) {
    const [, word = "", at = ""] = newUser
    return {
      at: at.toLowerCase(),
      gate: "new-user",
      pass: word.toUpperCase() === "PASS",
      text: line,
    }
  }
  const tester = TESTER.exec(line)
  if (tester) {
    const [, word = "", at = ""] = tester
    return { at: at.toLowerCase(), gate: "tester", pass: word.toUpperCase() === "PASS", text: line }
  }
  return null
}

// Pure: the report for a review header with no score on its own line, null for any other comment.
export const malformedOf = (body: string): string | null => {
  const line = body.trimStart().split("\n")[0]?.trim() ?? ""
  const head = REVIEW_HEAD.exec(line)
  if (!head || REVIEW.test(line)) return null
  const [opening, name, round] = head
  return `malformed verdict: \`${opening}\` has no \`: <s>/5 at <sha7>\` on its header line, so no gate reads it; repost it as one line: \`## ${name} · round ${round}: <s>/5 at <sha7> · ...\``
}

// Pure: the verdicts a comment carries, none or one.
export const verdictsOf = (body: string): Verdict[] => {
  const verdict = verdictOf(body)
  return verdict ? [verdict] : []
}

// A verdict's sha names the head when it is a prefix of it (a sha7 or the whole sha).
export const atHead = (at: string, head: string): boolean =>
  at.length >= 7 && head.toLowerCase().startsWith(at.toLowerCase())
