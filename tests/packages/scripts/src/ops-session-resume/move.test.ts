import { afterAll, describe, expect, test } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { inboxInputSchema } from "../../../../../api/hono/src/lib/dashboard/inbox"
import { SDK_PROBE } from "../../../../../packages/config/src/kinds"
import {
  askCard,
  askedMoves,
  askState,
  closeHosted,
  checked,
  holdsOf,
  hostedRequest,
  hostedSettle,
  moveCycle,
  movePlan,
  movesToTell,
  plannedName,
  PRIORITY_MOVE,
  resumeCommand,
  roomOf,
  runMoves,
} from "../../../../../packages/scripts/src/ops-session-resume/move"
import { readSides } from "../../../../../packages/scripts/src/ops-session-resume/sides"
import { storeWith } from "../../../../scripts/hooks/render-set"
import { policyPass } from "./policy-pass"

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { force: true, recursive: true })
})

const NOW = new Date("2026-12-10T04:00:00Z")
const at = (minutes: number): string => new Date(NOW.getTime() + minutes * 60_000).toISOString()
const FIRST = "first@example.com"
const SECOND = "second@example.com"
const room = (email: string, has: boolean, fullUntil?: string) => ({
  email,
  room: has,
  ...(fullUntil ? { fullUntil } : {}),
})

// A session, a composer one moved by an ask or a pinned one by its side, and the hold its limit record or limit screen puts on its account.
const on = (account: string, name: string, kind?: "composer" | "pinned") => ({
  account,
  composer: kind === "composer",
  name,
  pinned: kind === "pinned",
})
const held = (account: string, until: string | null) => ({ account, until })

describe("movePlan", () => {
  test("a session its limit holds 3 hours, with the next account at 40%, moves to that account", () => {
    const plan = movePlan(
      [on(FIRST, "b7k2mq-worker")],
      [room(FIRST, false), room(SECOND, true)],
      [held(FIRST, at(180))],
      NOW,
    )
    expect(plan.moves).toEqual([{ from: FIRST, name: "b7k2mq-worker", to: SECOND }])
    expect(plan.asks).toEqual([])
    expect(plan.waits).toEqual([])
  })

  test("with the next account full, nothing moves and one wait names the held sessions", () => {
    const plan = movePlan(
      [on(FIRST, "b7k2mq-worker"), on(FIRST, "builder")],
      [room(FIRST, false), room(SECOND, false, at(600))],
      [held(FIRST, at(180))],
      NOW,
    )
    expect(plan.moves).toEqual([])
    expect(plan.waits).toEqual([
      { account: FIRST, names: ["b7k2mq-worker", "builder"], until: at(180) },
    ])
  })

  test("a limit that lifts in under 10 minutes moves nothing", () => {
    const plan = movePlan(
      [on(FIRST, "b7k2mq-worker")],
      [room(FIRST, true), room(SECOND, true)],
      [held(FIRST, at(9))],
      NOW,
    )
    expect(plan).toMatchObject({ asks: [], checks: [], moves: [], waits: [] })
  })

  test("an account its reading holds at 100% moves every session on it, a manager and a worker alike, and asks for a composer one", () => {
    const plan = movePlan(
      [
        on(FIRST, "b7k2mq-worker"),
        on(FIRST, "builder"),
        on(FIRST, "assistant", "composer"),
        on(SECOND, "c8m3nr-reviewer"),
      ],
      [room(FIRST, false, at(240)), room(SECOND, true)],
      [],
      NOW,
    )
    expect(plan.moves).toEqual([
      { from: FIRST, name: "b7k2mq-worker", to: SECOND },
      { from: FIRST, name: "builder", to: SECOND },
    ])
    expect(plan.asks).toEqual([{ from: FIRST, name: "assistant", to: SECOND }])
  })

  test("a held composer session gets an ask and no move", () => {
    const plan = movePlan(
      [on(FIRST, "assistant", "composer")],
      [room(FIRST, false), room(SECOND, true)],
      [held(FIRST, at(180))],
      NOW,
    )
    expect(plan.moves).toEqual([])
    expect(plan.asks).toEqual([{ from: FIRST, name: "assistant", to: SECOND }])
  })

  test("a limit screen, whose reset is unknown, moves, and with no room its wait names no reset", () => {
    const sessions = [on(FIRST, "b7k2mq-worker")]
    const holds = [held(FIRST, null)]
    expect(movePlan(sessions, [room(FIRST, false), room(SECOND, true)], holds, NOW).moves).toEqual([
      { from: FIRST, name: "b7k2mq-worker", to: SECOND },
    ])
    expect(movePlan(sessions, [room(FIRST, false), room(SECOND, false)], holds, NOW).waits).toEqual(
      [{ account: FIRST, names: ["b7k2mq-worker"], until: null }],
    )
  })

  test("a session on an account with room, none held, moves nowhere", () => {
    const plan = movePlan(
      [on(FIRST, "b7k2mq-worker")],
      [room(FIRST, true), room(SECOND, true)],
      [],
      NOW,
    )
    expect(plan).toMatchObject({ asks: [], checks: [], moves: [], waits: [] })
  })

  test("the target is the first account in order with room, past a full one", () => {
    const THIRD = "third@example.com"
    const plan = movePlan(
      [on(SECOND, "b7k2mq-worker")],
      [room(FIRST, true), room(SECOND, false), room(THIRD, true)],
      [held(SECOND, at(60))],
      NOW,
    )
    expect(plan.moves).toEqual([{ from: SECOND, name: "b7k2mq-worker", to: FIRST }])
  })

  test("the pass after a move: a hold on the old account holds nothing on the new one", () => {
    const THIRD = "third@example.com"
    const plan = movePlan(
      [on(SECOND, "b7k2mq-worker"), on(SECOND, "builder"), on(FIRST, "assistant", "composer")],
      [room(FIRST, false, at(180)), room(SECOND, true), room(THIRD, true)],
      [held(FIRST, null), held(FIRST, at(180))],
      NOW,
    )
    expect(plan.moves).toEqual([])
    expect(plan.waits).toEqual([])
    expect(plan.asks).toEqual([{ from: FIRST, name: "assistant", to: SECOND }])
  })

  test("an account spelled in another case is the same account", () => {
    const plan = movePlan(
      [on(FIRST.toUpperCase(), "b7k2mq-worker")],
      [room(FIRST, false), room(SECOND, true)],
      [held(FIRST, at(180))],
      NOW,
    )
    expect(plan.moves).toEqual([{ from: FIRST, name: "b7k2mq-worker", to: SECOND }])
  })
})

