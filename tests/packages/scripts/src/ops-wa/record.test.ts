import { afterAll, describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { chatLineSchema } from "../../../../../api/hono/src/lib/apps/whatsapp-chat"
import { bridge, sender } from "../../../../../packages/scripts/src/ops-wa/bridge"
import {
  type ChatLine,
  QUEUE_MAX,
  writeChat,
} from "../../../../../packages/scripts/src/ops-wa/chat"
import { writeOwn } from "../../../../../packages/scripts/src/ops-wa/habits"
import { outboxDir } from "../../../../../packages/scripts/src/ops-wa/outbound"
import {
  incomingLines,
  receiptLine,
  recordLines,
  sentLines,
  voteLine,
} from "../../../../../packages/scripts/src/ops-wa/record"
import { ALERT, fakeSocket, groupJid, jid, OWNER, SPARE, STRANGER } from "./fake-socket"

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { force: true, recursive: true })
})

const START = Date.parse("2026-11-18T03:00:00Z")
const TEXT_SECRET = "a made-up sentence the log must never hold"
type Mode = "works" | "throws" | "hangs" | "slow"

// A sender and a bridge over a fake socket in a scratch folder, whose chat record writer is the test's: it keeps each line, throws, hangs or, when slow, finishes once release is called, as the mode says.
const harness = async (mode: Mode = "works") => {
  const data = mkdtempSync(join(tmpdir(), "ops-wa-rec-"))
  dirs.push(data)
  const dir = join(data, "whatsapp")
  await writeOwn(join(dir, "owner.json"), { jid: jid(OWNER), ownerAt: START - 3_600_000 })
  await writeOwn(join(dir, "alert.json"), { alertAt: START - 3_600_000, jid: jid(ALERT) })
  const fake = fakeSocket()
  let now = START
  fake.setClock(() => now)
  const lines: ChatLine[] = []
  const logs: string[] = []
  const calls = { chat: 0 }
  const relayed: string[] = []
  const late = Promise.withResolvers<void>()
  const chat = (line: ChatLine): Promise<void> => {
    calls.chat++
    if (mode === "throws")
      throw Object.assign(new Error(`could not write ${TEXT_SECRET}`), { code: "EIO" })
    if (mode === "hangs") return new Promise(() => {})
    if (mode === "slow") return late.promise.then(() => void lines.push(line))
    lines.push(line)
    return Promise.resolve()
  }
  const base = {
    alert: async () => ALERT,
    chat,
    dir,
    log: (line: string) => void logs.push(line),
    now: () => now,
    owner: OWNER,
    random: () => 0.5,
    sleep: async (ms: number) => void (now += ms),
  }
  const send = sender({ ...base, device: SPARE, sock: fake.sock })
  const watched = bridge({
    ...base,
    assistant: async () => undefined,
    busy: async () => false,
    on: async () => true,
    relay: async (_to: string, text: string) => void relayed.push(text),
    reply: async () => "sent",
    stuck: async () => null,
  })
  watched.attach(fake.sock)
  return {
    calls,
    chat,
    dir,
    fake,
    lines,
    logs,
    relayed,
    release: late.resolve,
    send,
    settle: watched.idle,
    data,
    advance: (ms: number) => void (now += ms),
  }
}

