import { afterAll, describe, expect, test } from "bun:test"
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { alertsWait } from "../../../../../packages/scripts/src/playground/alerts-wait"
import { extraWordRefusal } from "../../../../../packages/scripts/src/playground/plan"
import {
  MAX_LINE_BYTES,
  PEER_QUEUE,
  peerLine,
  sendPeer,
} from "../../../../../packages/scripts/src/playground/send"
import { readerOf } from "../../../../../packages/scripts/src/playground/send-reader"
import { waiterPidPath } from "../../../../../packages/scripts/src/stuck-alert"
import { scratchEnv } from "../../../../scratch-env"

const dir = mkdtempSync(join(tmpdir(), "send-"))
afterAll(() => rmSync(dir, { force: true, recursive: true }))
const NOW = new Date("2026-11-16T20:00:00.123Z")
const ID = "0b8f1c9e-2d4a-4e6b-9f1a-3c5d7e9f1a2b"

describe("playground send (PG-2444)", () => {
  test("builds the line {at, from, id, text, to}, at in whole seconds and the text on one line", () => {
    expect(peerLine("probe-b", "  done:\nPR #1 merged \r\n", "probe-a", NOW, ID)).toEqual({
      at: "2026-11-16T20:00:00Z",
      from: "probe-a",
      id: ID,
      text: "done: PR #1 merged",
      to: "probe-b",
    })
  })

  test.each([
    ["Probe B", "hi", "is not a session name"],
    ["-b", "hi", "is not a session name"],
    ["probe-b", " \n ", "the text is blank"],
    ["probe-b", "x".repeat(MAX_LINE_BYTES), "over 16 KB"],
  ])("refuses to %p with text of %#: %s", (to, text, why) => {
    const line = peerLine(to, text, "probe-a", NOW, ID)
    expect("error" in line && line.error).toContain(why)
  })

  test("appends each line whole to the outbox's ops-peer.jsonl", async () => {
    const outbox = join(dir, "append")
    for (const text of ["one", "two"]) {
      const line = peerLine("probe-b", text, "probe-a", NOW, `${ID}-${text}`)
      if ("error" in line) throw new Error(line.error)
      await sendPeer(outbox, line)
    }
    const rows = readFileSync(join(outbox, PEER_QUEUE), "utf8")
      .trim()
      .split("\n")
      .map((r) => JSON.parse(r))
    expect(rows.map((r) => r.text)).toEqual(["one", "two"])
    expect(Object.keys(rows[0]!)).toEqual(["at", "from", "id", "text", "to"])
  })

  test("takes a name and some text, and refuses fewer words", () => {
    expect(extraWordRefusal(["send", "probe-b", "hi", "there"])).toBeNull()
    expect(extraWordRefusal(["send", "probe-b"])).toBe("usage: playground send <name> <text>")
    expect(extraWordRefusal(["send"])).toBe("usage: playground send <name> <text>")
  })
})

describe("alerts-wait reads a peer line (PG-2444)", () => {
  const peer = (text: string, at: string, more: Record<string, string> = {}) =>
    `${JSON.stringify({ at, from: "probe-a", id: crypto.randomUUID(), text, to: "probe-b", ...more })}\n`

  test("prints it led by [ops-peer] and its sender's name", async () => {
    const outbox = join(dir, "wait")
    const waiting = alertsWait("probe-b", outbox, 5, new Date("2026-11-16T20:00:30Z"))
    await Bun.sleep(30)
    appendFileSync(join(outbox, PEER_QUEUE), peer("PR #1 merged", "2026-11-16T20:00:00Z"))
    expect(await waiting).toBe("[ops-peer] 2026-11-16T20:00:00Z probe-a: PR #1 merged")
  })

  test("a line sent during a 10-minute drop prints once, oldest first, at any age, its at the sender's (PG-4218)", async () => {
    const outbox = join(dir, "drop")
    const file = join(outbox, PEER_QUEUE)
    await Bun.write(join(outbox, "alerts-wait", "probe-b"), JSON.stringify({ [PEER_QUEUE]: 0 }))
    await Bun.write(
      file,
      peer("too old", "2026-11-16T19:40:00Z") +
        peer("sent in the drop", "2026-11-16T19:50:00Z", { relayedAt: "2026-11-16T20:00:00Z" }),
    )
    const began = new Date("2026-11-16T20:00:05Z")
    expect(await alertsWait("probe-b", outbox, 5, began)).toBe(
      "[ops-peer] 2026-11-16T19:40:00Z probe-a: too old",
    )
    expect(await alertsWait("probe-b", outbox, 5, began)).toBe(
      "[ops-peer] 2026-11-16T19:50:00Z probe-a: sent in the drop",
    )
    const next = alertsWait("probe-b", outbox, 5, began)
    appendFileSync(file, peer("after", "2026-11-16T20:00:06Z"))
    expect(await next).toBe("[ops-peer] 2026-11-16T20:00:06Z probe-a: after")
  })
})

