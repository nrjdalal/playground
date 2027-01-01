import { afterEach, beforeEach, expect, jest, test } from "bun:test"

import { SHOWN_MS } from "../../../../../web/next/src/hooks/use-shown-value"
import { compiledHook } from "./compiled-hook"

const { mount } = await compiledHook<[string], [string | null, (value: string | null) => void]>(
  "use-shown-value",
  "useShownValue",
)
beforeEach(() => void jest.useFakeTimers())
afterEach(() => void jest.useRealTimers())

test("a shown value hides itself after 30 seconds, and each Show starts them again", () => {
  expect(SHOWN_MS).toBe(30_000)
  const line = mount("made-up-item")
  expect(line.value[0]).toBeNull()
  line.value[1]("made-up-value")
  jest.advanceTimersByTime(SHOWN_MS - 1)
  expect(line.value[0]).toBe("made-up-value")
  line.value[1](null)
  expect(line.value[0]).toBeNull()
  line.value[1]("made-up-value")
  jest.advanceTimersByTime(SHOWN_MS - 1)
  expect(line.value[0]).toBe("made-up-value")
  jest.advanceTimersByTime(1)
  expect(line.value[0]).toBeNull()
})

test("another item never shows it, nor does the first one once it is back", () => {
  const line = mount("made-up-item")
  line.value[1]("made-up-value")
  line.give("made-up-other")
  expect(line.value[0]).toBeNull()
  line.give("made-up-item")
  expect(line.value[0]).toBeNull()
})

test("an answer that comes after another item opened is not shown there", () => {
  const line = mount("made-up-item")
  const late = line.value[1]
  line.give("made-up-other")
  late("made-up-value")
  expect(line.value[0]).toBeNull()
})
