import { expect, test } from "bun:test"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { askGuards, guardsRefuseLine } from "../../../../../packages/scripts/src/guard-ask"
import { run } from "../../../../../packages/scripts/src/ops-job/job"
import {
  guardProbe,
  preToolUseGuards,
} from "../../../../../packages/scripts/src/ops-tick/guard-probe"
import { BEATS, type Context } from "../../../../../packages/scripts/src/ops-tick/tick"
import { fakeRun } from "./fake-run"

const root = join(import.meta.dir, "..", "..", "..", "..", "..")
// The scratch folder stays for the system to clear, since a test removes no tree.
const scratch = mkdtempSync(join(tmpdir(), "guard-probe-"))

const wrapper = (hook: string) =>
  `R=x; cd -P "$R" && bun --no-env-file scripts/hooks/bundled/${hook}.js`
const repo = join(scratch, "repo")
mkdirSync(join(repo, "scripts"), { recursive: true })
writeFileSync(
  join(repo, "scripts", "factory-settings.json"),
  JSON.stringify({
    hooks: {
      PreToolUse: [
        { hooks: [{ command: wrapper("no-stash") }], matcher: "^Bash$" },
        { hooks: [{ command: wrapper("no-env-dump") }], matcher: "^Bash$" },
        { hooks: [{ command: wrapper("no-stash") }], matcher: "^Write$" },
        { hooks: [{ command: wrapper("no-kill-by-name") }], matcher: "^Bash$" },
      ],
      Stop: [{ hooks: [{ command: wrapper("session-state") }] }],
    },
  }),
)
const ops = join(scratch, "ops")

// Bun's own crash output on stderr: the error, a note, then its version banner last.
const CRASH = "error: Cannot find package 'x'\nnote: GET x\n\nBun v1.4.4 (macOS arm64)\n"

// One beat run whose guards exit as codes says (0 when unnamed), recording each run and each send; no guard is ever started.
const probe = async (codes: Record<string, number>, sendOk = true) => {
  const runs: { argv: string[]; stdin?: string }[] = []
  const sent: { text: string; to: string }[] = []
  const { run } = fakeRun(
    Object.fromEntries(
      Object.entries(codes).map(([guard, code]) => [guard, { code, err: code === 1 ? CRASH : "" }]),
    ),
  )
  const ctx: Context = {
    now: new Date(Date.UTC(2026, 10, 2, 12, 0)),
    ops,
    repo,
    run: async (argv, timeout, stdin) => {
      runs.push({ argv, stdin })
      return run(argv, timeout, stdin)
    },
    send: async (to, text) => {
      sent.push({ text, to })
      return sendOk
    },
  }
  await guardProbe(ctx)
  return { runs, sent }
}

test("the guards are the factory settings' PreToolUse hooks, each once", async () => {
  expect(await preToolUseGuards(repo)).toEqual(["no-stash", "no-env-dump", "no-kill-by-name"])
  const real = await preToolUseGuards(root)
  expect(real).toContain("guards")
  expect(real).not.toContain("session-state")
})

test("each guard gets {} without its wrapper's tail, and a crash is told to the dispatcher once, a refusal never", async () => {
  const first = await probe({ "no-env-dump": 2, "no-stash": 1 })
  expect(first.runs).toHaveLength(3)
  expect(first.runs[0]).toEqual({
    argv: [
      "sh",
      "-c",
      'cd -P "$1" && s="scripts/hooks/bundled/$2.js" && { [ -f "$s" ] || s="scripts/hooks/$2.ts"; } && exec bun --no-env-file "$s"',
      "guard-probe",
      repo,
      "no-stash",
    ],
    stdin: "{}",
  })
  expect(first.sent).toEqual([
    {
      text: `1 of 3 PreToolUse guards cannot start, so their wrappers refuse every factory call they guard. Fix: git checkout scripts/hooks/bundled, or bun run hooks:bundle, in ${repo}. no-stash (exit 1: error: Cannot find package 'x')`,
      to: "dispatcher",
    },
  ])
  expect((await probe({ "no-stash": 1 })).sent).toEqual([])
  const worse = await probe({ "no-kill-by-name": 127, "no-stash": 1 })
  expect(worse.sent.map((s) => s.text)).toEqual([
    expect.stringContaining(
      "no-stash (exit 1: error: Cannot find package 'x'); no-kill-by-name (exit 127)",
    ),
  ])
  expect((await probe({})).sent).toEqual([])
  expect(existsSync(join(ops, "tick", "guard-probe.json"))).toBe(false)
  expect((await probe({ "no-stash": 1 })).sent).toHaveLength(1)
  await probe({})
})