describe("the swap: a pinned session sits on the account the workers do not use, while it has room", () => {
  const names = (moves: { name: string; to: string }[]) => moves.map((m) => `${m.name}>${m.to}`)

  test("at 99% on the second, the move list holds every session, the dispatcher included", () => {
    const plan = movePlan(
      [on(SECOND, "b7k2mq-worker"), on(SECOND, "builder"), on(SECOND, "dispatcher", "pinned")],
      [room(FIRST, true), room(SECOND, false, at(300))],
      [],
      NOW,
    )
    expect([...names(plan.moves), ...names(plan.checks)]).toEqual([
      `b7k2mq-worker>${FIRST}`,
      `builder>${FIRST}`,
      `dispatcher>${FIRST}`,
    ])
    expect(plan.sides).toEqual({ dispatcher: FIRST, workers: FIRST })
  })

  test("with the dispatcher on the first and the workers on the second, the second at 99% moves the workers beside it", () => {
    const plan = movePlan(
      [on(FIRST, "dispatcher", "pinned"), on(SECOND, "b7k2mq-worker"), on(SECOND, "builder")],
      [room(FIRST, true), room(SECOND, false, at(300))],
      [],
      NOW,
    )
    expect(names(plan.moves)).toEqual([`b7k2mq-worker>${FIRST}`, `builder>${FIRST}`])
    expect(plan.checks).toEqual([])
  })

  test("after the second resets, only the dispatcher moves to it", () => {
    const plan = movePlan(
      [on(FIRST, "dispatcher", "pinned"), on(FIRST, "b7k2mq-worker"), on(FIRST, "builder")],
      [room(FIRST, true), room(SECOND, true)],
      [],
      NOW,
    )
    expect(plan.moves).toEqual([])
    expect(plan.checks).toEqual([{ from: FIRST, name: "dispatcher", to: SECOND }])
    expect(plan.sides).toEqual({ dispatcher: SECOND, workers: FIRST })
  })

  test("once the first is used up, the swap runs the other way and the dispatcher stays", () => {
    const plan = movePlan(
      [on(SECOND, "dispatcher", "pinned"), on(FIRST, "b7k2mq-worker"), on(FIRST, "builder")],
      [room(FIRST, false, at(300)), room(SECOND, true)],
      [],
      NOW,
    )
    expect(names(plan.moves)).toEqual([`b7k2mq-worker>${SECOND}`, `builder>${SECOND}`])
    expect(plan.checks).toEqual([])
    expect(plan.sides).toEqual({ dispatcher: SECOND, workers: SECOND })
  })

  test("a worker majority that tips by one keeps the workers' side the last pass wrote, so the dispatcher stays", () => {
    const sessions = [
      on(SECOND, "dispatcher", "pinned"),
      ...["a1", "a2", "a3"].map((n) => on(FIRST, `${n}-worker`)),
      ...["b1", "b2", "b3", "b4"].map((n) => on(SECOND, `${n}-worker`)),
    ]
    const plan = movePlan(sessions, [room(FIRST, true), room(SECOND, true)], [], NOW, FIRST)
    expect(plan).toMatchObject({
      checks: [],
      moves: [],
      sides: { dispatcher: SECOND, workers: FIRST },
    })
  })

  test("a held last side gives way: the workers move to the account with room, and it becomes their side", () => {
    const plan = movePlan(
      [on(FIRST, "dispatcher", "pinned"), on(SECOND, "b7k2mq-worker")],
      [room(FIRST, true), room(SECOND, false, at(300))],
      [],
      NOW,
      SECOND,
    )
    expect(plan.moves).toEqual([{ from: SECOND, name: "b7k2mq-worker", to: FIRST }])
    expect(plan.sides.workers).toBe(FIRST)
  })

  test("a held session moves to the workers' side the last pass wrote, past an earlier account with room", () => {
    const THIRD = "third@example.com"
    const plan = movePlan(
      [on(THIRD, "b7k2mq-worker"), on(SECOND, "c8m3nr-worker")],
      [room(FIRST, true), room(SECOND, true), room(THIRD, false, at(300))],
      [],
      NOW,
      SECOND,
    )
    expect(plan.moves).toEqual([{ from: THIRD, name: "b7k2mq-worker", to: SECOND }])
  })

  test("with no worker live, the dispatcher stays where it is", () => {
    const plan = movePlan(
      [on(FIRST, "dispatcher", "pinned")],
      [room(FIRST, true), room(SECOND, true)],
      [],
      NOW,
    )
    expect(plan).toMatchObject({ asks: [], checks: [], moves: [], waits: [] })
  })

  test("a held dispatcher with no account free waits beside the others", () => {
    const plan = movePlan(
      [on(FIRST, "dispatcher", "pinned"), on(FIRST, "builder")],
      [room(FIRST, false, at(300)), room(SECOND, false, at(600))],
      [],
      NOW,
    )
    expect(plan.waits).toEqual([
      { account: FIRST, names: ["builder", "dispatcher"], until: at(300) },
    ])
  })
})

// PG-3652: a start policy (usage.startPolicy) names the account a bare start and an ended checker's resume line take until its end, so it outranks the side the last pass kept and the pinned side's swap
describe("a start policy names the workers' and the pinned side until its end", () => {
  const policy = (account: string, minutes: number) => ({ account, until: at(minutes) })

  test("a kept side on the second, under a policy for the first, reads the first", () => {
    const plan = movePlan(
      [on(SECOND, "b7k2mq-worker")],
      [room(FIRST, true), room(SECOND, true)],
      [],
      NOW,
      SECOND,
      policy(FIRST, 60),
    )
    expect(plan.sides.workers).toBe(FIRST)
  })

  test("past the policy's end, the kept side and the normal pick apply again", () => {
    const plan = movePlan(
      [on(SECOND, "b7k2mq-worker")],
      [room(FIRST, true), room(SECOND, true)],
      [],
      NOW,
      SECOND,
      policy(FIRST, -1),
    )
    expect(plan.sides).toEqual({ dispatcher: FIRST, workers: SECOND })
  })

  test("a policy for the first, with a pinned session on it and both accounts free, checks nothing and puts both sides on it", () => {
    const plan = movePlan(
      [on(FIRST, "dispatcher", "pinned"), on(FIRST, "b7k2mq-worker")],
      [room(FIRST, true), room(SECOND, true)],
      [],
      NOW,
      undefined,
      policy(FIRST, 60),
    )
    expect(plan).toMatchObject({
      checks: [],
      moves: [],
      sides: { dispatcher: FIRST, workers: FIRST },
    })
  })

  test("a held session moves to the policy's account, past the kept side and an earlier account with room", () => {
    const THIRD = "third@example.com"
    const plan = movePlan(
      [on(FIRST, "b7k2mq-worker")],
      [room(FIRST, false), room(SECOND, true), room(THIRD, true)],
      [held(FIRST, at(180))],
      NOW,
      SECOND,
      policy(THIRD, 60),
    )
    expect(plan.moves).toEqual([{ from: FIRST, name: "b7k2mq-worker", to: THIRD }])
  })

  test("a policy whose account a limit holds gives way to the normal pick", () => {
    const plan = movePlan(
      [on(FIRST, "b7k2mq-worker")],
      [room(FIRST, false, at(300)), room(SECOND, true)],
      [],
      NOW,
      undefined,
      policy(FIRST, 60),
    )
    expect(plan.moves).toEqual([{ from: FIRST, name: "b7k2mq-worker", to: SECOND }])
    expect(plan.sides.workers).toBe(SECOND)
  })
})

