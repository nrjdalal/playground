import { afterAll, describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  armor,
  Decrypter,
  generateIdentity,
  identityToRecipient,
} from "../../../../packages/settings/node_modules/age-encryption"
import { extGit, writeFiles } from "../../../../packages/settings/src/folder"
import {
  compareCopy,
  COPY_KEY,
  copyRepo,
  copySent,
  copyState,
  headerOf,
  lockStore,
  openCopy,
  ownsCopy,
  readCopy,
  RECIPIENT,
  refreshCopy,
  saveCopy,
  sortNames,
  sortStore,
} from "../../../../packages/settings/src/locked-copy"
import { scopeDir } from "../../../../packages/settings/src/rendered"
import {
  itemFile,
  itemNames,
  saveItem,
  storeChangedAt,
  storeDir,
} from "../../../../packages/settings/src/secret-store"
import { setSetting } from "../../../../packages/settings/src/settings-folder"

// Every value and name below is made up, in a store and a scope of the test's own.
const ME = "made-up-me"
const loginBefore = process.env.PLAYGROUND_LOGIN
process.env.PLAYGROUND_LOGIN = ME
const user = "someone"
const root = mkdtempSync(join(tmpdir(), "locked-copy-"))
afterAll(() => {
  if (loginBefore === undefined) delete process.env.PLAYGROUND_LOGIN
  else process.env.PLAYGROUND_LOGIN = loginBefore
  rmSync(root, { force: true, recursive: true })
})

const identity = await generateIdentity()
const recipient = await identityToRecipient(identity)
const who = { actor: "cli", author: "owner", inboxRef: null, reason: "a made-up setting" }
const NOTE = 'code one\n  "code" \\ two\n\nü ✓\nno last line break'

let n = 0
const box = (
  items: Record<string, string> = { "playground-made-up": "made-up-value-0123456789" },
) => {
  const data = join(root, `data-${n++}`)
  setSetting(data, { key: "factory.repo", scope: ME, value: `${ME}/app` }, who)
  const put = (service: string, value: string, account = user) =>
    saveItem(itemFile(storeDir(data), { account, service }), value)
  for (const [service, value] of Object.entries(items)) put(service, value)
  return { data, put }
}
const fileKeyOf = async (text: string, key = identity) => {
  const browser = new Decrypter()
  browser.addIdentity(key)
  return browser.decryptHeader(new TextEncoder().encode(headerOf(text)))
}
const kept = (data: string) => ({
  provedAt: "2026-12-31T00:00:00.000Z",
  recipient,
  repo: copyRepo(data),
})
const save = async (data: string) =>
  saveCopy(data, await lockStore(data, recipient, { user }), kept(data))
const commits = (data: string) => extGit(scopeDir(data, ME), ["rev-list", "--count", "HEAD"]).out

describe("what travels, by name alone", () => {
  const rule = { accounts: [user, "seat@example.test", "zai"], orgs: ["acme", "blue-co"] }
  test.each([
    ["playground-made-up", user, true],
    ["playground-made-up", "seat@example.test", true],
    ["playground-glm", "zai", true],
    ["made-up", user, false],
    ["playground-acme", user, false],
    ["playground-made-up-acme-token", user, false],
    ["playground-ACME-token", user, false],
    ["playground-blue-co-token", user, false],
    ["playground-acmetric", user, true],
    ["playground-made-up", "me@acme.test", false],
    ["playground-mcp", "made-up-server", false],
  ])("%s under %s: %p", (service, account, travels) => {
    const { left, taken } = sortNames([{ account, service }], rule)
    expect([taken.length, left.length]).toEqual(travels ? [1, 0] : [0, 1])
  })

  test("the orgs are those ext.links guards, never the login itself", () => {
    const { data, put } = box()
    put("playground-acme-token", "made-up-org-value")
    put("playground-token-made-up-me", "made-up-own-value")
    const links = { team: ["acme", ME] }
    setSetting(data, { key: "ext.links", scope: ME, value: links }, who)
    const { left, taken } = sortStore(data, { user })
    expect(left.map((item) => item.service)).toEqual(["playground-acme-token"])
    expect(taken.map((item) => item.service)).toEqual([
      "playground-made-up",
      "playground-token-made-up-me",
    ])
  })
})

