import { describe, expect, test } from "bun:test"

import type { Run, RunResult } from "../../../../../packages/scripts/src/pr-merge/merge"
import {
  rabbitDone,
  readyOf,
  reviewedOf,
  reviewedRefusal,
  type Reviewed,
} from "../../../../../packages/scripts/src/pr-merge/reviewed"

const REPO = "o/r"
const HEAD = "a".repeat(40)

const reviewed = (patch: Partial<Reviewed> = {}): Reviewed => ({
  coderabbit: true,
  head: HEAD,
  more: false,
  n: 5,
  open: 0,
  rabbit: "Review completed",
  repo: REPO,
  ...patch,
})

// The one GraphQL answer reviewedOf reads: the head, the base's root entries, CodeRabbit's newest status at the head and the review threads.
const answer = ({
  entries = [".coderabbit.yaml", "README.md"],
  head = HEAD,
  more = false,
  rabbit = "Review completed" as string | null,
  resolved = [true, true],
} = {}) =>
  JSON.stringify({
    data: {
      repository: {
        pullRequest: {
          baseRef: { target: { tree: { entries: entries.map((name) => ({ name })) } } },
          commits: {
            nodes: [
              {
                commit: {
                  oid: head,
                  status:
                    rabbit === null ? null : { context: { description: rabbit, state: "SUCCESS" } },
                },
              },
            ],
          },
          headRefOid: HEAD,
          reviewThreads: {
            nodes: resolved.map((isResolved) => ({ isResolved })),
            pageInfo: { hasNextPage: more },
          },
        },
      },
    },
  })

const ok = (stdout = ""): RunResult => ({ code: 0, stderr: "", stdout })

// A gh stub: the GraphQL read answers with read, and every call is kept.
const stub = (read: RunResult) => {
  const calls: string[][] = []
  const run: Run = async (args) => {
    calls.push(args)
    return args[0] === "api" && args[1] === "graphql" ? read : ok()
  }
  return { calls, run }
}

const readies = (calls: string[][]) =>
  calls.filter((args) => args[0] === "pr" && args[1] === "ready")

describe("rabbitDone reads CodeRabbit's status text as GitHub shows it", () => {
  test.each([
    ["Review completed", true],
    ["Path filters excluded 1 file from this review", true],
    ["Path filters excluded 3 files from this review", true],
    ["Review skipped", false],
    ["Review skipped: bot user not eligible for review", false],
    ["Review rate limited", false],
    ["Review in progress", false],
    ["review completed", false],
    ["", false],
  ])("%s: %p", (text, done) => {
    expect(rabbitDone(text)).toBe(done)
  })

  test("no status at the head is not a review", () => {
    expect(rabbitDone(null)).toBe(false)
  })
})

describe("reviewedRefusal refuses until every thread is resolved and CodeRabbit has reviewed the head", () => {
  test("one open thread is refused, naming the count and the command that lists them", () => {
    const why = reviewedRefusal(reviewed({ open: 1 }))
    expect(why).toContain("1 review thread is open")
    expect(why).toContain("reviewThreads")
    expect(why).toContain('owner:"o",name:"r"')
  })

  test("a second page of threads is refused, since its threads are unread", () => {
    expect(reviewedRefusal(reviewed({ more: true }))).toContain("more than 100")
  })

  test.each(["Review skipped", "Review rate limited", "Review in progress"])(
    'CodeRabbit reading "%s" is refused, naming the text and the command that reads it',
    (text) => {
      const why = reviewedRefusal(reviewed({ rabbit: text }))
      expect(why).toContain(`"${text}"`)
      expect(why).toContain(`gh api repos/${REPO}/commits/${HEAD}/statuses`)
    },
  )

  test("no CodeRabbit status at the head is refused where the base holds .coderabbit.yaml", () => {
    expect(reviewedRefusal(reviewed({ rabbit: null }))).toContain("no CodeRabbit status")
  })

  // CodeRabbit skips a draft until it is asked, so a refusal for a review it has not started names the ask
  test.each([
    ["Review skipped"],
    ["Review skipped: bot user not eligible for review"],
    ["Review rate limited"],
    [null],
  ])("CodeRabbit reading %p names the way out: ask it on the PR, then pr:ready again", (text) => {
    const why = reviewedRefusal(reviewed({ rabbit: text }))
    expect(why).toContain("comment @coderabbitai review on PR #5")
    expect(why).toContain(`wait for "Review completed" at ${HEAD.slice(0, 7)}`)
    expect(why).toContain("run pr:ready again")
  })

  test("a review in progress names no ask, since CodeRabbit is already reviewing the head", () => {
    expect(reviewedRefusal(reviewed({ rabbit: "Review in progress" }))).not.toContain(
      "@coderabbitai",
    )
  })

  test.each([
    ["every thread resolved and Review completed", reviewed()],
    [
      "every thread resolved and 3 files path-filtered",
      reviewed({ rabbit: "Path filters excluded 3 files from this review" }),
    ],
    ["no .coderabbit.yaml and no CodeRabbit status", reviewed({ coderabbit: false, rabbit: null })],
  ])("passes: %s", (_, state) => {
    expect(reviewedRefusal(state)).toBeNull()
  })
})