describe("checked", () => {
  const back = { from: FIRST, name: "dispatcher", to: SECOND }

  test("a reset account that still fails the check keeps the dispatcher where it is", async () => {
    const asked: string[] = []
    const got = await checked([back], async (email) => (asked.push(email), false))
    expect(asked).toEqual([SECOND])
    expect(got.moves).toEqual([])
    expect(got.lines).toEqual([
      `dispatcher stays on ${FIRST}: ${SECOND} did not answer a 1-token call`,
    ])
  })

  test("the first pass that finds the dispatcher and the workers on one account moves it only once the other answers", async () => {
    const plan = movePlan(
      [on(FIRST, "dispatcher", "pinned"), on(FIRST, "b7k2mq-worker")],
      [room(FIRST, true), room(SECOND, true)],
      [],
      NOW,
    )
    expect((await checked(plan.checks, async () => false)).moves).toEqual([])
    expect((await checked(plan.checks, async () => true)).moves).toEqual([back])
  })
})

describe("holdsOf", () => {
  const resumedAt = Date.parse(at(-5))
  const sessions = new Map([["b7k2mq-worker", { account: SECOND, resumedAt }]])

  test("a limit record from after the session's latest resume holds the account it runs on now", () => {
    expect(
      holdsOf([{ at: at(-1), name: "b7k2mq-worker", resetsAt: at(180) }], [], sessions),
    ).toEqual([{ account: SECOND, until: at(180) }])
  })

  test("a limit record from before the move holds nothing, so the new account is never held by it", () => {
    expect(
      holdsOf([{ at: at(-30), name: "b7k2mq-worker", resetsAt: at(180) }], [], sessions),
    ).toEqual([])
  })

  test("a limit screen holds the account ops-unstick read it on, and one with no account holds none", () => {
    expect(
      holdsOf([], [{ account: FIRST, kind: "usage-limit" }, { kind: "usage-limit" }], sessions),
    ).toEqual([{ account: FIRST, until: null }])
  })

  test("a limit line still showing past its reset (usage-limit-stuck) holds nothing, so no session leaves a healthy account", () => {
    expect(holdsOf([], [{ account: FIRST, kind: "usage-limit-stuck" }], sessions)).toEqual([])
  })
})

describe("askCard", () => {
  test("the composer card passes the Inbox's own schema, its checked line naming what depends on the session", () => {
    const card = askCard(
      "ops",
      { from: FIRST, name: "assistant", to: SECOND },
      "assistant is held",
      new Date(at(15)),
      "UTC",
    )
    const parsed = inboxInputSchema.safeParse(card)
    expect(parsed.error?.issues ?? []).toEqual([])
    expect(card.preview.checked).toContain("assistant")
  })

  test("the card says up front the time an unanswered ask moves at, in the owner's zone", () => {
    const card = askCard(
      "ops",
      { from: FIRST, name: "assistant", to: SECOND },
      "assistant is held",
      new Date(at(15)),
      "Asia/Kolkata",
    )
    expect(card.preview.text).toStartWith(
      "assistant is held. No answer by 9:45 am IST moves it anyway, conversation kept.",
    )
  })

  test("a session with no resume record gets a card that promises no move, since it waits on its card", () => {
    const card = askCard(
      "ops",
      { from: FIRST, name: "hosted", to: SECOND },
      "hosted is held",
      undefined,
      "Asia/Kolkata",
    )
    expect(card.preview.text).toStartWith("hosted is held.\n\n")
    expect(card.preview.text).not.toContain("No answer by")
  })
})

// `ask get`'s output as move.ts reads it: the item's JSON as it prints it, then any line on stderr.
const getOut = (item: Record<string, unknown>, ...stderr: string[]) =>
  `${JSON.stringify({ id: "i1", kind: "decision", ...item }, null, 2)}\n${stderr.map((line) => `${line}\n`).join("")}`

describe("askState", () => {
  test("an open card with no answer reads open", () => {
    expect(askState(getOut({ answer: null, status: "open" }))).toBe("open")
  })

  test("an open card the owner replied to in chat (re #iN) reads as answered, so the pass moves nothing", () => {
    const out = getOut(
      { answer: { at: NOW.toISOString(), choice: "replied", said: "keep it" }, status: "open" },
      "ask: replied",
    )
    expect(askState(out)).toBe("replied")
  })

  test("a closed card reads its own status", () => {
    expect(askState(getOut({ answer: { choice: "deny" }, status: "denied" }))).toBe("denied")
  })

  test("output with no item reads nothing", () => {
    expect(askState("ask: no inbox item i1\n")).toBeUndefined()
  })
})

