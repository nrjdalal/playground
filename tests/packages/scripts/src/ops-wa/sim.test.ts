import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { getSessionNames, setSessionNames } from "../../../../../packages/config/src/kinds"
import type { ChatLine } from "../../../../../packages/scripts/src/ops-wa/chat"
import { type Act, openSim } from "../../../../../packages/scripts/src/ops-wa/sim"
import { importGraph, ROOT } from "../../../../api/hono/src/import-graph"

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { force: true, recursive: true })
})

const TRY = "nobody reads the sandbox. answer a card instead, such as 1 #i1."

const NOW = Date.parse("2026-11-11T09:00:00Z")

// A fresh deck, its polls by their card's place in the deck, and act giving only the lines an act added.
const open = async () => {
  const sim = await openSim(() => NOW)
  const polls = sim.lines.flatMap((line) => (line.kind === "poll" ? [line] : []))
  const act = async (what: Act) => {
    const from = sim.lines.length
    return (await sim.act(what))?.slice(from) ?? null
  }
  const text = (start: string) =>
    sim.lines.find((line) => line.kind === "text" && line.text.startsWith(start))!
  return { act, polls, sim, text }
}
const texts = (lines: ChatLine[] | null) =>
  (lines ?? []).flatMap((line) => (line.kind === "text" ? [line.text] : []))

test("the sandbox reaches no WhatsApp client, no linked device's keys and no live ops-wa", () => {
  const { files, packages } = importGraph(join(ROOT, "packages/scripts/src/ops-wa/sim.ts"))
  expect(packages.filter((name) => /baileys|sharp/i.test(name))).toEqual([])
  expect(
    files.filter((file) =>
      /ops-wa\/(cli|life|owner-run|photo|restore|server|votes)\.ts$/.test(file),
    ),
  ).toEqual([])
  // ops-wa's own sender and bridge run here, so a card shows as it would on the phone
  expect(files).toContain("packages/scripts/src/ops-wa/bridge.ts")
})

test("the sandbox loads on a machine with no git, as the API's Docker image has none", () => {
  const home = mkdtempSync(join(tmpdir(), "ops-wa-sim-home-"))
  dirs.push(home)
  const sim = join(ROOT, "packages/scripts/src/ops-wa/sim.ts")
  const { exitCode, stderr } = Bun.spawnSync(
    [process.execPath, "--no-env-file", "-e", `await import(${JSON.stringify(sim)})`],
    { env: { HOME: home, PATH: home }, stderr: "pipe" },
  )
  expect({ exitCode, stderr: stderr.toString() }).toEqual({ exitCode: 0, stderr: "" })
})

describe("a fresh deck", () => {
  test("holds one card of each shape, each decision pinned, and the live status names the card that stays in the Inbox", async () => {
    const { polls, sim, text } = await open()
    expect(polls.map((poll) => [poll.name, poll.selectableCount])).toEqual([
      ["#i1 turn on the weekly summary?", 1],
      ["#i2 which colour for the new button?", 1],
      ["#i3 which reports do you want?", 0],
    ])
    expect(sim.lines.flatMap((line) => (line.kind === "pin" ? [line.of] : []))).toEqual(
      polls.map((poll) => poll.id),
    )
    // the draft goes as two messages, its words alone in the second
    expect(text("#i5 reply to the design thread")).toBeDefined()
    expect(text("looks good to me")).toBeDefined()
    expect(texts([text("the backup finished")])[0]).toContain("#i4 is an update: it asks nothing.")
    expect(texts([text("*Working on:*")])[0]).toEndWith("1 in the Inbox: #i6 accept a new skill")
    // the sandbox's own opening message gets no answer
    expect(texts(sim.lines)).not.toContain(TRY)
    await sim.close()
  })

  test("holds its three polls on a machine that gave its managers other names", async () => {
    const saved = getSessionNames()
    setSessionNames({
      aliases: {},
      names: { builder: "bob", dispatcher: "ann", ops: "cat", planner: "dan" },
    })
    try {
      const { polls, sim } = await open()
      expect(polls).toHaveLength(3)
      await sim.close()
    } finally {
      setSessionNames(saved)
    }
  })

  test("is the same each time, and its times never run ahead of the clock", async () => {
    const [one, two] = [await open(), await open()]
    expect(two.sim.lines.map(({ id, kind }) => [id, kind])).toEqual(
      one.sim.lines.map(({ id, kind }) => [id, kind]),
    )
    expect(one.sim.lines.every((line) => Date.parse(line.at) <= NOW)).toBe(true)
    await one.sim.close()
    await two.sim.close()
  })
})

