import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  type Focus,
  focusCard,
  type FocusCard,
  focusPath,
  ownersFocus,
  runFocus,
  standing,
  UPKEEP,
  waits,
} from "../../../../../packages/scripts/src/playground/focus"
import {
  endFocus,
  heldOf,
  startFocus,
  startFreeze,
} from "../../../../../packages/scripts/src/pr-merge/held"

const SCRIPT = join(import.meta.dir, "../../../../../scripts/ops/run-slot.sh")
const DIR = mkdtempSync(join(tmpdir(), "focus-"))
afterAll(() => rmSync(DIR, { force: true, recursive: true }))

const NOW = new Date("2026-11-05T07:00:00Z")
const MIN = 60_000

let count = 0
// a data folder of its own, its held-prs.json beside it, and this checkout's run-slot.sh writing into its ops folder
const machine = (now = NOW) => {
  const data = join(DIR, `data-${++count}`)
  mkdirSync(join(data, "ops"), { recursive: true })
  const deps = {
    by: async () => "ops",
    data,
    heldPath: join(data, "held-prs.json"),
    now: () => now,
    runSlot: (args: string[]) => {
      const run = Bun.spawnSync(["bash", SCRIPT, ...args], {
        env: { ...process.env, RUN_SLOT_OPS: join(data, "ops") },
        stderr: "pipe",
        stdout: "pipe",
      })
      return { code: run.exitCode, err: run.stderr.toString() }
    },
  }
  return { data, deps, held: () => readFileSync(deps.heldPath, "utf8") }
}

// the clock run-slot.sh's own child reads, which CLOCK_AHEAD_DAYS does not move
const childNow = () => new Date(Bun.spawnSync(["date", "-u", "+%FT%TZ"]).stdout.toString().trim())

const printed: string[] = []
const log = spyOn(console, "log").mockImplementation((line: string) => void printed.push(line))
const err = spyOn(console, "error").mockImplementation((line: string) => void printed.push(line))
afterEach(() => (printed.length = 0))
afterAll(() => (log.mockRestore(), err.mockRestore()))

const on = (deps: ReturnType<typeof machine>["deps"], minutes = "30") =>
  runFocus(["on", "--session", "worker-f", "--for", minutes, "--reason", "a timed demo"], deps)

