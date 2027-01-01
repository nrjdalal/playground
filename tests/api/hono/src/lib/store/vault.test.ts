import { afterAll, describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  revealItem,
  saveItemDetails,
  vaultView,
} from "../../../../../../api/hono/src/lib/store/vault"
import {
  detailsFile,
  itemFile,
  saveItem,
  storeDir,
} from "../../../../../../packages/settings/src/secret-store"
import { DETAILS, readDetails } from "../../../../../../packages/settings/src/vault-details"

// Every name and value is made up, in a store of the test's own.
const root = mkdtempSync(join(tmpdir(), "vault-api-"))
afterAll(() => rmSync(root, { force: true, recursive: true }))
const user = "someone"
let n = 0
const box = (...services: (string | [string, string])[]) => {
  const store = storeDir(join(root, `data-${n++}`))
  for (const one of services) {
    const [service, account] = typeof one === "string" ? [one, user] : one
    saveItem(itemFile(store, { account, service }), `made-up-value-of-${service}`)
  }
  const source = { store, user }
  const list = () => {
    const view = vaultView(source, "linux")
    if (!view.ok) throw new Error(view.message)
    return view.items
  }
  const edit = (service: string, change: object, account = user) => {
    const shown = list().find((item) => item.service === service)!
    const { folder, kind, login, name, notes, website } = shown
    return saveItemDetails(
      { account, service },
      { folder, kind, login, name, notes, website, ...change },
      source,
    )
  }
  return { edit, list, source, store }
}

describe("the list with nothing typed", () => {
  test("one row for a key's environments, with the one it has not as not set", () => {
    const b = box("playground-lumen-database-production", "playground-lumen-database-preview")
    expect(b.list()).toMatchObject([
      {
        folder: "Shared",
        kind: "key",
        login: "",
        name: "Lumen database",
        service: "playground-lumen-database",
        values: [
          { label: "Production", service: "playground-lumen-database-production" },
          { label: "Preview", service: "playground-lumen-database-preview" },
          { label: "Development", service: null },
        ],
      },
    ])
  })

  test.each([
    ["playground-lumen", user, { folder: "Shared", kind: "key", login: "", name: "Lumen" }, "Key"],
    ["playground-login-postbox", user, { kind: "login", name: "Postbox" }, "Password"],
    ["playground-note-postbox-codes", user, { kind: "note", name: "Postbox codes" }, "Note"],
    [
      "playground-claude-made-up",
      "seat@made-up.example",
      { folder: "This computer", login: "seat@made-up.example", name: "Claude made up" },
      "Key",
    ],
    ["playground-mcp", "made-up-server", { folder: "This computer", name: "MCP" }, "Key"],
    ["playground-login", user, { kind: "login", name: "Playground login" }, "Password"],
  ] as const)("%s", (service, account, reads, label) => {
    const [item] = box([service, account]).list()
    expect(item).toMatchObject({ ...reads, values: [{ label, service }] })
  })

  test("two names of one environment have a value line each", () => {
    const names = ["playground-lumen-production-tidepool", "playground-lumen-tidepool-production"]
    const [item, ...others] = box(...names).list()
    expect(others).toEqual([])
    expect(item!.values).toEqual([
      ...names.map((service) => ({ label: "Production", service })),
      { label: "Preview", service: null },
      { label: "Development", service: null },
    ])
  })

  test("a very long name is cut to one its own Edit form takes", () => {
    const b = box(`playground-${"lumen-".repeat(30)}database`)
    const [item] = b.list()
    expect(item!.name.length).toBeLessThanOrEqual(80)
    expect(DETAILS.shape.name.safeParse(item!.name).success).toBe(true)
  })

  test("names no other app's item and carries no value", () => {
    const b = box("playground-lumen", "made-up-other")
    expect(b.list().map(({ service }) => service)).toEqual(["playground-lumen"])
    expect(JSON.stringify(b.list())).not.toContain("made-up-value")
  })

  test("a Mac says that its list is not there yet, and shows no value", () => {
    const live = process.env.PLAYGROUND_LIVE_READS
    process.env.PLAYGROUND_LIVE_READS = "true"
    try {
      const { source } = box("playground-lumen")
      expect(vaultView(source, "darwin")).toMatchObject({ items: [], ok: true })
      expect(vaultView(source, "darwin")).toMatchObject({
        off: expect.stringContaining("Keychain"),
      })
      const asked = { account: user, service: "playground-lumen" }
      expect(revealItem(asked, source, "darwin")).toMatchObject({ ok: false, status: 409 })
    } finally {
      if (live === undefined) delete process.env.PLAYGROUND_LIVE_READS
      else process.env.PLAYGROUND_LIVE_READS = live
    }
  })
})