describe("reviewedOf reads the PR in one GraphQL call and fails closed", () => {
  test("it reads the open count, the next page, the yaml and CodeRabbit's text", async () => {
    const { run } = stub(ok(answer({ rabbit: "Review skipped", resolved: [true, false, false] })))
    expect(await reviewedOf(run, REPO, 5)).toEqual({
      coderabbit: true,
      head: HEAD,
      more: false,
      n: 5,
      open: 2,
      rabbit: "Review skipped",
      repo: REPO,
    })
  })

  test("a base with no .coderabbit.yaml reads as CodeRabbit not set up", async () => {
    const { run } = stub(ok(answer({ entries: ["README.md"], rabbit: null })))
    expect((await reviewedOf(run, REPO, 5)).coderabbit).toBe(false)
  })

  test("a failed read throws, naming the read", async () => {
    const { run } = stub({ code: 1, stderr: "HTTP 502", stdout: "" })
    await expect(reviewedOf(run, REPO, 5)).rejects.toThrow("the review threads and CodeRabbit read")
  })

  test("an answer that is not JSON throws, naming the read", async () => {
    const { run } = stub(ok("<html>"))
    await expect(reviewedOf(run, REPO, 5)).rejects.toThrow("the review threads and CodeRabbit read")
  })

  test("an answer with errors throws", async () => {
    const { run } = stub(ok(JSON.stringify({ data: null, errors: [{ message: "nope" }] })))
    await expect(reviewedOf(run, REPO, 5)).rejects.toThrow("nope")
  })

  test("a last commit other than the head throws, since CodeRabbit's text is then another commit's", async () => {
    const { run } = stub(ok(answer({ head: "b".repeat(40) })))
    await expect(reviewedOf(run, REPO, 5)).rejects.toThrow("not the head")
  })
})

describe("readyOf marks the PR ready only after the read passes", () => {
  test("an open thread is refused and gh pr ready never runs", async () => {
    const { calls, run } = stub(ok(answer({ resolved: [false] })))
    expect(await readyOf(run, REPO, 5)).toContain("1 review thread is open")
    expect(readies(calls)).toEqual([])
  })

  test.each(["Review skipped", "Review rate limited"])(
    'CodeRabbit reading "%s" is refused and gh pr ready never runs',
    async (text) => {
      const { calls, run } = stub(ok(answer({ rabbit: text })))
      expect(await readyOf(run, REPO, 5)).toContain(text)
      expect(readies(calls)).toEqual([])
    },
  )

  test("a failed read is refused, naming it, and gh pr ready never runs", async () => {
    const { calls, run } = stub({ code: 1, stderr: "HTTP 502", stdout: "" })
    expect(await readyOf(run, REPO, 5)).toContain("the review threads and CodeRabbit read")
    expect(readies(calls)).toEqual([])
  })

  // CodeRabbit's review is optional: a rate-limited one no longer holds a PR whose threads are all resolved
  test("every thread resolved marks it ready while CodeRabbit reads Review rate limited", async () => {
    const { calls, run } = stub(ok(answer({ rabbit: "Review rate limited" })))
    expect(await readyOf(run, REPO, 5)).toBeNull()
    expect(readies(calls)).toEqual([["pr", "ready", "5", "-R", REPO]])
  })

  test("an open CodeRabbit thread still refuses after its review completed", async () => {
    const { calls, run } = stub(ok(answer({ resolved: [true, false] })))
    expect(await readyOf(run, REPO, 5)).toContain("1 review thread is open")
    expect(readies(calls)).toEqual([])
  })

  test("every thread resolved and Review completed marks it ready", async () => {
    const { calls, run } = stub(ok(answer()))
    expect(await readyOf(run, REPO, 5)).toBeNull()
    expect(readies(calls)).toEqual([["pr", "ready", "5", "-R", REPO]])
  })
})
