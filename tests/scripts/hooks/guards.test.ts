import { describe, expect, spyOn, test } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  clock,
  git,
  gitCount,
  MAX_STARTS,
  noStarts,
  TOO_LONG,
  withGitCount,
} from "../../../packages/safe-delete/src/git"
import { liveDefault } from "../../../packages/safe-delete/src/live-refs"
import { SLOW } from "../../../packages/scripts/src/guard-ask"
import { GUARD_HOOKS } from "../../../packages/settings/src/guard-keys"
import { check, type Guard, GUARDS, UNREAD_LOG_MAX } from "../../../scripts/hooks/guards"
import { guarded } from "../../../scripts/hooks/no-extensions-write"
import { inspectAs, type Policy } from "../../../scripts/hooks/no-playground-leak"
import {
  causeOf,
  lex,
  noteUnread,
  pastDeadline,
  type Reading,
  run,
  withDeadline,
  withReading,
} from "../../../scripts/hooks/shell"
import { scratchEnv } from "../../scratch-env"
import { stepsOf } from "./pace"
import { storeWith } from "./render-set"

const ROOT = join(import.meta.dir, "..", "..", "..")
const HOOKS = join(ROOT, "scripts", "hooks")

// Every Bash guard, which guards.ts runs in one process.
const BASH_GUARDS = [
  "no-desktop-owner-app",
  "no-env-dump",
  "no-extension-repo-write",
  "no-extensions-write",
  "no-false-green",
  "no-glm-heavy-path",
  "no-headed-browser",
  "no-headless-login",
  "no-hidden-program",
  "no-keepalive-watcher",
  "no-kill-by-name",
  "no-linear-ticket",
  "no-live-sign-in",
  "no-mac-web-build",
  "no-main-checkout",
  "no-off-palette-label",
  "no-ours-merge",
  "no-outside-pr-code",
  "no-playground-leak",
  "no-prepare-write",
  "no-prompt-stop",
  "no-protected-push",
  "no-public-leak",
  "no-raw-delete",
  "no-raw-spawn",
  "no-raw-vercel",
  "no-raw-wa",
  "no-release-comment",
  "no-roster-write",
  "no-sleep-poll",
  "no-stash",
  "no-unslotted-run",
]

// A check module guards.ts runs that has no process of its own, so no main block: no-playground-leak's process runs no-prepare-write and no-protected-push on the MCP tools, no-raw-wa's runs no-roster-write on the file tools, and no-hidden-program, no-raw-vercel and no-sleep-poll guard Bash alone.
const MODULES = new Set([
  "no-hidden-program",
  "no-prepare-write",
  "no-protected-push",
  "no-raw-vercel",
  "no-roster-write",
  "no-sleep-poll",
])
const MAIN_GUARDS = BASH_GUARDS.filter((name) => !MODULES.has(name))

// A guard's main block, the lines its own process runs.
const mainBlock = async (name: string) => {
  const text = await Bun.file(join(HOOKS, `${name}.ts`)).text()
  return text.slice(text.indexOf("if (import.meta.main)"))
}

const input = (command: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    cwd: ROOT,
    hook_event_name: "PreToolUse",
    tool_input: { command },
    tool_name: "Bash",
    ...extra,
  })

const UNREAD =
  "guards hook: the guards could not read this line, so the call is refused. Run its parts as separate calls, or name fewer folders. If a part is refused too, put a space between two open parens, and a heredoc's end word and the paren after it each on a line of its own."

const fake = (name: string, factory: boolean, run: Guard["run"]): Guard => ({ factory, name, run })

