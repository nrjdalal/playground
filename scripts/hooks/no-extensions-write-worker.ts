import { check } from "./no-extensions-write"
import { type Reading, withReading } from "./shell"

declare const self: Worker

// Runs the hook's check off the main thread, so a step the deadline cannot interrupt never blocks the thread that refuses; it answers with the check's refusal and what its reader noted.
self.onmessage = async (
  event: MessageEvent<{ environment: Record<string, string | undefined>; raw: string }>,
) => {
  const reading: Reading = {}
  const reason = await withReading(reading, () => check(event.data.raw, event.data.environment))
  self.postMessage({ reason, unread: reading.unread })
}