describe("the hosted session's move", () => {
  const KEY = `${SDK_PROBE} ask ${FIRST}`
  const full = [room(FIRST, false, at(120)), room(SECOND, true)]
  const hosted = { account: FIRST, composer: true, name: SDK_PROBE }

  test("the pass plans the hosted session, and every other probe stays dropped", () => {
    expect(plannedName(SDK_PROBE, undefined)).toBe(true)
    expect(plannedName("k3m9px-probe", "probe")).toBe(false)
    expect(plannedName("probe-old-style", undefined)).toBe(false)
  })

  test("on a full account, its ask unanswered 15 minutes, it gets a request to restart on the account with room, and no spawn.sh move", async () => {
    const plan = movePlan([hosted], full, [], NOW)
    expect(plan.asks).toEqual([{ from: FIRST, name: SDK_PROBE, to: SECOND }])
    const due = await askedMoves(
      plan.asks,
      { [KEY]: { at: at(-15), id: "i7" } },
      NOW,
      15,
      () => true,
      async () => "open",
    )
    expect(hostedRequest(due.moves, due.asked, null, NOW)).toEqual({
      moves: [],
      request: { at: NOW.toISOString(), from: FIRST, id: "i7", to: SECOND },
    })
  })

  test("a denied ask writes no request", async () => {
    const plan = movePlan([hosted], full, [], NOW)
    const due = await askedMoves(
      plan.asks,
      { [KEY]: { at: at(-15), id: "i7" } },
      NOW,
      15,
      () => true,
      async () => "denied",
    )
    expect(hostedRequest(due.moves, due.asked, null, NOW)).toEqual({ moves: [], request: null })
  })

  test("a request the file already holds for the same card is not written again, and a session's own move still runs by spawn.sh", () => {
    const worker = { from: FIRST, name: "b7k2mq-worker", to: SECOND }
    const asked = { [KEY]: { at: at(-15), id: "i7" } }
    const open = { at: at(-1), from: FIRST, id: "i7", to: SECOND }
    expect(
      hostedRequest([{ from: FIRST, name: SDK_PROBE, to: SECOND }, worker], asked, open, NOW),
    ).toEqual({ moves: [worker], request: null })
  })

  test("an Approve moves it as no answer does, since only the API can restart it", async () => {
    const move = { from: FIRST, name: SDK_PROBE, to: SECOND }
    const due = await askedMoves(
      [move],
      { [KEY]: { at: at(-15), id: "i7" } },
      NOW,
      15,
      () => true,
      async () => "approved",
    )
    expect(due.moves).toEqual([move])
  })

  test("its card says the Dashboard restarts it, never that Ops closes it", () => {
    const card = askCard(
      "ops",
      { from: FIRST, name: SDK_PROBE, to: SECOND },
      "a line",
      new Date(at(15)),
      "UTC",
    )
    expect(card.preview.text).toContain(`the Dashboard restarts ${SDK_PROBE} on ${SECOND}`)
    expect(card.preview.text).not.toContain("Ops closes")
  })

  test("under a standing usage.startPolicy, its ask and then its request go to the policy's account, over the kept side and the first free one (PG-3652)", async () => {
    const THIRD = "third@example.com"
    const plan = movePlan(
      [hosted],
      [room(FIRST, false, at(120)), room(SECOND, true), room(THIRD, true)],
      [],
      NOW,
      SECOND,
      { account: THIRD, until: at(60) },
    )
    expect(plan.asks).toEqual([{ from: FIRST, name: SDK_PROBE, to: THIRD }])
    const due = await askedMoves(
      plan.asks,
      { [KEY]: { at: at(-15), id: "i7" } },
      NOW,
      15,
      () => true,
      async () => "open",
    )
    expect(hostedRequest(due.moves, due.asked, null, NOW).request).toEqual({
      at: NOW.toISOString(),
      from: FIRST,
      id: "i7",
      to: THIRD,
    })
  })

  test("an Approve on a card posted 2 minutes ago moves it at once, while no answer still waits for the line", async () => {
    const move = { from: FIRST, name: SDK_PROBE, to: SECOND }
    const asked = { [KEY]: { at: at(-2), id: "i7" } }
    const run = (state: string) =>
      askedMoves(
        [move],
        asked,
        NOW,
        15,
        () => true,
        async () => state,
      )
    expect((await run("approved")).moves).toEqual([move])
    const open = await run("open")
    expect(open.moves).toEqual([])
    expect(open.asked[KEY]!.answered).toBeUndefined()
  })

  test("a second move's request keeps the account the first one put it on, so a start while it is open stays there", () => {
    const done = { account: SECOND, done: at(-30), from: FIRST, to: SECOND }
    const asked = { [`${SDK_PROBE} ask ${SECOND}`]: { at: at(-15), id: "i9" } }
    expect(
      hostedRequest([{ from: SECOND, name: SDK_PROBE, to: FIRST }], asked, done, NOW).request,
    ).toEqual({ account: SECOND, at: NOW.toISOString(), from: SECOND, id: "i9", to: FIRST })
  })

  test("a done move settles an open card, its note saying whether it moved, acks an Approve with --no-link and that note, since a go needs one, and acks any other answer bare", () => {
    const move = { account: SECOND, done: at(-1), from: FIRST, id: "i7", to: SECOND }
    expect(hostedSettle(move, "open", 15)).toEqual([
      "settle",
      "i7",
      "--note",
      `No answer in 15 minutes: moved to ${SECOND}, conversation kept.`,
    ])
    expect(hostedSettle({ ...move, account: FIRST }, "open", 15)).toEqual([
      "settle",
      "i7",
      "--note",
      `Not moved: ${SDK_PROBE} no longer ran on ${FIRST} when its move came due.`,
    ])
    expect(hostedSettle(move, "approved", 15)).toEqual([
      "ack",
      "i7",
      "--no-link",
      `Moved to ${SECOND} on the Approve, conversation kept.`,
    ])
    expect(hostedSettle({ ...move, account: FIRST }, "approved", 15)).toEqual([
      "ack",
      "i7",
      "--no-link",
      `Not moved: ${SDK_PROBE} no longer ran on ${FIRST} when its move came due.`,
    ])
    expect(hostedSettle(move, "denied", 15)).toEqual(["ack", "i7"])
  })

  test("a card denied after the move is closed once: the file loses its id and the ask reads answered even when the call fails, and Ops gets one line", async () => {
    const move = { account: SECOND, done: at(-1), from: FIRST, id: "i7", to: SECOND }
    const calls: string[][] = []
    const ask = async (...words: string[]) => {
      calls.push(words)
      return words[0] === "get"
        ? { code: 0, out: JSON.stringify({ status: "denied" }, null, 2) }
        : { code: 1, out: "This item is already answered" }
    }
    const got = await closeHosted(move, { [KEY]: { at: at(-15), id: "i7" } }, 15, ask)
    expect(calls).toEqual([
      ["get", "i7"],
      ["ack", "i7"],
    ])
    expect(got.file).toEqual({ account: SECOND, done: move.done, from: FIRST, to: SECOND })
    expect(got.asked[KEY]!.answered).toBe("closed")
    expect(got.failed).toContain("i7")
    expect(
      (
        await askedMoves(
          [{ from: FIRST, name: SDK_PROBE, to: SECOND }],
          got.asked,
          NOW,
          15,
          () => true,
          async () => "approved",
        )
      ).moves,
    ).toEqual([])
  })
})

describe("askedMoves", () => {
  const ask = { from: FIRST, name: "assistant", to: SECOND }
  const KEY = `assistant ask ${FIRST}`
  const resumable = () => true

  test("an ask left unanswered 15 minutes moves on the next pass", async () => {
    const read: string[] = []
    const got = await askedMoves(
      [ask],
      { [KEY]: { at: at(-15), id: "i1" } },
      NOW,
      15,
      resumable,
      async (id) => {
        read.push(id)
        return "open"
      },
    )
    expect(read).toEqual(["i1"])
    expect(got.moves).toEqual([ask])
  })

  test("an ask under 15 minutes old moves nothing and reads no card", async () => {
    const got = await askedMoves(
      [ask],
      { [KEY]: { at: at(-14), id: "i1" } },
      NOW,
      15,
      resumable,
      async () => {
        throw new Error("a young ask reads no card")
      },
    )
    expect(got.moves).toEqual([])
  })

  test("a denied ask moves nothing, and a later pass reads its card no more", async () => {
    const first = await askedMoves(
      [ask],
      { [KEY]: { at: at(-15), id: "i1" } },
      NOW,
      15,
      resumable,
      async () => "denied",
    )
    expect(first.moves).toEqual([])
    const next = await askedMoves([ask], first.asked, NOW, 15, resumable, async () => {
      throw new Error("an answered card is read once")
    })
    expect(next.moves).toEqual([])
  })

  test("an ask the pass never posted moves nothing", async () => {
    const got = await askedMoves([ask], {}, NOW, 15, resumable, async () => "open")
    expect(got.moves).toEqual([])
  })

  test("a session with no resume record keeps waiting on its card, since a move would start it with no conversation", async () => {
    const got = await askedMoves(
      [ask],
      { [KEY]: { at: at(-60), id: "i1" } },
      NOW,
      15,
      (name) => name !== "assistant",
      async () => "open",
    )
    expect(got.moves).toEqual([])
  })
})

