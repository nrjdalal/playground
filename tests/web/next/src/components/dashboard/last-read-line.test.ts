import { afterEach, describe, expect, mock, spyOn, test } from "bun:test"
import { join } from "node:path"

import { AllowlistDataTable } from "../../../../../../web/next/src/app/(console)/console/(access)/allowlist/components/data-table"
import { UsersDataTable } from "../../../../../../web/next/src/app/(console)/console/(access)/users/components/data-table"
import { ActivityDataTable } from "../../../../../../web/next/src/app/(console)/console/activity/components/data-table"
import { WaitlistDataTable } from "../../../../../../web/next/src/app/(console)/console/waitlist/components/data-table"
import { PlanView } from "../../../../../../web/next/src/app/(protected)/dashboard/apps/plan/components/plan-view"
import { PreviewsView } from "../../../../../../web/next/src/app/(protected)/dashboard/apps/previews/components/previews-view"
import { UsageView } from "../../../../../../web/next/src/app/(protected)/dashboard/apps/usage/components/usage-view"
import { VaultView } from "../../../../../../web/next/src/app/(protected)/dashboard/apps/vault/components/vault-view"
import { Sandbox } from "../../../../../../web/next/src/app/(protected)/dashboard/apps/whatsapp/components/sandbox"
import { WhatsappView } from "../../../../../../web/next/src/app/(protected)/dashboard/apps/whatsapp/components/whatsapp-view"
import { SessionsDataTable } from "../../../../../../web/next/src/app/(protected)/dashboard/sessions/components/data-table"
import { DashboardContext } from "../../../../../../web/next/src/components/dashboard/dashboard"
import { HEADER_GAP } from "../../../../../../web/next/src/components/dashboard/last-read-line"
import { Pages } from "../../../../../../web/next/src/components/dashboard/pages"
import { PullRequests } from "../../../../../../web/next/src/components/dashboard/pull-requests"
import { ThreadView } from "../../../../../../web/next/src/components/dashboard/thread-view"
import { SubagentSteps } from "../../../../../../web/next/src/components/dashboard/worker-stream"
import { SessionView } from "../../../../../../web/next/src/components/sessions/session-view"
import { Accounts } from "../../../../../../web/next/src/components/settings/accounts"
import { Extensions } from "../../../../../../web/next/src/components/settings/extensions"
import { Harness } from "../../../../../../web/next/src/components/settings/harness"
import { Jobs } from "../../../../../../web/next/src/components/settings/jobs"
import { MacChecks } from "../../../../../../web/next/src/components/settings/mac-checks"
import { Privacy } from "../../../../../../web/next/src/components/settings/privacy"
import { Templates } from "../../../../../../web/next/src/components/settings/templates"
import { Account } from "../../../../../../web/next/src/components/yard/account"
import { Approve } from "../../../../../../web/next/src/components/yard/approve"
import { ChannelView } from "../../../../../../web/next/src/components/yard/channel-view"
import { InviteRequest } from "../../../../../../web/next/src/components/yard/invite-request"
import { ACCOUNTS_QUERY_KEY } from "../../../../../../web/next/src/lib/accounts"
import { AGENTS_QUERY_KEY } from "../../../../../../web/next/src/lib/agents"
import { config } from "../../../../../../web/next/src/lib/config"
import {
  BUNDLED_QUERY_KEY,
  EXTENSIONS_QUERY_KEY,
} from "../../../../../../web/next/src/lib/extensions"
import { ALPHA_QUERY_KEY, HARNESSES_QUERY_KEY } from "../../../../../../web/next/src/lib/harness"
import { JOBS_QUERY_KEY } from "../../../../../../web/next/src/lib/jobs"
import { LOCKED_COPY_KEY } from "../../../../../../web/next/src/lib/locked-copy"
import { LIVE_CHECKS_QUERY_KEY } from "../../../../../../web/next/src/lib/onboard"
import { PLAN_QUERY_KEY } from "../../../../../../web/next/src/lib/plan"
import { PREVIEWS_QUERY_KEY } from "../../../../../../web/next/src/lib/previews"
import { PRIVACY_KEYS, privacyQueryKey } from "../../../../../../web/next/src/lib/privacy"
import { makeQueryClient } from "../../../../../../web/next/src/lib/query"
import { REPORT_QUERY_KEY } from "../../../../../../web/next/src/lib/report"
import { TEMPLATE_SETTING_QUERY_KEY } from "../../../../../../web/next/src/lib/templates"
import { THREADS_QUERY_KEY } from "../../../../../../web/next/src/lib/threads"
import { USAGE_QUERY_KEY } from "../../../../../../web/next/src/lib/usage"
import { VAULT_KEY } from "../../../../../../web/next/src/lib/vault"
import { WHATSAPP_KEYS, whatsappQueryKey } from "../../../../../../web/next/src/lib/whatsapp"
import { WHATSAPP_QUERY_KEY } from "../../../../../../web/next/src/lib/whatsapp-chat"
import { SANDBOX_QUERY_KEY } from "../../../../../../web/next/src/lib/whatsapp-sandbox"
import { messagesKey, YARD_KEY } from "../../../../../../web/next/src/lib/yard"
import {
  BOTS_KEY,
  CHANNELS_KEY,
  INVITES_KEY,
  TOKENS_KEY,
} from "../../../../../../web/next/src/lib/yard-api"
import { ChangelogView } from "../../../../../../web/next/src/plugins/changelog/view"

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
type Key = readonly unknown[]
type Query = { fetch: () => Promise<unknown>; setState: (state: object) => void }
type Client = {
  getQueryCache: () => {
    build: (client: unknown, options: { queryKey: Key }) => Query
    find: (filters: { queryKey: Key }) => Query
  }
  setDefaultOptions: (options: object) => void
}
const { QueryClientProvider } = (await import(Bun.resolveSync("@tanstack/react-query", web))) as {
  QueryClientProvider: unknown
}

