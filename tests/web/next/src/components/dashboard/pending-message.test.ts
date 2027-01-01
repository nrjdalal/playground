import { describe, expect, test } from "bun:test"
import { join } from "node:path"

import { DashboardContext } from "../../../../../../web/next/src/components/dashboard/dashboard"
import { WorkerStream } from "../../../../../../web/next/src/components/dashboard/worker-stream"
import { DashboardChats, outboxMessage } from "../../../../../../web/next/src/lib/chat"
import { type OutboxMessage, WHY_HOLD_MS } from "../../../../../../web/next/src/lib/outbox"
import { messageTime } from "../../../../../../web/next/src/lib/time"

// React resolves from the web app's own packages, which this directory cannot see; the two calls the test makes are typed here rather than through a path into node_modules.
type Node = unknown
type CreateElement = (type: unknown, props?: unknown, ...children: Node[]) => Node
const web = join(import.meta.dir, "../../../../../../web/next")
const { createElement } = (await import(Bun.resolveSync("react", web))) as {
  createElement: CreateElement
}
const { renderToStaticMarkup } = (await import(Bun.resolveSync("react-dom/server", web))) as {
  renderToStaticMarkup: (node: Node) => string
}
const { QueryClient, QueryClientProvider } = (await import(
  Bun.resolveSync("@tanstack/react-query", web)
)) as { QueryClient: new () => unknown; QueryClientProvider: unknown }

const ago = (ms: number) => new Date(Date.now() - ms).toISOString()

// The session's stream as the page draws it, with one message sent from here.
const draw = (more: Partial<OutboxMessage>, commandSince?: string) => {
  const at = ago(60_000)
  const message: OutboxMessage = {
    at,
    attachments: [],
    attempts: 1,
    code: null,
    deliveredAt: null,
    entryId: null,
    id: "m1",
    reason: null,
    retryAt: null,
    sawPicker: false,
    sessionId: "s1",
    state: "typed",
    text: "which branch?",
    to: "calm-dial",
    typedAt: at,
    unanswered: false,
    unreached: 0,
    ...more,
  }
  const chats = new DashboardChats({ label: (name) => name })
  chats.chat("calm-dial").messages = [outboxMessage(message)]
  const worker = {
    commandSince,
    feed: [],
    light: "working",
    name: "calm-dial",
    role: "worker",
    sessionId: "s1",
    tasks: [],
  }
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      createElement(
        DashboardContext,
        { value: { chats, dispatcher: null, outbox: { messages: [message] }, streams: new Map() } },
        createElement(WorkerStream, { needs: [], now: new Date(), worker }),
      ),
    ),
  )
}
const held = { code: "QUEUED", reason: "held", state: "queued" } as const
const shown = (html: string) => /<span aria-hidden="true"[^>]*>(Queued[^<]*)</.exec(html)?.[1]
const spoken = (html: string) =>
  /<span class="sr-only"[^>]*>((?:Queued|Sent)[^<]*)</.exec(html)?.[1]

describe("a waiting message's footer", () => {
  test("says the session runs a command, and since when, to the eye and to a screen reader", () => {
    const since = ago(120_000)
    const html = draw({}, since)
    const why = `Queued: CalmDial is running a command since ${messageTime(since, new Date())}`
    expect(shown(html)).toBe(why)
    expect(spoken(html)).toBe(why)
  })

  test("says the session compacts", () => {
    const html = draw({ ...held, compacting: true })
    expect(shown(html)).toBe("Queued: CalmDial is compacting its memory")
    expect(spoken(html)).toBe("Queued: CalmDial is compacting its memory")
  })

  test("shows no line when nothing says what holds it, its words on the mark alone", () => {
    const html = draw(held)
    expect(html).toContain("which branch?")
    expect(shown(html)).toBeUndefined()
    expect(spoken(html)).toBe("Queued: CalmDial has it, or takes it once free")
  })

  test("shows no line before it has waited its 5 seconds, nor before the command has run that long", () => {
    const early = ago(WHY_HOLD_MS - 2_000)
    expect(shown(draw({ at: early }, ago(120_000)))).toBeUndefined()
    expect(shown(draw({}, early))).toBeUndefined()
  })

  test("goes with the message, once the session's transcript holds it", () => {
    const html = draw({ deliveredAt: ago(1_000), entryId: "e1", state: "delivered" }, ago(120_000))
    expect(html).not.toContain("which branch?")
    expect(shown(html)).toBeUndefined()
  })
})
