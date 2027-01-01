import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { copyProof, copyView } from "../../../../../../api/hono/src/lib/store/locked-copy"
import {
  Decrypter,
  generateIdentity,
  identityToRecipient,
} from "../../../../../../packages/settings/node_modules/age-encryption"
import { extGit } from "../../../../../../packages/settings/src/folder"
import { copyState, readCopy } from "../../../../../../packages/settings/src/locked-copy"
import { scopeDir } from "../../../../../../packages/settings/src/rendered"
import { itemFile, saveItem, storeDir } from "../../../../../../packages/settings/src/secret-store"
import { setSetting } from "../../../../../../packages/settings/src/settings-folder"

// Every name and value is made up, in a data folder of the test's own.
const ME = "made-up-me"
const loginBefore = process.env.PLAYGROUND_LOGIN
process.env.PLAYGROUND_LOGIN = ME
const root = mkdtempSync(join(tmpdir(), "locked-copy-api-"))
afterAll(() => {
  if (loginBefore === undefined) delete process.env.PLAYGROUND_LOGIN
  else process.env.PLAYGROUND_LOGIN = loginBefore
  rmSync(root, { force: true, recursive: true })
})

const identity = await generateIdentity()
const recipient = await identityToRecipient(identity)
const who = { actor: "cli", author: "owner", inboxRef: null, reason: "made up" }
const user = "someone"
const VALUE = "made-up-value-0123456789"

let n = 0
const box = (answer: object = { exists: true, ok: true, repo: `${ME}/playground-${ME}` }) => {
  const data = join(root, `data-${n++}`)
  const set = (key: string, value: unknown) =>
    expect(setSetting(data, { key, scope: ME, value }, who).ok).toBe(true)
  set("factory.repo", `${ME}/app`)
  const put = (service: string, value: string) =>
    saveItem(itemFile(storeDir(data), { account: user, service }), value)
  put("playground-made-up", VALUE)
  put("made-up-other", "made-up-other-value")
  const source = { store: storeDir(data), user }
  let time = Date.parse("2026-12-31T00:00:00Z")
  const proof = copyProof((async () => answer) as never, {
    data: () => data,
    now: () => time,
    source: () => source,
  })
  return {
    data,
    later: (ms: number) => (time += ms),
    proof,
    put,
    set,
    tear: () => writeFileSync(join(scopeDir(data, ME), "settings.json"), "{ not json"),
    view: () => copyView(data, source),
  }
}
type Asked = { header: string; id: string }
const open = async ({ header, id }: Asked, key = identity) => {
  const browser = new Decrypter()
  browser.addIdentity(key)
  return { fileKey: await browser.decryptHeader(new TextEncoder().encode(header)), id }
}
const WRONG = { fileKey: new Uint8Array(16), id: "" }
const locked = async (b: ReturnType<typeof box>) => {
  const said = await b.proof.lock(recipient)
  if (!said.ok) throw new Error(said.message)
  return said
}

