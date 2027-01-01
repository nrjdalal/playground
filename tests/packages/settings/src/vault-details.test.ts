import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { detailsFile, storeDir } from "../../../../packages/settings/src/secret-store"
import {
  DETAILS,
  entryOf,
  readDetails,
  rowOf,
  saveDetails,
} from "../../../../packages/settings/src/vault-details"

// Every name here is made up, in a data folder of the test's own.
const root = mkdtempSync(join(tmpdir(), "vault-details-"))
afterAll(() => rmSync(root, { force: true, recursive: true }))
let n = 0
const box = (text?: string) => {
  const store = storeDir(join(root, `data-${n++}`))
  if (text !== undefined) {
    mkdirSync(dirname(detailsFile(store)), { recursive: true })
    writeFileSync(detailsFile(store), text)
  }
  return store
}
const item = { account: "someone", service: "playground-made-up" }

describe("the row a stored name sits in", () => {
  test.each([
    ["playground-lumen-production", "playground-lumen", "production"],
    ["playground-lumen-preview-tidepool", "playground-lumen-tidepool", "preview"],
    ["playground-preview-lumen-development", "playground-preview-lumen", "development"],
    ["playground-lumen", "playground-lumen", null],
    ["playground-production", "playground-production", null],
    ["playground-productions-lumen", "playground-productions-lumen", null],
    ["playground-login-preview-lumen", "playground-login-preview-lumen", null],
    ["playground-note-production-codes", "playground-note-production-codes", null],
  ] as const)("%s", (stored, service, environment) => {
    expect(rowOf(stored)).toEqual({ environment, service })
  })
})

describe("the details file", () => {
  test("is this user's alone, holds what was picked, and loses an entry with nothing left in it", () => {
    const store = box()
    expect(readDetails(store)).toEqual([])
    saveDetails(store, item, { folder: "Harbour Notes", name: undefined })
    saveDetails(store, { ...item, account: "other" }, { notes: "one\ntwo" })
    expect(statSync(detailsFile(store)).mode & 0o777).toBe(0o600)
    expect(entryOf(readDetails(store), item)).toEqual({ folder: "Harbour Notes" })
    saveDetails(store, item, { folder: undefined })
    expect(readDetails(store)).toEqual([
      { account: "other", notes: "one\ntwo", service: item.service },
    ])
  })

  test("gives a row what was picked for it, never for the row its own name would sit in", () => {
    const store = box()
    saveDetails(store, { ...item, service: "playground-lumen" }, { name: "One" })
    const asked = { ...item, service: "playground-preview-lumen" }
    expect(entryOf(readDetails(store), asked)).toEqual({})
  })

  test("is swapped in whole, never written in place", () => {
    const store = box()
    saveDetails(store, item, { name: "One" })
    const before = statSync(detailsFile(store)).ino
    saveDetails(store, item, { name: "Two" })
    expect(statSync(detailsFile(store)).ino).not.toBe(before)
  })

  test.each([
    ["cut off", '{ "items": ['],
    ["empty", ""],
    ["of a later version", '{ "items": [], "version": 2 }'],
    [
      "with no web address for a website",
      '{"items":[{"account":"a","service":"b","website":"javascript:alert(1)"}],"version":1}',
    ],
  ])("%s is an error for a read and a save, and stays as it is", (_, text) => {
    const store = box(text)
    expect(() => readDetails(store)).toThrow(`${detailsFile(store)} does not read`)
    expect(() => saveDetails(store, item, { name: "One" })).toThrow("does not read")
    expect(readFileSync(detailsFile(store), "utf8")).toBe(text)
  })

  test("takes a web address for a website and nothing else", () => {
    const fits = (website: string) => DETAILS.shape.website.safeParse(website).success
    for (const website of ["", "https://lumen.example", "http://lumen.example/sign-in?a=b"])
      expect([website, fits(website)]).toEqual([website, true])
    for (const website of [
      "lumen.example",
      "javascript:alert(1)",
      "data:text/html,x",
      "https://",
      "https:// x",
      "file:///made-up",
      "x\nhttps://lumen.example",
    ])
      expect([website, fits(website)]).toEqual([website, false])
  })
})