describe("roomOf", () => {
  const reading = (account: string, minutesAgo: number, week: number, five?: number) => ({
    account,
    rate_limits: {
      ...(five === undefined
        ? {}
        : { five_hour: { resets_at: NOW.getTime() / 1000 + 7200, used_percentage: five } }),
      seven_day: { resets_at: NOW.getTime() / 1000 + 86_400, used_percentage: week },
    },
    writtenAt: at(-minutesAgo),
  })

  test("an account read in the last hour under 100% has room, by its newest reading", () => {
    expect(
      roomOf([{ email: FIRST }], [reading(FIRST, 90, 100), reading(FIRST, 5, 40)], NOW),
    ).toEqual([{ email: FIRST, room: true }])
  })

  test("a window at 100% holds it until that window's reset", () => {
    expect(roomOf([{ email: FIRST }], [reading(FIRST, 5, 40, 100)], NOW)).toEqual([
      { email: FIRST, fullUntil: at(120), room: false },
    ])
  })

  test("a window at the move line, 99% by default, holds it the same way", () => {
    expect(roomOf([{ email: FIRST }], [reading(FIRST, 5, 99)], NOW, 99)).toEqual([
      { email: FIRST, fullUntil: at(1440), room: false },
    ])
    expect(roomOf([{ email: FIRST }], [reading(FIRST, 5, 98)], NOW, 99)[0]!.room).toBe(true)
  })

  test("a reading an hour old or more, none, or a park gives no room", () => {
    expect(
      roomOf(
        [{ email: FIRST }, { email: SECOND }, { email: "third@example.com", parkedUntil: at(60) }],
        [reading(FIRST, 60, 10), reading("third@example.com", 5, 10)],
        NOW,
      ).map((r) => r.room),
    ).toEqual([false, false, false])
  })
})

const RECORD = `#!/bin/bash
# spawn.sh writes this at every herdr start and resume; spawn.sh restore reads its exec line and the server it ran on.
# server: playground
exec /repo/scripts/spawn.sh resume b7k2mq-worker /repo/.claude/worktrees/x 462c91b0-ecbf-4de5-a224-d1a878d6ce18 --account ${FIRST} --model claude-opus-5-5 --pr https://github.com/o/r/pull/1
`

// A checker's record, which names the model its start ran on beside an effort.
const CHECKER_RECORD = RECORD.replace("b7k2mq-worker", "b7k2mq-reviewer").replace(
  "--model claude-opus-5-5 ",
  "--model claude-opus-5-5 --effort max ",
)

describe("resumeCommand", () => {
  test("swaps the account and adds --priority, keeping the model and the PR", () => {
    expect(resumeCommand(RECORD, SECOND, false)).toBe(
      `/repo/scripts/spawn.sh resume b7k2mq-worker /repo/.claude/worktrees/x 462c91b0-ecbf-4de5-a224-d1a878d6ce18 --model claude-opus-5-5 --pr https://github.com/o/r/pull/1 --account '${SECOND}' --priority`,
    )
  })

  // spawn.sh runs a checker on models.checker alone and refuses any resume carrying another --model
  test("a checker's move keeps its effort and its PR and drops the model its record names", () => {
    expect(resumeCommand(CHECKER_RECORD, SECOND, true)).toBe(
      `/repo/scripts/spawn.sh resume b7k2mq-reviewer /repo/.claude/worktrees/x 462c91b0-ecbf-4de5-a224-d1a878d6ce18 --effort max --pr https://github.com/o/r/pull/1 --account '${SECOND}' --priority`,
    )
  })

  test("adds the account to a record that names none", () => {
    expect(resumeCommand(RECORD.replace(` --account ${FIRST}`, ""), SECOND, false)).toContain(
      `--account '${SECOND}' --priority`,
    )
  })

  test("a record with no exec line gives none", () => {
    expect(resumeCommand("#!/bin/bash\n", SECOND, false)).toBeNull()
  })
})

