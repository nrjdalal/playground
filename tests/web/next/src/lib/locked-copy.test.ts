import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { copyProof } from "../../../../../api/hono/src/lib/store/locked-copy"
import { copyState, readCopy } from "../../../../../packages/settings/src/locked-copy"
import { itemFile, saveItem, storeDir } from "../../../../../packages/settings/src/secret-store"
import { setSetting } from "../../../../../packages/settings/src/settings-folder"
import {
  checkKey,
  justSaved,
  keyFile,
  keyGroups,
  makeKey,
  typedKey,
} from "../../../../../web/next/src/lib/locked-copy"

// The browser's steps against the API's own, on a made-up store, with every request between them kept.
const ME = "made-up-me"
const realFetch = globalThis.fetch
const loginBefore = process.env.PLAYGROUND_LOGIN
let data = ""
let sent: string[] = []

beforeEach(() => {
  process.env.PLAYGROUND_LOGIN = ME
  data = mkdtempSync(join(tmpdir(), "locked-copy-web-"))
  setSetting(
    data,
    { key: "factory.repo", scope: ME, value: `${ME}/app` },
    { actor: "cli", author: "owner", inboxRef: null, reason: "made up" },
  )
  const source = { store: storeDir(data), user: "someone" }
  for (const service of ["playground-one", "playground-two"])
    saveItem(itemFile(source.store, { account: "someone", service }), `made-up-${service}`)
  const proof = copyProof(async () => ({ exists: true, ok: true, repo: `${ME}/made-up` }), {
    data: () => data,
    now: Date.now,
    source: () => source,
  })
  sent = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input)
    const body = String(init?.body ?? "")
    sent.push(`${init?.method} ${url} ${JSON.stringify([...new Headers(init?.headers)])} ${body}`)
    const asked = JSON.parse(body)
    const said = url.endsWith("/lock")
      ? await proof.lock(asked.recipient)
      : await proof.prove({
          fileKey: Uint8Array.from(Buffer.from(asked.fileKey, "hex")),
          id: asked.id,
        })
    return said.ok
      ? Response.json({ data: said })
      : Response.json({ error: { code: "CONFLICT", message: said.message } }, { status: 409 })
  }) as typeof fetch
})
afterEach(() => {
  globalThis.fetch = realFetch
  if (loginBefore === undefined) delete process.env.PLAYGROUND_LOGIN
  else process.env.PLAYGROUND_LOGIN = loginBefore
  rmSync(data, { force: true, recursive: true })
})

// Any run of the key's own letters long enough to be no chance match.
const pieces = (key: string) => (key.slice(19).match(/.{8}/g) ?? []).map((one) => one.toLowerCase())
const refusal = (run: Promise<unknown>) =>
  run.then(
    () => "",
    (error: Error) => `${error.message}\n${error.stack}\n${String(error.cause)}`,
  )
// Whether the section is read again after it, which only an answer, or a lost one, can call for.
const reread = (run: Promise<unknown>) =>
  run.then(
    () => false,
    (error: Error) => "code" in error,
  )

describe("the recovery key in the browser", () => {
  test("typed from the paper it saves the copy, and no request of the flow holds it", async () => {
    const { key, recipient } = await makeKey()
    expect(sent).toEqual([])
    const { groups } = keyGroups(key)
    const paper = groups.join(" \n ").toLowerCase()
    expect(await checkKey(paper, recipient)).toMatchObject({ match: 2, saved: true, total: 2 })
    expect(copyState(data)?.recipient).toBe(recipient)
    expect(sent).toHaveLength(2)
    const said = sent.join("\n").toLowerCase()
    expect(said).not.toContain("age-secret-key")
    for (const piece of pieces(key)) expect(said).not.toContain(piece)
  })

  test("one wrong letter, a wrong paper and an empty field send nothing and save nothing", async () => {
    const { key, recipient } = await makeKey()
    const slip = `${key.slice(0, -1)}${key.endsWith("Q") ? "P" : "Q"}`
    const other = (await makeKey()).key
    const logs = (["debug", "error", "info", "log", "warn"] as const).map((name) =>
      spyOn(console, name).mockImplementation(() => {}),
    )
    const said = [
      await refusal(checkKey(slip, recipient)),
      await refusal(checkKey("", recipient)),
      await refusal(checkKey(other, recipient)),
    ]
    const logged = logs.flatMap((log) => log.mock.calls)
    for (const log of logs) log.mockRestore()
    expect(said[0]).toStartWith("That is no recovery key")
    expect(said[1]).toStartWith("That is no recovery key")
    expect(said[2]).toStartWith("That is another recovery key")
    const all = said.join("\n").toLowerCase()
    for (const piece of [...pieces(key), ...pieces(other)]) expect(all).not.toContain(piece)
    expect(logged).toEqual([])
    for (const typed of [slip, "", other])
      expect(await reread(checkKey(typed, recipient))).toBe(false)
    expect(sent).toEqual([])
    expect(readCopy(data)).toBeNull()
  })

  test("an answer that is lost after the save says that the copy may be saved, and the next check settles it", async () => {
    const { key, recipient } = await makeKey()
    const api = globalThis.fetch
    for (const lost of [
      () => Promise.reject(new TypeError("made-up network")),
      () => Promise.resolve(new Response("made-up gateway", { status: 502 })),
    ]) {
      globalThis.fetch = (async (...asked: Parameters<typeof fetch>) => {
        const answer = await api(...asked)
        return String(asked[0]).endsWith("/prove") ? lost() : answer
      }) as typeof fetch
      expect(await refusal(checkKey(key, recipient))).toStartWith(
        "No answer came back. The copy may be saved: keep every recovery key and press Check again.",
      )
      expect(copyState(data)?.recipient).toBe(recipient)
      globalThis.fetch = lost as never
      expect(await refusal(checkKey(key, recipient))).toStartWith(
        "No answer came back. The copy may",
      )
    }
    expect(await reread(checkKey(key, recipient))).toBe(true)
    globalThis.fetch = api
    expect(await checkKey(key, recipient)).toMatchObject({ saved: true })
  })

  test("a refused step gives the API's own words and saves nothing", async () => {
    const { key, recipient } = await makeKey()
    rmSync(storeDir(data), { force: true, recursive: true })
    expect(await refusal(checkKey(key, recipient))).toContain("holds nothing that travels yet")
    expect(await reread(checkKey(key, recipient))).toBe(true)
    expect(readCopy(data)).toBeNull()
  })
})

