import { join } from "node:path"

import { choicesOf } from "@packages/config/inbox"

import { checkoutRoot } from "@/lib/dashboard/fixture"
import { inboxInputSchema } from "@/lib/dashboard/inbox"
import { runArgv } from "@/lib/dashboard/run-argv"

// Past gh's own 60 s limit and a 10 s login read (packages/scripts/src/gh-read.ts, packages/settings/src/reviewers.ts), so a gh that hangs is refused as a failed read, in the check's own words.
const CHECK_TIMEOUT_MS = 90_000

// Why bun run ask refuses a preview card, or null: a card with a `Merge #<n> as shown` go row goes to packages/scripts/src/pr-merge/card-ready.ts as a child, as public-draft.ts's check does, so the merge gate's own readers judge it and stay out of the API's graph; exit 2 is a refusal on stdout, and any other exit but 0 refuses too, since a yes to a card nobody checked may not count. An item whose shape does not read starts no child, since its post refuses it.
export async function previewCardRefusal(
  input: unknown,
  { root = checkoutRoot(), run = runArgv }: { root?: string | null; run?: typeof runArgv } = {},
): Promise<string | null> {
  const item = inboxInputSchema.safeParse(input).data
  if (item?.kind !== "decision" || item.preview.type !== "ask") return null
  const rows = (choicesOf(item.preview)?.rows ?? []).flatMap((row) => (row.go ? [row.label] : []))
  if (!rows.some((row) => /^Merge #.* as shown/.test(row))) return null
  if (!root) return "this ask has no checkout to run the preview card check from"
  const { code, err, out } = await run(
    [
      process.execPath,
      "--no-env-file",
      join(root, "packages", "scripts", "src", "pr-merge", "card-ready.ts"),
      item.preview.text,
      ...rows,
    ],
    CHECK_TIMEOUT_MS,
  )
  if (code === 0) return null
  if (code === 2 && out) return out
  // a crash prints its source, the error, its stack, then Bun's version
  const reason = /^\w*error: .+/im.exec(err)?.[0]
  return `the preview card check failed (exit ${code}${reason ? `: ${reason}` : ""}), so this card posts nothing; run bun install in ${root} when a module is missing, then post again`
}