const NOTE = "Could not refresh. This is the last list that loaded."
const REFUSED = "the API is away"

type Page = {
  // words the page draws from its good read
  holds: string
  name: string
  props?: object
  // what each read the page draws from holds, the one that fails first
  reads: [Key, unknown][]
  view: unknown
}

const login = { accounts: [], login: true, scope: "made-up-me" }
const worker = { model: null, name: "made-up", role: "dispatcher", sessionId: "s1", tasks: [] }
const session = {
  children: [],
  costUsd: 0,
  id: "s1",
  kind: "worker",
  prUrls: [],
  start: { kind: "fresh" },
}
const report = { earlier: [], problems: [], report: null, stale: false }
const plan = { order: null, plan: null, problems: ["the plan's one odd line"], stale: false }

const alpha: [Key, unknown] = [ALPHA_QUERY_KEY, "claude-code"]
const harnesses: [Key, unknown] = [
  HARNESSES_QUERY_KEY,
  [{ checks: [], id: "claude-code", label: "Claude Code", ready: true, refusal: null }],
]
const switched: [Key, unknown] = [
  ["dispatcher", "switch"],
  { ask: null, harness: null, reason: null, state: "idle", step: null, to: null },
]

const extensions: [Key, unknown] = [EXTENSIONS_QUERY_KEY, []]
const bundled: [Key, unknown] = [BUNDLED_QUERY_KEY, { bundled: [{ name: "whatsapp", on: false }] }]
const numbers: [Key, unknown][] = [
  [whatsappQueryKey(WHATSAPP_KEYS.device), "0001"],
  [ACCOUNTS_QUERY_KEY, login],
  [whatsappQueryKey(WHATSAPP_KEYS.owner), "0002"],
]

const channels: [Key, unknown] = [
  CHANNELS_KEY,
  [
    {
      id: "c1",
      joined: true,
      kind: "channel",
      mentions: 0,
      name: "made-up",
      topic: null,
      unread: 0,
    },
  ],
]
const message = {
  at: "2026-10-06T12:00:00.000Z",
  channel: "c1",
  from: { device: "web", login: "made-up-me" },
  id: "m1",
  kind: "text",
  links: [],
  status: "sent",
  text: "one odd message",
}
const messages: [Key, unknown] = [messagesKey("c1"), [message]]
const channel = { props: { id: "c1", role: "owner" }, view: ChannelView }
const request = {
  createdAt: "2026-10-06T12:00:00.000Z",
  expiresAt: null,
  forLogin: "one-odd-login",
  id: "i1",
  requestedBy: null,
  status: "requested",
}