describe("runMoves", () => {
  const data = () => {
    const dir = mkdtempSync(join(tmpdir(), "ops-move-"))
    dirs.push(dir)
    return dir
  }

  test("closes, then resumes on the other account, with the job's priority file standing only while it resumes", async () => {
    const dir = data()
    const calls: string[] = []
    const lines = await runMoves([{ from: FIRST, name: "b7k2mq-worker", to: SECOND }], {
      checker: () => false,
      data: dir,
      dryRun: false,
      record: async () => RECORD,
      repo: "/repo",
      run: async (argv) => {
        calls.push(`${argv.join(" ")} priority=${existsSync(join(dir, PRIORITY_MOVE))}`)
        return { code: 0, out: "" }
      },
    })
    expect(calls[0]).toBe("/repo/scripts/spawn.sh close b7k2mq-worker priority=false")
    expect(calls[1]).toContain(`--account '${SECOND}' --priority priority=true`)
    expect(existsSync(join(dir, PRIORITY_MOVE))).toBe(false)
    expect(lines).toEqual([`moved b7k2mq-worker to ${SECOND}`])
  })

  test("a checker's move resumes with no --model, which spawn.sh refuses beside its checker model", async () => {
    const calls: string[] = []
    const lines = await runMoves([{ from: FIRST, name: "b7k2mq-reviewer", to: SECOND }], {
      checker: (name) => name.endsWith("-reviewer"),
      data: data(),
      dryRun: false,
      record: async () => CHECKER_RECORD,
      repo: "/repo",
      run: async (argv) => {
        calls.push(argv.join(" "))
        return { code: 0, out: "" }
      },
    })
    expect(calls[1]).toContain("--effort max")
    expect(calls[1]).not.toContain("--model")
    expect(lines).toEqual([`moved b7k2mq-reviewer to ${SECOND}`])
  })

  test("a move whose resume came back on models.default says so in its line", async () => {
    const said =
      "spawn.sh: b7k2mq-worker resumes on claude-opus-5-6, since models.claude no longer lists claude-opus-4-5, the model its resume record names"
    const lines = await runMoves([{ from: FIRST, name: "b7k2mq-worker", to: SECOND }], {
      checker: () => false,
      data: data(),
      dryRun: false,
      marked: () => true,
      record: async () => RECORD,
      repo: "/repo",
      run: async (argv) => ({ code: 0, out: argv[0] === "bash" ? `${said}\nstarted\n` : "" }),
    })
    expect(lines).toEqual([`moved b7k2mq-worker to ${SECOND}; ${said}`])
  })

  test("a moved session counts against the sessions cap again: its row's priority mark is cleared once its resume is up", async () => {
    const calls: string[] = []
    const lines = await runMoves([{ from: FIRST, name: "b7k2mq-worker", to: SECOND }], {
      checker: () => false,
      data: data(),
      dryRun: false,
      marked: () => false,
      record: async () => RECORD,
      repo: "/repo",
      run: async (argv) => {
        calls.push(argv.join(" "))
        return { code: 0, out: "" }
      },
    })
    expect(calls).toHaveLength(3)
    expect(calls[1]).toContain("--priority")
    expect(calls[2]).toBe("bun /repo/scripts/roster.ts set b7k2mq-worker priority=")
    expect(lines).toEqual([`moved b7k2mq-worker to ${SECOND}`])
  })

  test("a row that held priority=1 before its move keeps it", async () => {
    const calls: string[] = []
    await runMoves([{ from: FIRST, name: "b7k2mq-worker", to: SECOND }], {
      checker: () => false,
      data: data(),
      dryRun: false,
      marked: (name) => name === "b7k2mq-worker",
      record: async () => RECORD,
      repo: "/repo",
      run: async (argv) => {
        calls.push(argv.join(" "))
        return { code: 0, out: "" }
      },
    })
    expect(calls).toHaveLength(2)
    expect(calls.some((c) => c.includes("roster.ts"))).toBe(false)
  })

  test("a mark it cannot clear is a move line, told once a hold", async () => {
    const lines = await runMoves([{ from: FIRST, name: "b7k2mq-worker", to: SECOND }], {
      checker: () => false,
      data: data(),
      dryRun: false,
      marked: () => false,
      record: async () => RECORD,
      repo: "/repo",
      run: async (argv) =>
        argv[1]?.endsWith("roster.ts")
          ? { code: 1, out: "roster.ts: locked" }
          : { code: 0, out: "" },
    })
    expect(lines).toEqual([
      `moved b7k2mq-worker to ${SECOND}`,
      `move of b7k2mq-worker to ${SECOND} left its row marked priority=1, so the sessions cap leaves it out: roster.ts: locked; clear it with: bun /repo/scripts/roster.ts set b7k2mq-worker priority=`,
    ])
    expect(movesToTell(lines, new Set()).keys).toEqual([`b7k2mq-worker move ${SECOND}`])
  })

  test("a failed resume names the session and its command, and still lifts the priority file", async () => {
    const dir = data()
    const lines = await runMoves([{ from: FIRST, name: "b7k2mq-worker", to: SECOND }], {
      checker: () => false,
      data: dir,
      dryRun: false,
      record: async () => RECORD,
      repo: "/repo",
      run: async (argv) =>
        argv[1] === "close" ? { code: 0, out: "" } : { code: 1, out: "spawn.sh: refused: memory" },
    })
    expect(existsSync(join(dir, PRIORITY_MOVE))).toBe(false)
    expect(lines[0]).toStartWith(
      `move of b7k2mq-worker to ${SECOND} failed: spawn.sh: refused: memory`,
    )
  })

  test("a close that fails leaves the session as it was and runs no resume", async () => {
    const calls: string[][] = []
    const lines = await runMoves([{ from: FIRST, name: "b7k2mq-worker", to: SECOND }], {
      checker: () => false,
      data: data(),
      dryRun: false,
      record: async () => RECORD,
      repo: "/repo",
      run: async (argv) => {
        calls.push(argv)
        return { code: 1, out: "spawn.sh: refused: no pane" }
      },
    })
    expect(calls).toHaveLength(1)
    expect(lines[0]).toStartWith("move of b7k2mq-worker")
  })

  test("a dry run prints the close and resume lines and runs nothing", async () => {
    const dir = data()
    const lines = await runMoves(
      [
        { from: FIRST, name: "builder", to: SECOND },
        { from: FIRST, name: "b7k2mq-worker", to: SECOND },
      ],
      {
        checker: () => false,
        data: dir,
        dryRun: true,
        record: async (name) => RECORD.replaceAll("b7k2mq-worker", name),
        repo: "/repo",
        run: async () => {
          throw new Error("a dry run runs nothing")
        },
      },
    )
    expect(lines).toEqual([
      "close: /repo/scripts/spawn.sh close builder",
      expect.stringMatching(
        /^resume: \/repo\/scripts\/spawn\.sh resume builder .*--account 'second@example\.com' --priority$/,
      ),
      "close: /repo/scripts/spawn.sh close b7k2mq-worker",
      expect.stringMatching(
        /^resume: .* resume b7k2mq-worker .*--account 'second@example\.com' --priority$/,
      ),
    ])
    expect(existsSync(join(dir, PRIORITY_MOVE))).toBe(false)
  })

  test("a dry run leaves a live pass's priority file standing", async () => {
    const dir = data()
    writeFileSync(join(dir, PRIORITY_MOVE), "{}\n")
    await runMoves([{ from: FIRST, name: "builder", to: SECOND }], {
      checker: () => false,
      data: dir,
      dryRun: true,
      record: async () => RECORD,
      repo: "/repo",
      run: async () => ({ code: 0, out: "" }),
    })
    expect(existsSync(join(dir, PRIORITY_MOVE))).toBe(true)
  })

  test("a live pass lifts a priority file a killed pass left, though it moves no session", async () => {
    const dir = data()
    writeFileSync(join(dir, PRIORITY_MOVE), "{}\n")
    await runMoves([], {
      checker: () => false,
      data: dir,
      dryRun: false,
      record: async () => RECORD,
      repo: "/repo",
      run: async () => ({ code: 0, out: "" }),
    })
    expect(existsSync(join(dir, PRIORITY_MOVE))).toBe(false)
  })
})

describe("movesToTell", () => {
  const failed = `move of b7k2mq-worker to ${SECOND} failed at its close: spawn.sh: refused: no pane`
  const skipped = `move of builder to ${SECOND} skipped: its resume record holds no exec line`
  const moved = `moved dispatcher to ${SECOND}`

  test("a failed or skipped move is told once a hold, keyed <name> move <to>; a moved line every time", () => {
    const first = movesToTell([failed, skipped, moved], new Set())
    expect(first.tell).toEqual([failed, skipped, moved])
    expect(first.keys).toEqual([`b7k2mq-worker move ${SECOND}`, `builder move ${SECOND}`])
    const next = movesToTell([failed, skipped, moved], new Set(first.keys))
    expect(next.tell).toEqual([moved])
    expect(next.keys).toEqual(first.keys)
  })

  test("a key the ledger dropped, as a hold that lifted, is told again", () => {
    expect(movesToTell([failed], new Set([`builder move ${SECOND}`])).tell).toEqual([failed])
  })
})

describe("moveCycle", () => {
  test("a live pass from a herdr pane is refused, since its closes could close the pane that runs it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ops-move-cycle-"))
    dirs.push(dir)
    const before = process.env.PLAYGROUND_DATA_DIR
    process.env.PLAYGROUND_DATA_DIR = dir
    try {
      const lines = await moveCycle({
        live: async () => {
          throw new Error("a refused pass reads no session")
        },
        pane: "w1:p1",
        repo: "/repo",
        run: async () => {
          throw new Error("a refused pass runs nothing")
        },
      })
      expect(lines).toEqual([
        "account move: a live pass runs only from the launchd job, which has no HERDR_PANE_ID; from a pane, run it with --dry-run",
      ])
    } finally {
      if (before === undefined) delete process.env.PLAYGROUND_DATA_DIR
      else process.env.PLAYGROUND_DATA_DIR = before
    }
  })
  // PG-3652: the pass writes the policy's account to sides.json, which auto_end's resume line and spawn.sh's bare pick read
  test("a live pass under a start policy writes its account as the workers' side over the side the last pass wrote", async () => {
    const { dir, now } = await policyPass([FIRST, SECOND], FIRST, SECOND)
    dirs.push(dir)
    expect((await readSides(join(dir, "ops"), now))?.workers).toBe(FIRST)
  })
})