describe("guards.ts runs every Bash guard", () => {
  test("it names each Bash guard once, A to Z", () => {
    expect(GUARDS.map((g) => g.name)).toEqual(BASH_GUARDS)
  })

  // Each settings file runs a Bash call's guards through guards.ts alone, so a guard a later PR registers on Bash fails here until GUARDS runs it; writing-first, whose check() lets a call run when it cannot read it, keeps a process of its own.
  test.each(["scripts/factory-settings.json", ".claude/settings.json"])(
    "%s registers guards.ts once on Bash, blocking on a failure, and writing-first alone beside it",
    async (file) => {
      const settings = (await Bun.file(join(ROOT, file)).json()) as {
        hooks: {
          PreToolUse: {
            hooks: { command: string; onFailure?: string; timeout?: number }[]
            matcher: string
          }[]
        }
      }
      const registered = settings.hooks.PreToolUse.filter(({ matcher }) =>
        new RegExp(matcher).test("Bash"),
      ).flatMap(({ hooks }) =>
        hooks.map(({ command, onFailure, timeout }) => ({
          hook: command.match(/bundled\/([a-z-]+)\.js/)?.[1],
          onFailure,
          timeout,
        })),
      )
      expect(registered).toEqual([
        { hook: "guards", onFailure: "block", timeout: 15 },
        { hook: "writing-first", onFailure: undefined, timeout: 15 },
      ])
    },
  )

  test.each(MAIN_GUARDS)("%s keeps its own main block's factory gate", async (name) => {
    const gated = (await mainBlock(name)).includes("await fromFactory(raw)")
    expect({ gated: GUARDS.find((g) => g.name === name)?.factory, name }).toEqual({ gated, name })
  })

  test.each(MAIN_GUARDS)("%s runs the entry its own main block calls", async (name) => {
    const entry = (await mainBlock(name)).match(/(?:await|=>) (check|guarded|refusal)\(/)?.[1]
    const source = await Bun.file(join(HOOKS, "guards.ts")).text()
    const imported = source.match(
      new RegExp(`import \\{ (\\w+) as \\w+ \\} from "\\./${name}"`),
    )?.[1]
    expect({ imported, name }).toEqual({ imported: entry, name })
  })
})

// The names a rule or a skill waits for the owner's accept on (ownerAccepts in packages/settings/src/items.ts).
test("GUARD_HOOKS holds each hook the factory's settings or guards.ts registers, no more and no fewer", async () => {
  const settings = await Bun.file(join(ROOT, "scripts/factory-settings.json")).text()
  const registered = new Set([
    ...GUARDS.map((guard) => guard.name),
    ...[...settings.matchAll(/scripts\/hooks\/(?:bundled\/)?([\w-]+)\.[jt]s/g)].map((m) => m[1]!),
  ])
  expect(registered.size).toBeGreaterThan(GUARDS.length)
  expect([...GUARD_HOOKS] as string[]).toEqual([...registered].sort())
})

describe("check", () => {
  const worker = { PLAYGROUND_ROLE: "worker" }

  test("passes a call no guard refuses", async () => {
    expect(await check(input("true"), worker, [fake("a", true, async () => undefined)])).toBe(
      undefined,
    )
  })

  const SLOT = "~/.playground/ops/run-slot.sh w -- "

  test.each([
    ["four hundred inside one another", `${SLOT.repeat(400)}probe`],
    ["four hundred beside one another", `${SLOT}probe; `.repeat(400)],
  ])("%s, run-slot runs are refused in the one line, in few steps", async (_, line) => {
    const [reason, steps] = await stepsOf(() => check(input(line), worker))
    expect(reason).toBe(UNREAD)
    // 114,104 at most here
    expect(steps).toBeLessThan(300_000)
  })

  test("a call past the run-slot limits gets the one line when a guard catches the reader's error", async () => {
    const swallows = fake("open", false, async () => {
      const env = { files: new Map(), known: {}, process: {}, vars: new Map() }
      await run(lex(`${SLOT.repeat(18)}probe`), env, async () => undefined).catch(() => undefined)
      return undefined
    })
    expect(await check(input("x"), worker, [swallows])).toBe(UNREAD)
  })

  test.each([
    ["thirty plain slot runs", `${SLOT}true; `.repeat(30)],
    ["fifteen with an unquoted variable", `C=/x; ${`${SLOT}ls $C; `.repeat(15)}`],
    ["fifteen with one, that end in a kill", `C=/x; ${`${SLOT}ls $C; `.repeat(14)}${SLOT}kill $C`],
  ])("%s fit in one line, since each guard counts its own", async (_, line) => {
    expect(await check(input(line), worker)).not.toBe(UNREAD)
  })

  test("refuses with every refusal, one paragraph each, in the guards' order", async () => {
    const guards = [
      fake("a", true, async () => "a hook refuses"),
      fake("b", false, async () => undefined),
      fake("c", false, async () => "c hook refuses"),
    ]
    expect(await check(input("x"), worker, guards)).toBe("a hook refuses\n\nc hook refuses")
  })

  test("a guard that throws refuses the call, naming the guard, and the others still run", async () => {
    const guards = [
      fake("thrower", false, async () => {
        throw new Error("boom")
      }),
      fake("b", false, async () => "b hook refuses"),
    ]
    const reason = await check(input("x"), worker, guards)
    expect(reason).toContain("guards hook: thrower threw (boom), so the call is refused")
    expect(reason).toContain("b hook refuses")
  })

  test("a guard that throws a non-Error still refuses", async () => {
    const guards = [
      fake("thrower", true, () => {
        throw "plain"
      }),
    ]
    expect(await check(input("x"), worker, guards)).toContain("thrower threw (plain)")
  })

  test("an owner's own session runs the ungated guards alone", async () => {
    const ran: string[] = []
    const guards = [
      fake("gated", true, async () => (ran.push("gated"), "gated hook refuses")),
      fake("open", false, async () => (ran.push("open"), undefined)),
    ]
    expect(await check(input("x"), {}, guards)).toBe(undefined)
    expect(ran).toEqual(["open"])
  })

  test("a factory session runs every guard, with the environment it was given", async () => {
    const seen: (string | undefined)[] = []
    const guards = [
      fake("gated", true, async (_, env) => (seen.push(env.PLAYGROUND_ROLE), undefined)),
      fake("open", false, async (_, env) => (seen.push(env.PLAYGROUND_ROLE), undefined)),
    ]
    await check(input("x"), worker, guards)
    expect(seen).toEqual(["worker", "worker"])
  })

  // #2170: the hook refuses at its own deadline, so no runner's timeout decides the call
  test("a guard that never answers is refused at the deadline, naming it, with the others' verdicts", async () => {
    const guards = [
      fake("a", false, async () => "a hook refuses"),
      fake("stuck", false, () => new Promise(() => {})),
      fake("b", false, async () => undefined),
    ]
    const reason = await check(input("x"), worker, guards, 50)
    expect(reason).toContain("a hook refuses")
    expect(reason).toContain("guards hook: stuck did not answer by its deadline")
  })

  test("a guard that reaches the deadline is refused, not allowed", async () => {
    const late = fake("late", false, async () => (await Bun.sleep(200), undefined))
    expect(await check(input("x"), worker, [late], 50)).toContain(
      "guards hook: late did not answer by its deadline",
    )
  })

  test("the deadline's timer is cleared once every guard has answered", async () => {
    const [set, clear] = [spyOn(globalThis, "setTimeout"), spyOn(globalThis, "clearTimeout")]
    try {
      await check(input("x"), worker, [fake("a", false, async () => undefined)], 4_321)
      const at = set.mock.calls.findIndex(([, wait]) => wait === 4_321)
      expect(at).toBeGreaterThan(-1)
      expect(clear.mock.calls.some(([timer]) => timer === set.mock.results[at]!.value)).toBe(true)
    } finally {
      set.mockRestore()
      clear.mockRestore()
    }
  })

  test("the factory's gate is read once a call, however many guards take it", async () => {
    const reads = async (names: string[]) => {
      let count = 0
      const environment = new Proxy<Record<string, string | undefined>>(worker, {
        get: (target, key: string) => (count++, target[key]),
      })
      await check(
        input("x"),
        environment,
        names.map((name) => fake(name, true, async () => undefined)),
      )
      return count
    }
    const one = await reads(["a"])
    expect(one).toBeGreaterThan(0)
    expect(await reads(["a", "b", "c"])).toBe(one)
  })

  test("the guards of one call share one live read of a remote", async () => {
    const start = Bun.spawnSync
    const reads: string[][] = []
    const git = spyOn(Bun, "spawnSync").mockImplementation(((argv: string[], ...rest: []) => {
      if (argv.includes("ls-remote")) reads.push(argv)
      return start(argv, ...rest)
    }) as typeof Bun.spawnSync)
    const reader = (name: string) =>
      fake(name, false, async () => (liveDefault(ROOT, "/dev/null"), undefined))
    try {
      await check(input("x"), worker, [reader("a"), reader("b")])
    } finally {
      git.mockRestore()
    }
    expect(reads.length).toBe(1)
  })

  test("a fast guard's verdict is unchanged by the deadline", async () => {
    const fast = [fake("a", false, async () => "a hook refuses")]
    expect(await check(input("x"), worker, fast, 1_000)).toBe("a hook refuses")
    expect(await check(input("x"), worker, [fake("b", false, async () => undefined)], 1_000)).toBe(
      undefined,
    )
  })

  test("the real guards refuse a bare stash for a factory session and pass a plain call", async () => {
    const env = { ...process.env, ...worker }
    expect(await check(input("git stash"), env)).toContain("no-stash hook ")
    expect(await check(input("true"), env)).toBe(undefined)
  })
})

// #1280: a reviewer of a made-up outside author's PR, read through the hook's live lookup from a scratch registry, roster and kept PR and account answers, so no call reaches GitHub
describe("guards runs no-outside-pr-code", () => {
  const scratch = mkdtempSync(join(tmpdir(), "guards-outside-pr-"))
  const environment = {
    CLAUDE_CONFIG_DIR: join(scratch, "claude"),
    HOME: scratch,
    PATH: "/usr/bin:/bin",
    PLAYGROUND_DATA_DIR: join(scratch, "data"),
    PLAYGROUND_ROLE: "reviewer",
  }
  const pull = (n: number) => `https://github.com/acme-owner/widgets/pull/${n}`
  const PRS = {
    501: { author: "ext-dev", owner: "acme-owner", ownerType: "User" },
    502: { author: "acme-owner", owner: "acme-owner", ownerType: "User" },
  }
  const sessions = { "s-outside": ["q7v2kd-reviewer", 501], "s-own": ["r3m8wx-reviewer", 502] }
  const ready = Promise.all([
    Bun.write(
      join(scratch, "data", "hook-outside-pr", "acme-owner__widgets__account.json"),
      JSON.stringify({ readAt: Date.now(), value: { login: "acme-agent", push: false } }),
    ),
    ...Object.entries(PRS).map(([n, pr]) =>
      Bun.write(
        join(scratch, "data", "hook-outside-pr", `acme-owner__widgets__${n}.json`),
        JSON.stringify(pr),
      ),
    ),
    ...Object.entries(sessions).map(([sessionId, [name]]) =>
      Bun.write(
        join(scratch, "claude", "sessions", `${sessionId}.json`),
        JSON.stringify({ name, sessionId }),
      ),
    ),
    Bun.write(
      join(scratch, "data", "roster.json"),
      JSON.stringify({
        agents: Object.values(sessions).map(([name, n]) => ({
          kind: "reviewer",
          name,
          pr: pull(n as number),
        })),
      }),
    ),
  ])
  const outsidePrCode = GUARDS.filter(({ name }) => name === "no-outside-pr-code")
  const judge = async (command: string, session: string) => {
    await ready
    return check(input(command, { cwd: scratch, session_id: session }), environment, outsidePrCode)
  }

  test("a reviewer of an outside author's PR running its tests is refused", async () => {
    expect(await judge("bun test", "s-outside")).toContain("no-outside-pr-code hook")
  })

  test("the same reviewer reading the PR's code passes", async () => {
    expect(await judge("cat package.json", "s-outside")).toBe(undefined)
  })

  test("a reviewer of the owner's own PR keeps running its tests", async () => {
    expect(await judge("bun test", "s-own")).toBe(undefined)
  })
})

describe("a call the reader cannot finish", () => {
  const worker = { ...process.env, PLAYGROUND_ROLE: "worker" }
  const glm = { ...worker, ANTHROPIC_BASE_URL: "https://api.z.ai/api/anthropic" }
  const scratch = mkdtempSync(join(tmpdir(), "guards-unread-"))
  const reviewer = {
    ...process.env,
    CLAUDE_CONFIG_DIR: join(scratch, "claude"),
    PLAYGROUND_DATA_DIR: join(scratch, "data"),
    PLAYGROUND_ROLE: "reviewer",
  }
  // a data folder whose sync has a repo, without which no-extension-repo-write reads nothing
  const synced = {
    ...worker,
    PLAYGROUND_DATA_DIR: storeWith(
      join(scratch, "synced"),
      {},
      { "ext.repos": { acme: "quillco/acme-skills" } },
    ),
  }
  // long enough for the reader to look at the clock, and a word of each guard that reads a line for its own words alone
  const line = `${"true; ".repeat(400)}docker compose build web; echo agent-browser AGENTS.md alerts-wait bun claude cmux comment commit create curl docker env gh git grep headed herdr kill label merge ours playground pr push release rm rmdir roster.json sleep stash test ticket-approvals vercel whatsapp`
  // it reads the call's text itself, with no reader
  const OWN_TEXT = ["no-live-sign-in"]
  const READERS = GUARDS.filter(({ name }) => !OWN_TEXT.includes(name))

  // the clock jumps a minute at each look, so every reading ends on time, whatever the machine does
  const late = async <T>(body: () => Promise<T>): Promise<T> => {
    const real = performance.now.bind(performance)
    let ahead = 0
    const clock = spyOn(performance, "now").mockImplementation(() => real() + (ahead += 60_000))
    try {
      return await withDeadline(0, body)
    } finally {
      clock.mockRestore()
    }
  }
  const environments: Record<string, NodeJS.ProcessEnv> = {
    "no-extension-repo-write": synced,
    "no-glm-heavy-path": glm,
    "no-outside-pr-code": reviewer,
  }
  const environmentOf = (name: string) => environments[name] ?? worker
  // the threaded guard's Worker keeps its own clock, so a stub Worker answers that its reader could not finish
  const stub = new URL("./fixtures/unread-worker.ts", import.meta.url).href
  const judged = (guard: Guard): Guard =>
    guard.name === "no-extensions-write"
      ? { ...guard, run: (raw, env) => guarded(raw, env, 5_000, stub) }
      : guard

  test.each(READERS.map((guard) => [guard.name, guard] as const))(
    "%s: the call is refused with the one message",
    async (name, guard) => {
      expect(await late(() => check(input(line), environmentOf(name), [judged(guard)]))).toBe(
        UNREAD,
      )
    },
  )

  test("no-extensions-write's Worker answers with its check's refusal and what its reader noted", async () => {
    const sent: unknown[] = []
    const thread = globalThis as unknown as {
      onmessage: ((event: unknown) => Promise<void>) | null
      postMessage: (message: unknown) => void
    }
    const [handler, post] = [thread.onmessage, thread.postMessage]
    thread.postMessage = (message) => sent.push(message)
    try {
      await import("../../../scripts/hooks/no-extensions-write-worker")
      const answer = (raw: string) => thread.onmessage!({ data: { environment: worker, raw } })
      await answer(input("true"))
      await late(() => answer(input(line)))
    } finally {
      thread.onmessage = handler
      thread.postMessage = post
    }
    expect(sent).toEqual([
      { reason: undefined, unread: undefined },
      {
        reason: expect.stringContaining("no-extensions-write hook"),
        unread: "RangeError: past the hook's time",
      },
    ])
  })

  test("each guard passes a plain line it can read", async () => {
    for (const guard of READERS)
      expect([guard.name, await check(input("true"), environmentOf(guard.name), [guard])]).toEqual([
        guard.name,
        undefined,
      ])
  })

  test("the one message stands alone, whatever each guard answers", async () => {
    const reads = async () => {
      await late(async () => lex(line))
      return undefined
    }
    const guards = [
      fake("answers nothing", false, () => reads().catch(() => undefined)),
      fake("throws", false, reads),
      fake("refuses", false, async () => "refuses hook refuses"),
    ]
    expect(await check(input("x"), worker, guards)).toBe(UNREAD)
  })

  test("a reading that ends in the walk, past the lexer, gives the one message too", async () => {
    const walk = async () => {
      const env = { files: new Map(), known: {}, process: {}, vars: new Map() }
      const visit = async () => {
        throw new Error("made-up")
      }
      return run(lex("true"), env, visit).catch(() => undefined)
    }
    expect(await check(input("x"), worker, [fake("walks", false, walk)])).toBe(UNREAD)
  })

  test("scripts nested past the reader's limit give the one message", async () => {
    const env = { files: new Map(), known: {}, process: {}, vars: new Map() }
    const nested = (levels: number) => {
      let left = levels
      const visit = async (): Promise<undefined> => {
        if (left-- > 0) await run(lex("true"), env, visit)
      }
      return fake("nests", false, () => run(lex("true"), env, visit).catch(() => undefined))
    }
    expect(await check(input("x"), worker, [nested(255)])).toBe(undefined)
    expect(await check(input("x"), worker, [nested(256)])).toBe(UNREAD)
  })

  test("a guard whose first script starts past the limit, while another guard holds it, notes it too", async () => {
    const env = { files: new Map(), known: {}, process: {}, vars: new Map() }
    const [full, held] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
    let left = 255
    const visit = async (): Promise<undefined> => {
      if (left-- > 0) return void (await run(lex("true"), env, visit))
      full.resolve()
      await held.promise
    }
    const guards = [
      fake("holds", false, () => run(lex("true"), env, visit)),
      fake("starts late", false, async () => {
        await full.promise
        return run(lex("true"), env, async () => "starts late hook refuses")
          .catch(() => undefined)
          .finally(held.resolve)
      }),
    ]
    expect(await check(input("x"), worker, guards)).toBe(UNREAD)
  })

  test("a call at the limit of a command's length reaches the guards, and one byte more starts none", async () => {
    let started = 0
    const guards = [fake("counts", false, async () => void started++)]
    const plain = (length: number) => input(`true #${"x".repeat(length - 6)}`)
    expect(await check(plain(131_072), worker, guards)).toBe(undefined)
    expect(started).toBe(1)
    expect(await check(plain(131_073), worker, guards)).toBe(UNREAD)
    expect(await check(plain(131_073), {}, guards)).toBe(UNREAD)
    // the limit counts bytes, and a two-byte letter is one character
    expect(await check(input(`true #${"\u00e9".repeat(65_534)}`), worker, guards)).toBe(UNREAD)
    expect(started).toBe(1)
    // the rest of the input is no part of the command
    expect(await check(input("true", { note: "x".repeat(200_000) }), worker, guards)).toBe(
      undefined,
    )
    expect(started).toBe(2)
  })

  test("an input that is no JSON reaches the guards", async () => {
    let started = 0
    const guards = [fake("counts", false, async () => void started++)]
    expect(await check("{", worker, guards)).toBe(undefined)
    expect(started).toBe(1)
  })

  test("a guard for the factory's sessions decides nothing in another session", async () => {
    const guards = [fake("gated", true, async () => (noteUnread("made up"), undefined))]
    expect(await check(input("x"), worker, guards)).toBe(UNREAD)
    expect(await check(input("x"), {}, guards)).toBe(undefined)
  })

  test("a guard for every session decides in each", async () => {
    const guards = [fake("open", false, async () => (noteUnread("made up"), undefined))]
    expect(await check(input("x"), worker, guards)).toBe(UNREAD)
    expect(await check(input("x"), {}, guards)).toBe(UNREAD)
  })

  test("one call's note stays out of a call judged beside it and of the next one", async () => {
    const guards = (wait: number, unread: boolean) => [
      fake("a", false, async () => {
        await Bun.sleep(wait)
        if (unread) noteUnread("made up")
      }),
    ]
    expect(
      await Promise.all([
        check(input("x"), worker, guards(1, true)),
        check(input("x"), worker, guards(20, false)),
      ]),
    ).toEqual([UNREAD, undefined])
    expect(await check(input("x"), worker, guards(0, false))).toBe(undefined)
  })

  // a data folder of its own, and the log's rows in it
  const logged = (name: string) => {
    const data = join(scratch, name)
    const path = join(data, "ops", "guards-unread.log")
    const rows = () =>
      readFileSync(path, "utf8")
        .trim()
        .split("\n")
        .map((row) => JSON.parse(row))
    return { env: { ...worker, PLAYGROUND_DATA_DIR: data }, path, rows }
  }
  const reads = (error: () => Error) =>
    fake("walks", false, async () => {
      const env = { files: new Map(), known: {}, process: {}, vars: new Map() }
      const visit = async () => {
        throw error()
      }
      return run(lex("true"), env, visit).catch(() => undefined)
    })

  test("a call the reader cannot finish leaves a row: the time, the session, each guard, the cause and the line's length, never the line", async () => {
    const { env, path, rows } = logged("row")
    const command = "echo made-up-secret-1234"
    const raw = input(command, { session_id: "s-1" })
    const guards = [
      reads(() => new Error(`cannot open ${command}`)),
      fake("passes", false, async () => undefined),
      fake("reads late", false, () =>
        late(async () => lex(line)).then(
          () => undefined,
          () => undefined,
        ),
      ),
    ]
    expect(await check(raw, env, guards)).toBe(UNREAD)
    expect(rows()).toEqual([
      {
        at: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
        cause: "Error: words withheld, since they can quote the call",
        guards: ["walks", "reads late"],
        length: command.length,
        session: "s-1",
      },
    ])
    expect(readFileSync(path, "utf8")).not.toContain("made-up-secret")
    expect(statSync(path).mode & 0o777).toBe(0o600)
  })

  test("an error that holds a call's words in its message, code, path and syscall leaves none in the row", async () => {
    const { env, path, rows } = logged("coded")
    const secret = "made-up secret"
    const held = { code: secret, path: secret, syscall: secret }
    await check(input("x"), env, [reads(() => Object.assign(new Error(secret), held))])
    expect(rows()[0].cause).toBe("Error: words withheld, since they can quote the call")
    expect(readFileSync(path, "utf8")).not.toContain("made-up")
  })

  test("the reader's own words are kept as the cause", async () => {
    const { env, rows } = logged("own")
    await check(input("x"), env, [
      fake("late", false, () =>
        late(async () => lex(line)).then(
          () => undefined,
          () => undefined,
        ),
      ),
    ])
    expect(rows()[0].cause).toBe("RangeError: past the hook's time")
  })

  test("the first cause is the one kept: a Worker's own, and the depth limit's before the walk it ends", async () => {
    const threaded = logged("threaded")
    await check(input("x"), threaded.env, [
      judged(GUARDS.find(({ name }) => name === "no-extensions-write")!),
    ])
    expect(threaded.rows()[0].cause).toBe("a stub's cause")
    const deep = logged("deep")
    const env = { files: new Map(), known: {}, process: {}, vars: new Map() }
    let left = 256
    const visit = async (): Promise<undefined> => {
      if (left-- > 0) await run(lex("true"), env, visit)
    }
    await check(input("x"), deep.env, [
      fake("nests", false, () => run(lex("true"), env, visit).catch(() => undefined)),
    ])
    expect(deep.rows()[0].cause).toBe("RangeError: scripts nested too deep")
    const twice = logged("twice")
    await check(input("x"), twice.env, [
      fake("twice", false, async () => (noteUnread("one"), noteUnread("two"), undefined)),
    ])
    expect(twice.rows()[0].cause).toBe("one")
  })

  test("a cause keeps the words the reader or the engine wrote, and no other", () => {
    for (const words of [
      "a script too large to read",
      "a text too large to read",
      "Maximum call stack size exceeded.",
      "past the hook's time",
      "scripts nested too deep",
    ]) {
      expect(causeOf(new RangeError(words))).toBe(`RangeError: ${words}`)
      expect(causeOf(new RangeError(`${words} made-up-secret`))).not.toContain("made-up-secret")
    }
    expect(causeOf(new TypeError("echo made-up-secret"))).toBe(
      "TypeError: words withheld, since they can quote the call",
    )
    expect(causeOf("echo made-up-secret")).toBe("a thrown value, withheld")
  })

  test("an error's code is kept where it is a system's own, and its words are not", () => {
    const coded = (code: unknown) =>
      causeOf(Object.assign(new Error("echo made-up-secret"), { code }))
    for (const code of ["EAGAIN", "ENOENT", "ENOMEM", "ERR_INVALID_ARG_TYPE", "E2BIG"])
      expect(coded(code)).toBe(`Error ${code}: words withheld, since they can quote the call`)
    for (const code of ["made-up-secret", "lower", "A B", "", 13, undefined])
      expect(coded(code)).toBe("Error: words withheld, since they can quote the call")
  })

  test("a missing git shows in the row, from a real run of the guards", () => {
    const home = join(scratch, "no-git")
    mkdirSync(join(home, "bin"), { recursive: true })
    symlinkSync(process.execPath, join(home, "bin", "bun"))
    const data = join(home, "data")
    const root = join(import.meta.dir, "..", "..", "..")
    const ran = Bun.spawnSync(
      ["bun", "--no-env-file", join(root, "scripts", "hooks", "guards.ts")],
      {
        env: scratchEnv(home, {
          PATH: join(home, "bin"),
          PLAYGROUND_DATA_DIR: data,
          PLAYGROUND_ROLE: "worker",
        }),
        stderr: "pipe",
        stdin: Buffer.from(input("git push", { cwd: root, hook_event_name: "PreToolUse" })),
        stdout: "pipe",
      },
    )
    expect(ran.exitCode).toBe(2)
    const row = JSON.parse(readFileSync(join(data, "ops", "guards-unread.log"), "utf8"))
    expect(row.cause).toBe('Error ENOENT: Executable not found in $PATH: "git"')
  })

  test("a call the reader finishes leaves no log, and a log that cannot be written changes no answer", async () => {
    const clean = logged("clean")
    expect(await check(input("x"), clean.env, [fake("passes", false, async () => undefined)])).toBe(
      undefined,
    )
    expect(existsSync(clean.path)).toBe(false)
    const blocked = join(scratch, "blocked")
    writeFileSync(blocked, "a file where the data folder would be")
    const guards = [fake("open", false, async () => (noteUnread("made up"), undefined))]
    expect(await check(input("x"), { ...worker, PLAYGROUND_DATA_DIR: blocked }, guards)).toBe(
      UNREAD,
    )
  })

  test("a command past the limit leaves a row that names no guard, with its cause and length, never the command", async () => {
    const { env, rows } = logged("long")
    const raw = input(`true #${"x".repeat(131_067)}`, { session_id: "s-1" })
    expect(await check(raw, env, [])).toBe(UNREAD)
    expect(rows()).toEqual([
      {
        at: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
        cause: "a command past 131,072 bytes",
        guards: [],
        length: 131_073,
        session: "s-1",
      },
    ])
  })

  test("the log starts again once it is past its size", async () => {
    const { env, path, rows } = logged("full")
    const guards = [fake("open", false, async () => (noteUnread("made up"), undefined))]
    await check(input("x"), env, guards)
    await check(input("x"), env, guards)
    expect(rows()).toHaveLength(2)
    writeFileSync(path, "x".repeat(UNREAD_LOG_MAX + 1))
    await check(input("x"), env, guards)
    expect(rows()).toHaveLength(1)
  })

  test("an error of a guard's own outside the reader still names that guard", async () => {
    const guards = [
      fake("thrower", false, async () => {
        throw new Error("boom")
      }),
    ]
    expect(await check(input("x"), worker, guards)).toContain("thrower threw (boom)")
  })
})

// guards.ts runs its guards at once in one process, so each keeps the state a check holds per call in its async context: inspectAs's policy (#1702, fixed by #1721) and withDeadline's deadline (#1699).
describe("each guard keeps its own per-call state in one process", () => {
  const env = { HOME: tmpdir(), PATH: process.env.PATH, PLAYGROUND_ROLE: "worker" }
  const at = (command: string) => input(command, { cwd: tmpdir() })
  // two made-up policies, as #1721's row has them: A guards acme/ext on any write, B guards nothing
  const guarding: Policy = {
    anyWrite: true,
    find: () => undefined,
    git: true,
    guard: "A",
    guarded: (r) => `${r.owner}/${r.repo}`.toLowerCase() === "acme/ext",
    hosts: false,
    place: "p",
    what: "w",
    why: "y",
  }
  const none: Policy = {
    ...guarding,
    anyWrite: undefined,
    guard: "B",
    guarded: () => false,
    hosts: true,
  }
  const leak = (name: string, policy: Policy) =>
    fake(name, false, (raw, e) => withDeadline(10_000, () => inspectAs(policy, raw, e)))
  // reading files first gives the walk awaits, so the other guard runs inside it
  const merge = at("cat /etc/hosts /etc/shells > /dev/null; gh pr merge 1 -R acme/ext")

  test("two guards on one engine, under different policies, each give their own verdict in either order", async () => {
    const alone = await check(merge, env, [leak("a", guarding)])
    expect(alone).toContain("A hook refused")
    expect(await check(merge, env, [leak("b", none)])).toBeUndefined()
    expect(await check(merge, env, [leak("a", guarding), leak("b", none)])).toBe(alone)
    expect(await check(merge, env, [leak("b", none), leak("a", guarding)])).toBe(alone)
  })

  // a guard reads its own deadline once its wait is over, refusing when it is past
  const timed = (name: string, budget: number, wait: number) =>
    fake(name, false, () =>
      withDeadline(budget, async () => {
        await Bun.sleep(wait)
        try {
          pastDeadline()
          return undefined
        } catch {
          return `${name} past`
        }
      }),
    )

  test("a guard's short deadline cuts neither a long one beside it nor leaves one behind, in either order", async () => {
    const short = () => timed("short", 1, 20)
    const long = () => timed("long", 60_000, 40)
    expect(await check(at("true"), env, [short(), long()])).toBe("short past")
    expect(await check(at("true"), env, [long(), short()])).toBe("short past")
    expect(() => pastDeadline()).not.toThrow()
  })
})

describe("a call's starts of git", () => {
  const scratch = mkdtempSync(join(tmpdir(), "guards-git-"))
  const data = storeWith(
    join(scratch, "data"),
    {},
    { "ext.links": { "made-up-org": ["acme-blue"] } },
  )
  const worker = { ...process.env, PLAYGROUND_DATA_DIR: data, PLAYGROUND_ROLE: "worker" }
  const glm = { ...worker, ANTHROPIC_BASE_URL: "https://api.z.ai/api/anthropic" }
  const real = (name: string) => GUARDS.filter((guard) => guard.name === name)

  // check() on a call that made `made` starts already, with the starts it ends on
  const after = async (
    made: number,
    raw: string,
    environment: NodeJS.ProcessEnv,
    guards: Guard[],
  ) => {
    const starts = noStarts()
    starts[0] = made
    const outer = { note: () => {}, starts, until: 0 }
    const reason = await withGitCount(outer, () => check(raw, environment, guards))
    return { reason, starts: starts[0] }
  }
  // a guard that starts git n times and catches the error
  const asks = (name: string, n: number) =>
    fake(name, false, async () => {
      try {
        for (let i = 0; i < n; i++) git(["--version"])
      } catch {}
      return undefined
    })

  test("all guards share one count, and a guard that catches the error still refuses a call past the limit", async () => {
    const two = [asks("first", 2), asks("second", 2)]
    expect((await after(MAX_STARTS - 4, input("x"), worker, two)).reason).toBe(undefined)
    expect((await after(MAX_STARTS - 3, input("x"), worker, two)).reason).toBe(UNREAD)
    expect(UNREAD).not.toMatch(SLOW)
    const [row] = readFileSync(join(data, "ops", "guards-unread.log"), "utf8")
      .trim()
      .split("\n")
    expect(JSON.parse(row!)).toMatchObject({
      cause: `more than ${MAX_STARTS} starts of git`,
      guards: ["second"],
    })
  })

  test("a real guard refuses a call past the limit", async () => {
    const folder = join(scratch, "one")
    mkdirSync(join(folder, "repo", ".git"), { recursive: true })
    const line = input(`find ${folder} -name x`, { cwd: scratch })
    const guard = real("no-glm-heavy-path")
    expect(await after(0, line, glm, guard)).toEqual({ reason: undefined, starts: 1 })
    expect((await after(MAX_STARTS, line, glm, guard)).reason).toBe(UNREAD)
  })

  test("no-extensions-write's Worker adds to the call's own count", async () => {
    const line = input("echo 'rm -rf a' > a/f", { cwd: scratch })
    const guard = real("no-extensions-write")
    expect(await after(0, line, worker, guard)).toEqual({ reason: undefined, starts: 1 })
    expect((await after(MAX_STARTS, line, worker, guard)).reason).toBe(UNREAD)
  })

  test("no-extensions-write's Worker starts no git once the call's time has passed", async () => {
    const line = input("echo 'rm -rf a' > a/f", { cwd: scratch })
    const reading: Reading = {}
    const count = { note: () => {}, starts: noStarts(), until: clock() - 1 }
    await withReading(reading, () => withGitCount(count, () => guarded(line, worker)))
    expect(reading.unread).toBe("git past the guards' time")
  })

  test("a read over many folders is refused, and the same read over fewer runs", async () => {
    const [many, few] = [join(scratch, "many"), join(scratch, "few")]
    for (const at of [many, few])
      for (let i = 0; i < (at === many ? 10 : 2); i++)
        mkdirSync(join(at, `repo-${i}`, ".git"), { recursive: true })
    const guard = real("no-glm-heavy-path")
    const read = (...folders: string[]) =>
      after(
        MAX_STARTS - 5,
        input(`find ${folders.join(" ")} -maxdepth 4 -name x`, { cwd: scratch }),
        glm,
        guard,
      )
    expect((await read(many, few)).reason).toBe(UNREAD)
    expect((await read(few)).reason).toBe(undefined)
  })

  test("a call whose time passes while a guard reads git is refused as a late one, naming each such guard", async () => {
    let ahead = 0
    const now = performance.now.bind(performance)
    const time = spyOn(performance, "now").mockImplementation(() => now() + ahead)
    const spawn = spyOn(Bun, "spawnSync")
    const slow = fake("slow", false, async () => {
      ahead = 60_000
      try {
        git(["--version"])
      } catch {}
      return undefined
    })
    const log = join(data, "ops", "guards-unread.log")
    try {
      const reason = await check(input("x"), worker, [slow, fake("quick", false, async () => "no")])
      expect(reason).toStartWith("guards hook: slow did not answer by its deadline")
      expect(reason).toMatch(SLOW)
      expect(reason).not.toContain("\n")
      expect(spawn).not.toHaveBeenCalled()
      const row = readFileSync(log, "utf8").trim().split("\n").at(-1)
      expect(JSON.parse(row!)).toMatchObject({ cause: TOO_LONG, guards: ["slow"] })
    } finally {
      time.mockRestore()
      spawn.mockRestore()
    }
  })

  const notes = (name: string, cause: string) =>
    fake(name, false, async () => (noteUnread(cause), undefined))

  test("a guard that never answers is named beside one whose git ran out of time", async () => {
    const stuck = fake("stuck", false, () => new Promise(() => {}))
    const reason = await check(input("x"), worker, [notes("slow", TOO_LONG), stuck], 50)
    expect(reason).toStartWith("guards hook: slow, stuck did not answer by its deadline")
  })

  test("a call with another cause beside git's time gets the one message", async () => {
    const two = [notes("slow", TOO_LONG), notes("unread", "another cause")]
    expect(await check(input("x"), worker, two.toReversed())).toBe(UNREAD)
    expect(await check(input("x"), worker, two)).toBe(UNREAD)
    const row = readFileSync(join(data, "ops", "guards-unread.log"), "utf8")
      .trim()
      .split("\n")
      .at(-1)
    expect(JSON.parse(row!)).toMatchObject({ cause: "another cause", guards: ["slow", "unread"] })
  })

  test("two calls judged at once never share a count", async () => {
    const counts: unknown[] = []
    const notes = fake("notes", false, async () => {
      counts.push(gitCount()?.starts)
      return undefined
    })
    await Promise.all([check(input("x"), worker, [notes]), check(input("x"), worker, [notes])])
    expect(counts).toHaveLength(2)
    expect(counts[0]).toBeInstanceOf(Int32Array)
    expect(counts[0]).not.toBe(counts[1])
  })
})

// #2183: the deadline covers the input read, so a stdin left open refuses at the deadline, not after it
describe("hook", () => {
  test("a stdin left open is refused at the deadline, not waited on", async () => {
    const proc = Bun.spawn(
      [
        "bun",
        "--no-env-file",
        "-e",
        `import { hook } from ${JSON.stringify(join(HOOKS, "guards.ts"))}\nprocess.exit(await hook([], 2_000))`,
      ],
      { cwd: ROOT, stderr: "pipe", stdin: "pipe", stdout: "pipe" },
    )
    const code = await Promise.race([proc.exited, Bun.sleep(10_000).then(() => "still reading")])
    if (code === "still reading") proc.kill()
    expect(code).toBe(2)
    expect(await new Response(proc.stderr).text()).toContain(
      "guards hook: the call's input did not arrive by its deadline",
    )
  }, 20_000)
})

// The bundle, run as its own process with the input on stdin, as guard-probe runs it.
describe("the bundle runs as a hook", () => {
  const run = async (raw: string) => {
    const proc = Bun.spawn(
      ["bun", "--no-env-file", join(ROOT, "scripts", "hooks", "bundled", "guards.js")],
      {
        cwd: ROOT,
        env: { ...process.env, PLAYGROUND_ROLE: "worker" },
        stderr: "pipe",
        stdin: new TextEncoder().encode(raw),
        stdout: "pipe",
      },
    )
    return { code: await proc.exited, stderr: await new Response(proc.stderr).text() }
  }

  test("exits 2 with the reason on stderr for a refused call", async () => {
    const { code, stderr } = await run(input("git stash"))
    expect(code).toBe(2)
    expect(stderr).toContain("no-stash hook ")
  })

  test("exits 0 for a plain call and for guard-probe's empty input", async () => {
    expect(await run(input("true"))).toEqual({ code: 0, stderr: "" })
    expect((await run("{}")).code).toBe(0)
  })
})
