import { afterAll, describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  CHAT_KEEP_MS,
  type ChatLine,
  chatFile,
  readChat,
  writeChat,
} from "../../../../../packages/scripts/src/ops-wa/chat"
import { importGraph, ROOT } from "../../../../api/hono/src/import-graph"

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { force: true, recursive: true })
})
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), "ops-wa-chat-"))
  dirs.push(dir)
  return dir
}

const NOW = Date.parse("2026-12-16T12:00:00.000Z")
const iso = (ms: number) => new Date(ms).toISOString()
const text = (id: string, at: number, words = "hi"): Extract<ChatLine, { kind: "text" }> => ({
  at: iso(at),
  from: "owner",
  id,
  kind: "text",
  text: words,
})
const lines = (dir: string) =>
  readFileSync(chatFile(dir), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line))

describe("the chat record", () => {
  test("keeps one line per message in chat.jsonl in ops-wa's folder, to its owner alone (mode 600)", async () => {
    const dir = scratch()
    await writeChat(dir, text("A1", NOW - 2_000), NOW)
    await writeChat(dir, text("A2", NOW - 1_000), NOW)
    expect(chatFile(dir)).toBe(join(dir, "chat.jsonl"))
    expect(lines(dir).map((line) => line.id)).toEqual(["A1", "A2"])
    expect(statSync(chatFile(dir)).mode & 0o777).toBe(0o600)
  })

  const KINDS: ChatLine[] = [
    { ...text("T1", NOW), quote: { id: "T0", text: "the quoted words" } },
    { at: iso(NOW), from: "playground", id: "E1", kind: "edit", of: "T1", text: "fixed" },
    { at: iso(NOW), from: "playground", id: "D1", kind: "delete", of: "T1" },
    {
      at: iso(NOW),
      caption: "the plan",
      file: { kind: "pdf", name: "plan.pdf", size: 2048 },
      from: "playground",
      id: "F1",
      kind: "file",
    },
    {
      at: iso(NOW),
      from: "owner",
      id: "L1",
      kind: "location",
      latitude: 28.6,
      longitude: 77.2,
      name: "home",
    },
    {
      at: iso(NOW),
      from: "playground",
      id: "P1",
      kind: "poll",
      name: "Merge it?",
      selectableCount: 1,
      values: ["Yes", "No"],
    },
    { at: iso(NOW), from: "owner", id: "V1", kind: "vote", of: "P1", values: ["Yes"] },
    { at: iso(NOW), from: "owner", id: "R1", kind: "react", of: "T1", text: "👍" },
    { at: iso(NOW), from: "playground", id: "N1", kind: "pin", of: "T1", on: true },
    { at: iso(NOW), from: "owner", id: "C1", kind: "receipt", of: "T1", status: "read" },
  ]
  test.each(KINDS.map((line): [string, ChatLine] => [line.kind, line]))(
    "keeps the %s kind as the panel's chat route reads it, field for field",
    async (_kind, line) => {
      const dir = scratch()
      await writeChat(dir, line, NOW)
      expect(lines(dir)).toEqual([line])
      expect(await readChat(dir, iso(NOW - 1), NOW)).toEqual([line])
    },
  )

  test("keeps a file by its kind, name and size, never its bytes", async () => {
    const dir = scratch()
    const bytes = "JVBERi0xLjQKJcfsj6IK"
    const line = {
      at: iso(NOW),
      file: { bytes, data: bytes, kind: "image", name: "shot.png", size: 14 },
      from: "owner",
      id: "F2",
      jpegThumbnail: bytes,
      kind: "file",
    } as unknown as ChatLine
    await writeChat(dir, line, NOW)
    expect(readFileSync(chatFile(dir), "utf8")).not.toContain(bytes)
    expect(lines(dir)).toEqual([
      {
        at: iso(NOW),
        file: { kind: "image", name: "shot.png", size: 14 },
        from: "owner",
        id: "F2",
        kind: "file",
      },
    ])
  })

  test("hides every secret shape a line holds, the owner's own words included, so no token, key or password lands in the record", async () => {
    const dir = scratch()
    // each built from parts, so this file's own text holds no token shape
    const github = `gh${"p_"}${"A".repeat(36)}`
    const anthropic = `sk-${"ant-"}${"b".repeat(24)}`
    const slack = `xo${"xb-"}${"1".repeat(12)}`
    const key = `-----BEGIN ${"PRIVATE"} KEY-----\nMIIEv\n-----END ${"PRIVATE"} KEY-----`
    await writeChat(
      dir,
      { ...text("S1", NOW, `here it is ${github}`), quote: { id: "S0", text: anthropic } },
      NOW,
    )
    await writeChat(
      dir,
      {
        at: iso(NOW),
        caption: key,
        file: { kind: "pdf", name: `${slack}.pdf`, size: 1 },
        from: "playground",
        id: "S2",
        kind: "file",
      },
      NOW,
    )
    await writeChat(
      dir,
      {
        at: iso(NOW),
        from: "playground",
        id: "S3",
        kind: "poll",
        name: "Which?",
        selectableCount: 1,
        values: [github, "No"],
      },
      NOW,
    )
    const record = readFileSync(chatFile(dir), "utf8")
    for (const secret of [github, anthropic, slack, "PRIVATE KEY"])
      expect(record).not.toContain(secret)
    expect(lines(dir)[0]).toMatchObject({
      quote: { text: "[hidden]" },
      text: "here it is [hidden]",
    })
    expect(lines(dir)[2]).toMatchObject({ values: ["[hidden]", "No"] })
  })

  test("keeps 24 hours: each write drops the lines a day old", async () => {
    const dir = scratch()
    expect(CHAT_KEEP_MS).toBe(24 * 3_600_000)
    await writeChat(dir, text("OLD", NOW - CHAT_KEEP_MS - 1, "yesterday's words"), NOW - 60_000)
    await writeChat(dir, text("EDGE", NOW - CHAT_KEEP_MS + 1_000), NOW - 60_000)
    await writeChat(dir, text("NEW", NOW), NOW)
    expect(lines(dir).map((line) => line.id)).toEqual(["EDGE", "NEW"])
    expect(readFileSync(chatFile(dir), "utf8")).not.toContain("yesterday's words")
  })

  test("two writes at once both land", async () => {
    const dir = scratch()
    await Promise.all(
      Array.from({ length: 20 }, (_, i) => writeChat(dir, text(`M${i}`, NOW - 20 + i), NOW)),
    )
    expect(
      lines(dir)
        .map((line) => line.id)
        .toSorted(),
    ).toEqual(Array.from({ length: 20 }, (_, i) => `M${i}`).toSorted())
  })
})