describe("what ops-wa sends to the owner is recorded where it goes out", () => {
  test("a text, a location, an edit and a delete each leave one line as Playground's", async () => {
    const h = await harness()
    await h.send("the bord is green", "reply", undefined, {})
    await h.send("the board is green", "reply", undefined, { edit: "m1" })
    await h.send("Made-up Cafe", "reply", undefined, { location: { lat: 12.5, lon: -45.25 } })
    await h.send("", "reply", undefined, { delete: "m1" })
    expect(h.lines.map((l) => [l.kind, l.from, l.id])).toEqual([
      ["text", "playground", "m1"],
      ["edit", "playground", "m2"],
      ["location", "playground", "m3"],
      ["delete", "playground", "m4"],
    ])
    expect(h.lines[0]).toMatchObject({ text: "the bord is green" })
    expect(h.lines[1]).toMatchObject({ of: "m1", text: "the board is green" })
    expect(h.lines[2]).toMatchObject({ latitude: 12.5, longitude: -45.25, name: "Made-up Cafe" })
    expect(h.lines[3]).toMatchObject({ of: "m1" })
  })

  test("a file, a poll, a reaction and a pin are lines too, the file by its kind, name and size alone", async () => {
    const h = await harness()
    const outbox = outboxDir(h.data)
    await Bun.write(join(outbox, "report.pdf"), "%PDF-1.4 made-up bytes")
    await h.send("the report", "reply", undefined, { file: join(outbox, "report.pdf") })
    await h.send.poll("#i1 ship it?", ["yes", "no"])
    await h.send.mark("m1")
    await h.send.pin("m2")
    const kinds = h.lines.map((l) => l.kind)
    expect(kinds).toEqual(["file", "poll", "react", "pin"])
    expect(h.lines[0]).toMatchObject({
      caption: "the report",
      file: { kind: "pdf", name: "report.pdf", size: 22 },
    })
    expect(JSON.stringify(h.lines[0])).not.toContain("made-up bytes")
    expect(h.lines[1]).toMatchObject({ name: "#i1 ship it?", values: ["yes", "no"] })
    expect(h.lines[2]).toMatchObject({ of: "m1", text: "✅" })
    expect(h.lines[3]).toMatchObject({ of: "m2", on: true })
  })

  test("each line reads back through the chat route's own schema", async () => {
    const h = await harness()
    await h.send("hello", "reply", undefined, {})
    await h.send.poll("#i1 ship it?", ["yes", "no"])
    await h.send.mark("m1")
    const more = [
      ...incomingLines({ conversation: "hi" }, "in1", START),
      ...incomingLines({ reactionMessage: { key: { id: "m1" }, text: "👍" } }, "in2", START),
      ...incomingLines(
        { locationMessage: { degreesLatitude: 1, degreesLongitude: 2 } },
        "in3",
        START,
      ),
      receiptLine("m1", "read", START),
      voteLine("in4", "m2", ["yes"], START),
    ]
    for (const line of [...h.lines, ...more])
      expect(chatLineSchema.safeParse(line).success, line.kind).toBe(true)
  })

  test("a send WhatsApp refused writes nothing, and the same send tried again writes one line", async () => {
    const h = await harness()
    const real = h.fake.sock.sendMessage
    h.fake.sock.sendMessage = async () => {
      throw new Error("connection closed")
    }
    await expect(h.send("hello", "reply", undefined, {})).rejects.toThrow()
    expect(h.lines).toEqual([])
    h.fake.sock.sendMessage = real
    await h.send("hello", "reply", undefined, {})
    expect(h.lines).toHaveLength(1)
  })

  test("a send to the alert number writes nothing", async () => {
    const h = await harness()
    await h.send("3 PRs merged today", "guest", undefined, {})
    expect(h.fake.sent.some((s) => s.jid === jid(ALERT))).toBe(true)
    expect(h.lines).toEqual([])
  })
})

