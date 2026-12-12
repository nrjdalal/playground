import { describe, expect, test } from "bun:test"

import {
  atHead,
  malformedOf,
  verdictOf,
  verdictsOf,
} from "../../../../packages/config/src/verdicts"

describe("a verdict comment", () => {
  test("a review reads its round, score and sha", () => {
    expect(verdictOf("## ReviewBot · round 3: 5/5 at 9d77e97 · 0 blocking")).toMatchObject({
      at: "9d77e97",
      gate: "review",
      pass: true,
      round: 3,
      score: 5,
    })
    expect(verdictOf("## ReviewBot · round 1: 4/5 at 9D77E97")).toMatchObject({
      at: "9d77e97",
      pass: false,
    })
  })

  test("a tester's word reads PASS or FAIL at its sha", () => {
    expect(verdictOf("## TesterBot · PASS at 9d77e97 · both shots attached")).toEqual({
      at: "9d77e97",
      gate: "tester",
      pass: true,
      text: "## TesterBot · PASS at 9d77e97 · both shots attached",
    })
    expect(verdictOf("\n## TesterBot · fail at 9d77e97")).toMatchObject({
      gate: "tester",
      pass: false,
    })
  })

  test("a plain Review or Tester header reads as its Bot form", () => {
    expect(verdictOf("## Review · round 1: 4/5 at e965057 · 0 blocking, 1 should-fix")).toEqual({
      at: "e965057",
      gate: "review",
      pass: false,
      round: 1,
      score: 4,
      text: "## Review · round 1: 4/5 at e965057 · 0 blocking, 1 should-fix",
    })
    expect(verdictOf("## Tester · PASS at e965057 · both shots attached")).toMatchObject({
      at: "e965057",
      gate: "tester",
      pass: true,
    })
    expect(verdictOf("## Tester · FAIL at e965057 · the login page breaks")).toMatchObject({
      at: "e965057",
      gate: "tester",
      pass: false,
    })
    expect(verdictOf("## Reviewer · round 1: 5/5 at e965057")).toBeNull()
  })

  test("the new-user gate's word reads PASS, FAIL or INCONCLUSIVE at its sha, only PASS passing", () => {
    expect(verdictOf("## NewUserGate · PASS at 9d77e97 · 7 of 7 passed")).toEqual({
      at: "9d77e97",
      gate: "new-user",
      pass: true,
      text: "## NewUserGate · PASS at 9d77e97 · 7 of 7 passed",
    })
    expect(verdictOf("## NewUserGate · FAIL at 9d77e97 · 6 of 7 passed")).toMatchObject({
      gate: "new-user",
      pass: false,
    })
    expect(
      verdictOf("## NewUserGate · inconclusive at 9D77E97 · 6 of 7 passed, 1 inconclusive"),
    ).toMatchObject({ at: "9d77e97", gate: "new-user", pass: false })
  })

  test("a review header with no score on its own line is reported as malformed, never read", () => {
    const twoLine = "## Review · round 3\n4/5 at ebd66ca · 0 blocking"
    expect(verdictOf(twoLine)).toBeNull()
    expect(malformedOf(twoLine)).toBe(
      "malformed verdict: `## Review · round 3` has no `: <s>/5 at <sha7>` on its header line, so no gate reads it; repost it as one line: `## Review · round 3: <s>/5 at <sha7> · ...`",
    )
    expect(malformedOf("## ReviewBot · round 2 · 5/5")).toContain(
      "repost it as one line: `## ReviewBot · round 2: <s>/5 at <sha7> · ...`",
    )
  })

  test("a one-line review header, or any other comment, is not malformed", () => {
    const oneLine = "## ReviewBot · round 3: 4/5 at ebd66ca · 0 blocking"
    expect(malformedOf(oneLine)).toBeNull()
    expect(verdictOf(oneLine)).toMatchObject({ at: "ebd66ca", round: 3, score: 4 })
    expect(malformedOf("## TesterBot · PASS at 9d77e97")).toBeNull()
    expect(malformedOf("Looks good.\n## Review · round 3")).toBeNull()
  })

  test("any other comment, or a verdict below its first line, reads as nothing", () => {
    expect(verdictOf("Checks: PASS @ 9d77e97 · suite green")).toBeNull()
    expect(verdictOf("Looks good to me.")).toBeNull()
    expect(verdictsOf("Shots below.\n## TesterBot · PASS at 9d77e97")).toEqual([])
  })

  test("a sha names the head when it is a prefix of it, seven characters at least", () => {
    expect(atHead("9d77e97", "9d77e97a1b2c")).toBe(true)
    expect(atHead("9d77e9", "9d77e97a1b2c")).toBe(false)
    expect(atHead("1111111", "9d77e97a1b2c")).toBe(false)
  })
})
