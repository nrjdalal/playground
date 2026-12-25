import { type GitCount, withGitCount } from "../../packages/safe-delete/src/git"
import { check } from "./no-extensions-write"
import { noteUnread, type Reading, withReading } from "./shell"

declare const self: Worker

// Runs the hook's check off the main thread, so a step the deadline cannot interrupt never blocks the thread that refuses; it answers with the check's refusal and what its reader noted; its starts of git add to the call's own count.
self.onmessage = async (
  event: MessageEvent<
    { environment: Record<string, string | undefined>; raw: string } & Partial<GitCount>
  >,
) => {
  const { starts, until } = event.data
  const reading: Reading = {}
  const judge = () => withReading(reading, () => check(event.data.raw, event.data.environment))
  const reason = await (starts && until !== undefined
    ? withGitCount({ note: noteUnread, starts, until }, judge)
    : judge())
  self.postMessage({ reason, unread: reading.unread })
}