describe("the locked file", () => {
  test("opens with the recovery key alone, each value byte for byte, several lines included", async () => {
    const { data } = box({ "playground-made-up": "made-up-value", "playground-note-a": NOTE })
    const { count, text } = await lockStore(data, recipient, { user })
    const plain = await openCopy(text, await fileKeyOf(text))
    expect(count).toBe(2)
    expect(plain.items).toEqual([
      { account: user, service: "playground-made-up", value: "made-up-value" },
      { account: user, service: "playground-note-a", value: NOTE },
    ])
    await expect(fileKeyOf(text, await generateIdentity())).rejects.toThrow()
    await expect(openCopy(text, new Uint8Array(16))).rejects.toThrow()
  })

  test("the plain age format holds it: the identity opens the whole file as readable JSON", async () => {
    const { data } = box()
    const { text } = await lockStore(data, recipient, { user })
    const age = new Decrypter()
    age.addIdentity(identity)
    const opened = JSON.parse(await age.decrypt(armor.decode(text), "text"))
    expect(opened).toMatchObject({ user, version: 1 })
  })

  test("its size is the same for a short and a longer value, and it names no item and no value", async () => {
    const short = await lockStore(box({ "playground-a": "x" }).data, recipient, { user })
    const long = await lockStore(box({ "playground-a": "x".repeat(900) }).data, recipient, { user })
    expect(long.text.length).toBe(short.text.length)
    const { data } = box()
    const { text } = await lockStore(data, recipient, { user })
    const seen = text + Buffer.from(armor.decode(text)).toString("latin1") + headerOf(text)
    expect(seen).not.toContain("playground-made-up")
    expect(seen).not.toContain("made-up-value")
  })

  test("an item that is no text stops the copy, named and with no value", async () => {
    const { data } = box()
    await Bun.write(
      itemFile(storeDir(data), { account: user, service: "playground-raw" }),
      new Uint8Array([0xff, 0xfe, 0x41]),
    )
    await expect(lockStore(data, recipient, { user })).rejects.toThrow(
      "playground-raw (someone) is not text",
    )
  })

  test("a store with nothing that travels gives no copy", async () => {
    const { data } = box({ "made-up": "value" })
    await expect(lockStore(data, recipient, { user })).rejects.toThrow("nothing that travels")
  })

  test("the public half's shape takes age's own and no private key", () => {
    expect(RECIPIENT.test(recipient)).toBe(true)
    expect(RECIPIENT.test(identity)).toBe(false)
  })
})

describe("the comparison", () => {
  test("counts a value that changed, an item that came and one that went as no match", async () => {
    const { data, put } = box({ "playground-a": "one", "playground-b": "two", "playground-c": "3" })
    const { text } = await lockStore(data, recipient, { user })
    const plain = await openCopy(text, await fileKeyOf(text))
    expect(compareCopy(data, plain, { user })).toEqual({ match: 3, total: 3 })
    put("playground-a", "changed")
    expect(compareCopy(data, plain, { user })).toEqual({ match: 2, total: 4 })
    rmSync(itemFile(storeDir(data), { account: user, service: "playground-a" }))
    expect(compareCopy(data, plain, { user })).toEqual({ match: 2, total: 3 })
  })
})