test("with every real guard broken, the fix sits inside the 400 characters notify.sh keeps", async () => {
  const guards = await preToolUseGuards(root)
  const sent: string[] = []
  await guardProbe({
    now: new Date(),
    ops: join(scratch, "ops-all"),
    repo: root,
    run: fakeRun({ "guard-probe": { code: 1, err: CRASH } }).run,
    send: async (_to, text) => {
      sent.push(text)
      return true
    },
  })
  expect(sent).toHaveLength(1)
  expect(sent[0]!.length).toBeGreaterThan(400)
  expect(sent[0]!.slice(0, 400)).toContain(`${guards.length} of ${guards.length} PreToolUse guards`)
  expect(sent[0]!.slice(0, 400)).toContain(
    `Fix: git checkout scripts/hooks/bundled, or bun run hooks:bundle, in ${root}.`,
  )
})

test("a send that fails is not marked told, so the next run tells it", async () => {
  expect((await probe({ "no-stash": 1 }, false)).sent).toHaveLength(1)
  expect((await probe({ "no-stash": 1 })).sent).toHaveLength(1)
  await probe({})
})

test("ops-tick runs the probe every 10 minutes for ops and the dispatcher", () => {
  expect(BEATS.find((b) => b.name === "guard-probe")).toMatchObject({
    cron: "*/10 * * * *",
    run: guardProbe,
    to: "ops and the dispatcher",
  })
})

// A checkout whose registered Bash hook is a made-up one, so the plain call is asked of it by the real runner; each ask adds its role to asked
const made = (name: string, body: string) => {
  const at = join(scratch, name)
  mkdirSync(join(at, "scripts", "hooks", "bundled"), { recursive: true })
  writeFileSync(
    join(at, "scripts", "factory-settings.json"),
    JSON.stringify({
      hooks: { PreToolUse: [{ hooks: [{ command: wrapper("guards") }], matcher: "^Bash$" }] },
    }),
  )
  writeFileSync(
    join(at, "scripts", "hooks", "bundled", "guards.js"),
    `const { appendFileSync, existsSync, readFileSync, realpathSync } = require("node:fs")
const raw = await Bun.stdin.text()
if (raw === "{}") process.exit(0)
const role = process.env.PLAYGROUND_ROLE
const call = JSON.parse(raw)
const before = existsSync("asked") ? readFileSync("asked", "utf8") : ""
appendFileSync("asked", [role, call.tool_name, call.tool_input.command].join(" ") + "\\n")
const first = !before.split("\\n").some((line) => line.startsWith(role + " "))
const refuse = (words) => (console.error(words), process.exit(2))
${body}`,
  )
  let now = Date.UTC(2026, 10, 2, 12, 0)
  const beat = async (later = 0, delivered: boolean | string = true) => {
    now += later
    const sent: { again?: boolean; text: string; to: string }[] = []
    await guardProbe({
      now: new Date(now),
      ops: join(at, "ops"),
      repo: at,
      run,
      send: async (to, text, again) => {
        sent.push({ again, text, to })
        return delivered === true || delivered === to
      },
    })
    return sent
  }
  const asked = () => readFileSync(join(at, "asked"), "utf8").trim().split("\n")
  return { asked, at, beat }
}

