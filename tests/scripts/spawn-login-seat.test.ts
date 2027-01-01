import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import {
  capacityLog,
  execLine,
  launchOf,
  minutesAgo,
  placing,
  root,
  script,
  spawn,
} from "./spawn-fake"
import { factoryUsage, login, ownLogin, storedLogin } from "./spawn-login-fake"

// Every case runs spawn.sh, which starts fake processes and waits on them; one took 19.9s on the loaded runner box, so each gets twice that.
setDefaultTimeout(40_000)

describe("the capacity gate refuses and spawns nothing", () => {
  // #2863: an --account start on the own login whose stored-login.json reads nothing (stale, missing, or its Claude Code login ended) starts on its seat token, judged by login-flip.json's seen reading of it, as a probed login is
  const ownStart = ["worker", "worker-brave-otter", "b.md", "--account", "own@example.com"]
  const usageDir = (home: string) => join(home, ".playground", "ops", "usage")
  type Seat = { five?: number; limitedFor?: number; readAge?: number; week: number }
  const ownEnv = (env: object = {}) => ({
    CLAUDE_JSON: ownLogin,
    USAGE_JSON: factoryUsage(10),
    ...env,
  })
  const ownFiles =
    (
      opts: {
        ended?: string
        expired?: boolean
        listed?: boolean | "pool"
        seat?: Seat
        statusAge?: number
        stored?: "missing" | number
        week?: number
      } = {},
    ) =>
    (home: string) => {
      mkdirSync(usageDir(home), { recursive: true })
      if (opts.stored !== "missing")
        storedLogin("own@example.com", opts.week ?? 20, opts.stored ?? 600)(home)
      writeFileSync(
        join(usageDir(home), "stored-login-status.json"),
        JSON.stringify({
          loginEnded: opts.ended ?? null,
          tokenExpired: opts.expired ?? false,
          writtenAt: minutesAgo(opts.statusAge ?? 0),
        }),
      )
      const seat = opts.seat
      if (seat || opts.listed !== undefined)
        writeFileSync(
          join(usageDir(home), "login-flip.json"),
          JSON.stringify({
            ...(opts.listed === "pool"
              ? { rotation: { pool: [{ account: "own@example.com", ending: false }] } }
              : { accounts: [opts.listed === false ? "factory@example.com" : "own@example.com"] }),
            seen: seat && {
              "own@example.com": {
                at: Date.now() / 1000 - (seat.readAge ?? 5) * 60,
                ...(seat.five !== undefined && {
                  five: seat.five,
                  fiveReset: Date.now() / 1000 + 3600,
                }),
                ...(seat.limitedFor && { limitedUntil: Date.now() / 1000 + seat.limitedFor * 60 }),
                via: "token",
                week: seat.week,
                weekReset: Date.now() / 1000 + 5 * 86_400,
              },
            },
          }),
        )
    }
  const expiredLine =
    "its Claude Code access token has expired (stored-login-status.json tokenExpired), and Claude Code refreshes it only while it runs: opening Claude Code refreshes it, the owner's /login brings it back, and `playground accounts add` keeps a seat token for it"
  const seatLine =
    "--account own@example.com is this machine's own login, whose stored reading reads nothing, so it starts on its seat token, the split skipped: its week is at 76% (login-flip.json seen)"
  const endedLine =
    "--account own@example.com is this machine's own login, whose Claude Code login has ended (loginEnded: time_limit), so it starts on its seat token, the split skipped: its week is at 76% (login-flip.json seen)"
  // usage.json naming the own login, as on a machine whose one login is the config's, which judges no stored-login.json
  const ownUsage = { USAGE_JSON: login("own@example.com", 20) }

  // #3058: a fresh loginEnded moves the start onto the seat token whichever account usage.json reads and however fresh stored-login.json is, since the config login it would start on stops at /login
  test.each<[string, Parameters<typeof ownFiles>[0], object, string]>([
    ["its stored reading is stale", {}, {}, seatLine],
    ["it has no stored reading", { stored: "missing" }, {}, seatLine],
    ["its Claude Code login has ended", { ended: "time_limit", stored: 600 }, {}, endedLine],
    [
      "its Claude Code login has ended and its stored reading is fresh",
      { ended: "time_limit", stored: 0 },
      {},
      endedLine,
    ],
    [
      "its Claude Code login has ended and usage.json names it",
      { ended: "time_limit" },
      ownUsage,
      endedLine,
    ],
  ])(
    "--account naming the own login starts on its seat token while %s, judged by login-flip.json's seen reading",
    async (_, files, env, line) => {
      const r = await spawn(
        ownStart,
        [],
        ownEnv(env),
        script,
        undefined,
        ownFiles({ seat: { five: 30, week: 76 }, ...files }),
      )
      expect(r.code).toBe(0)
      expect(r.out).toContain(line)
      expect(r.security).toContain(
        "find-generic-password -s playground-claude-oauth -a own@example.com",
      )
      expect(launchOf(r)).toContain("-a own@example.com -w")
      expect(launchOf(r)).toContain("CLAUDE_CODE_OAUTH_TOKEN")
      expect(execLine(r, "worker-brave-otter")).toContain("--account own@example.com")
      expect(capacityLog(r)).toEqual([
        expect.objectContaining({
          readings: expect.objectContaining({ account: "own@example.com", week: 76 }),
          verdict: "pass",
        }),
      ])
    },
  )

  // #3182: a start or resume with no --account that lands on the own login takes its seat token while loginEnded stands, as an --account start on it does
  const bareSeatLine =
    "no --account, so it starts on own@example.com, this machine's own login, whose Claude Code login has ended (loginEnded: time_limit), so it starts on its seat token, the login with the most room this week: its week is at 76% (login-flip.json seen)"
  const sid = "a7e37f18-1fa1-4cb2-a26e-4ff414fd4b27"
  test.each<[string, string[], object]>([
    [
      "a start, usage.json naming the own login",
      ["worker", "worker-brave-otter", "b.md"],
      ownUsage,
    ],
    [
      "a start the split places on the own login over the factory at 90%",
      ["worker", "worker-brave-otter", "b.md"],
      { USAGE_JSON: factoryUsage(90) },
    ],
    ["a resume", ["resume", "worker-brave-otter", root, sid], ownUsage],
  ])(
    "%s with no --account takes the own login's seat token while its Claude Code login has ended",
    async (_, args, env) => {
      const r = await spawn(
        args,
        [],
        ownEnv(env),
        script,
        args[0] === "resume" ? { backend: "claude", name: "worker-brave-otter" } : undefined,
        ownFiles({ ended: "time_limit", seat: { five: 30, week: 76 }, stored: 0 }),
      )
      expect(r.code).toBe(0)
      expect(r.out).toContain(bareSeatLine)
      expect(r.security).toContain(
        "find-generic-password -s playground-claude-oauth -a own@example.com",
      )
      expect(launchOf(r)).toContain("-a own@example.com -w")
      expect(launchOf(r)).toContain("CLAUDE_CODE_OAUTH_TOKEN")
      expect(execLine(r, "worker-brave-otter")).not.toContain("--account")
      expect(capacityLog(r)).toEqual([
        expect.objectContaining({
          readings: expect.objectContaining({ account: "own@example.com", week: 76 }),
          verdict: "pass",
        }),
      ])
    },
  )

  test("a start with no --account whose own login has ended and keeps no seat token starts on another login", async () => {
    const r = await spawn(
      ["worker", "worker-brave-otter", "b.md"],
      [],
      ownEnv({ FAKE_NO_ITEM: "own@example.com", USAGE_JSON: factoryUsage(50) }),
      script,
      undefined,
      ownFiles({ ended: "time_limit", seat: { week: 20 }, stored: 0 }),
    )
    expect(r.code).toBe(0)
    expect(r.out).toContain("no --account, so it starts on factory@example.com")
    expect(launchOf(r)).toContain("-a factory@example.com -w")
  })

  test.each<[string, Parameters<typeof ownFiles>[0], object, string]>([
    ["usage.json names it", {}, ownUsage, "its week is at 20% (usage.json)"],
    ["its stored reading is fresh", { stored: 0 }, {}, "its week is at 20% (stored-login.json)"],
  ])(
    "--account naming the own login whose Claude Code login is live stays on the config login while %s, a seat token beside it",
    async (_, files, env, week) => {
      const r = await spawn(
        ownStart,
        [],
        ownEnv(env),
        script,
        undefined,
        ownFiles({ seat: { five: 30, week: 76 }, ...files }),
      )
      expect(r.code).toBe(0)
      expect(r.out).toContain(
        `--account own@example.com is this machine's own login, so it starts there, the split skipped: ${week}`,
      )
      expect(launchOf(r)).not.toContain("CLAUDE_CODE_OAUTH_TOKEN")
      expect(r.security).toBeUndefined()
      expect(execLine(r, "worker-brave-otter")).toContain("--account own@example.com")
    },
  )

  test.each<[string, Seat | undefined, string]>([
    [
      "its seen reading's week is at 100%",
      { week: 100 },
      "the week is at 100% (login-flip.json seen seven_day.used_percentage), 100 is its limit",
    ],
    [
      "its 5-hour window is at 100%",
      { five: 100, week: 20 },
      "the 5-hour window is at 100% (login-flip.json seen five_hour.used_percentage), 100 is its limit",
    ],
    ["its account is limited", { limitedFor: 30, week: 20 }, "its account is limited until "],
    [
      "its seen reading is over an hour old",
      { readAge: 61, week: 20 },
      "login-flip.json seen was written 61 minutes ago (writtenAt), 60 is its limit",
    ],
    [
      "login-flip.json holds no seen reading of it",
      undefined,
      "login-flip.json holds no seen reading of own@example.com to judge its seat token by",
    ],
  ])(
    "--account naming the own login is refused on its seat token when %s",
    async (_, seat, reason) => {
      const r = await spawn(ownStart, [], ownEnv(), script, undefined, ownFiles({ seat }))
      expect(r.code).not.toBe(0)
      expect(placing(r)).toEqual([])
      expect(r.err).toContain("--account own@example.com, this machine's own login: ")
      expect(r.err).toContain(reason)
    },
  )

  test("the seat item is looked up under usage.keychainService, the service the launch reads it from", async () => {
    const r = await spawn(
      ownStart,
      [],
      ownEnv({
        SETTINGS_JSON: JSON.stringify({ "usage.keychainService": "made-up-seat-service" }),
      }),
      script,
      undefined,
      ownFiles({ seat: { week: 76 } }),
    )
    expect(r.code).toBe(0)
    expect(r.security).toContain("find-generic-password -s made-up-seat-service -a own@example.com")
    expect(r.security?.join("\n")).not.toContain("playground-claude-oauth")
    expect(launchOf(r)).toContain(
      "find-generic-password -s made-up-seat-service -a own@example.com -w",
    )
  })

  test("inside the sandbox, whose Keychain is closed to the gate, the seat start goes on and the new pane reads the item, as keychain_has rules", async () => {
    const r = await spawn(
      ownStart,
      [],
      ownEnv({ FAKE_NO_ITEM: "1", SANDBOX_RUNTIME: "1" }),
      script,
      undefined,
      ownFiles({ seat: { week: 76 } }),
    )
    expect(r.code).toBe(0)
    expect(r.out).toContain(seatLine)
    expect(launchOf(r)).toContain("-a own@example.com -w")
    expect(r.err).toContain(
      "spawn.sh: the sandbox closes the Keychain to this shell, so the new pane checks the playground-claude-oauth item for own@example.com",
    )
  })

  test("a stale stored reading under the gate cannot pass a start its seat's fresh reading refuses", async () => {
    const r = await spawn(
      ownStart,
      [],
      ownEnv(),
      script,
      undefined,
      ownFiles({ seat: { week: 100 }, week: 20 }),
    )
    expect(r.code).not.toBe(0)
    expect(r.err).toContain("the week is at 100% (login-flip.json seen seven_day.used_percentage)")
  })

  test("with no seat item, an ended Claude Code login refuses its --account start, naming the owner's /login and playground accounts add", async () => {
    const r = await spawn(
      ownStart,
      [],
      ownEnv({ FAKE_NO_ITEM: "1" }),
      script,
      undefined,
      ownFiles({ ended: "time_limit", seat: { week: 20 } }),
    )
    expect(r.code).not.toBe(0)
    expect(placing(r)).toEqual([])
    expect(r.err).toContain(
      "--account own@example.com, this machine's own login: its Claude Code login has ended (loginEnded: time_limit), and the Keychain holds no playground-claude-oauth item for it to start on. The owner's /login in Claude Code brings the login back, and `playground accounts add` keeps a seat token for it",
    )
  })

  test.each<[string, Parameters<typeof ownFiles>[0]]>([
    ["a live login's stale reading", {}],
    ["an ended login whose status is over 15 minutes old", { ended: "time_limit", statusAge: 20 }],
  ])("with no seat item, %s is refused as stale, as before", async (_, files) => {
    const r = await spawn(
      ownStart,
      [],
      ownEnv({ FAKE_NO_ITEM: "1" }),
      script,
      undefined,
      ownFiles({ seat: { week: 20 }, ...files }),
    )
    expect(r.code).not.toBe(0)
    expect(r.err).toContain(
      "ops/usage/stored-login.json was written 600 minutes ago (writtenAt), 15 is its limit",
    )
  })

  test("a fresh stored reading over the gate stays the judge, with no seat start, though login-flip.json's seen reading shows room", async () => {
    const r = await spawn(
      ownStart,
      [],
      { CLAUDE_JSON: ownLogin, USAGE_JSON: factoryUsage(10) },
      script,
      undefined,
      ownFiles({ seat: { week: 10 }, stored: 0, week: 100 }),
    )
    expect(r.code).not.toBe(0)
    expect(r.err).toContain(
      "the week is at 100% (ops/usage/stored-login.json seven_day.used_percentage)",
    )
    expect(r.security).toBeUndefined()
  })

  // #2863: the refusal names the expired access token, which run.py writes to stored-login-status.json as tokenExpired
  test("with no seat item, an expired access token refuses the own login's --account start, naming the cause and the fix", async () => {
    const r = await spawn(
      ownStart,
      [],
      ownEnv({ FAKE_NO_ITEM: "1" }),
      script,
      undefined,
      ownFiles({ expired: true, seat: { week: 20 } }),
    )
    expect(r.code).not.toBe(0)
    expect(placing(r)).toEqual([])
    expect(r.err).toContain("--account own@example.com, this machine's own login: ")
    expect(r.err).toContain(expiredLine)
  })

  test("an expired access token with no seen reading of the seat names the cause before the missing reading", async () => {
    const r = await spawn(ownStart, [], ownEnv(), script, undefined, ownFiles({ expired: true }))
    expect(r.code).not.toBe(0)
    expect(r.err).toContain(expiredLine)
    expect(r.err).toContain(
      "login-flip.json holds no seen reading of own@example.com to judge its seat token by",
    )
  })

  test("a bare start's stale own login names its expired access token in the usage gate's line", async () => {
    const r = await spawn(
      ["worker", "worker-brave-otter", "b.md"],
      [],
      { CLAUDE_JSON: ownLogin, USAGE_JSON: factoryUsage(100) },
      script,
      undefined,
      ownFiles({ expired: true }),
    )
    expect(r.code).not.toBe(0)
    expect(r.err).toContain("the usage gate holds it: every login is over it:")
    expect(r.err).toContain(
      "ops/usage/stored-login.json was written 600 minutes ago (writtenAt), 15 is its limit. ",
    )
    expect(r.err).toContain(expiredLine)
  })

  test("a tokenExpired status over 15 minutes old names no cause, as a live login's stale reading", async () => {
    const r = await spawn(
      ownStart,
      [],
      ownEnv({ FAKE_NO_ITEM: "1" }),
      script,
      undefined,
      ownFiles({ expired: true, statusAge: 20 }),
    )
    expect(r.code).not.toBe(0)
    expect(r.err).not.toContain("tokenExpired")
    expect(r.err).toContain("The ops-usage job writes it every 5 minutes; wait for its next run")
  })

  test("a seat ops-usage never probes, being in neither login-flip.json's accounts nor its pool, names usage.accounts, not a run to wait for", async () => {
    const r = await spawn(ownStart, [], ownEnv(), script, undefined, ownFiles({ listed: false }))
    expect(r.code).not.toBe(0)
    expect(r.err).toContain(
      "ops-usage probes only the accounts login-flip.json lists, and it does not list own@example.com: add it to usage.accounts, or to login-flip.json's accounts while that list is set",
    )
    expect(r.err).not.toContain("ops-usage probes it every 14 minutes")
  })

  test("a seat login-flip.json's rotation pool lists, with no accounts list, is one ops-usage probes", async () => {
    const r = await spawn(ownStart, [], ownEnv(), script, undefined, ownFiles({ listed: "pool" }))
    expect(r.code).not.toBe(0)
    expect(r.err).toContain("ops-usage probes it every 14 minutes; wait for its next run")
    expect(r.err).not.toContain("ops-usage probes only the accounts login-flip.json lists")
  })

  // a machine whose one login is Claude Code's own: usage.json is that login's reading, so its stale-file refusal names the expired token too
  test.each([
    ["a bare start", ["worker", "worker-brave-otter", "b.md"]],
    ["an --account start on the own login", ownStart],
  ])(
    "on a one-login machine, %s refused on a stale usage.json names the expired access token",
    async (_, args) => {
      const r = await spawn(
        args,
        [],
        {
          CLAUDE_JSON: ownLogin,
          USAGE_JSON: login("own@example.com", 20, minutesAgo(30)),
        },
        script,
        undefined,
        ownFiles({ expired: true, stored: "missing" }),
      )
      expect(r.code).not.toBe(0)
      expect(placing(r)).toEqual([])
      expect(r.err).toContain(
        `usage.json was written 30 minutes ago (writtenAt), 15 is its limit. It reads nothing because ${expiredLine}`,
      )
      expect(r.err).not.toContain("wait for its next run")
    },
  )

  test("on a one-login machine with no expired token, a stale usage.json keeps the wait line", async () => {
    const r = await spawn(
      ["worker", "worker-brave-otter", "b.md"],
      [],
      {
        CLAUDE_JSON: ownLogin,
        USAGE_JSON: login("own@example.com", 20, minutesAgo(30)),
      },
      script,
      undefined,
      ownFiles({ stored: "missing" }),
    )
    expect(r.code).not.toBe(0)
    expect(r.err).toContain(
      "usage.json was written 30 minutes ago (writtenAt), 15 is its limit. The ops-usage job writes it every 5 minutes; wait for its next run",
    )
  })
})