describe("proving a recovery key", () => {
  test("nothing is saved until the opened copy matched, and then the answer is a count alone", async () => {
    const b = box()
    const asked = await locked(b)
    expect(readCopy(b.data)).toBeNull()
    expect(copyState(b.data)).toBeNull()
    expect((await b.view()).copy).toBeNull()
    expect(await b.proof.prove(await open(asked))).toEqual({
      match: 1,
      ok: true,
      saved: true,
      total: 1,
    })
    expect(readCopy(b.data)).toStartWith("-----BEGIN AGE ENCRYPTED FILE-----")
    expect(copyState(b.data)).toMatchObject({ provedAt: "2026-12-31T00:00:00.000Z", recipient })
  })

  test("a store that changed meanwhile saves nothing and says how many match", async () => {
    const b = box()
    const asked = await locked(b)
    b.put("playground-made-up", "made-up-changed")
    expect(await b.proof.prove(await open(asked))).toMatchObject({ match: 0, saved: false })
    expect(readCopy(b.data)).toBeNull()
  })

  test("a wrong file key, a late one and a second use of a good one save nothing", async () => {
    const b = box()
    const asked = await locked(b)
    expect(await b.proof.prove({ ...WRONG, id: asked.id })).toMatchObject({
      message: "The copy did not open with that key",
      ok: false,
    })
    expect(readCopy(b.data)).toBeNull()
    b.later(10 * 60_000 + 1)
    expect(await b.proof.prove(await open(asked))).toMatchObject({
      message: "That took too long: press Check again",
      ok: false,
    })
    expect(readCopy(b.data)).toBeNull()
    const again = await open(await locked(b))
    const both = await Promise.all([b.proof.prove(again), b.proof.prove(again)])
    expect(both.filter((one) => one.ok)).toHaveLength(1)
  })

  test("a check in one tab that another tab's replaced says so, and the newer one still saves", async () => {
    const b = box()
    const first = await open(await locked(b))
    const newer = await open(await locked(b))
    expect(await b.proof.prove(first)).toMatchObject({
      message: expect.stringContaining("This check no longer stands"),
      ok: false,
    })
    expect(readCopy(b.data)).toBeNull()
    expect(await b.proof.prove(newer)).toMatchObject({ saved: true })
  })

  test("a second key reads as saved once its copy is written, committed or not, and a write that fails keeps the first one", async () => {
    const b = box()
    await b.proof.prove(await open(await locked(b)))
    const first = readCopy(b.data)
    const state = readFileSync(join(b.data, "secrets", "vault.json"), "utf8")
    const second = await generateIdentity()
    const to = await identityToRecipient(second)
    const key = async () => {
      const said = await b.proof.lock(to)
      if (!said.ok) throw new Error(said.message)
      return open(said, second)
    }
    for (const [path, text] of [
      [join(scopeDir(b.data, ME), "docs", "locked-copy.md"), first!],
      [join(b.data, "secrets", "vault.json"), state],
    ] as const) {
      const proof = await key()
      rmSync(path)
      mkdirSync(join(path, "in-the-way"), { recursive: true })
      expect(await b.proof.prove(proof)).toMatchObject({
        message: expect.stringContaining("No copy was saved, so keep an old key"),
        ok: false,
      })
      rmSync(path, { recursive: true })
      writeFileSync(path, text)
      expect(readCopy(b.data)).toBe(first)
      expect((await b.view()).copy).toMatchObject({ recipient })
    }
    const proof = await key()
    writeFileSync(join(scopeDir(b.data, ME), ".git", "index.lock"), "")
    expect(await b.proof.prove(proof)).toEqual({ match: 1, ok: true, saved: true, total: 1 })
    expect((await b.view()).copy).toMatchObject({ recipient: to, sent: false })
  })

  test("a page closed after the key was made leaves an earlier proved key in use", async () => {
    const b = box()
    await b.proof.prove(await open(await locked(b)))
    const [before, state] = [readCopy(b.data), copyState(b.data)]
    await b.proof.lock(await identityToRecipient(await generateIdentity()))
    expect([readCopy(b.data), copyState(b.data)]).toEqual([before, state])
  })
})

describe("a repo that cannot hold the copy", () => {
  test.each([
    ["is not private", { message: "made-up/repo is public", ok: false, status: 409 }, "is public"],
    [
      "cannot be read",
      { message: "gh did not answer", ok: false, status: 409 },
      "gh did not answer",
    ],
    ["is not there yet", { exists: false, ok: true, repo: "made-up/repo" }, "nowhere to go"],
  ])("one that %s gives no copy, and says why", async (_, answer, words) => {
    const b = box(answer)
    expect(await b.proof.lock(recipient)).toEqual({
      message: expect.stringContaining(words),
      ok: false,
      status: 409,
    })
    expect(await b.proof.prove(WRONG)).toMatchObject({ ok: false })
  })
})