const LATE =
  "guards hook: no-stash did not answer by its deadline, about 13 s, so the call is refused."

test("guards that refuse every call are told to ops and the dispatcher for both sessions, with the way back", async () => {
  const { asked, at, beat } = made(
    "all",
    'refuse("guards hook: the guards could not read this line")',
  )
  const sent = await beat()
  const text = `Guards on the plain call true: refused with a role, refused with no role. Each refused session is stuck: from a terminal outside a session run playground update --to <version> in ${at}. guards hook: the guards could not read this line`
  expect(sent).toEqual([
    { again: true, text, to: "ops" },
    { again: true, text, to: "dispatcher" },
  ])
  expect(asked()).toEqual(["worker Bash true", " Bash true"])
})

test("a refusal for a session with no role alone is told as that, and healthy guards tell nothing", async () => {
  const bare = made("bare", 'if (!role) refuse("guards hook: no")\nprocess.exit(0)')
  const [line] = await bare.beat()
  expect(line!.text).toStartWith("Guards on the plain call true: refused with no role. ")
  expect(line!.text).not.toContain("with a role")
  const healthy = made(
    "healthy",
    'if (realpathSync(call.cwd ?? "/") !== process.cwd()) refuse("no folder")\nprocess.exit(0)',
  )
  expect(await healthy.beat()).toEqual([])
})

test("a lasting refusal is told again after an hour, a change of who is refused at once, and a pass forgets it", async () => {
  const flip = made(
    "again",
    'if (existsSync("pass")) process.exit(0)\nif (!role || existsSync("both")) refuse("no")\nprocess.exit(0)',
  )
  expect(await flip.beat()).toHaveLength(2)
  expect(await flip.beat(600_000)).toEqual([])
  expect(await flip.beat(2_640_000)).toEqual([])
  // a tick that lands a moment before the hour still counts as the hour's
  expect(await flip.beat(359_000)).toHaveLength(2)
  writeFileSync(join(flip.at, "both"), "")
  expect(await flip.beat(600_000)).toHaveLength(2)
  writeFileSync(join(flip.at, "pass"), "")
  expect(await flip.beat(600_000)).toEqual([])
  expect(existsSync(join(flip.at, "ops", "tick", "guard-ask.json"))).toBe(false)
})

test("a change of which session, or from refused to slow, is told at once", async () => {
  const turns = made(
    "turns",
    'const turn = JSON.parse(readFileSync("turn", "utf8"))\nif (role === turn.role) refuse(turn.words)\nprocess.exit(0)',
  )
  for (const turn of [
    { role: "", words: "no" },
    { role: "worker", words: "no" },
    { role: "worker", words: LATE },
  ]) {
    writeFileSync(join(turns.at, "turn"), JSON.stringify(turn))
    expect(await turns.beat(600_000)).toHaveLength(2)
  }
})

test("a line that did not reach both is sent again by the next run", async () => {
  const lost = made("lost", 'refuse("no")')
  expect(await lost.beat(0, false)).toHaveLength(2)
  expect(await lost.beat(600_000, "ops")).toHaveLength(2)
  expect(await lost.beat(600_000)).toHaveLength(2)
  expect(await lost.beat(600_000)).toEqual([])
})