// PG-3980: an account the factory no longer holds (usage.accounts no longer lists it) or one whose org refuses its subscription (`oauth_org_not_allowed`) never resets, so a session on it moves at once, and no resume record keeps naming a gone one.
describe("a gone or refused account", () => {
  const GONE = "gone@example.com"
  const SID = "aaaaaaaa-0000-4000-8000-0000000000a1"
  const fresh = (account: string, now: Date, week = 20) =>
    JSON.stringify({
      account,
      rate_limits: {
        five_hour: { resets_at: Math.floor(now.getTime() / 1000) + 3600, used_percentage: 10 },
        seven_day: { resets_at: Math.floor(now.getTime() / 1000) + 86_400, used_percentage: week },
      },
      writtenAt: now.toISOString(),
    })
  // a record naming no account (""), as a bare start writes it, runs on this machine's own login
  const record = (name: string, account: string) =>
    account
      ? `#!/bin/bash\n# server: playground\n# account: ${account}\nexec /x/scripts/spawn.sh resume ${name} /x/tree ${SID} --account ${account} --model claude-sonnet-5-5\n`
      : `#!/bin/bash\n# server: playground\nexec /x/scripts/spawn.sh resume ${name} /x/tree ${SID} --model claude-sonnet-5-5\n`
  // a data folder holding usage.accounts, a fresh reading of each, and the resume records named
  const pass = async (
    accounts: string[],
    records: Record<string, string>,
    live: string,
    failure?: { at: Date; reason: string },
    // asked: the live session is the Assistant, its Inbox card posted that many minutes ago and still open; own: the login usage.json reads, this machine's own; full: every listed account's week at 100%; said: what the resume prints
    extra: {
      asked?: number
      dryRun?: boolean
      full?: boolean
      own?: string
      said?: string
    } = {},
  ) => {
    const dir = mkdtempSync(join(tmpdir(), "ops-move-gone-"))
    dirs.push(dir)
    const now = new Date()
    storeWith(dir, {}, { "usage.accounts": accounts.map((email) => ({ email })) })
    for (const email of accounts)
      writeFileSync(
        join(dir, `usage-${email.split("@")[0]}.json`),
        fresh(email, now, extra.full ? 100 : 20),
      )
    if (extra.own) writeFileSync(join(dir, "usage.json"), fresh(extra.own, now))
    mkdirSync(join(dir, "resume"), { recursive: true })
    for (const [name, account] of Object.entries(records))
      writeFileSync(join(dir, "resume", `${name}.sh`), record(name, account))
    utimesSync(
      join(dir, "resume", `${live}.sh`),
      new Date(now.getTime() - 600_000),
      new Date(now.getTime() - 600_000),
    )
    if (failure) {
      mkdirSync(join(dir, "session-state"), { recursive: true })
      writeFileSync(
        join(dir, "session-state", `${SID}.json`),
        JSON.stringify({
          at: failure.at.toISOString(),
          event: "StopFailure",
          reason: failure.reason,
          sessionId: SID,
          state: "failed",
        }),
      )
    }
    if (extra.asked !== undefined) {
      writeFileSync(
        join(dir, "roster.json"),
        JSON.stringify({ agents: [{ kind: "assistant", name: live, status: "working" }] }),
      )
      mkdirSync(join(dir, "ops", "session-resume"), { recursive: true })
      const posted = new Date(now.getTime() - extra.asked * 60_000).toISOString()
      writeFileSync(
        join(dir, "ops", "session-resume", "asks.json"),
        JSON.stringify({ [`${live} ask ${records[live]}`]: { at: posted, id: "i7" } }),
      )
    }
    const calls: string[][] = []
    const before = process.env.PLAYGROUND_DATA_DIR
    process.env.PLAYGROUND_DATA_DIR = dir
    try {
      const lines = await moveCycle({
        dryRun: extra.dryRun,
        live: async () => new Map([[SID, { name: live }]]),
        now,
        repo: "/repo",
        run: async (argv) => {
          calls.push(argv)
          if (argv[0] === "bash") return { code: 0, out: extra.said ?? "" }
          return { code: 0, out: argv.includes("get") ? '{\n  "status": "open"\n}\n' : "" }
        },
      })
      return { calls, dir, lines, now }
    } finally {
      if (before === undefined) delete process.env.PLAYGROUND_DATA_DIR
      else process.env.PLAYGROUND_DATA_DIR = before
    }
  }

  test("an oauth_org_not_allowed failure moves the session to the next held account with room in the same pass", async () => {
    const { calls, lines } = await pass(
      [FIRST, SECOND],
      { "worker-brave-otter": FIRST },
      "worker-brave-otter",
      { at: new Date(), reason: "oauth_org_not_allowed" },
    )
    expect(calls[0]).toEqual(["/repo/scripts/spawn.sh", "close", "worker-brave-otter"])
    expect(calls[1]?.[2]).toContain(`--account '${SECOND}' --priority`)
    expect(lines).toContain(`moved worker-brave-otter to ${SECOND}`)
  })

  test.each([
    ["on the model its record names", "", ""],
    [
      "on models.default, its record's model off the list",
      "spawn.sh: assistant resumes on claude-opus-5-6, since models.claude no longer lists claude-opus-4-5, the model its resume record names",
      "; ",
    ],
  ])(
    "a move past an unanswered card closes the card, the session back %s",
    async (_on, said, joins) => {
      const { calls, lines } = await pass(
        [FIRST, SECOND],
        { assistant: FIRST },
        "assistant",
        { at: new Date(), reason: "oauth_org_not_allowed" },
        { asked: 60, said: `${said}\nstarted\n` },
      )
      expect(lines).toContain(`moved assistant to ${SECOND}${joins}${said}`)
      const settles = calls.filter((c) => c.includes("settle"))
      expect(settles).toHaveLength(1)
      expect(settles[0]).toContain("i7")
    },
  )

  test("a reviewer moved by a pass resumes with no --model, as its name places it", async () => {
    const { calls } = await pass(
      [FIRST, SECOND],
      { "reviewer-brave-otter": FIRST },
      "reviewer-brave-otter",
      { at: new Date(), reason: "oauth_org_not_allowed" },
    )
    expect(calls[1]?.[2]).toContain(" resume reviewer-brave-otter ")
    expect(calls[1]?.[2]).not.toContain("--model")
  })

  test("any other API error moves nothing, since the account still serves", async () => {
    const { calls } = await pass(
      [FIRST, SECOND],
      { "worker-brave-otter": FIRST },
      "worker-brave-otter",
      {
        at: new Date(),
        reason: "server_error",
      },
    )
    expect(calls).toEqual([])
  })

  test("a live session on an account usage.accounts no longer lists moves to a held one, even with one account left", async () => {
    const { calls, lines } = await pass(
      [FIRST],
      { "worker-brave-otter": GONE },
      "worker-brave-otter",
    )
    expect(calls[0]).toEqual(["/repo/scripts/spawn.sh", "close", "worker-brave-otter"])
    expect(calls[1]?.[2]).toContain(`--account '${FIRST}' --priority`)
    expect(lines).toContain(`moved worker-brave-otter to ${FIRST}`)
  })

  test("once an account leaves the list, no resume record names it, and each keeps its other words", async () => {
    const { dir } = await pass(
      [FIRST],
      { "worker-brave-otter": GONE, "worker-calm-heron": GONE, "worker-quiet-lynx": FIRST },
      "worker-brave-otter",
    )
    for (const name of ["worker-brave-otter", "worker-calm-heron"]) {
      const text = readFileSync(join(dir, "resume", `${name}.sh`), "utf8")
      expect(text).not.toContain(GONE)
      expect(text).toContain(
        `exec /x/scripts/spawn.sh resume ${name} /x/tree ${SID} --model claude-sonnet-5-5\n`,
      )
    }
    expect(readFileSync(join(dir, "resume", "worker-quiet-lynx.sh"), "utf8")).toBe(
      record("worker-quiet-lynx", FIRST),
    )
  })

  test("a bare session on this machine's own login, which usage.accounts does not list, stays where it is", async () => {
    const { calls, lines } = await pass(
      [FIRST],
      { "worker-brave-otter": "" },
      "worker-brave-otter",
      undefined,
      {
        own: "own@example.com",
      },
    )
    expect(calls).toEqual([])
    expect(lines).toEqual([])
  })

  test("with no held account free, the wait names the gone account as gone, never a limit or a reset", async () => {
    const { lines } = await pass(
      [FIRST],
      { "worker-brave-otter": GONE },
      "worker-brave-otter",
      undefined,
      {
        dryRun: true,
        full: true,
      },
    )
    expect(lines).toContain(
      `wait: ${GONE}, which usage.accounts no longer lists, has worker-brave-otter on it, and no account in usage.accounts has room: each waits for one to have room.`,
    )
  })

  test("a session whose record names this machine's own login, which usage.accounts does not list, stays, and its record keeps the account", async () => {
    const OWN = "own@example.com"
    const { calls, dir } = await pass(
      [FIRST],
      { "worker-brave-otter": OWN },
      "worker-brave-otter",
      undefined,
      {
        own: OWN,
      },
    )
    expect(calls).toEqual([])
    expect(readFileSync(join(dir, "resume", "worker-brave-otter.sh"), "utf8")).toBe(
      record("worker-brave-otter", OWN),
    )
  })
})

