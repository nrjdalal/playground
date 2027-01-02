import { afterEach, beforeEach, describe, expect, test } from "bun:test"

import {
  keptFold,
  LOOK_CAP,
  LOOK_KEY,
  parseLook,
  readLook,
  saveFold,
  saveSeen,
} from "../../../../../web/next/src/lib/inbox-look"

const ID = "0b7e5f2a-1c3d-4e5f-8a9b-0c1d2e3f4a5b"
const OTHER = "1b7e5f2a-1c3d-4e5f-8a9b-0c1d2e3f4a5b"

// A stand-in for the browser's localStorage, shared as one origin's tabs share it.
const real = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
const store = new Map<string, string>()
let refuse = false
beforeEach(() => {
  store.clear()
  refuse = false
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (refuse) throw new Error("QuotaExceededError")
        store.set(key, value)
      },
    } as Storage,
  })
})
afterEach(() => {
  // a read of an emptied storage empties the module's copy too
  store.clear()
  readLook()
  if (real) Object.defineProperty(globalThis, "localStorage", real)
  else delete (globalThis as { localStorage?: Storage }).localStorage
})

describe("parseLook", () => {
  test("reads the kept looks and the seen cards back", () => {
    const look = { folds: { [ID]: false, [OTHER]: "inbox" }, seen: [ID] }
    expect(parseLook(JSON.stringify(look))).toEqual(look as ReturnType<typeof parseLook>)
  })

  test("a missing, broken or foreign value reads as nothing kept and no look yet", () => {
    for (const raw of [null, "{", "[1]", "7", "null", "{}", '{"folds":7,"seen":"x"}'])
      expect(parseLook(raw)).toEqual({ folds: {}, seen: null })
  })

  test("drops what a hand-edit malformed and keeps the rest", () => {
    const raw = JSON.stringify({ folds: { [ID]: true, [OTHER]: false, x: 7 }, seen: [ID, 7] })
    expect(parseLook(raw)).toEqual({ folds: { [OTHER]: false }, seen: [ID] })
  })
})

describe("a card's kept look", () => {
  test("collapsed holds on every shelf, and opened on the shelf it was opened on alone", () => {
    expect(keptFold(ID, "inbox")).toBe(null)
    saveFold(ID, "inbox", false)
    expect(keptFold(ID, "inbox")).toBe(false)
    expect(keptFold(ID, "done")).toBe(false)
    saveFold(ID, "inbox", true)
    expect(keptFold(ID, "inbox")).toBe(true)
    expect(keptFold(ID, "done")).toBe(null)
  })

  test("a write keeps what another tab wrote since, its cards and its seen list", () => {
    saveFold(ID, "inbox", false)
    store.set(LOOK_KEY, JSON.stringify({ folds: { [OTHER]: false }, seen: [OTHER] }))
    saveFold(ID, "inbox", true)
    expect(JSON.parse(store.get(LOOK_KEY)!)).toEqual({
      folds: { [ID]: "inbox", [OTHER]: false },
      seen: [OTHER],
    })
    saveSeen([ID])
    expect(readLook()).toEqual({ folds: { [ID]: "inbox", [OTHER]: false }, seen: [ID] })
  })

  test("past the cap the card changed longest ago goes first", () => {
    for (let n = 0; n < LOOK_CAP; n++) saveFold(`id-${n}`, "inbox", false)
    saveFold("id-0", "inbox", true)
    saveFold(ID, "inbox", false)
    expect(Object.keys(readLook().folds)).toHaveLength(LOOK_CAP)
    expect(keptFold("id-0", "inbox")).toBe(true)
    expect(keptFold("id-1", "inbox")).toBe(null)
    expect(keptFold(ID, "inbox")).toBe(false)
  })

  test("a mount that gives a card back its look writes nothing, so it does not count as a change", () => {
    saveFold(ID, "inbox", false)
    saveFold(OTHER, "inbox", false)
    saveFold(ID, "done", false)
    expect(Object.keys(readLook().folds)).toEqual([ID, OTHER])
    saveFold(ID, "inbox", true)
    expect(Object.keys(readLook().folds)).toEqual([OTHER, ID])
  })

  test("stays in the tab when storage refuses the write or is blocked whole", () => {
    refuse = true
    saveFold(ID, "inbox", false)
    saveSeen([ID])
    expect(keptFold(ID, "inbox")).toBe(false)
    expect(readLook().seen).toEqual([ID])
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get: () => {
        throw new Error("SecurityError")
      },
    })
    saveFold(ID, "inbox", true)
    expect(keptFold(ID, "inbox")).toBe(true)
  })
})