describe("what the owner sends is recorded after the owner gate", () => {
  const owner = (
    h: Awaited<ReturnType<typeof harness>>,
    message: Record<string, unknown>,
    id = "in1",
  ) => {
    h.fake.upsert([
      {
        key: { fromMe: false, id, remoteJid: jid(OWNER) },
        message,
        messageTimestamp: START / 1000,
      },
    ])
    return h.settle()
  }

  test("a text with its quote, a photo with its caption, a location, an edit, a delete, a reaction and a pin", async () => {
    const h = await harness()
    await owner(
      h,
      {
        extendedTextMessage: {
          text: "yes",
          contextInfo: { quotedMessage: { conversation: "ship it?" }, stanzaId: "m1" },
        },
      },
      "in1",
    )
    await owner(
      h,
      { imageMessage: { caption: "the board", fileLength: 2048, mimetype: "image/png" } },
      "in2",
    )
    await owner(
      h,
      { locationMessage: { degreesLatitude: 1.5, degreesLongitude: 2.5, name: "Cafe" } },
      "in3",
    )
    await owner(
      h,
      {
        protocolMessage: {
          editedMessage: { conversation: "yes, now" },
          key: { id: "in1" },
          type: 14,
        },
      },
      "in4",
    )
    await owner(h, { protocolMessage: { key: { id: "in1" }, type: 0 } }, "in5")
    await owner(h, { reactionMessage: { key: { id: "m1" }, text: "👍" } }, "in6")
    await owner(h, { pinInChatMessage: { key: { id: "m1" }, type: 1 } }, "in7")
    expect(h.lines.map((l) => [l.kind, l.from])).toEqual([
      ["text", "owner"],
      ["file", "owner"],
      ["location", "owner"],
      ["edit", "owner"],
      ["delete", "owner"],
      ["react", "owner"],
      ["pin", "owner"],
    ])
    expect(h.lines[0]).toMatchObject({ quote: { id: "m1", text: "ship it?" }, text: "yes" })
    expect(h.lines[1]).toMatchObject({ caption: "the board", file: { kind: "image", size: 2048 } })
    for (const line of h.lines) expect(chatLineSchema.safeParse(line).success, line.kind).toBe(true)
  })

  test("the alert number, a stranger and a group write nothing", async () => {
    const h = await harness()
    for (const [from, id] of [
      [jid(ALERT), "a1"],
      [jid(STRANGER), "s1"],
      [groupJid("12345"), "g1"],
    ] as const)
      h.fake.upsert([
        { key: { fromMe: false, id, remoteJid: from }, message: { conversation: "hello" } },
      ])
    await h.settle()
    expect(h.lines).toEqual([])
  })

  test("a message that arrives twice after a reconnect is one line", async () => {
    const data = mkdtempSync(join(tmpdir(), "ops-wa-rec-"))
    dirs.push(data)
    const dir = join(data, "whatsapp")
    const writes: Promise<void>[] = []
    const chat = (line: ChatLine) => {
      const write = writeChat(dir, line)
      writes.push(write)
      return write
    }
    const fake = fakeSocket()
    const watched = bridge({
      alert: async () => ALERT,
      assistant: async () => undefined,
      busy: async () => false,
      chat,
      dir,
      log: () => {},
      now: () => START,
      on: async () => false,
      owner: OWNER,
      relay: async () => {},
      reply: async () => "sent",
      sleep: async () => {},
      stuck: async () => null,
    })
    watched.attach(fake.sock)
    const m = {
      key: { fromMe: false, id: "dup", remoteJid: jid(OWNER) },
      message: { conversation: "hi" },
    }
    fake.upsert([m])
    fake.upsert([m])
    await watched.idle()
    await Promise.all(writes)
    const written = readFileSync(join(dir, "chat.jsonl"), "utf8").split("\n").filter(Boolean)
    expect(written).toHaveLength(1)
    expect(writes).toHaveLength(2)
  })

  test("the owner's receipts on what ops-wa sent are lines, and one on the alert number's message is none", async () => {
    const h = await harness()
    await h.send("hello", "reply", undefined, {})
    await h.send("3 PRs merged today", "guest", undefined, {})
    const id = (jidOf: string) => h.fake.sent.findIndex((s) => s.jid === jidOf) + 1
    const owned = `m${id(jid(OWNER))}`
    const alerted = `m${id(jid(ALERT))}`
    for (const mid of [owned, alerted])
      h.fake.emit("messages.update", [
        {
          key: { fromMe: true, id: mid, remoteJid: jid(OWNER) },
          update: { messageTimestamp: START / 1000, status: 4 },
        },
      ])
    await h.settle()
    await Bun.sleep(20)
    const receipts = h.lines.filter((l) => l.kind === "receipt")
    expect(receipts).toHaveLength(1)
    expect(receipts[0]).toMatchObject({ of: owned, status: "read" })
  })
})

