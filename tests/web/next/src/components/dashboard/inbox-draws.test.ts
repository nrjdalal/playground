import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test"
import { join } from "node:path"

import type { InboxItem } from "../../../../../../api/hono/src/lib/dashboard/inbox"
import { DashboardContext } from "../../../../../../web/next/src/components/dashboard/dashboard"
import {
  dropKept,
  Inbox,
  runWrite,
  useOpened,
} from "../../../../../../web/next/src/components/dashboard/inbox"
import { EMPTY_PICKS, readPicks, savePicks } from "../../../../../../web/next/src/lib/ask-picks"
import { cardDraftKey, readDrafts, saveDraft } from "../../../../../../web/next/src/lib/drafts"
import {
  INBOX_QUERY_KEY,
  inboxView,
  scheduleChoices,
  type Shelf,
  targetStep,
} from "../../../../../../web/next/src/lib/inbox"
import { INBOX_STORE_KEY } from "../../../../../../web/next/src/lib/inbox-store"
import { needsYouAnchor } from "../../../../../../web/next/src/lib/needs-you"

// What the Inbox draws beside every page, and when: a card on a shelf nobody has opened is not drawn, and one an update did not change is not drawn again (PG-4734).
type Node = unknown
type Client = {
  setQueryData: (key: unknown, data: unknown) => void
}
const web = join(import.meta.dir, "../../../../../../web/next")
const { createElement, useState } = (await import(Bun.resolveSync("react", web))) as {
  createElement: (type: unknown, props?: unknown, ...children: Node[]) => Node
  useState: <T>(first: T) => [T, (next: T) => void]
}
const { renderToStaticMarkup } = (await import(Bun.resolveSync("react-dom/server", web))) as {
  renderToStaticMarkup: (node: Node) => string
}
const { QueryClient, QueryClientProvider } = (await import(
  Bun.resolveSync("@tanstack/react-query", web)
)) as { QueryClient: new () => Client; QueryClientProvider: unknown }

const at = "2026-10-12T10:05:00.000Z"
const card = (ref: number, over: object = {}) =>
  ({
    answer: null,
    createdAt: at,
    delivery: null,
    from: "ops",
    id: `id-${ref}`,
    kind: "decision",
    preview: { text: "Made-up words", type: "ask" },
    readAt: null,
    ref,
    status: "open",
    title: `Fake card ${ref}`,
    updatedAt: at,
    version: 0,
    ...over,
  }) as InboxItem
const update = (ref: number, over: object = {}) =>
  card(ref, { kind: "update", preview: { outcome: "merged" }, status: "done", ...over })
const open = card(1)
const settled = update(2, { answer: { dismissedAt: at }, readAt: at })
const put = card(3, { answer: { archivedAt: at } })
const working = card(5, {
  answer: { at, choice: "approve" },
  delivery: { at, status: "delivered", via: "session" },
  status: "approved",
})

const pane = (items: InboxItem[], archived: InboxItem[] = [], zone?: string) => {
  const client = new QueryClient()
  if (zone) client.setQueryData(["setting", "clock.ownerZone"], zone)
  client.setQueryData(INBOX_QUERY_KEY, { archived, items, quiet: [], snoozed: [] })
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(
        DashboardContext,
        { value: { allowed: true, outbox: {}, workers: [] } as unknown as DashboardContext },
        createElement(Inbox, { viewing: true }),
      ),
    ),
  )
}

describe("a shelf nobody has opened", () => {
  test("draws none of its cards, on Done or on Archive, and still counts them all", () => {
    const html = pane([open, settled, update(4)], [put])
    expect(html).toContain("Fake card 1")
    for (const ref of [2, 3]) expect(html).not.toContain(`Fake card ${ref}`)
    const counts = [...pane([open, working]).matchAll(/data-slot="tab-count"[^>]*>([^<]*)</g)]
    expect(counts.slice(0, 3).map(([, count]) => count)).toEqual(["1", "1", "0"])
  })

  test("opens on a link to a card it holds, and the tab before it keeps its cards", () => {
    const { done, shown } = inboxView([open, settled])
    const shelves = [
      ["inbox", shown],
      ["done", done],
    ] as const
    const anchor = needsYouAnchor(settled.id)
    // the Inbox's own steps on a link: each names the tab to show, and a tab shown is one opened
    const Probe = () => {
      const [tab, setTab] = useState<Shelf>("inbox")
      const step = targetStep(anchor, "click", { active: tab, held: [], shelves, unfolded: null })
      const opened = useOpened(tab)
      if (typeof step === "object") setTab(step.shelf)
      return `${opened.join(" ")}, then ${typeof step === "object" ? step.shelf : step}`
    }
    expect(renderToStaticMarkup(createElement(Probe))).toBe("inbox done, then unfold")
  })

  // read from the source, since a page drawn once to words clicks no tab
  test("draws its cards once the Inbox's own tab opens it, and after", async () => {
    const source = await Bun.file(join(web, "src/components/dashboard/inbox.tsx")).text()
    expect(source).toContain("const opened = useOpened(tab)\n")
    expect(source).toContain(") : !opened.includes(place) ? null : (\n")
    expect(source).toContain("<TabsContent key={place} value={place} keepMounted")
  })
})