describe("readChat", () => {
  test("gives each line after since, oldest first", async () => {
    const dir = scratch()
    await writeChat(dir, text("B1", NOW - 3_000), NOW)
    await writeChat(dir, text("B3", NOW - 1_000), NOW)
    await writeChat(dir, text("B2", NOW - 2_000), NOW)
    expect((await readChat(dir, iso(NOW - 3_000), NOW)).map((line) => line.id)).toEqual([
      "B2",
      "B3",
    ])
    expect((await readChat(dir, iso(NOW - 10_000), NOW)).map((line) => line.id)).toEqual([
      "B1",
      "B2",
      "B3",
    ])
    expect(await readChat(dir, iso(NOW), NOW)).toEqual([])
  })

  test("leaves out a line a day old, though the file still holds it until the next write", async () => {
    const dir = scratch()
    await writeChat(dir, text("STALE", NOW - CHAT_KEEP_MS - 1), NOW - 60_000)
    await writeChat(dir, text("FRESH", NOW - 1_000), NOW - 60_000)
    expect(lines(dir).map((line) => line.id)).toEqual(["STALE", "FRESH"])
    expect((await readChat(dir, iso(0), NOW)).map((line) => line.id)).toEqual(["FRESH"])
  })

  test("reads none from a folder with no record", async () => {
    expect(await readChat(scratch(), iso(NOW - CHAT_KEEP_MS), NOW)).toEqual([])
  })

  test("skips a line it cannot parse, so one torn line never hides the chat", async () => {
    const dir = scratch()
    writeFileSync(
      join(dir, "chat.jsonl"),
      `${JSON.stringify(text("G1", NOW - 2_000))}\n{"at":"2026-12\n${JSON.stringify(text("G2", NOW - 1_000))}\n`,
      { mode: 0o600 },
    )
    expect((await readChat(dir, iso(NOW - 10_000), NOW)).map((line) => line.id)).toEqual([
      "G1",
      "G2",
    ])
  })
})

test("chat.ts imports no WhatsApp client code, so a reader of the record can reach no send", () => {
  const { files, packages } = importGraph(join(ROOT, "packages/scripts/src/ops-wa/chat.ts"))
  expect(packages.filter((name) => /baileys/i.test(name))).toEqual([])
  expect(
    files.filter((file) =>
      /ops-wa\/(bridge|cli|outbound|server|votes|media|cards|drafts)\.ts$/.test(file),
    ),
  ).toEqual([])
})