describe("a failed, hung or slow write never touches a message", () => {
  test("a write that throws leaves the send as it was, logged by kind and code with no words", async () => {
    const h = await harness("throws")
    expect(await h.send(TEXT_SECRET, "reply", undefined, {})).toBe("sent")
    await Bun.sleep(10)
    expect(h.fake.sent).toHaveLength(1)
    expect(h.logs.some((l) => l.includes("missed a text (EIO)"))).toBe(true)
    expect(h.logs.join("\n")).not.toContain(TEXT_SECRET)
  })

  test("a write that hangs delays no send and no receive", async () => {
    const h = await harness("hangs")
    expect(await h.send("hello", "reply", undefined, {})).toBe("sent")
    h.fake.upsert([
      { key: { fromMe: false, id: "in1", remoteJid: jid(OWNER) }, message: { conversation: "hi" } },
    ])
    await h.settle()
    expect(h.fake.sent).toHaveLength(1)
    expect(h.calls.chat).toBe(2)
  })

  test("a write that finishes late still leaves one line, however many times its message comes", async () => {
    const data = mkdtempSync(join(tmpdir(), "ops-wa-rec-"))
    dirs.push(data)
    const dir = join(data, "whatsapp")
    const line = {
      at: new Date(START).toISOString(),
      from: "owner" as const,
      id: "x1",
      kind: "text" as const,
      text: "hi",
    }
    const late = (l: ChatLine) => Bun.sleep(30).then(() => void l)
    const slow = writeChat(dir, line, START, async (path, text) => {
      await late(line)
      await Bun.write(path, text)
    })
    const again = writeChat(dir, line, START)
    await Promise.all([slow, again])
    const written = readFileSync(join(dir, "chat.jsonl"), "utf8").split("\n").filter(Boolean)
    expect(written).toHaveLength(1)
    const h = await harness("slow")
    await h.send("hello", "reply", undefined, {})
    expect(h.lines).toEqual([])
    h.release()
    await Bun.sleep(0)
    expect(h.lines).toHaveLength(1)
  })

  test("many messages at once while every write hangs are all handled, and the record's queue stays bounded", async () => {
    const data = mkdtempSync(join(tmpdir(), "ops-wa-rec-"))
    dirs.push(data)
    const dir = join(data, "whatsapp")
    let writes = 0
    const hang = () => {
      writes++
      return new Promise(() => {})
    }
    const refused: string[] = []
    const total = 12
    for (let i = 0; i < total; i++)
      writeChat(
        dir,
        { at: new Date(START).toISOString(), from: "owner", id: `x${i}`, kind: "text", text: "hi" },
        START,
        hang,
        5,
      ).catch((error: { code?: string }) => void refused.push(error.code ?? ""))
    await Bun.sleep(20)
    expect(refused).toEqual(Array(total - 5).fill("EQUEUE"))
    expect(writes).toBeLessThanOrEqual(1)
    expect(QUEUE_MAX).toBeGreaterThan(5)
    const h = await harness("hangs")
    for (let i = 0; i < 30; i++)
      h.fake.upsert([
        {
          key: { fromMe: false, id: `in${i}`, remoteJid: jid(OWNER) },
          message: { conversation: `m${i}` },
        },
      ])
    await h.settle()
    expect(h.calls.chat).toBe(30)
  })
})

describe("the record's lines for each kind", () => {
  test("sentLines gives a voice note one line and a content with no kind of the record's none", () => {
    expect(
      sentLines({ audio: Buffer.from("x"), mimetype: "audio/ogg", ptt: true }, "m1", START),
    ).toHaveLength(1)
    expect(sentLines({} as never, "m1", START)).toEqual([])
  })

  test("a document that is no PDF and a sticker are no line", () => {
    expect(incomingLines({ documentMessage: { mimetype: "text/csv" } }, "in1", START)).toEqual([])
    expect(incomingLines({ stickerMessage: {} }, "in1", START)).toEqual([])
  })
})

describe("an error while a line is built, or a line's gaps, never touches a message", () => {
  test("a builder that throws is logged by its code and writes nothing", () => {
    const logs: string[] = []
    expect(() =>
      recordLines({ dir: "/nowhere", log: (l) => void logs.push(l) }, () => {
        throw Object.assign(new Error(TEXT_SECRET), { code: "EBAD" })
      }),
    ).not.toThrow()
    expect(logs.join("\n")).toContain("(EBAD)")
    expect(logs.join("\n")).not.toContain(TEXT_SECRET)
  })

  test("a received message with a time that is no date is still handed on", async () => {
    const h = await harness()
    h.fake.upsert([
      {
        key: { fromMe: false, id: "in1", remoteJid: jid(OWNER) },
        message: { conversation: "still here" },
        messageTimestamp: {} as never,
      },
    ])
    await h.settle()
    expect(h.relayed.join("\n")).toContain("still here")
    expect(h.logs.some((l) => l.includes("could not build a line"))).toBe(true)
  })
})

