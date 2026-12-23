import { afterEach, describe, expect, mock, spyOn, test } from "bun:test"
import { join } from "node:path"

import { AllowlistDataTable } from "../../../../../../web/next/src/app/(console)/console/(access)/allowlist/components/data-table"
import { UsersDataTable } from "../../../../../../web/next/src/app/(console)/console/(access)/users/components/data-table"
import { ActivityDataTable } from "../../../../../../web/next/src/app/(console)/console/activity/components/data-table"
import { WaitlistDataTable } from "../../../../../../web/next/src/app/(console)/console/waitlist/components/data-table"
import { SessionsDataTable } from "../../../../../../web/next/src/app/(protected)/dashboard/sessions/components/data-table"
import { useSkills } from "../../../../../../web/next/src/components/dashboard/composer"
import { DashboardContext } from "../../../../../../web/next/src/components/dashboard/dashboard"
import { PreviewPane } from "../../../../../../web/next/src/components/dashboard/preview-pane"
import { SystemPanel } from "../../../../../../web/next/src/components/dashboard/system-panel"
import { Harness } from "../../../../../../web/next/src/components/settings/harness"
import { MacChecks } from "../../../../../../web/next/src/components/settings/mac-checks"
import { useOwnerZone } from "../../../../../../web/next/src/hooks/use-owner-zone"
import { ALPHA_QUERY_KEY, HARNESSES_QUERY_KEY } from "../../../../../../web/next/src/lib/harness"
import { LIVE_CHECKS_QUERY_KEY } from "../../../../../../web/next/src/lib/onboard"
import { OPS_QUERY_KEY, useOps } from "../../../../../../web/next/src/lib/ops"
import { makeQueryClient } from "../../../../../../web/next/src/lib/query"
import { STACKS_QUERY_KEY } from "../../../../../../web/next/src/lib/stacks"
import { SYSTEM_QUERY_KEY } from "../../../../../../web/next/src/lib/system"
import { readTemplates, TEMPLATES_QUERY_KEY } from "../../../../../../web/next/src/lib/templates"
import { THREADS_QUERY_KEY, useThreads } from "../../../../../../web/next/src/lib/threads"
import { useChangelogUnread } from "../../../../../../web/next/src/plugins/changelog/unread"

const web = join(import.meta.dir, "../../../../../../web/next")
const { createElement } = (await import(Bun.resolveSync("react", web))) as {
  createElement: (type: unknown, props?: unknown, ...children: unknown[]) => unknown
}
const { renderToStaticMarkup } = (await import(Bun.resolveSync("react-dom/server", web))) as {
  renderToStaticMarkup: (node: unknown) => string
}
const { NuqsTestingAdapter } = (await import(Bun.resolveSync("nuqs/adapters/testing", web))) as {
  NuqsTestingAdapter: unknown
}
const { QueryClientProvider, useQuery } = (await import(
  Bun.resolveSync("@tanstack/react-query", web)
)) as { QueryClientProvider: unknown; useQuery: (options: object) => unknown }
type Query = {
  fetch: () => Promise<unknown>
  queryKey: readonly unknown[]
  setState: (state: object) => void
  state: { data: unknown; error: Error | null }
}
type Client = {
  getQueryCache: () => { findAll: (filters: { queryKey: readonly unknown[] }) => Query[] }
  setDefaultOptions: (options: object) => void
}

const REFUSALS = [
  [401, "UNAUTHORIZED", "Unauthorized"],
  [403, "FORBIDDEN", "Forbidden"],
] as const

const hook = (use: () => unknown) => () => {
  use()
  return null
}

// each read the pages' own test (last-read-line.test.ts) does not hold: where it draws, its key, and whether that place shows a read's error in words
const READS: [name: string, view: unknown, key: readonly unknown[], shows: boolean][] = [
  ["a session's skills", hook(() => useSkills("s1")), ["skills"], false],
  ["Settings > Harness, Alpha's pick", Harness, ALPHA_QUERY_KEY, true],
  ["Settings > Harness, the cards", Harness, HARNESSES_QUERY_KEY, true],
  ["Settings > Harness, a switch", Harness, ["dispatcher", "switch"], true],
  ["Settings > this Mac's checks", MacChecks, LIVE_CHECKS_QUERY_KEY, false],
  ["the changelog's unread count", hook(() => useChangelogUnread(true)), ["apps"], false],
  ["the console's Activity", ActivityDataTable, [], true],
  ["the console's Allowlist", AllowlistDataTable, [], true],
  ["the console's Users", UsersDataTable, [], true],
  ["the console's Waitlist", WaitlistDataTable, [], true],
  ["the ops jobs", hook(() => useOps(true)), OPS_QUERY_KEY, false],
  ["the owner's time zone", hook(useOwnerZone), ["setting", "clock.ownerZone"], false],
  ["the Preview tab's stacks", PreviewPane, STACKS_QUERY_KEY, false],
  ["the Sessions table", SessionsDataTable, [], true],
  ["the System panel", SystemPanel, SYSTEM_QUERY_KEY, true],
  [
    "the template picker",
    hook(() => useQuery({ queryFn: readTemplates, queryKey: TEMPLATES_QUERY_KEY })),
    TEMPLATES_QUERY_KEY,
    false,
  ],
  ["the Threads group", hook(() => useThreads(true, 1)), THREADS_QUERY_KEY, false],
]

const draw = (client: Client, view: unknown) =>
  renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(
        NuqsTestingAdapter,
        { searchParams: "" },
        createElement(
          DashboardContext,
          { value: { allowed: true, outbox: { messages: [] }, workers: [] } },
          createElement(view),
        ),
      ),
    ),
  )

describe("every other read follows the failed read rule", () => {
  afterEach(() => {
    mock.restore()
  })

  test.each(
    READS.flatMap(([name, ...read]) =>
      REFUSALS.map(([status, code, message]) => [name, code, ...read, status, message] as const),
    ),
  )("%s, %s", async (_, code, view, queryKey, shows, status, message) => {
    const client = makeQueryClient() as unknown as Client
    client.setDefaultOptions({ queries: { retryOnMount: false } })
    draw(client, view)
    const [query] = client.getQueryCache().findAll({ queryKey })
    query!.setState({ data: { held: true }, dataUpdatedAt: Date.now(), status: "success" })
    spyOn(globalThis, "fetch").mockImplementation((async () =>
      Response.json({ error: { code, message } }, { status })) as unknown as typeof fetch)
    await expect(query!.fetch()).rejects.toThrow(message)
    expect(query!.state.data).toBeUndefined()
    if (shows) expect(draw(client, view)).toContain(message)
  })
})