describe("the saved copy", () => {
  test("is one commit that says the same whatever changed, and the state beside the store is the owner's alone", async () => {
    const { data } = box()
    const state = await save(data)
    const log = extGit(scopeDir(data, ME), ["log", "-1", "-p", "--format=%an%n%cn%n%B"]).out
    expect(log).toContain("a new locked copy")
    expect(log).not.toContain("playground-made-up")
    expect(log).not.toContain("made-up-value")
    expect(copyState(data)).toEqual(state)
    const file = join(data, "secrets", "vault.json")
    expect(statSync(file).mode & 0o777).toBe(0o600)
    const said = readFileSync(file, "utf8")
    expect(said).not.toContain("made-up-value")
    expect(said).not.toContain(identity)
    expect(existsSync(join(scopeDir(data, ME), "docs", `${COPY_KEY}.md`))).toBe(true)
  })

  test("reads as sent once origin's main holds it", async () => {
    const { data } = box()
    await save(data)
    expect(copySent(data)).toBe(false)
    extGit(scopeDir(data, ME), ["update-ref", "refs/remotes/origin/main", "HEAD"])
    expect(copySent(data)).toBe(true)
  })
})

describe("a new copy when the store changed", () => {
  const isPrivate = async () => true

  test("the store's time moves on a new, a changed and a removed item, and not on a read", async () => {
    const { data, put } = box()
    const store = storeDir(data)
    const moved = async (act: () => unknown) => {
      const was = storeChangedAt(store)
      await Bun.sleep(12)
      act()
      return storeChangedAt(store) !== was
    }
    expect(await moved(() => put("playground-new", "new"))).toBe(true)
    expect(await moved(() => put("playground-new", "changed"))).toBe(true)
    const file = itemFile(store, { account: user, service: "playground-new" })
    expect(await moved(() => rmSync(file))).toBe(true)
    expect(
      await moved(
        () => itemNames(store).length && readFileSync(join(store, "playground-made-up", user)),
      ),
    ).toBe(false)
  })

  test("nothing happens before a key was proved, or while the store stays as it was", async () => {
    const { data } = box()
    expect(await refreshCopy(data, isPrivate, { user })).toBe(false)
    expect(readCopy(data)).toBeNull()
    await save(data)
    const before = commits(data)
    expect(await refreshCopy(data, isPrivate, { user })).toBe(false)
    expect(commits(data)).toBe(before)
  })

  test("a changed store gives one new copy, under the same key and proof", async () => {
    const { data, put } = box()
    const first = await save(data)
    await Bun.sleep(12)
    put("playground-new", "made-up-new")
    expect(await refreshCopy(data, isPrivate, { user })).toBe(true)
    expect(await refreshCopy(data, isPrivate, { user })).toBe(false)
    const text = readCopy(data)!
    const plain = await openCopy(text, await fileKeyOf(text))
    expect(compareCopy(data, plain, { user })).toEqual({ match: 2, total: 2 })
    expect(copyState(data)).toMatchObject({ provedAt: first.provedAt, recipient })
  })

  test("a copy another machine saved since is left alone", async () => {
    const { data, put } = box()
    const state = await save(data)
    writeFiles(data, ME, new Map([[`docs/${COPY_KEY}.md`, "another machine's copy\n"]]), {
      author: "owner",
      reason: "came from the other machine",
    })
    await Bun.sleep(12)
    put("playground-new", "made-up-new")
    expect(ownsCopy(data, state)).toBe(false)
    expect(await refreshCopy(data, isPrivate, { user })).toBe(false)
    expect(readCopy(data)).toBe("another machine's copy\n")
  })

  test("a scope that moved to a repo that is not private gets no copy", async () => {
    const { data } = box()
    await save(data)
    const before = readCopy(data)
    const repos = { [ME]: `${ME}/elsewhere` }
    setSetting(data, { key: "ext.repos", scope: ME, value: repos }, who)
    const asked: string[] = []
    const isPublic = async (repo: string) => {
      asked.push(repo)
      return false
    }
    await expect(refreshCopy(data, isPublic, { user })).rejects.toThrow("not private")
    expect(asked).toEqual([`${ME}/elsewhere`])
    expect(readCopy(data)).toBe(before)
    expect(await refreshCopy(data, isPrivate, { user })).toBe(true)
    expect(copyState(data)?.repo).toBe(`${ME}/elsewhere`)
  })
})