describe("playground focus", () => {
  test("on writes focus.json, holds every merge and sets run-slot.focus for the session", async () => {
    const m = machine()
    expect(await on(m.deps)).toBe(0)
    const until = new Date(NOW.getTime() + 30 * MIN).toISOString()
    expect(await standing(m.data, NOW)).toEqual({
      by: "ops",
      reason: "a timed demo",
      session: "worker-f",
      since: NOW.toISOString(),
      until,
    })
    expect(heldOf(m.held(), "acme/app", 7, NOW.getTime())).toBe(
      "worker-f has focus: every merge waits until focus ends",
    )
    expect(readFileSync(join(m.data, "ops", "run-slot.focus"), "utf8")).toStartWith("worker-f ")
    expect(printed.join("\n")).toContain(`focus: worker-f until ${until}`)
  })

  test("a 181-minute --for is refused and writes nothing, and 180 minutes holds", async () => {
    const m = machine()
    expect(await on(m.deps, "181")).toBe(2)
    expect(printed.join("\n")).toContain("--for 1 to 180 minutes")
    expect(existsSync(focusPath(m.data))).toBe(false)
    expect(existsSync(m.deps.heldPath)).toBe(false)
    expect(existsSync(join(m.data, "ops", "run-slot.focus"))).toBe(false)
    expect(await on(m.deps, "180")).toBe(0)
  })

  test("another session's on is refused while focus stands", async () => {
    const m = machine()
    await on(m.deps)
    expect(await runFocus(["on", "--session", "worker-g", "--reason", "x"], m.deps)).toBe(2)
    expect(printed.join("\n")).toContain("focus stands for worker-f")
  })

  test("off ends each part: the merge hold goes, run-slot.focus is lifted and focus.json ends now, for the focus-card beat to post its card", async () => {
    const m = machine()
    await on(m.deps)
    expect(await runFocus(["off"], m.deps)).toBe(0)
    expect(heldOf(m.held(), "acme/app", 7, NOW.getTime())).toBeNull()
    const ops = readdirSync(join(m.data, "ops"))
    expect(ops).not.toContain("run-slot.focus")
    expect(ops.some((f) => f.startsWith("run-slot.focus.lifted-"))).toBe(true)
    expect(await standing(m.data, NOW)).toBeUndefined()
    expect(JSON.parse(readFileSync(focusPath(m.data), "utf8")).until).toBe(NOW.toISOString())
  })

  test("on with an unreadable held-prs.json fails and leaves no part standing", async () => {
    const m = machine()
    writeFileSync(m.deps.heldPath, "not json")
    expect(await on(m.deps)).toBe(1)
    expect(printed.join("\n")).toContain("focus is off, since merges could not be held")
    expect(readdirSync(join(m.data, "ops"))).not.toContain("run-slot.focus")
    expect(existsSync(focusPath(m.data))).toBe(false)
  })

  // PG-3494: on read who turned focus on only after the switch and the merge hold had taken effect, so a throw there left both standing with no focus.json
  test("on whose caller's name cannot be read fails and sets nothing", async () => {
    const m = machine()
    const by = async (): Promise<string> => {
      throw new Error("ENOENT: no such file or directory, scandir")
    }
    expect(await on({ ...m.deps, by })).toBe(1)
    expect(printed.join("\n")).toContain("focus is off, since who turned it on could not be read")
    expect(readdirSync(join(m.data, "ops"))).not.toContain("run-slot.focus")
    expect(existsSync(m.deps.heldPath)).toBe(false)
    expect(existsSync(focusPath(m.data))).toBe(false)
  })

  test("on whose focus.json cannot be written lifts the switch and the merge hold it set", async () => {
    const m = machine()
    // a folder where focus.json goes, so its write throws after the switch and the hold are set
    mkdirSync(focusPath(m.data))
    expect(await on(m.deps)).toBe(1)
    expect(printed.join("\n")).toContain("focus is off, since focus.json could not be written")
    expect(readdirSync(join(m.data, "ops"))).not.toContain("run-slot.focus")
    expect(heldOf(m.held(), "acme/app", 7, NOW.getTime())).toBeNull()
  })

  test("off with an unreadable held-prs.json still lifts the switch and ends focus.json, and says the hold stays", async () => {
    const m = machine()
    await on(m.deps)
    writeFileSync(m.deps.heldPath, "not json")
    expect(await runFocus(["off"], m.deps)).toBe(1)
    expect(printed.join("\n")).toContain("focus's merge hold stays")
    expect(readdirSync(join(m.data, "ops"))).not.toContain("run-slot.focus")
    expect(await standing(m.data, NOW)).toBeUndefined()
  })

  test("off names the session run-slot.sh set gave focus by itself, and no earlier one focus.json still holds", async () => {
    const m = machine()
    await on(m.deps)
    const kept = readFileSync(focusPath(m.data), "utf8")
    const slot = ["set", "worker-s", "focus", "--reason", "a demo", "--for", "30m"]
    expect(m.deps.runSlot(slot).code).toBe(0)
    // set reads the machine's own clock, on which worker-f's focus has lapsed
    const deps = { ...m.deps, now: childNow }
    expect(await runFocus(["off"], deps)).toBe(0)
    expect(printed.at(-1)).toBe(
      "focus ended for worker-s: 0 runs queued while it stood, 0m0s in all (measured from run-slot.runs.log)",
    )
    expect(readFileSync(focusPath(m.data), "utf8")).toBe(kept)
    expect(await runFocus(["off"], deps)).toBe(0)
    expect(printed.at(-1)).toBe("focus: none stands")
  })

  test("off names the session run-slot.sh set gave focus while an earlier one's focus.json stands, and ends both", async () => {
    const now = childNow()
    const m = machine(now)
    await on(m.deps)
    const slot = ["set", "worker-s", "focus", "--reason", "a demo", "--for", "30m"]
    expect(m.deps.runSlot(slot).code).toBe(0)
    expect(await runFocus(["off"], m.deps)).toBe(0)
    expect(printed.at(-1)).toStartWith("focus ended for worker-s: ")
    expect(JSON.parse(readFileSync(focusPath(m.data), "utf8"))).toMatchObject({
      session: "worker-f",
      until: now.toISOString(),
    })
  })

  test("off after an on, which writes both records, names its session once and sums from focus.json's start", async () => {
    const now = childNow()
    const m = machine(now)
    // on's own set writes the machine's clock as its start, 10 minutes past the start focus.json holds
    expect(await on({ ...m.deps, now: () => new Date(now.getTime() - 10 * MIN) })).toBe(0)
    const asked = new Date(now.getTime() - 5 * MIN).toISOString()
    writeFileSync(
      join(m.data, "ops", "run-slot.runs.log"),
      `${asked} ask worker-a 11 bun install\n`,
    )
    expect(await runFocus(["off"], { ...m.deps, started: () => 0 })).toBe(0)
    expect(printed.filter((line) => line.startsWith("focus ended"))).toEqual([
      "focus ended for worker-f: 1 runs queued while it stood, 5m0s in all (measured from run-slot.runs.log)",
    ])
  })

  test("off names no session once the focus run-slot.sh set has lapsed", async () => {
    const m = machine()
    writeFileSync(
      join(m.data, "ops", "run-slot.focus"),
      "worker-s 2026-11-05T06:00:00Z 2026-11-05T07:00:00Z a demo\n",
    )
    expect(await runFocus(["off"], m.deps)).toBe(0)
    expect(printed.at(-1)).toBe("focus: none stands")
  })

  test("off says a ship's freeze it leaves still holds merges", async () => {
    const m = machine()
    await on(m.deps)
    await startFreeze(m.deps.heldPath, "v1.2.3", NOW)
    expect(await runFocus(["off"], m.deps)).toBe(0)
    expect(printed.join("\n")).toContain('merges stay held by another "*" line')
  })

  test("the focus-card beat posts one card once focus has ended, by off or at its end, and sets focus.json aside", async () => {
    const m = machine()
    const cards: FocusCard[] = []
    const post = async (card: FocusCard) => void cards.push(card)
    expect(await focusCard(m.data, NOW, post)).toBe("none")
    await on(m.deps)
    expect(await focusCard(m.data, new Date(NOW.getTime() + 29 * MIN), post)).toBe("standing")
    expect(cards).toEqual([])
    const end = new Date(NOW.getTime() + 30 * MIN)
    expect(await focusCard(m.data, end, post)).toBe("posted")
    expect(await focusCard(m.data, end, post)).toBe("none")
    expect(cards).toEqual([
      {
        kind: "update",
        preview: {
          outcome: "finding",
          text: "Focus was for: a timed demo\nMeasured from run-slot.runs.log.\nWhat came into the Inbox while it stood counts again.",
        },
        title: "Focus for worker-f ended: 0 runs queued while it stood, 0m0s in all",
      },
    ])
    expect(readdirSync(m.data).some((f) => f.startsWith("focus.json.ended-"))).toBe(true)

    const early = machine()
    await on(early.deps)
    await runFocus(["off"], { ...early.deps, now: () => new Date(NOW.getTime() + 5 * MIN) })
    expect(await focusCard(early.data, new Date(NOW.getTime() + 6 * MIN), post)).toBe("posted")
    expect(cards).toHaveLength(2)
  })

  test("an on before the beat has carded a lapsed focus keeps that focus's card, posted before the new one's", async () => {
    const m = machine()
    const at = (minutes: number) => ({
      ...m.deps,
      now: () => new Date(NOW.getTime() + minutes * MIN),
    })
    await runFocus(["on", "--session", "worker-a", "--for", "30", "--reason", "first"], m.deps)
    await runFocus(["off"], at(10))
    expect(
      await runFocus(
        ["on", "--session", "worker-b", "--for", "30", "--reason", "second"],
        at(10.3),
      ),
    ).toBe(0)
    const cards: FocusCard[] = []
    const post = async (card: FocusCard) => void cards.push(card)
    expect(await focusCard(m.data, new Date(NOW.getTime() + 10.6 * MIN), post)).toBe("posted")
    expect(cards.map((card) => card.title)).toEqual([
      "Focus for worker-a ended: 0 runs queued while it stood, 0m0s in all",
    ])
    expect(await standing(m.data, new Date(NOW.getTime() + 11 * MIN))).toMatchObject({
      session: "worker-b",
    })
    expect(await focusCard(m.data, new Date(NOW.getTime() + 41 * MIN), post)).toBe("posted")
    expect(cards.map((card) => card.title)).toEqual([
      "Focus for worker-a ended: 0 runs queued while it stood, 0m0s in all",
      "Focus for worker-b ended: 0 runs queued while it stood, 0m0s in all",
    ])
    expect(await focusCard(m.data, new Date(NOW.getTime() + 42 * MIN), post)).toBe("none")
  })

  test("the same session's on while its focus stands keeps since, so what came in earlier stays quiet", async () => {
    const m = machine()
    await on(m.deps)
    expect(await on({ ...m.deps, now: () => new Date(NOW.getTime() + 20 * MIN) }, "60")).toBe(0)
    expect(await standing(m.data, new Date(NOW.getTime() + 70 * MIN))).toEqual({
      by: "ops",
      reason: "a timed demo",
      session: "worker-f",
      since: NOW.toISOString(),
      until: new Date(NOW.getTime() + 80 * MIN).toISOString(),
    })
  })

  test("a card that fails to post leaves focus.json for the next beat", async () => {
    const m = machine()
    await on(m.deps)
    const end = new Date(NOW.getTime() + 30 * MIN)
    await expect(
      focusCard(m.data, end, async () => {
        throw new Error("bun run ask new: refused")
      }),
    ).rejects.toThrow("refused")
    expect(existsSync(focusPath(m.data))).toBe(true)
  })

  test("lapsed at its end, the merge hold and the standing focus hold nothing, with no off", async () => {
    const m = machine()
    await on(m.deps)
    const end = NOW.getTime() + 30 * MIN
    expect(heldOf(m.held(), "acme/app", 7, end - 1)).not.toBeNull()
    expect(heldOf(m.held(), "acme/app", 7, end)).toBeNull()
    expect(await standing(m.data, new Date(end))).toBeUndefined()
  })

  test("off names the measured waits of every run but the focus session's and ops' upkeep", async () => {
    const end = new Date(NOW.getTime() + 10 * MIN)
    const at = (min: number) =>
      new Date(NOW.getTime() + min * MIN).toISOString().replace(".000", "")
    // the process table, stubbed: worker-c and worker-e still wait in the queue, worker-g's waiter is gone, and pid 18 now runs a process that began after worker-h's ask
    const began: Record<number, string> = { 13: at(3), 17: at(-30), 18: at(-1) }
    const started = (pid: number) => (began[pid] ? Date.parse(began[pid]) : undefined)
    const m = machine()
    await on(m.deps)
    writeFileSync(
      join(m.data, "ops", "run-slot.runs.log"),
      [
        `${at(-5)} ask worker-a 11 bun run build`,
        `${at(2)} start worker-a 11 run-slot waited=420s`,
        `${at(1)} ask worker-b 12 bun run test`,
        `${at(4)} start worker-b 12 run-slot waited=180s`,
        `${at(3)} ask worker-c 13 bun install`,
        `${at(-30)} ask worker-e 17 bun run build`,
        `${at(5)} ask worker-g 19 bun run build`,
        `${at(-30)} ask worker-h 18 bun run build`,
        `${at(1)} ask worker-f 14 bun run build`,
        `${at(1)} ask ops-tick 15 bun install`,
        `${at(-9)} ask worker-d 16 true`,
        `${at(-8)} start worker-d 16 run-slot waited=60s`,
      ].join("\n"),
    )
    expect(await runFocus(["off"], { ...m.deps, now: () => end, started })).toBe(0)
    // worker-a 2 minutes inside focus, worker-b 3, worker-c 7 to off and worker-e, asked before focus and still waiting, all 10: 4 runs, 22 minutes; worker-g's waiter is gone and worker-h's pid is another process now, so neither counts
    expect(printed.at(-1)).toBe(
      "focus ended for worker-f: 4 runs queued while it stood, 22m0s in all (measured from run-slot.runs.log)",
    )
    const cards: FocusCard[] = []
    expect(await focusCard(m.data, end, async (card) => void cards.push(card), started)).toBe(
      "posted",
    )
    expect(cards.map((card) => card.title)).toEqual([
      "Focus for worker-f ended: 4 runs queued while it stood, 22m0s in all",
    ])
  })

  test("on records who turned focus on, for the focus-card beat to route its card", async () => {
    const m = machine()
    await on({ ...m.deps, by: async () => "shell" })
    expect(JSON.parse(readFileSync(focusPath(m.data), "utf8")).by).toBe("shell")
    expect(ownersFocus(JSON.parse(readFileSync(focusPath(m.data), "utf8")))).toBe(true)
    const lead = machine()
    await on(lead.deps)
    expect(ownersFocus(JSON.parse(readFileSync(focusPath(lead.data), "utf8")))).toBe(false)
    // a record from before by was kept counts as a lead's, so its card goes to the dispatcher
    expect(ownersFocus({ reason: "r", session: "worker-f", since: "", until: "" })).toBe(false)
  })
})

