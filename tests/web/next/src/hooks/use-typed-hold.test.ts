import { expect, test } from "bun:test"
import { join } from "node:path"

import { TYPED_HOLD_MS } from "../../../../../web/next/src/lib/outbox"
import { compiledHook, web } from "./compiled-hook"

const { code, mount } = await compiledHook<[string | null, number?], boolean>(
  "use-typed-hold",
  "useTypedHold",
  { "@/lib/outbox": join(web, "src/lib/outbox.ts") },
)

test("the hook runs as the React Compiler builds it, so the test reads its memo cache", () => {
  expect(code).toContain("react/compiler-runtime")
})

// A single sent take showed no Dismiss until a reload: the timer fired and re-rendered, but the compiled hook kept the hold it read in render, so Dismiss never came until a reload built the bubble anew.
test("a typed message holds Dismiss back, then offers it once the hold lifts", async () => {
  const hold = mount(new Date().toISOString())
  expect(hold.value).toBe(false)
  await Bun.sleep(TYPED_HOLD_MS + 200)
  expect(hold.value).toBe(true)
})

// A timer can fire before its delay, so the hook re-arms while the bound is still ahead rather than lift early.
test("a timer that fires early leaves Dismiss held back until the hold has passed", async () => {
  const real = globalThis.setTimeout
  globalThis.setTimeout = ((fn: () => void, ms = 0) => real(fn, ms / 2)) as typeof setTimeout
  try {
    const hold = mount(new Date().toISOString())
    await Bun.sleep(TYPED_HOLD_MS * 0.75)
    expect(hold.value).toBe(false)
    await Bun.sleep(TYPED_HOLD_MS * 0.25 + 200)
    expect(hold.value).toBe(true)
  } finally {
    globalThis.setTimeout = real
  }
})

test("a caller's own bound holds past the default one, then lifts", async () => {
  const hold = mount(new Date(Date.now() - 1_100).toISOString(), 1_600)
  expect(hold.value).toBe(false)
  await Bun.sleep(200)
  expect(hold.value).toBe(false)
  await Bun.sleep(500)
  expect(hold.value).toBe(true)
})

test("a message typed past the hold offers Dismiss at once, and one it does not know holds nothing back", () => {
  expect(mount(new Date(Date.now() - 5_000).toISOString()).value).toBe(true)
  expect(mount(null).value).toBe(true)
})
