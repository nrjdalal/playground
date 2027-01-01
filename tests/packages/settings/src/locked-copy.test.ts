import { afterAll, describe, expect, test } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  armor,
  Decrypter,
  generateIdentity,
  identityToRecipient,
} from "../../../../packages/settings/node_modules/age-encryption"
import { extGit, lockPath, writeFiles } from "../../../../packages/settings/src/folder"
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
  detailsFile,
  itemFile,
  itemNames,
  saveItem,
  storeChangedAt,
  storeDir,
} from "../../../../packages/settings/src/secret-store"
import { setSetting } from "../../../../packages/settings/src/settings-folder"
import { saveDetails } from "../../../../packages/settings/src/vault-details"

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
const set = (data: string, key: string, scope: string, value: unknown) => {
  const done = setSetting(data, { key, scope, value }, who)
  if (!done.ok) throw new Error(`${key} at ${scope}: ${done.message}`)
}
const NOTE = 'code one\n  "code" \\ two\n\nü ✓\nno last line break'

let n = 0
const box = (
  items: Record<string, string> = { "playground-made-up": "made-up-value-0123456789" },
) => {
  const data = join(root, `data-${n++}`)
  set(data, "ext.order", ME, [])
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
const save = async (data: string, to = recipient) =>
  saveCopy(data, await lockStore(data, to, { user }), { ...kept(data), recipient: to })!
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
    set(data, "ext.links", ME, links)
    const { left, taken } = sortStore(data, { user })
    expect(left.map((item) => item.service)).toEqual(["playground-acme-token"])
    expect(taken.map((item) => item.service)).toEqual([
      "playground-made-up",
      "playground-token-made-up-me",
    ])
  })
})

describe("no copy is made while a settings file does not read", () => {
  const linked = () => {
    const made = box()
    made.put("playground-acme-token", "made-up-org-value")
    set(made.data, "ext.links", ME, { team: ["acme"] })
    set(made.data, "ext.order", "team", [])
    return made
  }
  const fileOf = (data: string, scope: string) => join(scopeDir(data, scope), "settings.json")

  test.each([
    ["the login's, torn", ME, '{ "ext.links": '],
    ["the login's, a list", ME, "[]"],
    ["the login's, null", ME, "null"],
    ["another extension's, torn", "team", "{"],
  ])("%s", async (_, scope, text) => {
    const { data } = linked()
    const saved = await save(data)
    writeFileSync(fileOf(data, scope), text)
    const said = `${scope}'s settings.json does not read`
    expect(() => sortStore(data, { user })).toThrow(said)
    await expect(lockStore(data, recipient, { user })).rejects.toThrow(said)
    saveItem(itemFile(storeDir(data), { account: user, service: "playground-new" }), "made-up-new")
    await expect(refreshCopy(data, async () => true, { user })).rejects.toThrow(said)
    expect(copyState(data)).toEqual(saved)
    expect(ownsCopy(data, saved)).toBe(true)
  })

  test("the login's settings.json gone while its last commit holds it", () => {
    const { data } = linked()
    rmSync(fileOf(data, ME))
    expect(() => sortStore(data, { user })).toThrow(`${ME}'s settings.json is gone`)
  })

  test("links that do not read as links", () => {
    for (const links of [null, "acme", { team: "acme" }]) {
      const { data } = linked()
      writeFileSync(fileOf(data, ME), JSON.stringify({ "ext.links": links }))
      expect(() => sortStore(data, { user })).toThrow(`${ME}'s settings.json`)
    }
  })

  test("the login's folder gone, or in the middle of a sync", () => {
    const { data } = linked()
    mkdirSync(join(scopeDir(data, ME), ".git", "rebase-merge"))
    expect(() => sortStore(data, { user })).toThrow("being synced")
    rmSync(scopeDir(data, ME), { force: true, recursive: true })
    expect(() => sortStore(data, { user })).toThrow("settings are not here")
  })

  test("and one is made again, by the same names, once it reads", () => {
    const { data } = linked()
    const good = readFileSync(fileOf(data, ME), "utf8")
    writeFileSync(fileOf(data, ME), "{")
    expect(() => sortStore(data, { user })).toThrow("does not read")
    writeFileSync(fileOf(data, ME), good)
    expect(sortStore(data, { user }).left.map((item) => item.service)).toEqual([
      "playground-acme-token",
    ])
  })
})