// what each writer of a late answer really says; the guards load by path, since this folder's type check targets older than they need
type Words = Promise<string | undefined>
type Environment = Record<string, string>
const hook = (name: string) => import(join(root, "scripts", "hooks", name))
const lateWords = async () => {
  const dispatch = (await hook("guards.ts")).check as (
    raw: string,
    environment: Environment,
    guards: { factory: boolean; name: string; run: () => Words }[],
    wait?: number,
  ) => Words
  const extensionsWrite = (await hook("no-extensions-write.ts")).check as (
    raw: string,
    environment: Environment,
  ) => Words
  const { pastDeadline, withDeadline } = (await hook("shell.ts")) as {
    pastDeadline: () => void
    withDeadline: <T>(budget: number, body: () => Promise<T>) => Promise<T>
  }
  const environment = { HOME: scratch, PLAYGROUND_DATA_DIR: join(scratch, "late-data") }
  const input = (command: string) =>
    JSON.stringify({ cwd: scratch, tool_input: { command }, tool_name: "Bash" })
  const waiting = Bun.spawn(
    [
      "bun",
      "-e",
      `const { input } = await import(${JSON.stringify(join(root, "scripts", "hooks", "input.ts"))}); await input("made-up", "guard", 0)`,
    ],
    { stderr: "pipe", stdin: "pipe" },
  )
  const notArrived = await new Response(waiting.stderr).text()
  waiting.stdin.end()
  return [
    notArrived,
    await dispatch(
      input("true"),
      environment,
      [{ factory: false, name: "made-up", run: () => new Promise<undefined>(() => {}) }],
      0,
    ),
    await dispatch(input("true"), environment, [
      {
        factory: false,
        name: "made-up",
        run: () => withDeadline(-1, async () => (pastDeadline(), undefined)),
      },
    ]),
    await extensionsWrite(input("x".repeat(140_000)), environment),
  ]
}

test("the words tell slow from refused, whichever way a guard ran out of time", async () => {
  const ask = (code: number, err: string) =>
    askGuards("/repo", "", fakeRun({ "guard-ask": { code, err } }).run)
  for (const words of await lateWords())
    expect(await ask(2, words!)).toEqual({ answer: "slow", words: words!.trim() })
  expect(await ask(1, "x\nerror: boom\n\nBun v1")).toEqual({
    answer: "refused",
    words: "error: boom",
  })
  expect(await ask(1, "")).toEqual({ answer: "refused", words: "exit 1" })
  expect(
    guardsRefuseLine([{ answer: "refused", name: "with no role", words: "a\n\nb" }], "/r"),
  ).toEndWith(" a b")
})

test("a folder with no bundle is asked through its source", async () => {
  const old = join(scratch, "source")
  mkdirSync(join(old, "scripts", "hooks"), { recursive: true })
  writeFileSync(
    join(old, "scripts", "hooks", "guards.ts"),
    'console.error("from the source")\nprocess.exit(2)\n',
  )
  expect(await askGuards(old, "", run)).toEqual({
    answer: "refused",
    words: "from the source",
  })
})

test("a guard out of time is asked once more: slow twice is told as slow, with no way back, and slow once passes", async () => {
  const slow = made("slow", `refuse(${JSON.stringify(LATE)})`)
  const [line] = await slow.beat()
  expect(line!.text).toBe(
    `Guards on the plain call true: slow with a role, slow with no role. ${LATE}`,
  )
  expect(slow.asked()).toHaveLength(4)
  const once = made("once", `if (first) refuse(${JSON.stringify(LATE)})\nprocess.exit(0)`)
  expect(await once.beat()).toEqual([])
  expect(once.asked()).toHaveLength(4)
})

test("a refusal beside a late guard's line is a refusal, and a run stopped at its timeout is slow", async () => {
  const mixed = made("mixed", `refuse("no-stash hook refuses\\n\\n" + ${JSON.stringify(LATE)})`)
  expect((await mixed.beat())[0]!.text).toStartWith(
    "Guards on the plain call true: refused with a role",
  )
  expect(mixed.asked()).toHaveLength(2)
  const hung = fakeRun({ "guard-ask": { code: 143 } })
  expect(await askGuards("/repo", "", hung.run)).toEqual({
    answer: "slow",
    words: "no answer in 15 s",
  })
  expect(hung.runs).toHaveLength(2)
})

test("a checkout with no guard script passes a session with no role, as its wrapper does", async () => {
  const none = join(scratch, "no-script")
  mkdirSync(none)
  expect(await askGuards(none, "", run)).toEqual({ answer: "passes" })
  expect((await askGuards(none, "worker", run)).answer).toBe("refused")
})