describe("the rest of the owner's chat", () => {
  test("a reaction on the owner's message that came by its LID is a line", async () => {
    const h = await harness()
    h.fake.upsert([h.fake.message("99887766554433@lid", "via lid", { remoteJidAlt: jid(OWNER) })])
    await h.settle()
    await h.send.react("👍", { who: "owner" })
    expect(h.lines.filter((l) => l.kind === "react")).toHaveLength(1)
  })

  test("a delivered receipt on a poll and on a text are lines", async () => {
    const h = await harness()
    await h.send("hello", "reply", undefined, {})
    await h.send.poll("#i1 ship it?", ["yes", "no"])
    for (const mid of ["m1", "m2"])
      h.fake.emit("messages.update", [
        {
          key: { fromMe: true, id: mid, remoteJid: jid(OWNER) },
          update: { messageTimestamp: START / 1000, status: 3 },
        },
      ])
    await h.settle()
    await Bun.sleep(30)
    expect(
      h.lines
        .filter((l) => l.kind === "receipt")
        .map((l) => [l.of, l.status])
        .toSorted(),
    ).toEqual([
      ["m1", "delivered"],
      ["m2", "delivered"],
    ])
  })

  test("a file is named as the files route finds it: a sent photo by its outbox name, a voice note by its type", async () => {
    const h = await harness()
    const outbox = outboxDir(h.data)
    await Bun.write(join(outbox, "shot.png"), "made-up bytes")
    await h.send("the shot", "reply", undefined, { file: join(outbox, "shot.png") })
    expect(h.lines[0]).toMatchObject({ file: { kind: "image", name: "shot.png" } })
    expect(
      incomingLines(
        { audioMessage: { fileLength: 9, mimetype: "audio/ogg; codecs=opus" } },
        "in1",
        START,
      )[0],
    ).toMatchObject({ file: { name: "in1.ogg" } })
  })

  test("a reply that quotes a poll or a location keeps its quote", () => {
    const quoted = (quotedMessage: object) =>
      incomingLines(
        { extendedTextMessage: { contextInfo: { quotedMessage, stanzaId: "m1" }, text: "yes" } },
        "in1",
        START,
      )
    expect(quoted({ pollCreationMessage: { name: "ship it?" } })).toMatchObject([
      { quote: { id: "m1" } },
    ])
    expect(quoted({ locationMessage: { degreesLatitude: 1, degreesLongitude: 2 } })).toMatchObject([
      { quote: { id: "m1" } },
    ])
  })

  test("a document that is no PDF leaves its caption as a text, and a video note is a video", () => {
    expect(
      incomingLines(
        { documentMessage: { caption: "the data", mimetype: "text/csv" } },
        "in1",
        START,
      ),
    ).toMatchObject([{ kind: "text", text: "the data" }])
    expect(
      sentLines(
        {
          caption: "the data",
          document: Buffer.from("a,b"),
          fileName: "d.csv",
          mimetype: "text/csv",
        },
        "m1",
        START,
      ),
    ).toMatchObject([{ kind: "text", text: "the data" }])
    expect(
      incomingLines({ ptvMessage: { fileLength: 5, mimetype: "video/mp4" } }, "in2", START),
    ).toMatchObject([{ file: { kind: "video" }, kind: "file" }])
  })

  test("an edit inside a disappearing chat's wrapper and a quote of a captioned file are read as the bridge reads them", () => {
    expect(
      incomingLines(
        {
          protocolMessage: {
            editedMessage: { ephemeralMessage: { message: { conversation: "new words" } } },
            key: { id: "in1" },
            type: 14,
          },
        },
        "in2",
        START,
      ),
    ).toMatchObject([{ kind: "edit", text: "new words" }])
    expect(
      incomingLines(
        {
          extendedTextMessage: {
            contextInfo: {
              quotedMessage: { imageMessage: { caption: "the board" } },
              stanzaId: "m1",
            },
            text: "nice",
          },
        },
        "in3",
        START,
      ),
    ).toMatchObject([{ quote: { id: "m1", text: "the board" } }])
  })
})