describe("what the section reads", () => {
  test("names what travels and what stays, and no value", async () => {
    const view = await box().view()
    expect(view).toEqual({
      copy: null,
      off: null,
      stays: ["made-up-other (someone)"],
      travels: ["playground-made-up (someone)"],
    })
    expect(JSON.stringify(view)).not.toContain(VALUE)
  })

  test("a copy older than the store reads stale, and one that cannot be renewed says why", async () => {
    const b = box()
    await b.proof.prove(await open(await locked(b)))
    expect((await b.view()).copy).toMatchObject({ mine: true, sent: false, stale: false })
    await Bun.sleep(12)
    b.put("playground-made-up-two", "made-up-two")
    expect(await b.view()).toMatchObject({ copy: { stale: true }, off: null })
    await Bun.write(
      itemFile(storeDir(b.data), { account: user, service: "playground-raw" }),
      new Uint8Array([0xff, 0xfe]),
    )
    expect((await b.view()).off).toContain("playground-raw (someone) is not text")
  })

  test("no copy is made while a settings file does not read, and the one there still shows", async () => {
    const b = box()
    await b.proof.prove(await open(await locked(b)))
    const asked = await locked(b)
    const before = readCopy(b.data)
    b.tear()
    const message = `${ME}'s settings.json does not read, so no setting changes until it is mended: ${join(scopeDir(b.data, ME), "settings.json")}`
    expect(await b.view()).toMatchObject({
      copy: { mine: true },
      off: message,
      stays: [],
      travels: [],
    })
    const refused = { message, ok: false, status: 409 }
    expect(await b.proof.prove(await open(asked))).toEqual(refused as never)
    expect(await b.proof.lock(recipient)).toEqual(refused as never)
    expect(readCopy(b.data)).toBe(before)
  })

  test("a secret changed while a settings file does not read shows as changed after the copy", async () => {
    const b = box()
    await b.proof.prove(await open(await locked(b)))
    b.tear()
    expect((await b.view()).copy).toMatchObject({ stale: false })
    await Bun.sleep(12)
    b.put("playground-made-up", "made-up-changed")
    expect(await b.view()).toMatchObject({
      copy: { mine: true, stale: true },
      off: expect.stringContaining("does not read"),
    })
  })

  test("a damaged note of the copy is named, with the way out", async () => {
    const b = box()
    await b.proof.prove(await open(await locked(b)))
    const file = join(b.data, "secrets", "vault.json")
    for (const damaged of ["{ not json", "null", ""]) {
      writeFileSync(file, damaged)
      const message = `${file} does not read: move it away, then make a new recovery key`
      expect(await b.view()).toMatchObject({ copy: null, off: message })
      expect(await b.proof.lock(recipient)).toMatchObject({ message, ok: false })
    }
    rmSync(file)
    expect(await b.proof.prove(await open(await locked(b)))).toMatchObject({ saved: true })
  })

  test("in the middle of a sync the copy is not said to be another computer's, and one whose file is gone is not said to be here", async () => {
    const b = box()
    await b.proof.prove(await open(await locked(b)))
    const file = join(scopeDir(b.data, ME), "docs", "locked-copy.md")
    const rebase = join(scopeDir(b.data, ME), ".git", "rebase-merge")
    const text = readCopy(b.data)!
    mkdirSync(rebase)
    writeFileSync(file, "the copy before it")
    expect(await b.view()).toMatchObject({
      copy: null,
      off: expect.stringContaining("being synced"),
    })
    rmSync(rebase, { recursive: true })
    writeFileSync(file, text)
    expect((await b.view()).copy).toMatchObject({ mine: true })
    rmSync(file)
    expect(await b.view()).toMatchObject({ copy: null, off: null })
  })

  test("a sync that ends while the section reads, or has a file out of its place, still reads as a sync", async () => {
    const b = box()
    await b.proof.prove(await open(await locked(b)))
    const file = join(scopeDir(b.data, ME), "docs", "locked-copy.md")
    const rebase = join(scopeDir(b.data, ME), ".git", "rebase-merge")
    const synced = { copy: null, off: expect.stringContaining("being synced") }
    mkdirSync(rebase)
    const ends = {
      get store() {
        rmSync(rebase, { force: true, recursive: true })
        return storeDir(b.data)
      },
      user,
    }
    expect(await copyView(b.data, ends)).toMatchObject(synced)
    mkdirSync(rebase, { recursive: true })
    rmSync(file)
    mkdirSync(file)
    expect(await b.view()).toMatchObject(synced)
  })

  test("a sync that brings commits in while the section reads never makes a new copy read as in the repo", async () => {
    const b = box()
    await b.proof.prove(await open(await locked(b)))
    const dir = scopeDir(b.data, ME)
    const file = join(dir, "docs", "locked-copy.md")
    extGit(dir, ["update-ref", "refs/remotes/origin/main", "HEAD"])
    expect((await b.view()).copy).toMatchObject({ mine: true, sent: true })
    const first = join(b.data, "first")
    writeFileSync(first, readCopy(b.data)!)
    await b.proof.prove(await open(await locked(b)))
    // a rebase shows the repo's files until it has this machine's own commits back
    const bin = join(b.data, "bin")
    const path = process.env.PATH
    mkdirSync(bin)
    writeFileSync(
      join(bin, "git"),
      `#!/bin/sh\ncp '${file}' '${file}.mine'\ncp '${first}' '${file}'\n'${Bun.which("git")}' "$@"\nsaid=$?\nmv '${file}.mine' '${file}'\nexit $said\n`,
      { mode: 0o755 },
    )
    process.env.PATH = `${bin}:${path}`
    try {
      expect((await b.view()).copy).toMatchObject({ mine: true, sent: false })
    } finally {
      process.env.PATH = path
    }
    extGit(dir, ["update-ref", "refs/remotes/origin/main", "HEAD"])
    expect((await b.view()).copy).toMatchObject({ mine: true, sent: true })
  })

  test("settings that change what travels leave the copy older than them", async () => {
    const b = box()
    b.put("playground-acme-token", "made-up-org-value")
    await b.proof.prove(await open(await locked(b)))
    b.set("ext.links", { team: ["acme"] })
    expect(await b.view()).toMatchObject({
      copy: { stale: true },
      stays: ["made-up-other (someone)", "playground-acme-token (someone)"],
    })
  })

  test("settings that moved to another repo say so, and a key can still be checked", async () => {
    const b = box()
    await b.proof.prove(await open(await locked(b)))
    expect((await b.view()).copy).toMatchObject({ movedTo: null })
    b.set("ext.repos", { [ME]: `${ME}/elsewhere` })
    expect(await b.view()).toMatchObject({ copy: { movedTo: `${ME}/elsewhere` }, off: null })
    expect(await b.proof.lock(recipient)).toMatchObject({ ok: true })
  })
})

describe("where there is no store of this kind to copy", () => {
  test("a Mac says that its secrets sit in its Keychain, and nothing is read", async () => {
    const live = process.env.PLAYGROUND_LIVE_READS
    process.env.PLAYGROUND_LIVE_READS = "true"
    try {
      const { copy, off, stays, travels } = await copyView(
        box().data,
        { store: root, user },
        "darwin",
      )
      expect(off).toContain("Keychain, and the copy is not there yet")
      expect({ copy, stays, travels }).toEqual({ copy: null, stays: [], travels: [] })
    } finally {
      if (live === undefined) delete process.env.PLAYGROUND_LIVE_READS
      else process.env.PLAYGROUND_LIVE_READS = live
    }
  })

  test("a stack that does not read this machine shows a made-up store", async () => {
    const { stays, travels } = await copyView(box().data)
    expect(travels).toContain("playground-atlas-maps (taylor)")
    expect(stays).toEqual(["made-up-tracker (taylor)", "playground-mcp (made-up-server)"])
  })
})
