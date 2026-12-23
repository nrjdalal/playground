#!/usr/bin/env -S bun --no-env-file

const OPTIONAL_CHECKS = ["CodeRabbit"]
const GREEN = ["neutral", "skipped", "success"]

// The one rule for a clean merge: CLEAN, or UNSTABLE with something not green, and no check but an optional one (CodeRabbit) not green.
export const mergeClear = (merge: string, notGreen: string[]): boolean =>
  (merge === "CLEAN" || (merge === "UNSTABLE" && notGreen.length > 0)) &&
  notGreen.every((c) => OPTIONAL_CHECKS.includes(c))

// A draft passes only where the owner's word is the merge, a repo or PR in prBoard.manual.
export const draftClear = (draft: boolean, manual: boolean): boolean => !draft || manual

// The names in a list of check runs and commit statuses, one `name<TAB>status<TAB>conclusion` per line (a status is `completed` with its state), that are not completed as success, neutral or skipped.
export const notGreenIn = (tsv: string): string[] =>
  tsv
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split("\t"))
    .filter(([, status, conclusion]) => status !== "completed" || !GREEN.includes(conclusion ?? ""))
    .map(([name]) => name!)

if (import.meta.main) {
  const [merge = "", ...flags] = process.argv.slice(2)
  const stray = flags.find((f) => f !== "--draft" && f !== "--manual")
  if (stray) {
    console.log(`blocked: unknown flag ${stray}`)
    process.exit(1)
  }
  const bad = notGreenIn(await Bun.stdin.text())
  const heldDraft = !draftClear(flags.includes("--draft"), flags.includes("--manual"))
  const clear = mergeClear(merge, bad) && !heldDraft
  console.log(
    clear
      ? `clear: ${merge}`
      : `blocked: ${merge}${bad.length ? `, not green: ${bad.join(", ")}` : ""}${heldDraft ? ", a draft outside prBoard.manual" : ""}`,
  )
  process.exit(clear ? 0 : 1)
}
