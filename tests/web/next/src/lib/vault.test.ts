import { describe, expect, test } from "bun:test"

import {
  backedUp,
  detailsSchema,
  foldersIn,
  found,
  linkedTo,
  type VaultItem,
} from "../../../../../web/next/src/lib/vault"

const made = (name: string, folder: string, kind: VaultItem["kind"] = "key"): VaultItem => ({
  account: "taylor",
  changedAt: "2026-12-31T10:00:00Z",
  folder,
  kind,
  login: kind === "login" ? `${name.toLowerCase()}@harbour.example` : "",
  name,
  notes: "a made-up note",
  service: `playground-${name.toLowerCase().replaceAll(" ", "-")}`,
  values: [],
  website: "",
})
const postbox = made("Postbox", "Harbour Notes", "login")
const sending = made("Postbox sending", "Harbour Notes")
const items = [
  sending,
  made("Atlas", "Shared"),
  postbox,
  made("MCP", "This computer"),
  made("Postbox sending", "Tidepool"),
  made("Postboxes", "Harbour Notes"),
]

describe("the list", () => {
  test("puts your own folders first, and this computer's last", () => {
    expect(foldersIn(items)).toEqual(["Harbour Notes", "Tidepool", "Shared", "This computer"])
  })

  test.each([
    [{ folder: null, kind: "all", search: "" }, 6],
    [{ folder: "Harbour Notes", kind: "all", search: "" }, 3],
    [{ folder: "Harbour Notes", kind: "login", search: "" }, 1],
    [{ folder: null, kind: "all", search: " POSTBOX@ " }, 1],
    [{ folder: null, kind: "all", search: "tidepool" }, 1],
    [{ folder: null, kind: "note", search: "" }, 0],
  ] as const)("%o leaves %i", (by, left) => {
    expect(found(items, by)).toHaveLength(left)
  })

  test("a login and its keys are the same service in one folder", () => {
    expect(linkedTo(postbox, items)).toEqual([sending])
    expect(linkedTo(sending, items)).toEqual([postbox])
    expect(linkedTo(items[4]!, items)).toEqual([])
  })
})

describe("the form", () => {
  const typed = { folder: "Shared", kind: "login", login: "", name: "Lumen", notes: "" }
  test.each([
    ["", true],
    ["https://lumen.example/sign-in", true],
    ["http://lumen.example", true],
    ["lumen.example", false],
    ["javascript:alert(1)", false],
  ])("a website of %p fits: %p", (website, fits) => {
    expect(detailsSchema.safeParse({ ...typed, website }).success).toBe(fits)
  })
})

describe("the line at the foot", () => {
  const now = new Date(2026, 11, 31, 22, 0)
  const copy = {
    at: new Date(2026, 11, 31, 21, 30).toISOString(),
    mine: true as const,
    movedTo: null,
    provedAt: "",
    recipient: "",
    sent: true,
    stale: false,
  }
  test.each([
    [{}, null, false, /^Backed up today, 9:30/],
    [{ at: new Date(2026, 11, 30, 21, 30).toISOString() }, null, false, /^Backed up .*30.*9:30/],
    [{ movedTo: "made-up/elsewhere" }, null, true, /^No new backup now$/],
    [{ movedTo: "made-up/elsewhere", stale: true }, null, true, /^No new backup now$/],
    [{ stale: true }, null, false, /^Changed since the last backup$/],
    [{ sent: false }, null, false, /^Backup not sent yet$/],
    [{ mine: false }, null, true, /^Another computer keeps the backup$/],
    [{}, "made up", true, /^No new backup now$/],
  ])("%o with %p asks for something: %p", (change, off, needs, text) => {
    const view = { computer: "", copy: { ...copy, ...change }, off, stays: [], travels: [] }
    expect(backedUp(view as Parameters<typeof backedUp>[0], now)).toEqual({
      needs,
      text: expect.stringMatching(text),
    })
  })

  test("with no copy says so, and asks for one", () => {
    const none = { computer: "", copy: null, off: null, stays: [], travels: [] }
    expect(backedUp(none, now)).toEqual({ needs: true, text: "Not backed up yet" })
    // a copy that is there can be hidden by what stops a new one
    expect(backedUp({ ...none, off: "made up" }, now).text).toBe("No new backup now")
  })
})
