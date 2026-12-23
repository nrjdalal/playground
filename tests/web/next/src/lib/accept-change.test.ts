import { afterEach, describe, expect, test } from "bun:test"
import { join } from "node:path"

import type { InboxItem } from "../../../../../api/hono/src/lib/dashboard/inbox"
import {
  approveOff,
  type ChangedFile,
  type ChangeRead,
  changeQuery,
  fileFacts,
  shownProposals,
} from "../../../../../web/next/src/lib/accept-change"

// React Query from the web app's own packages, the copy accept-change.ts loads.
const web = join(import.meta.dir, "../../../../../web/next")
type Client = { mount: () => void; unmount: () => void }
const { focusManager, QueryClient, QueryObserver } = (await import(
  Bun.resolveSync("@tanstack/react-query", web)
)) as {
  focusManager: { setFocused: (focused?: boolean) => void }
  QueryClient: new () => Client
  QueryObserver: new (
    client: Client,
    options: unknown,
  ) => { subscribe: (listener: (read: ChangeRead) => void) => () => void }
}

const real = globalThis.fetch
afterEach(() => {
  globalThis.fetch = real
  focusManager.setFocused(undefined)
})

const copy = (change: Partial<NonNullable<ChangedFile["is"]>> = {}) => ({
  bytes: 4,
  mode: "100644",
  text: "text",
  ...change,
})
const facts = (was: ChangedFile["was"], is: ChangedFile["is"]) => fileFacts({ is, name: "a", was })
const RUNS = { mode: "100755" }
const LINK = { mode: "120000" }
const PICTURE = { bytes: 12 * 1024, text: null }

describe("what a card says of a file beside its lines", () => {
  test("that it is new, changed or removed, and whether it runs", () => {
    expect(facts(null, copy())).toBe("new")
    expect(facts(copy(), copy({ text: "b" }))).toBe("changed")
    expect(facts(copy(), null)).toBe("removed")
    expect(facts(null, copy(RUNS))).toBe("new, runs")
    expect(facts(copy(RUNS), copy({ ...RUNS, text: "b" }))).toBe("changed, runs")
    expect(facts(copy(), copy(RUNS))).toBe("changed, runs from now on")
    expect(facts(copy(RUNS), copy())).toBe("changed, no longer runs")
    expect(facts(null, copy({ bytes: 0, text: "" }))).toBe("new, empty")
  })

  test("that it is a link or a picture, with the picture's sizes", () => {
    expect(facts(null, copy(LINK))).toBe("new, a link to the path below")
    expect(facts(copy(LINK), copy())).toBe("changed, no longer a link")
    expect(facts(null, copy(PICTURE))).toBe("new, a picture, 12 KB")
    expect(facts(copy({ ...PICTURE, bytes: 2048 }), copy(PICTURE))).toBe(
      "changed, a picture, 2 KB to 12 KB",
    )
  })
})

describe("when an accept card's Approve is off", () => {
  test("until every change is read, and with the first reason once one cannot be", () => {
    expect(approveOff([])).toBeNull()
    const data = { base: "none", files: [], why: null }
    expect(approveOff([{ data }])).toBeNull()
    expect(approveOff([{ data }, {}])).toBe("Approve is off until the change is read")
    expect(approveOff([{}, { data: { ...data, why: "too large" } }])).toBe(
      "Approve is off: too large",
    )
  })

  test("a failed read keeps its reason on screen until the window's focus reads the change", async () => {
    let calls = 0
    globalThis.fetch = (async () =>
      ++calls === 1
        ? Response.json({ error: { code: "BUSY", message: "try again" } }, { status: 503 })
        : Response.json({ data: { base: "none", files: [] } })) as unknown as typeof fetch
    const client = new QueryClient()
    client.mount()
    const seen: (string | null)[] = []
    let next = () => {}
    const settled = (count: number) =>
      new Promise<void>((done) => {
        next = () => void (seen.length >= count && done())
        next()
      })
    const proposal = { key: "a", kind: "doc" as const, rev: "3f9a2c1d", scope: "acme" }
    const stop = new QueryObserver(client, changeQuery(proposal)).subscribe((read) => {
      const off = approveOff([read])
      if (seen.length === 0 || seen.at(-1) !== off) seen.push(off)
      next()
    })
    await settled(2)
    focusManager.setFocused(false)
    focusManager.setFocused(true)
    await settled(3)
    stop()
    client.unmount()
    expect(calls).toBe(2)
    expect(seen).toEqual([
      "Approve is off until the change is read",
      "Approve is off: try again",
      null,
    ])
  })
})

test("an open accept card shows its proposals in order, and an answered one, another card or the hosted build none", () => {
  const more = [{ key: "b", kind: "doc", rev: "4a0b1c2d", scope: "acme" }]
  const preview = { key: "a", kind: "doc", more, rev: "3f9a2c1d", scope: "acme", type: "accept" }
  const item = (change: object = {}) =>
    ({ kind: "decision", preview, status: "open", ...change }) as unknown as InboxItem
  expect(shownProposals(item(), false).map((proposal) => proposal.key)).toEqual(["a", "b"])
  expect(shownProposals(item(), true)).toEqual([])
  expect(shownProposals(item({ status: "approved" }), false)).toEqual([])
  expect(shownProposals(item({ preview: { type: "budget" } }), false)).toEqual([])
})