describe("playground send knows who reads a line (PG-4218)", () => {
  const roster = [
    { machine: "me@192.0.2.2", name: "far-worker", status: "working" },
    { machine: "me@192.0.2.2", name: "gone-worker", status: "ended" },
    { kind: "probe", name: "ssh-probe", status: "working" },
    { kind: "worker", name: "down-worker", status: "working" },
  ]
  const known = {
    drains: true,
    here: new Set(["x-reviewer"]),
    roster,
    waits: false,
    wrote: false,
  }
  const far = { ...known, drains: false }
  const other = { reader: "its alerts-wait on the other machine prints it" }
  const unsure = { reader: expect.stringContaining("this machine does not know where it runs") }

  test("where Ops' drain runs, its sweep sends to a name in the registry", () => {
    expect(readerOf("x-reviewer", known)).toEqual({
      reader: "Ops' sweep sends it to this machine's session",
    })
  })

  test("where Ops' drain runs, a live row with a machine and a live probe with none are on the other machine", () => {
    expect(readerOf("far-worker", known)).toEqual({
      reader: "its alerts-wait on me@192.0.2.2 prints it",
    })
    expect(readerOf("ssh-probe", known)).toEqual(other)
  })

  test.each([
    ["nobody-worker", "no session named nobody-worker"],
    ["down-worker", "no session named down-worker"],
    ["gone-worker", "ended"],
  ])("where Ops' drain runs, %s is refused, naming why", (name, why) => {
    expect(readerOf(name, known)).toEqual({ error: expect.stringContaining(why) })
  })

  test("where no drain has run, a peer or a new machine, an unknown name queues and one that ended is refused", () => {
    expect(readerOf("lead", far)).toEqual(unsure)
    expect(readerOf("down-worker", far)).toEqual(unsure)
    expect(readerOf("gone-worker", far)).toEqual({ error: expect.stringContaining("ended") })
  })

  test("a name that wrote from the other machine is there, on either machine", () => {
    expect(readerOf("nobody-worker", { ...known, wrote: true })).toEqual(other)
    expect(readerOf("lead", { ...far, wrote: true })).toEqual(other)
  })

  test("where Ops' drain runs, a checker with no row queues as unknown while any row names another machine, else is refused", () => {
    expect(readerOf("b7k2mq-reviewer", known)).toEqual(unsure)
    expect(readerOf("b7k2mq-tester", known)).toEqual(unsure)
    const refused = { error: expect.stringContaining("no session named b7k2mq-reviewer") }
    const alone = roster.filter((row) => !("machine" in row))
    expect(readerOf("b7k2mq-reviewer", { ...known, roster: alone })).toEqual(refused)
    const down = [...roster, { kind: "reviewer", name: "b7k2mq-reviewer", status: "working" }]
    expect(readerOf("b7k2mq-reviewer", { ...known, roster: down })).toEqual(refused)
  })

  test("where no drain has run, a name in the registry queues while its alerts-wait is live, else is refused", () => {
    expect(readerOf("x-reviewer", { ...far, waits: true })).toEqual({
      reader: "its alerts-wait on this machine prints it",
    })
    expect(readerOf("x-reviewer", far)).toEqual({
      error: expect.stringContaining("with no alerts-wait"),
    })
  })
})