// a table's rows draw in a browser alone, so its count stands for them
const table = (name: string, key: string, sort: string, view: unknown): Page => ({
  holds: "0 of 7",
  name,
  reads: [
    [
      [key, "", [{ desc: true, id: sort }], {}],
      { pageParams: [1], pages: [{ hasNextPage: false, page: 1, rows: [], total: 7 }] },
    ],
  ],
  view,
})

const key = {
  account: "taylor",
  changedAt: "2026-12-31T10:00:00Z",
  folder: "Shared",
  kind: "key",
  login: "",
  name: "One odd key",
  notes: "",
  service: "playground-one-odd-key",
  values: [{ label: "Key", service: "playground-one-odd-key" }],
  website: "",
}
const vault: [Key, unknown] = [VAULT_KEY, { items: [key], off: null }]
const backup: [Key, unknown] = [
  LOCKED_COPY_KEY,
  { computer: "made-up", copy: null, off: null, stays: [], travels: [] },
]

const PAGES: Page[] = [
  table("the console's Activity", "console-activity", "createdAt", ActivityDataTable),
  table("the console's Allowlist", "console-allowlist", "createdAt", AllowlistDataTable),
  table("the console's Users", "console-users", "lastActive", UsersDataTable),
  table("the console's Waitlist", "console-waitlist", "createdAt", WaitlistDataTable),
  table("the Sessions table", "sessions", "lastActive", SessionsDataTable),
  { ...channel, holds: "one odd message", name: "a Yard channel", reads: [channels, messages] },
  {
    ...channel,
    holds: "one odd message",
    name: "a Yard channel's messages",
    reads: [messages, channels],
  },
  {
    holds: "one odd message",
    name: "Yard > Approve a message",
    props: { id: "m1" },
    reads: [[[...YARD_KEY, "message", "m1"], message]],
    view: Approve,
  },
  {
    holds: "one-odd-login",
    name: "Yard > Approve an invite request",
    props: { id: "i1", role: "owner" },
    reads: [[[...INVITES_KEY, "i1"], request]],
    view: InviteRequest,
  },
  {
    holds: "No invite request has this link.",
    name: "Yard > Approve an invite request that is gone",
    props: { id: "i1", role: "owner" },
    reads: [[[...INVITES_KEY, "i1"], null]],
    view: InviteRequest,
  },
  {
    holds: "No tokens yet.",
    name: "Yard > Account",
    props: { role: "owner" },
    reads: [
      [TOKENS_KEY, []],
      [BOTS_KEY, []],
      [INVITES_KEY, [request]],
    ],
    view: Account,
  },
  {
    holds: "work",
    name: "Settings > Accounts",
    reads: [
      [
        ACCOUNTS_QUERY_KEY,
        {
          ...login,
          accounts: [
            { email: null, key: "zai", label: "work", own: false, provider: "glm", stored: true },
          ],
        },
      ],
    ],
    view: Accounts,
  },
  {
    holds: "First wins when two have the same skill.",
    name: "Settings > Extensions",
    reads: [extensions, bundled, ...numbers],
    view: Extensions,
  },
  {
    holds: "Bundled with Playground",
    name: "Settings > Extensions, the bundled ones",
    reads: [bundled, extensions, ...numbers],
    view: Extensions,
  },
  {
    holds: "Saved as 0001.",
    name: "Settings > Extensions, the WhatsApp numbers",
    reads: [...numbers, bundled, extensions],
    view: Extensions,
  },
  {
    holds: "Claude Code",
    name: "Settings > Harness, the cards",
    reads: [harnesses, alpha, switched],
    view: Harness,
  },
  {
    holds: "Claude Code",
    name: "Settings > Harness, Alpha's pick",
    reads: [alpha, harnesses, switched],
    view: Harness,
  },
  {
    holds: "Claude Code",
    name: "Settings > Harness, a switch",
    reads: [switched, alpha, harnesses],
    view: Harness,
  },
  {
    holds: "A switch saves whether the job runs",
    name: "Settings > Jobs",
    reads: [
      [JOBS_QUERY_KEY, []],
      [ACCOUNTS_QUERY_KEY, login],
    ],
    view: Jobs,
  },
  {
    holds: 'value="made-up/vault"',
    name: "Settings > Privacy",
    reads: [
      [privacyQueryKey(PRIVACY_KEYS.archive), "made-up/vault"],
      [ACCOUNTS_QUERY_KEY, login],
      [privacyQueryKey(PRIVACY_KEYS.names), []],
    ],
    view: Privacy,
  },
  {
    holds: "Night shift",
    name: "Settings > Templates",
    reads: [
      [
        TEMPLATE_SETTING_QUERY_KEY,
        {
          defaults: [],
          rows: [
            {
              brief: "night.md",
              harness: "claude-code",
              id: "night-shift",
              kind: "orchestrator",
              label: "Night shift",
            },
          ],
        },
      ],
      [ACCOUNTS_QUERY_KEY, login],
    ],
    view: Templates,
  },
  {
    holds: "No changes yet",
    name: "Changelog",
    reads: [[["apps", "changelog"], { entries: [], seenAt: null }]],
    view: ChangelogView,
  },
  {
    holds: "the plan&#x27;s one odd line",
    name: "Plan",
    props: { search: "?view=plan" },
    reads: [[PLAN_QUERY_KEY, plan]],
    view: PlanView,
  },
  {
    holds: "No report yet",
    name: "Plan > Report",
    reads: [
      [REPORT_QUERY_KEY, report],
      [PLAN_QUERY_KEY, plan],
    ],
    view: PlanView,
  },
  {
    holds: "one-odd-file.txt",
    name: "Previews",
    reads: [[PREVIEWS_QUERY_KEY, { previews: [], problems: ["one-odd-file.txt"] }]],
    view: PreviewsView,
  },
  {
    holds: "one odd transcript",
    name: "Usage",
    reads: [
      [
        USAGE_QUERY_KEY,
        { accounts: [], problems: ["one odd transcript"], sessions: [], windows: null },
      ],
    ],
    view: UsageView,
  },
  { holds: "One odd key", name: "Vault", reads: [vault, backup], view: VaultView },
  {
    holds: "Not backed up yet",
    name: "Vault, its backup",
    reads: [backup, vault],
    view: VaultView,
  },
  {
    holds: "Live, read-only",
    name: "WhatsApp",
    reads: [[WHATSAPP_QUERY_KEY, { lines: [] }]],
    view: WhatsappView,
  },
  {
    holds: "Start over",
    name: "WhatsApp > Sandbox",
    reads: [[SANDBOX_QUERY_KEY, { lines: [] }]],
    view: Sandbox,
  },
  {
    holds: "No pages",
    name: "a session's Pages",
    props: { all: false, session: "made-up" },
    reads: [[[...PREVIEWS_QUERY_KEY, "pages", "made-up"], { previews: [], problems: [] }]],
    view: Pages,
  },
  {
    holds: "No open pull requests",
    name: "a session's Pull requests",
    props: { worker },
    reads: [[AGENTS_QUERY_KEY, { agents: [], pullsQueue: [], sockets: {}, workQueue: null }]],
    view: PullRequests,
  },
  {
    holds: "No steps yet.",
    name: "a subagent's steps",
    props: { agentId: "a1", running: false, worker },
    reads: [[["subagent-steps", "s1", "a1"], []]],
    view: SubagentSteps,
  },
  {
    holds: "Log",
    name: "a session",
    props: { id: "s1" },
    reads: [
      [["session", "s1"], session],
      [
        ["session-entries", "s1", false],
        { pageParams: [null], pages: [{ before: null, entries: [] }] },
      ],
    ],
    view: SessionView,
  },
  {
    holds: "No lines",
    name: "a session's log",
    props: { id: "s1" },
    reads: [
      [
        ["session-entries", "s1", false],
        { pageParams: [null], pages: [{ before: null, entries: [] }] },
      ],
      [["session", "s1"], session],
    ],
    view: SessionView,
  },
  {
    holds: "The day so far",
    name: "a thread",
    props: { id: "k7mq" },
    reads: [
      [
        [...THREADS_QUERY_KEY, "messages", "k7mq"],
        {
          entries: [],
          thread: { id: "k7mq", lastReadAt: null, title: "The day so far", unread: 0 },
        },
      ],
    ],
    view: ThreadView,
  },
]