test("from the moment of a save the section speaks of the new copy, not sent yet, whatever stood there", () => {
  const at = "2027-01-01T00:00:00.000Z"
  const old = {
    at: "",
    mine: true,
    movedTo: "",
    provedAt: "",
    recipient: "",
    sent: true,
    stale: true,
  }
  const after = justSaved("age1pq1madeup", new Date(at))
  for (const copy of [old, { mine: false }, null])
    expect(
      after({ computer: "made-up", copy, off: null, stays: ["a"], travels: ["b"] } as never),
    ).toEqual({
      computer: "made-up",
      copy: {
        at,
        mine: true,
        movedTo: null,
        provedAt: at,
        recipient: "age1pq1madeup",
        sent: false,
        stale: false,
      },
      off: null,
      stays: ["a"],
      travels: ["b"],
    })
  expect(after(undefined)).toBeUndefined()
})

describe("the key you keep", () => {
  test("its groups hold four letters each, none of them B, I, O or 1, and give the whole key back", async () => {
    const { key } = await makeKey()
    const { groups, start } = keyGroups(key)
    expect(start + groups.join("")).toBe(key)
    expect(groups.slice(0, -1).every((group) => group.length === 4)).toBe(true)
    expect(groups.join("")).not.toMatch(/[BIO1]/)
  })

  test("its file names when and where it was made and how to open a copy, and is itself the key age reads", async () => {
    const { key, recipient } = await makeKey()
    const { name, text } = keyFile(key, "made-up-computer", new Date(2027, 0, 1, 9, 30))
    expect(name).toBe("playground-recovery-key.txt")
    const lines = text.split("\n")
    // age skips a line that starts with # and takes each other one as a key
    expect(lines.filter((line) => line && !line.startsWith("#"))).toEqual([key])
    expect(text).toContain("1 January 2027 on made-up-computer")
    expect(text).toContain(`age -d -i ../${name} docs/locked-copy.md`)
    expect(sent).toEqual([])
    // the whole file pasted back reads as the key, with its line breaks gone as an input drops them
    expect(typedKey(text)).toBe(key)
    expect(await checkKey(text.replaceAll("\n", ""), recipient)).toMatchObject({ saved: true })
    // and so does its key line alone, with spaces, a line break or small letters in it
    const line = lines.find((one) => one && !one.startsWith("#"))!
    for (const pasted of [
      line,
      `  ${line}\n`,
      line.toLowerCase(),
      line.replace(/(.{60})/g, "$1\r\n "),
    ])
      expect(await checkKey(pasted, recipient)).toMatchObject({ saved: true })
  })

  test.each([
    ["with its start", "AGE-SECRET-KEY-PQ-1 QQQQ PPPP"],
    ["without its start", "QQQQ PPPP"],
    ["in small letters on two lines", "age-secret-key-pq-1\nqqqq\n pppp "],
    ["with a phone's long dashes", "AGE\u2013SECRET\u2013KEY\u2013PQ\u20131 QQQQ PPPP"],
  ])("reads the same typed %s", (_, typed) => {
    expect(typedKey(typed)).toBe("AGE-SECRET-KEY-PQ-1QQQQPPPP")
  })
})
