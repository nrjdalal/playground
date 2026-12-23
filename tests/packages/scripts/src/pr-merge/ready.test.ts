import { afterAll, afterEach, describe, expect, setSystemTime, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { Comment, PrFacts } from "../../../../../packages/scripts/src/pr-merge/gates"
import type { Outcome, Run, RunResult } from "../../../../../packages/scripts/src/pr-merge/merge"
import { mergeReady, readyReport } from "../../../../../packages/scripts/src/pr-merge/ready"
import { TYPES_BUDGET_MS } from "../../../../../packages/scripts/src/pr-merge/types"
import { SKILL_BODY } from "./bodies"
import "./scratch-config"
import { greenChecks } from "./suite"

const scratch = mkdtempSync(join(tmpdir(), "pr-ready-"))
process.env.PLAYGROUND_MERGE_LOCK_DIR = join(scratch, "default-lock")
afterAll(() => rmSync(scratch, { force: true, recursive: true }))

const REPO = "o/r"
const OWNER = "o"
const HEAD = "a".repeat(40)
const CANARY = "c".repeat(40)
const TREE = "e".repeat(40)
const ok = (stdout = ""): RunResult => ({ code: 0, stderr: "", stdout })
const said = (body: string, author = OWNER): Comment => ({
  author,
  body,
  createdAt: "2026-10-19T10:00:00.000Z",
})

// A PR every gate passes at HEAD, behind canary by one commit, whose merge with canary gives TREE.
const factsOf = (over: Partial<PrFacts> = {}): PrFacts => ({
  aheadBy: 1,
  author: OWNER,
  base: "canary",
  body: SKILL_BODY,
  canary: CANARY,
  checks: greenChecks(),
  comments: [said(`## ReviewBot · round 1: 5/5 at ${HEAD.slice(0, 7)} · 0 blocking`)],
  draft: false,
  files: ["packages/scripts/src/x.ts"],
  head: HEAD,
  held: null,
  lost: [],
  reverted: [],
  mergeTree: TREE,
  n: 7,
  owner: OWNER,
  state: "OPEN",
  ...over,
})

// A stubbed gh holding one open PR, #7; it keeps each merge asked for.
function world(facts: PrFacts) {
  const merges: number[] = []
  const run: Run = async (args) => {
    const joined = args.join(" ")
    if (joined.startsWith("pr list"))
      return ok(JSON.stringify({ author: OWNER, draft: false, n: 7 }))
    return { code: 1, stderr: `unexpected gh ${joined}`, stdout: "" }
  }
  const lockRoot = mkdtempSync(join(scratch, "lock-"))
  const queue = join(lockRoot, "merge-queue.json")
  writeFileSync(queue, JSON.stringify({ queue: [{ pr: 7 }] }))
  const local = {
    facts: async () => facts,
    git: async () => ok(),
    lockRoot,
    merge: async (n: number): Promise<Outcome> => {
      merges.push(n)
      return { gates: [], kind: "merged", sha: "f".repeat(40) }
    },
    queue,
  }
  return {
    local,
    merges,
    ready: (gates?: string) => mergeReady({ repo: REPO }, run, { ...local, gates }),
  }
}

describe("pr:train ready", () => {
  test("a PR whose every gate passes merges through pr:merge, naming its checks", async () => {
    const w = world(factsOf())
    const readied = await w.ready()
    expect(w.merges).toEqual([7])
    expect(readied.merged).toMatchObject({ n: 7, why: "2 checks passed" })
  })

  // the Dashboard's Ready reads this file, so it holds pr:merge's own gates at the head, the tester's included (#2499)
  test("each call writes every read PR's failing gates at its head to the gates file it names", async () => {
    const held = world(factsOf({ files: ["web/next/src/x.tsx"] }))
    const gates = join(scratch, "gates-held", "gates.json")
    await held.ready(gates)
    expect(held.merges).toEqual([])
    const file = await Bun.file(gates).json()
    expect(file.prs).toEqual({ "o/r#7": { failed: ["tester", "preview"], head: HEAD } })
    expect(Number.isNaN(Date.parse(file.at))).toBe(false)

    const passing = world(factsOf({ draft: true }))
    const next = join(scratch, "gates-pass", "gates.json")
    await passing.ready(next)
    expect((await Bun.file(next).json()).prs).toEqual({ "o/r#7": { failed: [], head: HEAD } })
  })

  // merge-on-ready lands a green PR on its own, so it waits for the owner's yes as pr:merge does (PG-3949)
  test("a visible web change its tester passed waits for the owner's yes, and merges on a tester's no visible change", async () => {
    const seen = (rest: string) => ({
      comments: [
        ...factsOf().comments,
        said(`## TesterBot · PASS at ${HEAD.slice(0, 7)} · ${rest}`),
      ],
      files: ["web/next/src/x.tsx"],
    })
    const waits = world(factsOf(seen("both shots attached")))
    expect(await waits.ready()).toEqual({ merges: [], refused: [], unreadable: [] })
    expect(waits.merges).toEqual([])
    const body = `${SKILL_BODY}\nUI preview at ${HEAD}: no visible change\n`
    const same = world(factsOf({ ...seen("no visible change"), body }))
    expect((await same.ready()).merged?.n).toBe(7)
  })

  test("a gates file it cannot write still merges the ready PR", async () => {
    const w = world(factsOf({ draft: true }))
    const taken = join(scratch, "gates-taken")
    mkdirSync(join(taken, "full"), { recursive: true })
    expect((await w.ready(taken)).merged?.n).toBe(7)
  })

  test("the owner's draft whose only failing gate is ready still merges", async () => {
    const w = world(factsOf({ draft: true }))
    expect((await w.ready()).merged?.n).toBe(7)
  })

  test("a GitHub job still running, or none on the head, merges nothing", async () => {
    const running = greenChecks().map((check) => ({
      ...check,
      conclusion: null,
      status: "IN_PROGRESS",
    }))
    const wait = world(factsOf({ checks: running }))
    expect(await wait.ready()).toEqual({ merges: [], refused: [], unreadable: [] })
    const none = world(factsOf({ checks: [] }))
    expect(await none.ready()).toEqual({ merges: [], refused: [], unreadable: [] })
    expect([...wait.merges, ...none.merges]).toEqual([])
  })

  test("a PR template body merges, and a body that is not the template holds it", async () => {
    expect((await world(factsOf({ body: SKILL_BODY })).ready()).merged?.n).toBe(7)
    const short = world(factsOf({ body: "Outcome: one line.\n" }))
    expect(await short.ready()).toEqual({ merges: [], refused: [], unreadable: [] })
    expect(short.merges).toEqual([])
  })

  // the merge train's 900s call of pr:train ready: a refused PR's types gate spends the budget the next PR's gate gets
  test("every pr:merge in one call shares one types budget", async () => {
    const run: Run = async (args) =>
      args.join(" ").startsWith("pr list")
        ? ok([7, 8].map((n) => JSON.stringify({ author: OWNER, draft: false, n })).join("\n"))
        : { code: 1, stderr: "unexpected gh", stdout: "" }
    const lockRoot = mkdtempSync(join(scratch, "lock-"))
    const queue = join(lockRoot, "merge-queue.json")
    writeFileSync(queue, JSON.stringify({ queue: [{ pr: 7 }, { pr: 8 }] }))
    const budgets: number[] = []
    const merge = async (n: number, typesBudgetMs: number): Promise<Outcome> => {
      budgets.push(typesBudgetMs)
      await Bun.sleep(20)
      return n === 7
        ? { gates: [{ detail: "could not finish", name: "types", ok: false }], kind: "refused" }
        : { gates: [], kind: "merged", sha: "f".repeat(40) }
    }
    const local = { facts: async () => factsOf(), git: async () => ok(), lockRoot, merge, queue }
    const readied = await mergeReady({ repo: REPO }, run, local)
    expect(readied.merged?.n).toBe(8)
    expect(budgets).toHaveLength(2)
    expect(budgets[0]).toBeLessThanOrEqual(TYPES_BUDGET_MS)
    expect(budgets[1]).toBeLessThanOrEqual((budgets[0] ?? 0) - 20)
  })

  // each pass read every open PR, merged one and read them all again, so 40 green PRs took about 3 hours
  describe("a pass goes on down the list it read", () => {
    const train = join(process.env.PLAYGROUND_DATA_DIR!, "ops", "merge-train")
    afterEach(() => {
      setSystemTime()
      rmSync(train, { force: true, recursive: true })
    })
    const sha = (n: number) => String(n).repeat(40)
    const merged = (n: number): Outcome => ({ gates: [], kind: "merged", sha: sha(n) })
    const refused = (name: string): Outcome => ({
      gates: [{ detail: "read fresh", name, ok: false }],
      kind: "refused",
    })
    // three green PRs, #7, #8 and #9 in queue order; outcome is what pr:merge says of each
    const pass = async (outcome: (n: number) => Outcome) => {
      const asked: number[] = []
      const run: Run = async () =>
        ok([7, 8, 9].map((n) => JSON.stringify({ author: OWNER, draft: false, n })).join("\n"))
      const lockRoot = mkdtempSync(join(scratch, "lock-"))
      const queue = join(lockRoot, "merge-queue.json")
      writeFileSync(queue, JSON.stringify({ queue: [{ pr: 7 }, { pr: 8 }, { pr: 9 }] }))
      const readied = await mergeReady({ repo: REPO }, run, {
        facts: async (_run, _repo, n) => factsOf({ n }),
        git: async () => ok(),
        lockRoot,
        merge: async (n) => {
          asked.push(n)
          return outcome(n)
        },
        queue,
      })
      return { asked, readied }
    }

    test("every green PR merges in one pass, each reported with its sha", async () => {
      const { asked, readied } = await pass(merged)
      expect(asked).toEqual([7, 8, 9])
      const why = "2 checks passed"
      expect(readied.merges).toEqual([7, 8, 9].map((n) => ({ n, sha: sha(n), why })))
      expect(readied.merged).toEqual({ n: 7, sha: sha(7), why })
      expect(readyReport(readied).lines).toEqual(
        [7, 8, 9].map((n) => `Merged #${n} on ready at ${sha(n)}: ${why}`),
      )
    })

    test("a PR held after the first merge is reported as refused, and the pass goes on", async () => {
      const { asked, readied } = await pass((n) => (n === 8 ? refused("held") : merged(n)))
      expect(asked).toEqual([7, 8, 9])
      expect(readied.merges.map(({ n }) => n)).toEqual([7, 9])
      expect(readied.refused).toEqual([{ n: 8, why: "has not passed held" }])
    })

    test("a budget that ends during a merge starts no other", async () => {
      const { asked, readied } = await pass((n) => {
        setSystemTime(Date.now() + TYPES_BUDGET_MS)
        return merged(n)
      })
      expect(asked).toEqual([7])
      expect(readied.merges.map(({ n }) => n)).toEqual([7])
    })

    test("a no-ready file written during a merge starts no other", async () => {
      const { asked, readied } = await pass((n) => {
        mkdirSync(train, { recursive: true })
        writeFileSync(join(train, "no-ready"), "")
        return merged(n)
      })
      expect(asked).toEqual([7])
      expect(readied.merges.map(({ n }) => n)).toEqual([7])
    })

    test("a throw from pr:merge after a merge is that PR's refusal, and one before any merge ends the pass", async () => {
      const throwsAt = (at: number) =>
        pass((n) => {
          if (n === at) throw new Error("API rate limit exceeded")
          return merged(n)
        })
      const { readied } = await throwsAt(8)
      expect(readied.merges.map(({ n }) => n)).toEqual([7, 9])
      expect(readied.refused).toEqual([{ n: 8, why: "API rate limit exceeded" }])
      await expect(throwsAt(7)).rejects.toThrow("API rate limit exceeded")
    })

    test("a merge that changed the gate code ends the pass at the next PR's code gate", async () => {
      const { asked, readied } = await pass((n) => (n === 7 ? merged(n) : refused("code")))
      expect(asked).toEqual([7, 8])
      expect(readied.refused).toEqual([{ n: 8, why: "has not passed code" }])
    })
  })

  // #1581: the merge train's job logs a failing run, so the error a held PR carries reaches its log as canary's throw did, while a call that merged exits 0 for the job to log the merge
  test("an unreadable PR is named on stderr, exiting 1 only when nothing merged", async () => {
    const why = "not gated: facts unreadable (gh pr view exited 1: API rate limit exceeded)"
    const three = async (mergeable: boolean) => {
      const run: Run = async (args) =>
        args.join(" ").startsWith("pr list")
          ? ok([3, 5, 7].map((n) => JSON.stringify({ author: OWNER, draft: false, n })).join("\n"))
          : { code: 1, stderr: "unexpected gh", stdout: "" }
      const lockRoot = mkdtempSync(join(scratch, "lock-"))
      const queue = join(lockRoot, "merge-queue.json")
      writeFileSync(queue, JSON.stringify({ queue: [{ pr: 3 }, { pr: 5 }, { pr: 7 }] }))
      const facts = async (_run: Run, _repo: string, n: number): Promise<PrFacts> => {
        if (n === 5) throw new Error("gh pr view exited 1: API rate limit exceeded")
        return factsOf(n === 7 && mergeable ? { n } : { comments: [], n })
      }
      const merge = async (): Promise<Outcome> => ({
        gates: [],
        kind: "merged",
        sha: "f".repeat(40),
      })
      return mergeReady({ repo: REPO }, run, {
        facts,
        git: async () => ok(),
        lockRoot,
        merge,
        queue,
      })
    }
    const unready = await three(false)
    expect(unready.merged).toBeUndefined()
    expect(unready.unreadable).toEqual([{ n: 5, why }])
    expect(readyReport(unready)).toMatchObject({ code: 1, errors: [`✗ #5 ${why}`] })
    const merged = await three(true)
    expect(merged.merged?.n).toBe(7)
    expect(readyReport(merged)).toMatchObject({ code: 0, errors: [`✗ #5 ${why}`] })
  })

  test("a refusal from pr:merge is named and nothing reads as merged", async () => {
    const w = world(factsOf())
    w.local.merge = async () => ({ gates: [], holder: "12", kind: "locked" })
    const readied = await w.ready()
    expect(readied.merged).toBeUndefined()
    expect(readied.refused).toEqual([{ n: 7, why: "the merge lock is held by 12" }])
  })
})