// PG-3483: on 10 Dec off and the card disagreed twice, since a run that asked before focus began counted only once its start line was written, after off
describe("off and the focus card count one set of held runs", () => {
  const fixture = readFileSync(join(import.meta.dir, "fixtures", "focus-runs.log"), "utf8")
  // every run of the fixture that later wrote its start or end line was waiting until then, its waiter begun at its ask; a run that never wrote one had ended
  const waiting = new Set(
    fixture
      .split("\n")
      .filter((line) => / (start|end) /.test(line))
      .map((line) => Number(line.split(" ")[3])),
  )
  const asks = new Map(
    fixture
      .split("\n")
      .filter((line) => / ask /.test(line))
      .map((line) => [Number(line.split(" ")[3]), Date.parse(line.split(" ")[0]!)]),
  )
  const started = (pid: number) => (waiting.has(pid) ? asks.get(pid) : undefined)
  const upTo = (iso: string) =>
    fixture
      .split("\n")
      .filter((line) => line && line.slice(0, 20) <= iso)
      .join("\n")

  test.each([
    {
      card: "2026-12-10T15:29:00Z",
      line: "8 runs queued while it stood, 55m36s in all",
      off: "2026-12-10T15:28:31Z",
      session: "whxn6b-tester",
      since: "2026-12-10T15:21:34Z",
    },
    {
      card: "2026-12-10T17:28:00Z",
      line: "13 runs queued while it stood, 171m45s in all",
      off: "2026-12-10T17:27:39Z",
      session: "3c5rkt-worker",
      since: "2026-12-10T17:12:57Z",
    },
  ])("$session's focus reads $line from off, the card's beat and any later read", async (c) => {
    const m = machine(new Date(c.off))
    const focus: Focus = {
      by: "ops",
      reason: "a fix",
      session: c.session,
      since: c.since,
      until: new Date(Date.parse(c.off) + 60 * MIN).toISOString(),
    }
    writeFileSync(focusPath(m.data), JSON.stringify(focus))
    const runs = join(m.data, "ops", "run-slot.runs.log")
    writeFileSync(runs, upTo(c.off))
    expect(await runFocus(["off"], { ...m.deps, started })).toBe(0)
    expect(printed.at(-1)).toBe(
      `focus ended for ${c.session}: ${c.line} (measured from run-slot.runs.log)`,
    )
    const titles: string[] = []
    const post = async (card: FocusCard) => void titles.push(card.title)
    writeFileSync(runs, upTo(c.card))
    expect(await focusCard(m.data, new Date(c.card), post, started)).toBe("posted")
    writeFileSync(focusPath(m.data), JSON.stringify({ ...focus, until: c.off }))
    writeFileSync(runs, fixture)
    expect(await focusCard(m.data, new Date(c.card), post, started)).toBe("posted")
    expect(titles).toEqual([0, 1].map(() => `Focus for ${c.session} ended: ${c.line}`))
  })
})