test("a session whose pull request is late spins in its Pull requests pane, and never reads as none or as refused (PG-4760)", () => {
  const late = { late: true, reason: "GitHub has not answered yet", setup: false }
  const agents = [{ pr: null, pullProblem: late, sessionId: worker.sessionId }]
  const page = {
    holds: "",
    props: { worker },
    reads: [[AGENTS_QUERY_KEY, { agents, sockets: {}, workQueue: null }]],
    view: PullRequests,
  } as Omit<Page, "name">
  const drawn = draw(page, "good")
  expect(drawn).toContain("animate-spin")
  expect(drawn).not.toContain("GitHub")
  expect(drawn).not.toContain("No pull request")
})

// The page with every read landed but the first, whose last try ended as told: it landed, it failed after one that landed, or it has never landed.
const draw = (page: Omit<Page, "name">, first: "failed" | "good" | "never", state: object = {}) =>
  html(page, clientOf(page, first, state))

const clientOf = (
  { reads }: Omit<Page, "name">,
  first: "failed" | "good" | "never",
  state = {},
) => {
  // a page that mounts on a failed read reads again at once and shows its first load, so this one holds that read back
  const client = makeQueryClient() as unknown as Client
  client.setDefaultOptions({ queries: { retryOnMount: false } })
  for (const [i, [queryKey, data]] of reads.entries()) {
    const fails = i === 0 && first !== "good"
    client
      .getQueryCache()
      .build(client, { queryKey })
      .setState({
        data: i === 0 && first === "never" ? undefined : data,
        dataUpdatedAt: Date.now(),
        error: fails ? new Error(REFUSED) : null,
        status: fails ? "error" : "success",
        errorUpdateCount: fails ? 1 : 0,
        ...(i === 0 ? state : {}),
      })
  }
  return client
}