describe("what is picked by hand", () => {
  test("a folder made on one item takes in each whose stored name holds it, and shortens their names", () => {
    const b = box(
      "playground-lumen-harbour-notes-production",
      "playground-login-harbour-notes-postbox",
      "playground-harbour",
      "playground-note-tidepool",
    )
    expect(b.edit("playground-login-harbour-notes-postbox", { folder: "Harbour Notes" }).ok).toBe(
      true,
    )
    expect(Object.fromEntries(b.list().map(({ folder, name }) => [name, folder]))).toEqual({
      Harbour: "Shared",
      Lumen: "Harbour Notes",
      Postbox: "Harbour Notes",
      Tidepool: "Shared",
    })
    // the name was left as shown, so it is not kept as a pick
    expect(readDetails(b.store)).toEqual([
      { account: user, folder: "Harbour Notes", service: "playground-login-harbour-notes-postbox" },
    ])
  })

  test("a row whose own name holds an environment keeps its picks to itself", () => {
    const b = box("playground-lumen", "playground-preview-lumen-development")
    b.edit("playground-lumen", { name: "One" })
    b.edit("playground-preview-lumen", { notes: "two" })
    expect(b.list().map(({ name, notes }) => [name, notes])).toEqual([
      ["One", ""],
      ["Preview lumen", "two"],
    ])
  })

  test("a pick wins over what the name says, and one put back to it is kept no longer, but for a project folder", () => {
    const b = box("playground-lumen-tidepool", "playground-postbox-tidepool")
    b.edit("playground-postbox-tidepool", { folder: "Tidepool" })
    b.edit("playground-lumen-tidepool", {
      folder: "Shared",
      kind: "login",
      login: "me@lumen.example",
    })
    expect(b.list().find(({ service }) => service === "playground-lumen-tidepool")).toMatchObject({
      folder: "Shared",
      kind: "login",
      login: "me@lumen.example",
      values: [{ label: "Password" }],
    })
    b.edit("playground-lumen-tidepool", {
      folder: "Tidepool",
      kind: "key",
      login: "",
      name: "Lumen",
    })
    const own = { account: user, folder: "Tidepool", service: "playground-lumen-tidepool" }
    expect(readDetails(b.store)).toContainEqual(own)
    b.edit("playground-postbox-tidepool", { folder: "Shared" })
    expect(b.list().find(({ service }) => service === own.service)).toMatchObject({
      folder: "Tidepool",
      name: "Lumen",
    })
  })

  test("the folder with the longer name wins", () => {
    const b = box(
      "playground-a-harbour",
      "playground-b-harbour-notes",
      "playground-c-harbour-notes",
    )
    b.edit("playground-a-harbour", { folder: "Harbour" })
    b.edit("playground-b-harbour-notes", { folder: "Harbour Notes" })
    expect(b.list().find(({ name }) => name === "C")).toMatchObject({ folder: "Harbour Notes" })
  })

  test("an account taken out as the username stays out", () => {
    const b = box(["playground-claude-made-up", "seat"])
    b.edit("playground-claude-made-up", { login: "" }, "seat")
    expect(b.list()[0]!.login).toBe("")
  })

  test("an item that is gone takes no details", () => {
    const b = box("playground-lumen")
    const shown = b.list()[0]!
    const { folder, kind, login, name, notes, website } = shown
    const details = { folder, kind, login, name, notes, website }
    expect(
      saveItemDetails({ account: user, service: "playground-gone" }, details, b.source),
    ).toMatchObject({ ok: false, status: 404 })
  })

  test("a details file that does not read refuses the list and a save, and is never taken as empty", () => {
    const b = box("playground-lumen")
    writeFileSync(detailsFile(b.store), "{ cut")
    const refused = { message: expect.stringContaining("does not read"), ok: false, status: 409 }
    expect(vaultView(b.source, "linux")).toMatchObject(refused)
    const details = {
      folder: "A",
      kind: "key",
      login: "",
      name: "B",
      notes: "",
      website: "",
    } as const
    expect(
      saveItemDetails({ account: user, service: "playground-lumen" }, details, b.source),
    ).toMatchObject(refused)
    expect(readFileSync(detailsFile(b.store), "utf8")).toBe("{ cut")
  })
})

describe("one value", () => {
  test("comes back for an item in the list, and a refusal names neither it nor its value", () => {
    const b = box("playground-lumen", "made-up-other")
    const ask = (service: string, account = user) =>
      revealItem({ account, service }, b.source, "linux")
    expect(ask("playground-lumen")).toEqual({
      ok: true,
      value: "made-up-value-of-playground-lumen",
    })
    for (const refused of [
      ask("made-up-other"),
      ask("playground-gone"),
      ask("playground-lumen", "other"),
      ask("playground-../made-up-other"),
    ])
      expect(refused).toEqual({
        message: "That item is not in the store any more",
        ok: false,
        status: 404,
      })
  })

  test("one that is no text is refused", () => {
    const b = box("playground-lumen")
    writeFileSync(
      itemFile(b.store, { account: user, service: "playground-lumen" }),
      Buffer.from([0xff, 0xfe]),
    )
    expect(
      revealItem({ account: user, service: "playground-lumen" }, b.source, "linux"),
    ).toMatchObject({ ok: false, status: 409 })
  })
})
