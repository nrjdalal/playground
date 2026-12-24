import { describe, expect, test } from "bun:test"
import { join } from "node:path"

import { ChannelView } from "../../../../../../web/next/src/components/yard/channel-view"
import { InviteRequest } from "../../../../../../web/next/src/components/yard/invite-request"
import { makeQueryClient } from "../../../../../../web/next/src/lib/query"
import { messagesKey } from "../../../../../../web/next/src/lib/yard"
import { CHANNELS_KEY, INVITES_KEY } from "../../../../../../web/next/src/lib/yard-api"

const web = join(import.meta.dir, "../../../../../../web/next")
const { createElement } = (await import(Bun.resolveSync("react", web))) as {
  createElement: (type: unknown, props?: unknown, ...children: unknown[]) => unknown
}
const { renderToStaticMarkup } = (await import(Bun.resolveSync("react-dom/server", web))) as {
  renderToStaticMarkup: (node: unknown) => string
}
const { QueryClientProvider } = (await import(Bun.resolveSync("@tanstack/react-query", web))) as {
  QueryClientProvider: unknown
}

const channel = {
  id: "c1",
  joined: true,
  kind: "channel",
  mentions: 0,
  name: "made-up",
  topic: null,
  unread: 0,
}
const failed = { error: new Error("Unauthorized"), status: "error" }
const good = (data: unknown) => ({ data, dataUpdatedAt: Date.now(), status: "success" })

const draw = (view: unknown, props: object, reads: [readonly unknown[], object][]) => {
  const client = makeQueryClient()
  client.setDefaultOptions({ queries: { retryOnMount: false } })
  for (const [queryKey, state] of reads)
    client.getQueryCache().build(client, { queryKey }).setState(state)
  return renderToStaticMarkup(
    createElement(QueryClientProvider, { client }, createElement(view, props)),
  )
}

// each said that the channel or the request does not exist, or showed an empty channel
describe("Yard shows a read that was refused in its own words", () => {
  const props = { id: "c1", role: "owner", shell: "yard" }

  test("the channels' read", () => {
    const html = draw(ChannelView, props, [[CHANNELS_KEY, failed]])
    expect(html).toContain("Unauthorized")
    expect(html).not.toContain("No such channel")
  })

  test("a channel's messages", () => {
    const html = draw(ChannelView, props, [
      [CHANNELS_KEY, good([channel])],
      [messagesKey("c1"), failed],
    ])
    expect(html).toContain("made-up")
    expect(html).toContain("Unauthorized")
  })

  test("an invite request", () => {
    const html = draw(InviteRequest, { id: "i1", role: "owner" }, [
      [[...INVITES_KEY, "i1"], failed],
    ])
    expect(html).toContain("Unauthorized")
    expect(html).not.toContain("No invite request has this link")
  })
})