// PG-3779: one hold gets one wait line to Ops, whatever the passes between read.
describe("one wait line a hold", () => {
  const NAME = "worker-brave-otter"
  const RESET = at(3 * 24 * 60)
  type Pass = {
    accounts?: string[]
    // the first account's reset, or null for a reading that names no window
    reset?: string | null
    screen?: boolean
  }
  // The texts Ops is sent over passes run at the given minutes on one data folder, the second account always full.
  const waits = async (passes: [minute: number, pass: Pass][]): Promise<string[]> => {
    const dir = mkdtempSync(join(tmpdir(), "ops-move-wait-"))
    dirs.push(dir)
    mkdirSync(join(dir, "resume"), { recursive: true })
    mkdirSync(join(dir, "ops", "unstick"), { recursive: true })
    writeFileSync(
      join(dir, "resume", `${NAME}.sh`),
      `#!/bin/bash\n# account: ${FIRST}\nexec /x/scripts/spawn.sh resume ${NAME} /x/tree sid --account ${FIRST}\n`,
    )
    const before = process.env.PLAYGROUND_DATA_DIR
    process.env.PLAYGROUND_DATA_DIR = dir
    try {
      for (const [minute, { accounts = [FIRST, SECOND], reset = null, screen }] of passes) {
        const now = new Date(at(minute))
        storeWith(dir, {}, { "usage.accounts": accounts.map((email) => ({ email })) })
        for (const [email, until] of [
          [FIRST, reset],
          [SECOND, at(30 * 24 * 60)],
        ] as const)
          writeFileSync(
            join(dir, `usage-${email.split("@")[0]}.json`),
            JSON.stringify({
              account: email,
              rate_limits: until
                ? { seven_day: { resets_at: Date.parse(until) / 1000, used_percentage: 100 } }
                : {},
              writtenAt: now.toISOString(),
            }),
          )
        writeFileSync(
          join(dir, "ops", "unstick", "state.json"),
          JSON.stringify({
            blocked: screen ? { sid: { account: FIRST, kind: "usage-limit" } } : {},
            writtenAt: now.toISOString(),
          }),
        )
        await moveCycle({
          live: async () => new Map([["sid", { name: NAME }]]),
          now,
          repo: "/repo",
          run: async () => {
            throw new Error("a pass with no account free runs nothing")
          },
        })
      }
    } finally {
      if (before === undefined) delete process.env.PLAYGROUND_DATA_DIR
      else process.env.PLAYGROUND_DATA_DIR = before
    }
    const outbox = join(dir, "ops", "outbox", "ops-session-resume.jsonl")
    if (!existsSync(outbox)) return []
    return readFileSync(outbox, "utf8")
      .trim()
      .split("\n")
      .map((line) => (JSON.parse(line) as { text: string }).text.split(" with ")[0]!)
  }
  const until = (reset: string) => `${FIRST} is held until ${reset.replace(/\.\d{3}Z$/, "Z")}`
  const SCREEN = `${FIRST} is held by a limit screen`

  test("a pass between that plans no wait, its reading naming no window, sends no second line", async () => {
    expect(
      await waits([
        [0, { reset: RESET }],
        [1, { reset: RESET }],
        [2, {}],
        [3, { reset: RESET }],
        [30, {}],
        [90, { reset: RESET }],
      ]),
    ).toEqual([until(RESET)])
  })

  test("a reset that reads null from a limit screen, then a time again, sends no second line", async () => {
    expect(
      await waits([
        [0, { reset: RESET }],
        [1, { screen: true }],
        [2, { reset: RESET }],
      ]),
    ).toEqual([until(RESET)])
    expect(
      await waits([
        [0, { screen: true }],
        [1, { reset: RESET }],
        [2, { screen: true }],
        [3, {}],
        [4, { screen: true }],
      ]),
    ).toEqual([SCREEN])
  })

  test("a limit screen a pass between does not see is one hold, and one seen again 10 minutes on is a new one", async () => {
    const seen: [number, Pass][] = [
      [0, { screen: true }],
      [1, {}],
      [2, { screen: true }],
      [11, { screen: true }],
    ]
    expect(await waits(seen)).toEqual([SCREEN])
    expect(await waits([...seen, [22, { screen: true }]])).toEqual([SCREEN, SCREEN])
  })

  test("a later reset is a new hold, and so is one on the same account once the first has ended", async () => {
    const next = at(4 * 24 * 60)
    expect(
      await waits([
        [0, { reset: RESET }],
        [1, { reset: next }],
        [2, { reset: RESET }],
        [3, { reset: next }],
      ]),
    ).toEqual([until(RESET), until(next)])
    expect(
      await waits([
        [0, { reset: at(60) }],
        [61, { screen: true }],
      ]),
    ).toEqual([until(at(60)), SCREEN])
  })

  test("a held account that leaves usage.accounts is a new hold, told as gone", async () => {
    const lines = await waits([
      [0, { reset: RESET }],
      [1, { accounts: [SECOND], reset: RESET }],
      [2, { accounts: [SECOND], reset: RESET }],
    ])
    expect(lines).toHaveLength(2)
    expect(lines[1]).toContain(`${FIRST}, which usage.accounts no longer lists`)
  })
})