test("a fault in the plain call loses no line about a guard that cannot start", async () => {
  const both = made("both", 'refuse("no")')
  writeFileSync(
    join(both.at, "scripts", "factory-settings.json"),
    JSON.stringify({
      hooks: {
        PreToolUse: [
          { hooks: [{ command: wrapper("guards") }], matcher: "^Bash$" },
          { hooks: [{ command: wrapper("no-such-guard") }], matcher: "^Bash$" },
        ],
      },
    }),
  )
  // a folder where the state file goes, so writing it fails
  mkdirSync(join(both.at, "ops", "tick", "guard-ask.json"), { recursive: true })
  const sent: string[] = []
  const beat = guardProbe({
    now: new Date(),
    ops: join(both.at, "ops"),
    repo: both.at,
    run,
    send: async (_, text) => (sent.push(text), true),
  })
  await expect(beat).rejects.toThrow()
  expect(sent[0]).toStartWith("1 of 2 PreToolUse guards cannot start")
})

test("this checkout's own guards let the plain call through for both sessions", async () => {
  expect(await askGuards(root, "worker", run)).toEqual({ answer: "passes" })
  expect(await askGuards(root, "", run)).toEqual({ answer: "passes" })
}, 40_000)

test("the way back sits inside the 400 characters notify.sh keeps, under a long path", () => {
  const repo = `/Users/${"a".repeat(32)}/Desktop/playground`
  const words = "x".repeat(600)
  const line = guardsRefuseLine(
    [
      { answer: "refused", name: "with a role", words },
      { answer: "refused", name: "with no role", words },
    ],
    repo,
  )
  expect(line.slice(0, 400)).toContain(`playground update --to <version> in ${repo}.`)
  expect(line.indexOf(words)).toBe(line.lastIndexOf(words))
})

test("a checkout whose core folders hold no skill is told to ops and the dispatcher, once an hour, until a skill is back", async () => {
  const at = join(scratch, "no-skills")
  mkdirSync(join(at, "scripts"), { recursive: true })
  writeFileSync(
    join(at, "scripts", "factory-settings.json"),
    JSON.stringify({
      hooks: {
        PreToolUse: [{ hooks: [{ command: wrapper("no-playground-leak") }], matcher: "^Bash$" }],
      },
    }),
  )
  const beat = async (now: number) => {
    const sent: { text: string; to: string }[] = []
    await guardProbe({
      now: new Date(now),
      ops: join(at, "data", "ops"),
      repo: at,
      run: fakeRun({}).run,
      send: async (to, text) => {
        sent.push({ text, to })
        return true
      },
    })
    return sent
  }
  const start = Date.UTC(2026, 10, 2, 12, 0)
  const first = await beat(start)
  expect(first.map(({ to }) => to)).toEqual(["ops", "dispatcher"])
  expect(first[0]!.text).toContain("No skill name can be read")
  expect(existsSync(join(at, "data", "ops", "tick", "skill-names.json"))).toBe(true)
  expect(await beat(start + 10 * 60_000)).toEqual([])
  expect(await beat(start + 60 * 60_000)).toHaveLength(2)
  mkdirSync(join(at, "extensions", "core", "skills", "quill-mark"), { recursive: true })
  writeFileSync(join(at, "extensions", "core", "skills", "quill-mark", "SKILL.md"), "---\n")
  expect(await beat(start + 70 * 60_000)).toEqual([])
  expect(existsSync(join(at, "data", "ops", "tick", "skill-names.json"))).toBe(false)
  const shut = join(at, "data", "extensions", "acme-ext", "skills")
  mkdirSync(shut, { recursive: true })
  chmodSync(shut, 0o000)
  try {
    const told = await beat(start + 80 * 60_000)
    expect(told).toHaveLength(2)
    expect(told[0]!.text).toContain(`${join(at, "data")}/extensions cannot be opened`)
  } finally {
    chmodSync(shut, 0o700)
  }
})
