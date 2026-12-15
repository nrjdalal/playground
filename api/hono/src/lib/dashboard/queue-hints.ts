// While messages wait in its queue, Claude Code fills its empty box with one of these dim hints (its prompt input's placeholder, 2.1.309 to 2.1.341) and draws the messages themselves above the box; the screen read drops the dimming, so a hint is matched whole.
export const QUEUED_HINTS = new Set([
  "Press up to edit queued messages",
  "Press up to edit queued messages, Enter to send them immediately",
  "Press up to edit queued messages, Enter to send them now",
  "Press up to select a queued message to edit, or Enter to send them now",
  "Press up to select a queued message, then Enter to edit it",
])

const LEAD = "Press up to "
// separators then a printable character carry a hint on past a known one's end, so "…them now, or…" reads as a new hint, while 2.1.341's "…them nowtengu_…" (packed) and 2.1.300 to 2.1.337's "…now:\0" (a header byte, then \0) do not
const CARRIES_ON = /^[ ,.;:]+[^\0-\x1f]/

// Each queue hint a Claude Code binary holds, a "Press up to " string naming the queue, in its 8-bit or UTF-16LE string table: how many it holds and the text of each one `known` lacks, read up to a quote or control byte.
export const unknownHints = (
  bin: Uint8Array,
  known: Set<string> = QUEUED_HINTS,
): { found: number; unknown: string[] } => {
  const buffer = Buffer.from(bin.buffer, bin.byteOffset, bin.byteLength)
  const unknown: string[] = []
  let found = 0
  for (const encoding of ["latin1", "utf16le"] as const) {
    const lead = Buffer.from(LEAD, encoding)
    const width = encoding === "utf16le" ? 2 : 1
    for (let at = buffer.indexOf(lead); at !== -1; at = buffer.indexOf(lead, at + 1)) {
      const text = buffer.toString(encoding, at, at + 160 * width)
      const words = text.split(/["'`\0-\x1f]/)[0]!
      if (!words.includes("queue")) continue
      found++
      const hint = [...known]
        .filter((each) => text.startsWith(each))
        .sort((a, b) => b.length - a.length)[0]
      if (hint === undefined || CARRIES_ON.test(text.slice(hint.length))) unknown.push(words)
    }
  }
  return { found, unknown }
}

// The check `bun run queue-hints` runs on the claude it is given: it passes with no claude installed, and fails on a binary holding a queue hint deliver does not know, or none at all, since either way deliver would read a busy session's box as holding a draft.
export const checkQueueHints = async (
  path: string | null,
): Promise<{ ok: boolean; message: string }> => {
  if (!path)
    return { ok: true, message: "queue-hints: no claude on PATH, so there is nothing to check" }
  const { found, unknown } = unknownHints(await Bun.file(path).bytes())
  if (found === 0)
    return {
      ok: false,
      message: `queue-hints: ${path} holds no queue hint starting "${LEAD}"; read its placeholder and update QUEUED_HINTS`,
    }
  if (unknown.length > 0)
    return {
      ok: false,
      message: `queue-hints: ${path} draws a queue hint QUEUED_HINTS lacks, so deliver refuses a busy session's messages: ${unknown.map((hint) => JSON.stringify(hint)).join(", ")}; the text can run on into the next string, so add the hint alone, as a busy session's box shows it, to api/hono/src/lib/dashboard/queue-hints.ts`,
    }
  return { ok: true, message: `queue-hints: all ${found} of ${path}'s queue hints are known` }
}