const html = ({ props, view }: Omit<Page, "name">, client: Client) => {
  const { search, ...rest } = { search: "", ...props }
  const board = {
    allowed: true,
    dispatcher: "dispatcher",
    outbox: { messages: [] },
    workers: [],
  }
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(
        NuqsTestingAdapter,
        { searchParams: search },
        createElement(DashboardContext, { value: board }, createElement(view, rest)),
      ),
    ),
  )
}

// A page drew its error in place of what it held, so one failed read on its timer emptied it.
describe("a page whose read fails", () => {
  afterEach(() => {
    mock.restore()
  })

  test.each(PAGES.map((page) => [page.name, page] as const))(
    "%s keeps what it holds under one line, which goes at the next good read",
    (_, page) => {
      const good = draw(page, "good")
      expect(good).toContain(page.holds)
      expect(good).not.toContain(NOTE)
      const failed = draw(page, "failed")
      expect(failed.split(NOTE)).toHaveLength(2)
      expect(failed).not.toContain(REFUSED)
      expect(failed).toContain(page.holds)
    },
  )

  test.each(PAGES.map((page) => [page.name, page] as const))(
    "%s shows its error alone while no read has landed",
    (_, page) => {
      const never = draw(page, "never")
      expect(never).toContain(REFUSED)
      expect(never).not.toContain(NOTE)
    },
  )

  // the page's own read runs again, answered as the API answers a person who is signed out or has lost access
  const refusals = [
    [401, "UNAUTHORIZED", "Unauthorized"],
    [403, "FORBIDDEN", "Forbidden"],
  ] as const
  test.each(
    PAGES.flatMap((page) => refusals.map((refusal) => [page.name, ...refusal, page] as const)),
  )("%s shows a %i alone, with nothing it held", async (_, status, code, message, page) => {
    const client = clientOf(page, "good")
    expect(html(page, client)).toContain(page.holds)
    const api = spyOn(globalThis, "fetch").mockImplementation((async () =>
      Response.json({ error: { code, message } }, { status })) as unknown as typeof fetch)
    await expect(
      client.getQueryCache().find({ queryKey: page.reads[0]![0] }).fetch(),
    ).rejects.toThrow(message)
    expect(api).toHaveBeenCalledTimes(1)
    const refused = html(page, client)
    expect(refused).toContain(message)
    expect(refused).not.toContain(NOTE)
    expect(refused).not.toContain(page.holds)

    // a page that reads on a timer asks again: its words stay up until that read is answered
    let answer = (_: Response) => {}
    api.mockImplementation(
      (() =>
        new Promise((resolve) => {
          answer = resolve
        })) as unknown as typeof fetch,
    )
    const next = client.getQueryCache().find({ queryKey: page.reads[0]![0] }).fetch()
    expect(html(page, client)).toBe(refused)
    answer(Response.json({ error: { code, message } }, { status }))
    await expect(next).rejects.toThrow(message)
    expect(html(page, client)).toBe(refused)
  })

  const later = PAGES.flatMap((page) =>
    page.reads.slice(1).map((read, i) => {
      const reads = [read, ...page.reads.filter((other) => other !== read)]
      return [page.name, i + 2, { ...page, reads }] as const
    }),
  )
  test.each(later)("%s follows the rule for its read %i too", (_, __, page) => {
    const failed = draw(page, "failed")
    expect(failed.split(NOTE)).toHaveLength(2)
    expect(failed).not.toContain(REFUSED)
    expect(failed).toContain(page.holds)
    expect(draw(page, "never")).toContain(REFUSED)
  })

  test("Plan > Report keeps its lanes under the line when the agents' read fails", () => {
    const page = PAGES.find((page) => page.name === "Plan > Report")!
    const agents: [Key, unknown] = [AGENTS_QUERY_KEY, { agents: [] }]
    const html = draw({ ...page, reads: [agents, ...page.reads] }, "failed")
    expect(html.split(NOTE)).toHaveLength(2)
    expect(html).toContain(page.holds)
  })

  test("Settings > this computer's checks keep what they list under the line, and stay out with none read", () => {
    const check = { fix: null, name: "made-up", need: null, status: "MISSING" }
    const page = {
      holds: "1 thing to fix",
      reads: [[LIVE_CHECKS_QUERY_KEY, { checks: [check] }]] as [Key, unknown][],
      view: MacChecks,
    }
    expect(draw(page, "good")).not.toContain(NOTE)
    expect(draw(page, "failed")).toContain(page.holds)
    expect(draw(page, "failed").split(NOTE)).toHaveLength(2)
    expect(draw(page, "never")).toBe("")
  })

  test("Settings > Harness shows nothing on the tunnel's address, whichever of its reads failed, nor before they land", () => {
    const harness = PAGES.filter((page) => page.name.startsWith("Settings > Harness"))
    const tunnel = config as { tunnel: boolean }
    expect(draw({ ...harness[0]!, reads: [] }, "good")).toBe("")
    tunnel.tunnel = true
    try {
      for (const page of harness)
        for (const first of ["failed", "good", "never"] as const) expect(draw(page, first)).toBe("")
    } finally {
      tunnel.tunnel = false
    }
  })

  test("a session's log says so in the gap over its row, so the line is whole on a phone and the switch beside the title stays put", () => {
    const log = PAGES.find((page) => page.name === "a session's log")!
    const [over, row] = draw(log, "failed").split('id="log-heading"')
    expect(over).toContain(NOTE)
    expect(over!.slice(over!.lastIndexOf("<p"))).toContain(HEADER_GAP)
    expect(row).not.toContain(NOTE)
  })

  test("each section of Settings says so in the gap over it, so the line is whole on a phone beside no button", () => {
    const sections = PAGES.filter((page) => page.name.startsWith("Settings > "))
    expect(sections.length).toBeGreaterThan(5)
    for (const page of sections) {
      const [over, row] = draw(page, "failed").split(/<h2 id="settings-/)
      expect(over).toContain(NOTE)
      expect(over!.slice(over!.lastIndexOf("<p"))).toContain(HEADER_GAP)
      expect(row).not.toContain(NOTE)
    }
  })

  test("a session's Load older that fails keeps the log and says older lines did not load, not that the log is old", () => {
    const log = PAGES.find((page) => page.name === "a session's log")!
    const html = draw(log, "failed", { fetchMeta: { fetchMore: { direction: "forward" } } })
    expect(html).toContain(log.holds)
    expect(html).toContain(`Older lines did not load: ${REFUSED}`)
    expect(html).not.toContain(NOTE)
  })

  test("a session's Load older that is refused shows one error, since the log goes with it", () => {
    const log = PAGES.find((page) => page.name === "a session's log")!
    const html = draw(log, "never", { fetchMeta: { fetchMore: { direction: "forward" } } })
    expect(html).toContain("The log did not load")
    expect(html).not.toContain("Older lines did not load")
  })
})