test("a closed Later menu works out no times", () => {
  const zone = "Pacific/Chatham"
  const format = spyOn(Intl, "DateTimeFormat")
  const inZone = () =>
    format.mock.calls.filter(([, options]) => options?.timeZone === zone && options.second).length
  try {
    const html = pane([open], [], zone)
    expect(html).toContain('aria-label="Later"')
    expect(inZone()).toBe(0)
    // the count sees the times once they are worked out
    scheduleChoices(new Date(at), zone)
    expect(inZone()).toBeGreaterThan(0)
  } finally {
    format.mockRestore()
  }
})

// The build skips a whole component that holds a syntax React Compiler does not take, a `finally` for one, and says nothing: each of its cards then draws again at every live update.
test("React Compiler compiles every component in inbox.tsx", async () => {
  const babel = (await import(Bun.resolveSync("@babel/core", import.meta.dir))) as {
    transformAsync: (code: string, options: object) => Promise<unknown>
  }
  const file = join(web, "src/components/dashboard/inbox.tsx")
  const events: { fnName?: string | null; kind: string }[] = []
  await babel.transformAsync(await Bun.file(file).text(), {
    babelrc: false,
    configFile: false,
    filename: file,
    plugins: [
      [Bun.resolveSync("@babel/plugin-syntax-typescript", import.meta.dir), { isTSX: true }],
      [
        Bun.resolveSync("babel-plugin-react-compiler", web),
        { logger: { logEvent: (_: string, event: (typeof events)[number]) => events.push(event) } },
      ],
    ],
  })
  expect(events.filter(({ kind }) => kind !== "CompileSuccess")).toEqual([])
  const names = events.map(({ fnName }) => fnName)
  for (const name of ["Inbox", "InboxCard"]) expect(names).toContain(name)
})

// Read from the source, since a page drawn once to words holds no second draw. Any one of these, gone, draws every card at every live update.
test("an update that changes nothing on a card does not draw it again", async () => {
  const source = await Bun.file(join(web, "src/components/dashboard/inbox.tsx")).text()
  const part = (from: string) => source.slice(source.indexOf(from)).split("\n}\n")[0]!
  // the shelves draw the card that skips, never the bare one
  expect(source).toContain("const ListCard = memo(InboxCard)")
  expect(source).not.toMatch(/<InboxCard\b/)
  // it reads nothing that moves with the dashboard, and is handed no function made in a draw
  expect(part("export function InboxCard(")).not.toContain("useDashboard()")
  const handed = part("export function Inbox(").match(/<ListCard\b[^]*?\/>/g) ?? []
  expect(handed).toHaveLength(2)
  for (const card of handed) expect(card).not.toContain("=>")
  // the page's clock ticks on its own, never with a draw, and a card that leaves the list moves none on Done
  expect(part("export function Inbox(")).toContain("const now = useNow()\n")
  expect(source).toContain('useMovedPause(data ? rowIds.join(" ") : null)')
  expect(source).toContain('useMovedPause(data ? done.map((item) => item.id).join(" ") : null)')
  // the drag list each card reads is one list while the ids stay
  const sort = part("function SortableCards(")
  expect(sort).toContain('useMemo(() => key.split(" "), [key])')
  expect(sort).toContain("<SortableContext items={ids}")
  // and the two ways to the chat stay the same as messages come and go
  const chat = await Bun.file(join(web, "src/lib/chat.ts")).text()
  for (const name of ["reply", "send"]) {
    expect(chat).toContain(`const ${name} = useCallback<Outbox["${name}"]>(`)
    expect(chat).toMatch(new RegExp(`\\n      ${name},\\n`))
  }
})

// A compiled component keeps what a bare new Date() gave its first draw, so an open picker would hold a time that has passed.
test("Pick a time reads the page's clock, which ticks", async () => {
  const source = await Bun.file(join(web, "src/components/dashboard/inbox.tsx")).text()
  expect(source).toContain("pickedAt(day, time, new Date(now))")
  expect(source).toContain("disabled={{ before: new Date(now) }}")
})

describe("a write's pending state", () => {
  const run = async (write: () => Promise<unknown>) => {
    const steps: string[] = []
    const sent = await runWrite(write, {
      after: async () => steps.push("reads"),
      setError: (words) => steps.push(`error ${words}`),
      setPending: (pending) => steps.push(`pending ${pending}`),
    })
    return { sent, steps }
  }

  test("clears after the reads once the write is in", async () => {
    expect(await run(async () => {})).toEqual({
      sent: true,
      steps: ["pending true", "error null", "reads", "pending false"],
    })
  })

  test("clears after a refusal too, whose words stay", async () => {
    const refused = () => Promise.reject(new Error("That card has gone"))
    expect(await run(refused)).toEqual({
      sent: false,
      steps: ["pending true", "error null", "error That card has gone", "reads", "pending false"],
    })
  })
})

