// The ship PR body's result lines, each keyed by the pinned sha: the new-user gate prints its own, the ship skill's rehearsal writes the other, and ship:merge reads both.

// The new-user gate's word: PASS when every step passed, FAIL when one failed or the run stopped short, INCONCLUSIVE when none failed and one or more never ran, which holds a ship as FAIL does.
export type GateWord = "FAIL" | "INCONCLUSIVE" | "PASS"

export const gateLine = (sha: string, word: GateWord): string => `New-user gate at ${sha}: ${word}`

// The line a ship whose gate the owner chose to skip holds in place of the gate's FAIL or INCONCLUSIVE line: ship:merge reads the Inbox decision it names.
export const waiverLine = (sha: string, id: string): string =>
  `New-user gate at ${sha}: waived by Inbox ${id}`

// The one row label a waiver's decision offers and the owner approves, word for word: words read by a pattern let a negation ("Do not skip ...") through.
export const WAIVER_LABEL = "Ship everything now, skip the new-user check this once"

// A rehearsal line's result once nothing needed rehearsing: the candidate changes no update path.
export const REHEARSAL_SKIPPED = "not needed"

// The rehearsal line: a PASS names the box it ran in, `PASS in <box>`, which ship:merge checks is one ship:rehearsal new made.
export const rehearsalLine = (sha: string, result: string, box?: string): string =>
  `Invitee rehearsal at ${sha}: ${result}${box ? ` in ${box}` : ""}`
