import { describe, expect, test } from "bun:test"

import {
  median,
  passAll,
  summary,
  wilson,
} from "../../../../../packages/scripts/src/model-eval/stats"

describe("median and spread", () => {
  test("an odd count's median is its middle value, an even count's the mean of the two middles", () => {
    expect(median([5, 1, 3])).toBe(3)
    expect(median([4, 1, 3, 2])).toBe(2.5)
  })

  test("summary gives min, max, median and spread = (max - min) / median", () => {
    expect(summary([100, 104, 96, 102, 98])).toEqual({
      max: 104,
      median: 100,
      min: 96,
      spread: 0.08,
    })
  })
})

describe("Wilson 95% interval", () => {
  test("30 of 40 reads 0.75 with the interval the formula gives", () => {
    const { high, low, mean } = wilson(30, 40)
    expect(mean).toBe(0.75)
    expect(low).toBeCloseTo(0.5981, 4)
    expect(high).toBeCloseTo(0.8581, 4)
  })

  test("all passed keeps the high end at 1 and the low end under it", () => {
    const { high, low } = wilson(40, 40)
    expect(high).toBeCloseTo(1, 10)
    expect(low).toBeCloseTo(0.9124, 4)
  })
})

describe("pass^3", () => {
  test("the share of items that passed every pass", () => {
    expect(
      passAll([
        [true, true, true],
        [true, false, true],
        [true, true, true],
        [false, false, false],
      ]),
    ).toBe(0.5)
  })
})
