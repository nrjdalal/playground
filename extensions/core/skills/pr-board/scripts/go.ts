#!/usr/bin/env -S bun --no-env-file

const OPTIONAL_CHECKS = ["CodeRabbit"]
const GREEN = ["neutral", "skipped", "success"]

// The one rule for a clean merge: CLEAN, or UNSTABLE with an optional check (CodeRabbit) the only one not green.
export const mergeClear = (merge: string, notGreen: string[]): boolean =>
  merge === "CLEAN" ||
  (merge === "UNSTABLE" &&
    notGreen.length > 0 &&
    notGreen.every((c) => OPTIONAL_CHECKS.includes(c)))

// The names in a check-runs list, one `name<TAB>status<TAB>conclusion` per line, that are not completed as success, neutral or skipped.
export const notGreenIn = (tsv: string): string[] =>
  tsv
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split("\t"))
    .filter(([, status, conclusion]) => status !== "completed" || !GREEN.includes(conclusion ?? ""))
    .map(([name]) => name!)

if (import.meta.main) {
  const merge = process.argv[2] ?? ""
  const bad = notGreenIn(await Bun.stdin.text())
  const clear = mergeClear(merge, bad)
  console.log(
    clear
      ? `clear: ${merge}`
      : `blocked: ${merge}${bad.length ? `, not green: ${bad.join(", ")}` : ""}`,
  )
  process.exit(clear ? 0 : 1)
}
