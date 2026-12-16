import { describe, expect, test } from "bun:test"

import { orgOf } from "../../../../packages/config/src/org"
import {
  orgSession,
  orgSessions,
  orgTerms,
  type StoredSession,
} from "../../../../packages/config/src/org-sessions"

const PRODUCTS = [
  "^grade the quokka tickets",
  "^read the quokka chat channel",
  "^triage the quokka tracker",
  "^summarise the quokka wiki",
  "^check the quokka monitors",
  "^/quokka-helper",
]

const terms = orgOf({
  PLAYGROUND_ORG_NAMES: "zephyrco|zephyr-labs",
  PLAYGROUND_ORG_PRODUCTS: PRODUCTS.join("|"),
}).sessions

const session = (over: Partial<StoredSession> = {}): StoredSession => ({
  cwds: ["/home/you/Desktop/playground"],
  id: "s1",
  kind: "headless",
  labels: [],
  lines: [],
  parentId: null,
  ...over,
})

const opening = (text: string) => [
  { kind: "assistant", text: "" },
  { kind: "prompt", text: "  " },
  { kind: "prompt", text },
  { kind: "assistant", text: "On it." },
]

describe("orgSession", () => {
  test.each([
    ["a classifier run", "Grade the quokka tickets below by urgency"],
    ["a chat job", "Read the quokka chat channel and list open asks"],
    ["a tracker job", "Triage the quokka tracker's new issues"],
    ["a wiki job", "Summarise the quokka wiki's onboarding page"],
    ["a monitoring job", "Check the quokka monitors for alerts since noon"],
    ["the org's own skill", "/quokka-helper weekly digest"],
  ])("%s, headless with no org name, is the org's by its first prompt", (_, text) => {
    expect(orgSession(session({ lines: opening(text) }), terms)).toBe(true)
  })

  test("a headless run is read by its first prompt alone, so a later prompt matching a product stays the factory's", () => {
    const lines = [
      ...opening("Review the diff"),
      { kind: "prompt", text: "Grade the quokka tickets" },
    ]
    expect(orgSession(session({ lines }), terms)).toBe(false)
  })

  test("an interactive session whose first prompt matches a product stays the factory's", () => {
    const lines = opening("Grade the quokka tickets in this fixture")
    expect(orgSession(session({ kind: "interactive", lines }), terms)).toBe(false)
  })

  test("a session naming the org in its cwd, a label or any line is the org's, in any case", () => {
    expect(orgSession(session({ cwds: ["/home/you/code/ZephyrCo/app"] }), terms)).toBe(true)
    expect(orgSession(session({ labels: ["zephyr-labs-fix"] }), terms)).toBe(true)
    const lines = [{ kind: "tool", text: "cloned zephyrco/api" }]
    expect(orgSession(session({ kind: "interactive", lines }), terms)).toBe(true)
  })

  test("a session under another extension or another login's org folder is the org's, while core's and home's are not", () => {
    const at = (cwd: string) => orgSession(session({ cwds: [cwd], kind: "interactive" }), terms)
    expect(at("/home/you/Desktop/playground/extensions/acme/skills")).toBe(true)
    expect(at("/home/you/.playground/orgs/acme/skills")).toBe(true)
    expect(at("/home/you/Desktop/playground/extensions/core/skills")).toBe(false)
    expect(at("/home/you/.playground/orgs/home/skills")).toBe(false)
  })

  test("with no org terms set, a name or a product prompt matches nothing", () => {
    const none = orgOf({}).sessions
    const lines = opening("Grade the quokka tickets")
    expect(orgSession(session({ labels: ["zephyrco"], lines }), none)).toBe(false)
  })
})

describe("orgTerms", () => {
  test("a config naming a work org with both patterns empty is refused, so a pass never runs with no filter", () => {
    expect(() => orgTerms(orgOf({ WORK_GITHUB_ORG: "example" }))).toThrow(/PLAYGROUND_ORG_NAMES/)
  })

  test("a work org with either pattern set reads, and a config with no work org reads empty", () => {
    expect(
      orgTerms(orgOf({ PLAYGROUND_ORG_NAMES: "zephyrco", WORK_GITHUB_ORG: "example" })),
    ).toEqual({
      names: "zephyrco",
      products: undefined,
    })
    expect(
      orgTerms(orgOf({ PLAYGROUND_ORG_PRODUCTS: "^grade", WORK_GITHUB_ORG: "example" })).products,
    ).toBe("^grade")
    expect(orgTerms(orgOf({}))).toEqual({ names: undefined, products: undefined })
  })
})

describe("orgSessions", () => {
  test("drops each match and every session under it by parent, and keeps the rest", () => {
    const sessions = [
      session({ id: "org", lines: opening("Read the quokka chat channel") }),
      session({ id: "child", kind: "subagent", parentId: "org" }),
      session({ id: "grandchild", kind: "subagent", parentId: "child" }),
      session({ id: "own", kind: "interactive", lines: opening("Fix the flaky test") }),
      session({ id: "own-child", kind: "subagent", parentId: "own" }),
    ]
    expect([...orgSessions(sessions, terms)].sort()).toEqual(["child", "grandchild", "org"])
  })
})