describe("the locked file", () => {
  test("opens with the recovery key alone, each value byte for byte, several lines included", async () => {
    const { data } = box({ "playground-made-up": "made-up-value", "playground-note-a": NOTE })
    const { names, text } = await lockStore(data, recipient, { user })
    const plain = await openCopy(text, await fileKeyOf(text))
    expect(names).toEqual(["playground-made-up (someone)", "playground-note-a (someone)"])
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
    const before = Number(commits(data))
    const state = await save(data)
    expect(Number(commits(data))).toBe(before + 1)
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

  test("one that does not read back as it was locked is not saved, and the one before it, or none, stays", async () => {
    const { data } = box()
    // half a letter pair, which no file can hold
    const torn = { names: [], storeAt: 1, text: "made-up \ud800" }
    const tear = () => saveCopy(data, torn, { ...kept(data), recipient })
    expect(tear).toThrow("it does not read back")
    expect([readCopy(data), copyState(data)]).toEqual([null, null])
    await save(data)
    await save(data)
    // a whole save keeps no word of the copy before it
    expect(readFileSync(join(data, "secrets", "vault.json"), "utf8")).not.toContain('"before"')
    const before = [readCopy(data), copyState(data)]
    expect(tear).toThrow("it does not read back")
    expect([readCopy(data), copyState(data)]).toEqual(before)
  })

  // A save in a process of its own, killed once its state is written and its file is not: the file's place for a moment is a pipe nobody reads, so the write waits there.
  const cutOff = async (data: string, to: string) => {
    const was = copyState(data)?.copy
    const child = Bun.spawn(
      [
        process.execPath,
        "--no-env-file",
        "-e",
        `import { mkdirSync } from "node:fs"
import { copyRepo, lockStore, saveCopy } from ${JSON.stringify(join(import.meta.dir, "../../../../packages/settings/src/locked-copy.ts"))}
const [data, docs, to, user] = process.argv.slice(1)
const locked = await lockStore(data, to, { user })
mkdirSync(docs, { recursive: true })
Bun.spawnSync(["mkfifo", \`\${docs}/${COPY_KEY}.md.\${process.pid}.tmp\`])
saveCopy(data, locked, { provedAt: "2026-12-31T00:00:00.000Z", recipient: to, repo: copyRepo(data) })`,
        data,
        join(scopeDir(data, ME), "docs"),
        to,
        user,
      ],
      { env: { ...process.env, PLAYGROUND_LOGIN: ME }, stderr: "inherit" },
    )
    const state = join(data, "secrets", "vault.json")
    const written = () => existsSync(state) && JSON.parse(readFileSync(state, "utf8")).copy !== was
    for (let waited = 0; waited < 5000 && !written(); waited += 10) await Bun.sleep(10)
    const cut = written()
    child.kill("SIGKILL")
    await child.exited
    rmSync(join(scopeDir(data, ME), "docs", `${COPY_KEY}.md.${child.pid}.tmp`), { force: true })
    // the lock a killed process leaves reads as free once it is old
    const lock = lockPath(data)
    if (existsSync(lock)) utimesSync(lock, 0, 0)
    return cut
  }

  test("a second key's save, killed between its two writes, leaves the first copy in use and the next beat renews it", async () => {
    const { data, put } = box()
    const first = await save(data)
    const file = readCopy(data)
    const other = await identityToRecipient(await generateIdentity())
    expect(await cutOff(data, other)).toBe(true)
    expect(readCopy(data)).toBe(file)
    expect(copyState(data)).toEqual(first)
    expect(ownsCopy(data, copyState(data)!)).toBe(true)
    await Bun.sleep(12)
    put("playground-new", "made-up-new")
    expect(await refreshCopy(data, async () => true, { user })).toBe(true)
    expect(copyState(data)).toMatchObject({ provedAt: first.provedAt, recipient })
    expect(await fileKeyOf(readCopy(data)!)).toHaveLength(16)
  })

  test("a first key's save, killed between its two writes, is made again by the next beat", async () => {
    const { data } = box()
    expect(await cutOff(data, recipient)).toBe(true)
    expect(readCopy(data)).toBeNull()
    expect(await refreshCopy(data, async () => true, { user })).toBe(true)
    expect(ownsCopy(data, copyState(data)!)).toBe(true)
    expect(await fileKeyOf(readCopy(data)!)).toHaveLength(16)
  })

  test("reads as sent once origin's main holds it", async () => {
    const { data } = box()
    await save(data)
    expect(copySent(data, copyState(data)!.copy)).toBe(false)
    extGit(scopeDir(data, ME), ["update-ref", "refs/remotes/origin/main", "HEAD"])
    expect(copySent(data, copyState(data)!.copy)).toBe(true)
  })

  test("a copy whose commit failed never reads as sent, and the next beat makes it again", async () => {
    const { data } = box()
    await save(data)
    extGit(scopeDir(data, ME), ["update-ref", "refs/remotes/origin/main", "HEAD"])
    const lock = join(scopeDir(data, ME), ".git", "index.lock")
    writeFileSync(lock, "")
    const other = await identityToRecipient(await generateIdentity())
    expect((await save(data, other)).recipient).toBe(other)
    expect(copySent(data, copyState(data)!.copy)).toBe(false)
    // a renewal's failure is told, so Ops hears of it
    await expect(refreshCopy(data, async () => true, { user })).rejects.toThrow()
    rmSync(lock)
    const before = commits(data)
    expect(await refreshCopy(data, async () => true, { user })).toBe(true)
    expect(Number(commits(data))).toBe(Number(before) + 1)
    expect(extGit(scopeDir(data, ME), ["status", "--porcelain"]).out).toBe("")
    expect(await refreshCopy(data, async () => true, { user })).toBe(false)
    expect(copyState(data)?.recipient).toBe(other)
    // and one whose file alone is gone
    rmSync(join(scopeDir(data, ME), "docs", `${COPY_KEY}.md`))
    expect(await refreshCopy(data, async () => true, { user })).toBe(true)
  })
})

describe("the details beside the store", () => {
  const isPrivate = async () => true
  const item = { account: user, service: "playground-lumen" }
  const details = { folder: "Harbour Notes", notes: "a made-up note" }

  test("travel inside the lock alone, on each part of their row, and not for an item that stays", async () => {
    const { data } = box({
      "made-up-other": "b",
      "playground-lumen-preview": "a",
      "playground-postbox": "c",
    })
    saveDetails(storeDir(data), item, details)
    saveDetails(storeDir(data), { account: user, service: "made-up-other" }, { name: "Stays" })
    const { text } = await lockStore(data, recipient, { user })
    expect(text).not.toContain("Harbour")
    const plain = await openCopy(text, await fileKeyOf(text))
    expect(plain.items).toEqual([
      { account: user, details, service: "playground-lumen-preview", value: "a" },
      { account: user, service: "playground-postbox", value: "c" },
    ])
    expect(compareCopy(data, plain, { user })).toEqual({ match: 2, total: 2 })
    saveDetails(storeDir(data), item, { ...details, notes: "another" })
    expect(compareCopy(data, plain, { user }).match).toBe(1)
  })

  test("a change to them alone makes a new copy, and a file that does not read makes none", async () => {
    const { data } = box({ "playground-lumen": "a" })
    await save(data)
    expect(await refreshCopy(data, isPrivate, { user })).toBe(false)
    await Bun.sleep(12)
    saveDetails(storeDir(data), item, details)
    expect(await refreshCopy(data, isPrivate, { user })).toBe(true)
    await Bun.sleep(12)
    writeFileSync(detailsFile(storeDir(data)), "{ cut")
    const before = readCopy(data)
    await expect(refreshCopy(data, isPrivate, { user })).rejects.toThrow("does not read")
    expect(readCopy(data)).toBe(before)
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

  test("settings that change what travels give a new copy, with the store as it was", async () => {
    const { data, put } = box()
    put("playground-acme-token", "made-up-org-value")
    put("playground-seat", "made-up-seat-value", "seat@example.test")
    await save(data)
    set(data, "ext.links", ME, { team: ["acme"] })
    set(data, "usage.accounts", ME, [{ email: "seat@example.test" }])
    expect(await refreshCopy(data, isPrivate, { user })).toBe(true)
    const text = readCopy(data)!
    const { items } = await openCopy(text, await fileKeyOf(text))
    expect(items.map((item) => item.service)).toEqual(["playground-made-up", "playground-seat"])
    expect(await refreshCopy(data, isPrivate, { user })).toBe(false)
  })

  test("a key proved while a renewal runs stays the one in use", async () => {
    const { data } = box()
    await save(data)
    set(data, "ext.repos", ME, { [ME]: `${ME}/elsewhere` })
    const fresh = await generateIdentity()
    const to = await identityToRecipient(fresh)
    const provedMeanwhile = async () => Boolean(await save(data, to))
    expect(await refreshCopy(data, provedMeanwhile, { user })).toBe(false)
    expect(copyState(data)?.recipient).toBe(to)
    expect(await fileKeyOf(readCopy(data)!, fresh)).toHaveLength(16)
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
    set(data, "ext.repos", ME, repos)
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