describe("what was typed or picked on a card", () => {
  const real = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  const store = new Map<string, string>()
  beforeAll(() =>
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => store.get(key) ?? null,
        removeItem: (key: string) => void store.delete(key),
        setItem: (key: string, value: string) => void store.set(key, value),
      } as Storage,
    }),
  )
  afterAll(() => {
    if (real) Object.defineProperty(globalThis, "localStorage", real)
    else delete (globalThis as { localStorage?: Storage }).localStorage
  })

  test("is dropped by the list, for its open cards and Archive's", async () => {
    const source = await Bun.file(join(web, "src/components/dashboard/inbox.tsx")).text()
    expect(source).toContain("if (data) dropKept([...data.items, ...data.archived])")
  })

  test("goes once the card can take no more, its shelf opened or not, and stays on one that waits, archived included", () => {
    const sent = card(6, { answer: { at, choice: "send" }, kind: "draft", status: "sent" })
    const cards = [open, put, sent, working]
    for (const { id } of cards) {
      saveDraft(cardDraftKey(id), { attachments: [], text: "Typed" })
      savePicks(id, { ...EMPTY_PICKS, note: "Typed" })
    }
    dropKept(cards)
    expect(Object.keys(readDrafts())).toEqual([open, put].map(({ id }) => cardDraftKey(id)))
    expect(Object.keys(readPicks())).toEqual([open.id, put.id])
    for (const { id } of cards) {
      saveDraft(cardDraftKey(id), { attachments: [], text: "" })
      savePicks(id, EMPTY_PICKS)
    }
  })
})

// Each draw of the pane is a new mount, as a reload, a shelf move or a turn of the phone gives.
describe("how the owner left the Inbox", () => {
  const real = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  let raw: string | null = null
  const left = (folds: object, seen: string[] | null = null) =>
    void (raw = JSON.stringify({ folds, seen }))
  beforeAll(() =>
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: { getItem: (key: string) => (key === INBOX_STORE_KEY ? raw : null) } as Storage,
    }),
  )
  afterAll(() => {
    raw = null
    pane([])
    if (real) Object.defineProperty(globalThis, "localStorage", real)
    else delete (globalThis as { localStorage?: Storage }).localStorage
  })
  const chevrons = (html: string) =>
    [...html.matchAll(/aria-label="(Collapse|Expand)"/g)].map(([, label]) => label)

  test("a collapsed card is its band alone on a new mount, through an edit by its poster too", () => {
    left({ [open.id]: false })
    const edited = card(1, { title: "Fake card 1, edited", updatedAt: "2026-10-12T10:15:00.000Z" })
    for (const item of [open, edited]) {
      const html = pane([item])
      expect(chevrons(html)).toEqual(["Expand"])
      expect(html).toContain("#i1")
      expect(html).not.toContain("Fake card 1")
    }
  })

  test("an opened card is open on a new mount, on the shelf it was opened on alone", () => {
    const read = update(4, { readAt: "2026-12-30T10:05:00.000Z" })
    left({})
    expect(chevrons(pane([read]))).toEqual(["Expand"])
    left({ [read.id]: "inbox" })
    expect(chevrons(pane([read]))).toEqual(["Collapse"])
    left({ [read.id]: "done" })
    expect(chevrons(pane([read]))).toEqual(["Expand"])
  })

  test("a card that came while the page was closed waits behind the button, and a first visit shows every card", () => {
    left({}, [open.id])
    const html = pane([card(6), open])
    expect(html).toContain("1 new update")
    expect(html).toContain("Fake card 1")
    expect(html).not.toContain("Fake card 6")
    left({})
    expect(pane([card(6), open])).toContain("Fake card 6")
  })

  // read from the source, since a page drawn once to words runs no effect
  test("every way to open or collapse a card is kept, and so is each list he has seen", async () => {
    const source = await Bun.file(join(web, "src/components/dashboard/inbox.tsx")).text()
    expect(source).toContain(
      "if (toggled !== null) saveFold(item.id, shelf, toggled)\n  }, [item.id, shelf, toggled])\n",
    )
    for (const way of ["        setToggled(!open)\n", "setOpen={setToggled}"])
      expect(source).toContain(way)
    expect(source).toContain("onToggle={() => setToggled(!open)}\n")
    // a link opens its card once: the list marks it followed on its last step alone, and then leaves the card's fold as it is
    expect(source).toContain("    markFollowed(anchor)\n    return true\n  })\n")
    expect(source).toContain(
      '      unfolded: source === "link" && isFollowed(anchor) ? anchor : unfolded,\n',
    )
    expect(source).toContain("if (order) saveSeen(order)\n  }, [order])\n")
    // what he takes from behind the button counts over what he had seen
    expect(source).toContain("pinnedView(shown, order ?? seenOrder(shown, seen))\n")
  })
})
