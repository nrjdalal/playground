import { afterAll, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"

import { syncExtensions } from "../../../../../packages/scripts/src/ops-ext-sync/sync"
import type { Run } from "../../../../../packages/scripts/src/ops-tick/tick"
import { bridge, sender } from "../../../../../packages/scripts/src/ops-wa/bridge"
import { ownerSteps } from "../../../../../packages/scripts/src/ops-wa/owner-run"
import { serve, socketPath } from "../../../../../packages/scripts/src/ops-wa/server"
import {
  applyOwnerSetting,
  CONFIRM_MS,
  ownerResets,
  ownerSettings,
  type SettingSetIo,
} from "../../../../../packages/scripts/src/ops-wa/setting-set"
import { writeFiles } from "../../../../../packages/settings/src/folder"
import { scratchEnv } from "../../../../scratch-env"
import { ALERT, fakeSocket, jid, OWNER, SPARE, STRANGER } from "./fake-socket"

const ME = "made-up-me"
process.env.PLAYGROUND_LOGIN = ME

// a unix socket's path must stay short, so each data folder is under /tmp
const made: string[] = []
afterAll(() => {
  for (const dir of made) rmSync(dir, { force: true, recursive: true })
})

const START = Date.parse("2026-11-11T03:00:00Z")
const HOUR = 3_600_000
const HERE = "spark-a"
const PEERS = "PLAYGROUND_PEERS=spark-b=you@10.0.0.2\nPLAYGROUND_PEER_KEY=/made-up/key\n"
const SYNCED = `${ME} synced with ${ME}/playground-${ME} at abc1234\n`
const CLONED = `login ${ME}\n${ME}/playground-${ME} is private\ncloned ${ME}/playground-${ME} into /x\n`
const FOUND = `{\n  "exists": true,\n  "login": "${ME}"\n}\n`

type Ran = { code: number; out: string }

// ops-wa on one fake socket, as cli.ts wires it: the real sender, bridge and settings over a runner that only records each argv, the owner having written first, which opens the chat.
const opsWa = async (answer: (argv: string[]) => Promise<Ran> | Ran = usual) => {
  const data = mkdtempSync("/tmp/wa-step-")
  made.push(data)
  const dir = join(data, "whatsapp")
  mkdirSync(dir, { recursive: true })
  let now = START
  const env = { text: PEERS }
  const quiet = { on: false }
  const calls: string[][] = []
  const logged: string[] = []
  const relayed: string[] = []
  const fake = fakeSocket()
  fake.setClock(() => now)
  const send = sender({
    alert: async () => ALERT,
    device: SPARE,
    dir,
    now: () => now,
    owner: OWNER,
    quiet: async () => (quiet.on ? { end: 23, start: 0, zone: "UTC" } : undefined),
    random: () => 0.5,
    sleep: async (ms) => void (now += ms),
    sock: fake.sock,
  })
  const run: Run = async (argv) => {
    calls.push(argv)
    return answer(argv)
  }
  const io: SettingSetIo = {
    apply: (key, value, id, proposed) => applyOwnerSetting(data, key, value, id, proposed),
    dir,
    log: (line) => void logged.push(line),
    now: () => now,
    question: send.card,
    repeat: send.result,
    resets: ownerResets(data),
    steps: ownerSteps({
      data,
      envText: async () => env.text,
      here: HERE,
      home: "/made-up",
      run,
      tell: send.result,
    }),
    tell: (line) => send.out(line, "reply").then((out) => out.ids),
  }
  const settings = ownerSettings(io)
  const w = bridge({
    alert: async () => ALERT,
    assistant: async () => undefined,
    busy: async () => false,
    confirm: settings.confirm,
    dir,
    log: () => {},
    now: () => now,
    on: async () => true,
    owner: OWNER,
    relay: async (_: string, text: string) => void relayed.push(text),
    reply: async () => "sent",
    sleep: async () => {},
    stuck: async () => null,
  })
  w.attach(fake.sock)
  // each started run told to the owner and its line's id kept, which a run the test holds open waits for in its own finish
  const held = { on: false }
  const settled = async () => {
    const told = async () =>
      (
        (await Bun.file(join(dir, "ran.json"))
          .json()
          .catch(() => ({ ran: [] }))) as { ran: string[] }
      ).ran.length
    const started = () => logged.filter((line) => line.includes(" starts on ")).length
    const end = Date.now() + 5000
    while (!held.on && (await told()) < started()) {
      if (Date.now() > end) throw new Error("a run ended with no line in ran.json")
      await Bun.sleep(1)
    }
  }
  let n = 0
  // typed a second after the last thing that happened
  const says = async (text: string, quoting?: string, from = OWNER) => {
    const id = `in${++n}`
    now += 1000
    fake.upsert([
      quoting
        ? {
            ...fake.message(jid(from), "", { id }),
            message: { extendedTextMessage: { contextInfo: { stanzaId: quoting }, text } },
          }
        : fake.message(jid(from), text, { id }),
    ])
    await w.idle()
    await settled()
  }
  await says("hi")
  const words = () => fake.sent.map((sent) => sent.content.text)
  return {
    advance: (ms: number) => (now += ms),
    calls,
    data,
    dir,
    env,
    held,
    // the runs, the dry runs left out
    runs: () => calls.filter((argv) => !argv.includes("--dry-run")),
    last: () => `m${fake.sent.length}`,
    logged,
    quiet,
    // a second ops-wa over the same folder, as a restart starts one
    restarted: () => ownerSettings(io),
    reached: (text: string) => relayed.some((line) => line.includes(`reads: ${text}`)),
    says,
    send,
    settings,
    settled,
    words,
  }
}
const usual = (argv: string[]): Ran => ({
  code: 0,
  out: argv.includes("--dry-run") ? FOUND : argv.includes("sync") ? SYNCED : CLONED,
})
const remote = (argv: string[]) => argv[0] === "ssh"

describe("the question", () => {
  test.each([
    [
      "ext-init",
      undefined,
      "run ext init on spark-a? it copies your private settings repo there. Reply yes or no",
    ],
    [
      "ext-init",
      "spark-b",
      "run ext init on spark-b? it copies your private settings repo there. Reply yes or no",
    ],
    [
      "ext-sync",
      undefined,
      "run ext sync on spark-a? it syncs your settings with your private repo. Reply yes or no",
    ],
    [
      "ext-sync",
      "spark-b",
      "run ext sync on spark-a, then on spark-b? it syncs your settings on both with your private repo. Reply yes or no",
    ],
  ])(
    "%s on %s names the step, the machine and the effect, and runs nothing yet",
    async (step, on, text) => {
      const o = await opsWa()
      expect(await o.settings.ownerRun(step, on)).toContain("asked the owner on WhatsApp to run")
      expect(o.words()).toEqual([text])
      expect(o.runs()).toEqual([])
    },
  )

  test.each([
    [
      "an unknown step",
      "ext-put",
      undefined,
      "no step ext-put: owner-run runs ext-init or ext-sync",
    ],
    ["a name every object has", "constructor", undefined, "no step constructor"],
    ["an unknown peer", "ext-sync", "spark-z", "PLAYGROUND_PEERS names no spark-z"],
    ["a host in place of a peer's name", "ext-sync", "you@10.0.0.2", "names no you@10.0.0.2"],
    ["an empty peer", "ext-sync", "", "--on names no machine"],
  ])("%s is refused before any question", async (_, step, on, why) => {
    const o = await opsWa()
    await expect(o.settings.ownerRun(step, on)).rejects.toThrow(why)
    expect(o.words()).toEqual([])
    expect(o.calls).toEqual([])
    expect(existsSync(join(o.dir, "confirm.json"))).toBe(false)
  })

  test("ext-init is refused when its dry run on that machine finds no repository, or fails", async () => {
    const none = await opsWa(() => ({ code: 0, out: FOUND.replace("true", "false") }))
    await expect(none.settings.ownerRun("ext-init", "spark-b")).rejects.toThrow(
      "not on GitHub for spark-b's login",
    )
    const down = await opsWa(() => ({ code: 255, out: "ssh: connect to host 10.0.0.2\n" }))
    await expect(down.settings.ownerRun("ext-init", "spark-b")).rejects.toThrow(
      "the dry run on spark-b failed (exit 255): ssh: connect to host 10.0.0.2",
    )
    for (const o of [none, down]) {
      expect(o.words()).toEqual([])
      expect(o.calls).toHaveLength(1)
      expect(o.calls[0]!.at(-1)).toBe("--dry-run")
    }
  })

  test("in quiet hours it is refused, and nothing waits", async () => {
    const o = await opsWa()
    o.quiet.on = true
    o.advance(2 * HOUR)
    await expect(o.settings.ownerRun("ext-sync")).rejects.toThrow("quiet hours")
    expect(o.words()).toEqual([])
    expect(existsSync(join(o.dir, "confirm.json"))).toBe(false)
  })

  test("one confirm waits at a time, a step's or a setting's, each refusal naming the open one", async () => {
    const o = await opsWa()
    await o.settings.ownerRun("ext-sync")
    await expect(o.settings.ownerRun("ext-init")).rejects.toThrow(
      "the question on ext sync on spark-a (a session's proposal) still waits",
    )
    await expect(o.settings.propose("wa.guestPolicy", "status only")).rejects.toThrow(
      "the question on ext sync on spark-a",
    )
    const p = await opsWa()
    await p.settings.propose("wa.guestPolicy", "status only")
    await expect(p.settings.ownerRun("ext-sync")).rejects.toThrow("the question on wa.guestPolicy")
    await p.says("yes")
    expect(p.runs()).toEqual([])
  })
})

describe("the owner's yes", () => {
  test("runs ext-init on the peer alone, by a fixed argv through ssh, and tells the result in one line", async () => {
    const o = await opsWa()
    await o.settings.ownerRun("ext-init", "spark-b")
    await o.says("1")
    expect(o.runs()).toHaveLength(1)
    const [argv] = o.runs()
    expect(argv![0]).toBe("ssh")
    expect(argv!.slice(argv!.indexOf("you@10.0.0.2"))).toEqual([
      "you@10.0.0.2",
      "env",
      'PATH="$HOME/.bun/bin:$PATH"',
      "playground",
      "ext",
      "init",
    ])
    expect(o.words().slice(1)).toEqual([
      `done: ext init on spark-b (exit 0): cloned ${ME}/playground-${ME} into /x`,
    ])
    expect(o.logged).toEqual([
      "ops-wa: ext init on spark-b starts on the owner's yes to the question m1",
      `ops-wa: ${o.words()[1]}`,
    ])
    expect(o.reached("1")).toBe(false)
  })

  test("runs ext-sync of the login here, on this data folder and with no shell, then on the peer", async () => {
    const o = await opsWa()
    await o.settings.ownerRun("ext-sync", "spark-b")
    await o.says("yes")
    const [here, there] = o.runs()
    expect(o.runs()).toHaveLength(2)
    expect(here!.slice(0, 4)).toEqual([
      "env",
      `PLAYGROUND_DATA_DIR=${o.data}`,
      process.execPath,
      "--no-env-file",
    ])
    expect(here!.at(4)).toEndWith("packages/scripts/src/playground/cli.ts")
    expect(existsSync(here!.at(4)!)).toBe(true)
    expect(here!.slice(5)).toEqual(["ext", "sync", ME])
    expect(there!.slice(-4)).toEqual(["playground", "ext", "sync", ME])
    expect(o.words()[1]).toBe(
      `done: ext sync on spark-a (exit 0): ${SYNCED.trim()}, then on spark-b (exit 0): ${SYNCED.trim()}`,
    )
  })

  test("a sync that fails here stops before the peer, and the line says so", async () => {
    const o = await opsWa((argv) =>
      remote(argv) ? usual(argv) : { code: 1, out: "ext sync: made-up: git push failed\n" },
    )
    await o.settings.ownerRun("ext-sync", "spark-b")
    await o.says("yes")
    expect(o.runs()).toHaveLength(1)
    expect(remote(o.runs()[0]!)).toBe(false)
    expect(o.words()[1]).toBe(
      "ext sync did not finish on spark-a (exit 1): ext sync: made-up: git push failed. it did not run on spark-b",
    )
  })

  test("a sync that fails on the peer says it ran here", async () => {
    const o = await opsWa((argv) =>
      remote(argv) ? { code: 255, out: "ssh: timed out\n" } : usual(argv),
    )
    await o.settings.ownerRun("ext-sync", "spark-b")
    await o.says("yes")
    expect(o.words()[1]).toBe(
      `ext sync did not finish on spark-b (exit 255): ssh: timed out. it ran on spark-a (exit 0): ${SYNCED.trim()}`,
    )
  })

  // ext sync's own words, from the code that prints them, so a change there fails here
  const synced = async (gh: (data: string) => Ran) => {
    const data = mkdtempSync("/tmp/wa-step-sync-")
    made.push(data)
    writeFiles(data, ME, new Map([["docs/notes.md", "a made-up note\n"]]), {
      author: "owner",
      reason: "a made-up note",
    })
    const bare = join(data, "bare.git")
    Bun.spawnSync(["git", "init", "-q", "--bare", "-b", "main", bare])
    const run: Run = async (argv) => (argv[0] === "gh" ? gh(bare) : { code: 0, out: "" })
    return `${(await syncExtensions({ data, only: ME, run })).join("\n")}\n`
  }

  test("a sync that leaves the scope on this machine exits 0 and is not called done, where one that pushed is", async () => {
    const local = await synced(() => ({
      code: 1,
      out: "GraphQL: Could not resolve to a Repository with the name 'made-up'. (repository)\n",
    }))
    expect(local).toContain("stays on this machine")
    const o = await opsWa(() => ({ code: 0, out: local }))
    await o.settings.ownerRun("ext-sync", "spark-b")
    await o.says("yes")
    expect(o.runs()).toHaveLength(1)
    expect(o.words()[1]).toStartWith(
      `ext sync did not finish on spark-a (exit 0): ${ME} stays on this machine`,
    )
    const pushed = await synced((bare) => ({ code: 0, out: `PRIVATE ${bare}\n` }))
    const p = await opsWa(() => ({ code: 0, out: pushed }))
    await p.settings.ownerRun("ext-sync")
    await p.says("yes")
    expect(p.words()[1]).toStartWith("done: ext sync on spark-a (exit 0): ")
  })

  test("a peer taken off the list after the question runs nowhere", async () => {
    const o = await opsWa()
    await o.settings.ownerRun("ext-init", "spark-b")
    o.env.text = "PLAYGROUND_PEERS=spark-c=you@10.0.0.3\n"
    await o.says("yes")
    expect(o.runs()).toEqual([])
    expect(o.words()[1]).toBe("ext init on spark-b failed: PLAYGROUND_PEERS names no spark-b")
  })

  test("a second yes, and one after a restart, run nothing more, since the confirm is cleared before the run starts", async () => {
    const waited: string[] = []
    const end = Promise.withResolvers<Ran>()
    const o = await opsWa(() => {
      waited.push(readFileSync(join(o.dir, "confirm.json"), "utf8"))
      return end.promise
    })
    await o.settings.ownerRun("ext-sync")
    const question = o.last()
    o.held.on = true
    await o.says("yes")
    expect(waited).toEqual(["{}"])
    await o.says("yes", question)
    const after = o.restarted()
    expect(await after.confirm("yes", undefined, { quoted: question })).toBe(false)
    expect(await after.confirm("yes", undefined, { typed: Number.MAX_SAFE_INTEGER })).toBe(false)
    expect(o.runs()).toHaveLength(1)
    end.resolve({ code: 0, out: SYNCED })
    o.held.on = false
    await o.settled()
    await o.says("yes", question)
    expect(o.runs()).toHaveLength(1)
  })
})

describe("what is no yes to the question", () => {
  test("a no runs nothing and says so", async () => {
    const o = await opsWa()
    await o.settings.ownerRun("ext-init", "spark-b")
    await o.says("no")
    expect(o.words()[1]).toBe("did not run ext init on spark-b.")
    await o.says("yes")
    expect(o.runs()).toEqual([])
  })

  test("a yes after 10 minutes runs nothing, plain or quoting the question", async () => {
    for (const quotes of [false, true]) {
      const o = await opsWa()
      await o.settings.ownerRun("ext-sync")
      o.advance(CONFIRM_MS)
      await o.says("yes", quotes ? "m1" : undefined)
      expect(o.runs()).toEqual([])
      expect(o.reached("yes")).toBe(true)
    }
  })

  test("a yes that quotes another message runs nothing and goes on, and the question still waits", async () => {
    const o = await opsWa()
    await o.send("shall I go ahead?", "reply")
    const other = o.last()
    await o.settings.ownerRun("ext-sync")
    const question = o.last()
    await o.says("yes", other)
    expect(o.runs()).toEqual([])
    expect(o.reached("yes")).toBe(true)
    await o.says("yes", question)
    expect(o.runs()).toHaveLength(1)
  })

  test("a plain yes after another message went out runs nothing", async () => {
    const o = await opsWa()
    await o.settings.ownerRun("ext-sync")
    await o.send("shall I go ahead?", "reply")
    await o.says("yes")
    expect(o.runs()).toEqual([])
  })

  test("a yes from the second number or a stranger runs nothing, even quoting the question", async () => {
    const o = await opsWa()
    await o.settings.ownerRun("ext-sync")
    for (const from of [ALERT, STRANGER]) {
      await o.says("yes", undefined, from)
      await o.says("yes", "m1", from)
    }
    expect(o.runs()).toEqual([])
    await o.says("yes")
    expect(o.runs()).toHaveLength(1)
  })

  test("a reaction runs nothing and asks for a yes", async () => {
    const o = await opsWa()
    await o.settings.ownerRun("ext-sync")
    await o.settings.confirm("", "👍")
    expect(o.runs()).toEqual([])
    expect(o.words()[1]).toBe("not run: reply yes to run ext sync on spark-a")
  })
})

describe("while a step runs", () => {
  // a sync whose end the test holds, and the owner's yes to it given
  const running = async () => {
    const end = Promise.withResolvers<Ran>()
    const o = await opsWa((argv) => (argv.includes("sync") ? end.promise : usual(argv)))
    await o.settings.ownerRun("ext-sync")
    o.held.on = true
    await o.says("yes")
    expect(o.runs()).toHaveLength(1)
    const finish = async () => {
      end.resolve({ code: 0, out: SYNCED })
      o.held.on = false
      await o.settled()
      expect(o.words().at(-1)).toStartWith("done: ext sync")
    }
    return { finish, o }
  }

  test("the owner's next message goes on to the dispatcher at once", async () => {
    const { finish, o } = await running()
    await o.says("what is the status?")
    expect(o.reached("what is the status?")).toBe(true)
    await finish()
  })

  test("its result line is no other message to a proposal that went out meanwhile, so a plain yes still settles it", async () => {
    const { finish, o } = await running()
    await o.settings.ownerRun("ext-init", "spark-b")
    await finish()
    await o.says("yes")
    expect(o.runs()).toHaveLength(2)
  })

  test("a yes that quotes the result line settles no proposal", async () => {
    const { finish, o } = await running()
    await o.settings.ownerRun("ext-init", "spark-b")
    await finish()
    await o.says("yes", o.last())
    expect(o.runs()).toHaveLength(1)
    expect(o.reached("yes")).toBe(true)
  })

  test("its result line is no answer to a message the owner sent meanwhile", async () => {
    const { finish, o } = await running()
    const sends = () =>
      (JSON.parse(readFileSync(join(o.dir, "sends.json"), "utf8")) as { sends: number[] }).sends
    const before = sends()
    await o.says("what is the status?")
    await finish()
    expect(sends()).toEqual(before)
  })
})

describe("playground owner-run", () => {
  const CLI = join(import.meta.dir, "../../../../../packages/scripts/src/playground/cli.ts")
  const cli = async (data: string, words: string[]) => {
    const child = Bun.spawn([process.execPath, "--no-env-file", CLI, "owner-run", ...words], {
      env: scratchEnv(data, { PLAYGROUND_DATA_DIR: data }),
      stderr: "pipe",
      stdout: "pipe",
    })
    const [out, err] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ])
    return { code: await child.exited, err, out }
  }
  // ops-wa's socket in the data folder, taking owner-run's request alone
  const served = async (ownerRun: (step: string, on?: string) => Promise<string>, data: string) => {
    const none = undefined
    return serve(socketPath(data), async () => "sent", none, none, none, none, none, ownerRun)
  }

  test("asks through ops-wa's socket and runs nothing itself", async () => {
    const o = await opsWa()
    const server = await served(o.settings.ownerRun, o.data)
    try {
      const asked = await cli(o.data, ["ext-sync", "--on", "spark-b"])
      expect(asked.err).toBe("")
      expect(asked.code).toBe(0)
      expect(asked.out).toContain(
        "asked the owner on WhatsApp to run ext sync on spark-a, then on spark-b",
      )
      const refused = await cli(o.data, ["ext-put"])
      expect(refused.code).toBe(1)
      expect(refused.err).toContain("no step ext-put")
    } finally {
      server.stop(true)
    }
    expect(o.words()).toHaveLength(1)
    expect(o.runs()).toEqual([])
  })

  test.each([
    [[]],
    [["ext-sync", "spark-b"]],
    [["ext-sync", "--on"]],
    [["ext-sync", "--on", "spark-b", "more"]],
    [["ext-sync", "--on", "spark-b", "--on", "spark-c"]],
    [["ext-init", "--yes"]],
    [["ext-init", "--host", "you@10.0.0.2"]],
  ])("%j is refused with its usage, before ops-wa is asked", async (words) => {
    const o = await opsWa()
    const asked: string[] = []
    const server = await served(async (step) => (asked.push(step), "asked"), o.data)
    try {
      const { code, err } = await cli(o.data, words)
      expect(code).toBe(2)
      expect(err).toContain("usage: playground owner-run ext-init|ext-sync [--on <peer>]")
    } finally {
      server.stop(true)
    }
    expect(asked).toEqual([])
  })

  test("with ops-wa down it refuses", async () => {
    const o = await opsWa()
    const { code, err } = await cli(o.data, ["ext-sync"])
    expect(code).toBe(1)
    expect(err).toContain("ops-wa is not running")
  })

  test("a request whose peer is no text is refused, never read as this machine", async () => {
    const o = await opsWa()
    const server = await served(o.settings.ownerRun, o.data)
    const answer = Promise.withResolvers<string>()
    try {
      await Bun.connect({
        socket: {
          data: (_, chunk) => answer.resolve(chunk.toString()),
          open: (socket) =>
            void socket.write('{"ownerRun":{"step":"ext-sync","on":["spark-b"]}}\n'),
        },
        unix: socketPath(o.data),
      })
      expect(await answer.promise).toContain("refusal")
    } finally {
      server.stop(true)
    }
    expect(o.words()).toEqual([])
  })
})