describe("the playground send command on each machine (PG-4218)", () => {
  const cli = join(import.meta.dir, "../../../../../packages/scripts/src/playground/cli.ts")
  const machine = (name: string, drains: boolean, agents: object[], sessions: string[]) => {
    const home = join(dir, name)
    const outbox = join(home, "data", "ops", "outbox")
    mkdirSync(outbox, { recursive: true })
    mkdirSync(join(home, ".claude", "sessions"), { recursive: true })
    if (drains) writeFileSync(join(outbox, "cursor.json"), "{}")
    writeFileSync(join(home, "data", "roster.json"), JSON.stringify({ agents }))
    for (const [i, session] of sessions.entries())
      writeFileSync(
        join(home, ".claude", "sessions", `${i}.json`),
        JSON.stringify({ name: session, sessionId: `s${i}` }),
      )
    const queue = join(outbox, PEER_QUEUE)
    return {
      outbox,
      queued: () =>
        existsSync(queue)
          ? readFileSync(queue, "utf8")
              .trim()
              .split("\n")
              .map((l) => JSON.parse(l).to)
          : [],
      send: async (to: string) => {
        const child = Bun.spawn([process.execPath, "--no-env-file", cli, "send", to, "hi"], {
          // Ops' own config folder, which holds no session here, so each is found under ~/.claude
          env: scratchEnv(home, {
            CLAUDE_CONFIG_DIR: join(home, "ops-config"),
            PLAYGROUND_DATA_DIR: join(home, "data"),
          }),
          stderr: "pipe",
          stdout: "pipe",
        })
        const [code, err, out] = await Promise.all([
          child.exited,
          new Response(child.stderr).text(),
          new Response(child.stdout).text(),
        ])
        return { code, err, out }
      },
    }
  }

  test("a worker on the second machine reports to its lead, which nothing there names, and the line queues", async () => {
    const far = machine(
      "far",
      false,
      [{ kind: "worker", name: "far-worker", reportsTo: "lead", status: "working" }],
      ["far-worker"],
    )
    const { code, err, out } = await far.send("lead")
    expect(err).toBe("")
    expect(code).toBe(0)
    expect(out).toMatch(/^queued \S+ for lead: this machine does not know where it runs/)
    expect(far.queued()).toEqual(["lead"])
  }, 15_000)

  test("on the second machine, a session of its own is refused with no alerts-wait and queues with a live one", async () => {
    const far = machine("far-own", false, [], ["far-worker"])
    const refused = await far.send("far-worker")
    expect(refused.code).toBe(2)
    expect(refused.err).toContain("SendMessage reaches a session of this machine")
    expect(far.queued()).toEqual([])
    mkdirSync(join(far.outbox, "alerts-wait"))
    writeFileSync(waiterPidPath(far.outbox, "far-worker"), String(process.pid))
    const { code, out } = await far.send("far-worker")
    expect(code).toBe(0)
    expect(out).toContain("its alerts-wait on this machine prints it")
    expect(far.queued()).toEqual(["far-worker"])
  }, 15_000)

  test("where Ops' drain runs, a send to a live worker on the second machine queues, naming that machine", async () => {
    const main = machine(
      "main-to-far",
      true,
      [{ kind: "worker", machine: "me@192.0.2.2", name: "far-worker", status: "working" }],
      ["lead"],
    )
    const { code, out } = await main.send("far-worker")
    expect(code).toBe(0)
    expect(out).toContain("its alerts-wait on me@192.0.2.2 prints it")
    expect(main.queued()).toEqual(["far-worker"])
  }, 15_000)

  test("where Ops' drain runs, a first message to a checker on the second machine queues, and a reply to a name that wrote from there", async () => {
    const main = machine(
      "main-to-checker",
      true,
      [{ kind: "worker", machine: "me@192.0.2.2", name: "far-worker", status: "working" }],
      ["lead"],
    )
    const first = await main.send("b7k2mq-reviewer")
    expect(first.code).toBe(0)
    expect(first.out).toContain("this machine does not know where it runs")
    const wrote = {
      at: "2026-11-16T20:00:00Z",
      from: "far-runner",
      id: "1",
      text: "up",
      to: "lead",
    }
    appendFileSync(
      join(main.outbox, PEER_QUEUE),
      `${JSON.stringify({ ...wrote, relayedAt: "2026-11-16T20:00:01Z" })}\n`,
    )
    const reply = await main.send("far-runner")
    expect(reply.code).toBe(0)
    expect(reply.out).toContain("its alerts-wait on the other machine prints it")
    expect(main.queued()).toEqual(["b7k2mq-reviewer", "lead", "far-runner"])
  }, 15_000)

  test("where Ops' drain runs, a name nothing knows exits 2 and queues nothing, and a session of the registry queues", async () => {
    const main = machine("main", true, [], ["x-reviewer"])
    const refused = await main.send("nobody-worker")
    expect(refused.code).toBe(2)
    expect(refused.err).toContain("no session named nobody-worker")
    expect(main.queued()).toEqual([])
    const { code, out } = await main.send("x-reviewer")
    expect(code).toBe(0)
    expect(out).toContain("Ops' sweep sends it")
    expect(main.queued()).toEqual(["x-reviewer"])
  }, 15_000)
})
