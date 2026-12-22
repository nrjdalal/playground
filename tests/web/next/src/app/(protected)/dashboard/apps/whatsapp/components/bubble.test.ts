import { describe, expect, test } from "bun:test"
import { join } from "node:path"

import { Bubble } from "../../../../../../../../../../web/next/src/app/(protected)/dashboard/apps/whatsapp/components/bubble"
import { bubblesOf } from "../../../../../../../../../../web/next/src/lib/whatsapp-chat"

// React resolves from the web app's own packages, which this directory cannot see; the two calls the test makes are typed here rather than through a path into node_modules.
type Node = unknown
type CreateElement = (type: unknown, props?: unknown, ...children: Node[]) => Node
const web = join(import.meta.dir, "../../../../../../../../../../web/next")
const { createElement } = (await import(Bun.resolveSync("react", web))) as {
  createElement: CreateElement
}
const { renderToStaticMarkup } = (await import(Bun.resolveSync("react-dom/server", web))) as {
  renderToStaticMarkup: (node: Node) => string
}

type ChatLine = Parameters<typeof bubblesOf>[0][number]

const asked: ChatLine = {
  at: "2026-01-01T09:00:00.000Z",
  from: "owner",
  id: "a",
  kind: "text",
  text: "push it to tomorrow",
}
const reply: ChatLine = {
  at: "2026-01-01T09:30:00.000Z",
  from: "playground",
  id: "b",
  kind: "text",
  quote: { id: "a", text: "push it to tomorrow" },
  text: "moved",
}
const drawn = (lines: ChatLine[]) =>
  renderToStaticMarkup(createElement(Bubble, { bubble: bubblesOf(lines).bubbles.at(-1)! }))

describe("a quote's name", () => {
  test("reads You over the owner's words while the chat holds them", () => {
    expect(drawn([asked, reply])).toContain(">You<")
  })

  test("is left out once the quoted message has left the chat, its words staying", () => {
    const html = drawn([reply])
    expect(html).toContain("push it to tomorrow")
    expect(html).not.toContain(">Playground<")
    expect(html).not.toContain(">You<")
  })
})
