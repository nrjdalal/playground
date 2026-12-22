import { describe, expect, test } from "bun:test"

import type { Run, RunResult } from "../../../../../packages/scripts/src/pr-merge/merge"
import {
  readyOf,
  reviewedOf,
  reviewedRefusal,
  type Reviewed,
} from "../../../../../packages/scripts/src/pr-merge/reviewed"

const REPO = "o/r"
const HEAD = "a".repeat(40)

const reviewed = (patch: Partial<Reviewed> = {}): Reviewed => ({
  more: false,
  n: 5,
  open: 0,
  repo: REPO,
  ...patch,
})

// The GraphQL answer reviewedOf reads, its review threads; rabbit adds CodeRabbit's status at the head, as the read asked for while CodeRabbit's review was required.
const answer = ({ more = false, rabbit = null as string | null, resolved = [true, true] } = {}) =>
  JSON.stringify({
    data: {
      repository: {
        pullRequest: {
          ...(rabbit === null
            ? {}
            : {
                commits: {
                  nodes: [
                    {
                      commit: {
                        oid: HEAD,
                        status: { context: { description: rabbit, state: "SUCCESS" } },
                      },
                    },
                  ],
                },
              }),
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

describe("reviewedRefusal refuses until every review thread is resolved", () => {
  test("one open thread is refused, naming the count and the command that lists them", () => {
    const why = reviewedRefusal(reviewed({ open: 1 }))
    expect(why).toContain("1 review thread is open")
    expect(why).toContain("reviewThreads")
    expect(why).toContain('owner:"o",name:"r"')
  })

  test("a second page of threads is refused, since its threads are unread", () => {
    expect(reviewedRefusal(reviewed({ more: true }))).toContain("more than 100")
  })

  test("every thread resolved passes", () => {
    expect(reviewedRefusal(reviewed())).toBeNull()
  })
})

describe("reviewedOf reads the PR's threads in one GraphQL call and fails closed", () => {
  test("it reads the open count and the next page", async () => {
    const { run } = stub(ok(answer({ resolved: [true, false, false] })))
    expect(await reviewedOf(run, REPO, 5)).toEqual({ more: false, n: 5, open: 2, repo: REPO })
  })

  test("it asks for no CodeRabbit status, since CodeRabbit's review is optional", async () => {
    const { calls, run } = stub(ok(answer()))
    await reviewedOf(run, REPO, 5)
    expect(calls[0]!.join(" ")).not.toContain("CodeRabbit")
  })

  test("a failed read throws, naming the read", async () => {
    const { run } = stub({ code: 1, stderr: "HTTP 502", stdout: "" })
    await expect(reviewedOf(run, REPO, 5)).rejects.toThrow("the review threads read failed")
  })

  test("an answer that is not JSON throws, naming the read", async () => {
    const { run } = stub(ok("<html>"))
    await expect(reviewedOf(run, REPO, 5)).rejects.toThrow("the review threads read failed")
  })

  test("an answer with errors throws", async () => {
    const { run } = stub(ok(JSON.stringify({ data: null, errors: [{ message: "nope" }] })))
    await expect(reviewedOf(run, REPO, 5)).rejects.toThrow("nope")
  })

  test("an answer with no PR throws", async () => {
    const { run } = stub(ok(JSON.stringify({ data: { repository: { pullRequest: null } } })))
    await expect(reviewedOf(run, REPO, 5)).rejects.toThrow("no PR #5 in o/r")
  })
})

describe("readyOf marks the PR ready only after the read passes", () => {
  test("an open thread is refused and gh pr ready never runs", async () => {
    const { calls, run } = stub(ok(answer({ resolved: [false] })))
    expect(await readyOf(run, REPO, 5)).toContain("1 review thread is open")
    expect(readies(calls)).toEqual([])
  })

  test("a failed read is refused, naming it, and gh pr ready never runs", async () => {
    const { calls, run } = stub({ code: 1, stderr: "HTTP 502", stdout: "" })
    expect(await readyOf(run, REPO, 5)).toContain("the review threads read failed")
    expect(readies(calls)).toEqual([])
  })

  // CodeRabbit's review is optional: a rate-limited one no longer holds a PR whose threads are all resolved
  test("every thread resolved marks it ready while CodeRabbit reads Review rate limited", async () => {
    const { calls, run } = stub(ok(answer({ rabbit: "Review rate limited" })))
    expect(await readyOf(run, REPO, 5)).toBeNull()
    expect(readies(calls)).toEqual([["pr", "ready", "5", "-R", REPO]])
  })

  test("an open CodeRabbit thread still refuses after its review completed", async () => {
    const { calls, run } = stub(ok(answer({ rabbit: "Review completed", resolved: [true, false] })))
    expect(await readyOf(run, REPO, 5)).toContain("1 review thread is open")
    expect(readies(calls)).toEqual([])
  })

  test("every thread resolved marks it ready", async () => {
    const { calls, run } = stub(ok(answer()))
    expect(await readyOf(run, REPO, 5)).toBeNull()
    expect(readies(calls)).toEqual([["pr", "ready", "5", "-R", REPO]])
  })
})