test("the upkeep sessions focus leaves out of its count are the ones run-slot.sh never holds", () => {
  const holds = readFileSync(SCRIPT, "utf8").match(/case "\$2" in "\$1" \| (.*)\) return 0/)?.[1]
  expect(holds?.split(" | ").toSorted()).toEqual(UPKEEP)
})

describe("focus's merge hold beside a ship's freeze", () => {
  const focus: Focus = {
    reason: "r",
    session: "worker-f",
    since: NOW.toISOString(),
    until: new Date(NOW.getTime() + 30 * MIN).toISOString(),
  }

  test("a ship's freeze writes over focus's line, and focus's end leaves the freeze", async () => {
    const path = join(DIR, "freeze-over-focus.json")
    await startFocus(path, "worker-f", new Date(focus.until))
    expect((await startFreeze(path, "v1.2.3", NOW)).kept).toBe(false)
    expect(await endFocus(path)).toBe("kept")
    expect(heldOf(readFileSync(path, "utf8"), "acme/app", 7, NOW.getTime())).toContain("v1.2.3")
    expect(JSON.parse(readFileSync(path, "utf8")).until).toBeUndefined()
  })

  test("focus on while a ship's freeze stands keeps the freeze", async () => {
    const path = join(DIR, "focus-over-freeze.json")
    await startFreeze(path, "v1.2.3", NOW)
    expect(await startFocus(path, "worker-f", new Date(focus.until))).toEqual({
      kept: true,
      line: "v1.2.3 ships: canary is frozen until its tag lands",
    })
    expect(await endFocus(path)).toBe("kept")
  })

  // a power loss can leave zero bytes in the log, before a line that is whole after them
  test("waits counts a line that starts with zero bytes, and leaves out one whose time does not read", () => {
    const iso = NOW.toISOString()
    const end = new Date(NOW.getTime() + MIN)
    const counted = (first: string) =>
      waits(
        `${first} ask worker-a 11 bun install\n${iso} ask worker-b 12 bun install\n`,
        focus,
        end,
        () => 0,
      )
    expect(counted("\0".repeat(8) + iso)).toEqual({ runs: 2, seconds: 120 })
    expect(counted("torn")).toEqual({ runs: 1, seconds: 60 })
  })

  test("waits counts nothing in a log with no asks", () => {
    expect(waits("", focus, NOW)).toEqual({ runs: 0, seconds: 0 })
  })
})
