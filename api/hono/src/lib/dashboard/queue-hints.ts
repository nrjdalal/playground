// While messages wait in its queue, Claude Code fills its empty box with one of these dim hints (its prompt input's placeholder, 2.1.309 to 2.1.341) and draws the messages themselves above the box; the screen read drops the dimming, so a hint is matched whole.
export const QUEUED_HINTS = new Set([
  "Press up to edit queued messages",
  "Press up to edit queued messages, Enter to send them immediately",
  "Press up to edit queued messages, Enter to send them now",
  "Press up to select a queued message to edit, or Enter to send them now",
  "Press up to select a queued message, then Enter to edit it",
])

export const unknownHints = (
  _bin: Uint8Array,
  _known: Set<string> = QUEUED_HINTS,
): { found: number; unknown: string[] } => ({ found: 0, unknown: [] })

export const checkQueueHints = async (
  _path: string | null,
): Promise<{ ok: boolean; message: string }> => ({
  ok: true,
  message: "",
})