describe("what the owner does", () => {
  test("a vote answers its card, which is then unpinned and ticked, and a second vote answers nothing", async () => {
    const { act, polls, sim } = await open()
    const vote = { kind: "vote", of: polls[0]!.id, values: ["1. yes, turn it on"] } as const
    const lines = await act({ ...vote, values: [...vote.values] })
    expect(lines!.map((line) => line.kind)).toEqual(["vote", "text", "pin", "react"])
    expect(texts(lines)).toEqual(["answered #i1: yes, turn it on."])
    expect(texts(await act({ ...vote, values: [...vote.values] }))).toEqual([
      expect.stringContaining("it is already settled"),
    ])
    await sim.close()
  })

  test("a vote of several picks settles at once, with no minute to wait", async () => {
    const { act, polls, sim } = await open()
    const lines = await act({ kind: "vote", of: polls[2]!.id, values: ["1. sales", "3. usage"] })
    expect(texts(lines)).toEqual(["answered #i3: sales · usage."])
    await sim.close()
  })

  test("a typed number and id answer a card, a quoted yes answers a yes or no, and a quoted send posts the draft", async () => {
    const { act, polls, sim, text } = await open()
    expect(texts(await act({ kind: "reply", text: "2 #i2" }))).toEqual([
      "2 #i2",
      "answered #i2: green.",
    ])
    expect(texts(await act({ kind: "reply", quote: polls[0]!.id, text: "no" }))).toEqual([
      "no",
      "answered #i1: not now.",
    ])
    expect(texts(await act({ kind: "reply", quote: text("looks good").id, text: "send" }))).toEqual(
      ["send", "sent #i5 as written."],
    )
    await sim.close()
  })

  test("a plain message gets one line back that says what to try, each time, and what it names works", async () => {
    const { act, sim } = await open()
    for (const text of ["hello", "are you there?"])
      expect(texts(await act({ kind: "reply", text }))).toEqual([text, TRY])
    expect(texts(await act({ kind: "reply", text: "1 #i1" }))).toEqual([
      "1 #i1",
      "answered #i1: yes, turn it on.",
    ])
    await sim.close()
  })

  test("a typed lgtm approves nothing: every card stays open", async () => {
    const { act, polls, sim } = await open()
    for (const text of ["lgtm", "1 lgtm"])
      expect(texts(await act({ kind: "reply", text }))).toEqual([text, TRY])
    for (const { id, values } of polls)
      expect(texts(await act({ kind: "vote", of: id, values: [values[0]!] }))).toEqual([
        expect.stringMatching(/^answered #i\d: /),
      ])
    await sim.close()
  })

  test("a message, a poll or an option the chat does not hold, or two picks on a poll of one, is null and adds no line", async () => {
    const { act, polls, sim, text } = await open()
    const before = sim.lines.length
    const one = polls[0]!
    for (const what of [
      { kind: "reply", quote: "missing", text: "hi" },
      { kind: "vote", of: "missing", values: [] },
      { kind: "vote", of: text("the backup").id, values: [] },
      { kind: "vote", of: one.id, values: ["9. nothing"] },
      { kind: "vote", of: one.id, values: [...one.values] },
    ] satisfies Act[])
      expect(await act(what)).toBeNull()
    expect(sim.lines).toHaveLength(before)
    await sim.close()
  })
})

describe("the machine around it", () => {
  test("with an ops-wa live on the machine it opens no connection to its socket and leaves its folder as it was", async () => {
    const data = mkdtempSync(join(tmpdir(), "ops-wa-sim-data-"))
    dirs.push(data)
    const live = join(data, "whatsapp")
    mkdirSync(live)
    let connections = 0
    const server = Bun.listen({
      socket: { data: () => {}, open: () => void connections++ },
      unix: join(live, "wa.sock"),
    })
    const saved = process.env.PLAYGROUND_DATA_DIR
    process.env.PLAYGROUND_DATA_DIR = data
    try {
      const { act, polls, sim } = await open()
      await act({ kind: "vote", of: polls[0]!.id, values: ["2. not now"] })
      await act({ kind: "reply", text: "hello" })
      await sim.close()
      expect(connections).toBe(0)
      expect(readdirSync(data)).toEqual(["whatsapp"])
      expect(readdirSync(live)).toEqual(["wa.sock"])
    } finally {
      if (saved === undefined) delete process.env.PLAYGROUND_DATA_DIR
      else process.env.PLAYGROUND_DATA_DIR = saved
      server.stop(true)
    }
  })

  test("close waits for the act that runs, takes none after it, and leaves no temp folder behind", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "ops-wa-sim-tmp-"))
    dirs.push(tmp)
    const saved = process.env.TMPDIR
    process.env.TMPDIR = tmp
    try {
      const { sim } = await open()
      const [made] = readdirSync(tmp)
      expect(made).toStartWith("wa-sim-")
      const running = sim.act({ kind: "reply", text: "hello" })
      const closed = sim.close()
      expect(await sim.act({ kind: "reply", text: "too late" })).toBeNull()
      expect(texts(await running)).toContain("hello")
      await closed
      expect(readdirSync(tmp)).toEqual([])
    } finally {
      if (saved === undefined) delete process.env.TMPDIR
      else process.env.TMPDIR = saved
    }
  })
})
