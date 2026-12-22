import { afterAll, describe, expect, test } from "bun:test"
import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  chatOf,
  openRecord,
  readChat,
  readChatFile,
} from "../../../../../../api/hono/src/lib/apps/whatsapp"

const dir = mkdtempSync(join(tmpdir(), "whatsapp-"))
afterAll(() => rmSync(dir, { force: true, recursive: true }))

const line = (id: string, at: string) =>
  JSON.stringify({ at, from: "playground", id, kind: "text", text: `words ${id}` })

const record = [
  line("b", "2026-01-01T10:02:00.000Z"),
  "not json",
  JSON.stringify({ at: "2026-01-01T10:03:00.000Z", from: "playground", id: "x", kind: "send" }),
  JSON.stringify({
    at: "2026-01-01T10:04:00.000Z",
    file: { bytes: "AAAA", kind: "image", name: "a.png", size: 3 },
    from: "owner",
    id: "f",
    kind: "file",
  }),
  "",
  line("a", "2026-01-01T10:01:00.000Z"),
].join("\n")

describe("chatOf", () => {
  test("reads each line oldest first, leaving out a line that does not read as one", () => {
    expect(chatOf(record).map((each) => each.id)).toEqual(["a", "b", "f"])
  })

  test("a file keeps its kind, name and size, never its bytes", () => {
    expect(chatOf(record).at(-1)).toEqual({
      at: "2026-01-01T10:04:00.000Z",
      file: { kind: "image", name: "a.png", size: 3 },
      from: "owner",
      id: "f",
      kind: "file",
    })
  })

  test("since keeps the lines after it", () => {
    expect(chatOf(record, "2026-01-01T10:01:00.000Z").map((each) => each.id)).toEqual(["b", "f"])
  })
})

describe("readChat", () => {
  mkdirSync(join(dir, "whatsapp"), { recursive: true })
  writeFileSync(join(dir, "whatsapp", "chat.jsonl"), record)
  const fixture = { file: null, kind: "fixture", rule: "test" } as const

  test("a fixture stack reads its fixture's record", async () => {
    expect((await readChat(undefined, fixture, () => dir)).lines).toHaveLength(3)
  })

  test("a fixture with no record reads an empty chat", async () => {
    expect(await readChat(undefined, fixture, () => join(dir, "none"))).toEqual({ lines: [] })
  })

  test("a hosted or refused stack reads an empty chat, never this machine's record", async () => {
    for (const source of [{ kind: "hosted" }, { kind: "refused", reason: "test" }] as const) {
      expect(await readChat(undefined, source, () => dir)).toEqual({ lines: [] })
    }
  })
})

// A scratch data folder standing in for this machine's: ops-wa's record in whatsapp/, its files in wa/media and wa/outbox, every line and byte made up here.
const scratch = () => {
  const data = mkdtempSync(join(tmpdir(), "whatsapp-live-"))
  dirs.push(data)
  mkdirSync(join(data, "whatsapp"), { mode: 0o700 })
  return data
}
const dirs: string[] = []
afterAll(() => {
  for (const each of dirs) rmSync(each, { force: true, recursive: true })
})

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
const recordOf = (data: string) => join(data, "whatsapp", "chat.jsonl")
const live = { kind: "live", rule: "own" } as const

describe("readChat on a stack that reads this machine", () => {
  const writeRecord = (data: string, mode = 0o600) => {
    writeFileSync(
      recordOf(data),
      [
        line("new", ago(1)),
        line("old", ago(2)),
        JSON.stringify({ at: ago(3), from: "playground", id: "odd", kind: "send" }),
        line("stale", ago(25 * 60)),
      ].join("\n"),
    )
    chmodSync(recordOf(data), mode)
  }

  test("reads ops-wa's record through its reader: the last day's lines, oldest first, each on the route's schema", async () => {
    const data = scratch()
    writeRecord(data)
    const { lines } = await readChat(undefined, live, () => data)
    expect(lines.map((each) => each.id)).toEqual(["old", "new"])
    expect((await readChat(ago(1.5), live, () => data)).lines.map((each) => each.id)).toEqual([
      "new",
    ])
  })

  test("a missing record reads as no chat yet", async () => {
    expect(await readChat(undefined, live, scratch)).toEqual({ lines: [] })
  })

  const refusedBy = async (data: string, read = openRecord()) => {
    const error = await readChat(undefined, live, () => data, read).catch((caught) => caught)
    expect(error?.status).toBe(409)
    expect(String(error?.message)).not.toContain("words")
  }

  test("a record that is a symlink is refused, whatever it points at", async () => {
    const data = scratch()
    const real = join(data, "elsewhere.jsonl")
    writeFileSync(real, line("x", ago(1)), { mode: 0o600 })
    symlinkSync(real, recordOf(data))
    await refusedBy(data)
  })

  test("a record that is a FIFO is refused at once, never waiting on a writer", async () => {
    const data = scratch()
    expect(Bun.spawnSync(["mkfifo", "-m", "600", recordOf(data)]).exitCode).toBe(0)
    await refusedBy(data)
  })

  test("a record wider than mode 600 is refused", async () => {
    const data = scratch()
    writeRecord(data, 0o644)
    await refusedBy(data)
  })

  test("a record another user owns is refused", async () => {
    const data = scratch()
    writeRecord(data)
    await refusedBy(data, openRecord((process.getuid?.() ?? 0) + 1))
  })

  test("a record with a second link is refused", async () => {
    const data = scratch()
    writeRecord(data)
    linkSync(recordOf(data), join(data, "copy.jsonl"))
    await refusedBy(data)
  })
})

describe("readChatFile", () => {
  const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
  const PDF = new TextEncoder().encode("%PDF-1.7 made up")
  const withFiles = () => {
    const data = scratch()
    for (const folder of ["media", "outbox"])
      mkdirSync(join(data, "wa", folder), { mode: 0o700, recursive: true })
    chmodSync(join(data, "wa"), 0o700)
    writeFileSync(join(data, "wa", "media", "photo.png"), PNG, { mode: 0o600 })
    writeFileSync(join(data, "wa", "outbox", "report.pdf"), PDF, { mode: 0o600 })
    return data
  }

  test("serves an image from the media folder and a PDF from the outbox, typed by their bytes", async () => {
    const data = withFiles()
    expect(await readChatFile("photo.png", live, () => data)).toEqual({
      bytes: PNG,
      type: "image/png",
    })
    expect((await readChatFile("report.pdf", live, () => data))?.type).toBe("application/pdf")
    expect(
      (await readChatFile("photo.png", { file: null, kind: "fixture", rule: "test" }, () => data))
        ?.type,
    ).toBe("image/png")
  })

  test("serves a name a session gave its outbox file: spaces, brackets, accents and a leading underscore", async () => {
    const data = withFiles()
    for (const name of ["Q3 report (1).pdf", "café.pdf", "_draft.pdf"]) {
      writeFileSync(join(data, "wa", "outbox", name), PDF, { mode: 0o600 })
      expect((await readChatFile(name, live, () => data))?.type, name).toBe("application/pdf")
    }
  })

  test("refuses a name that is no bare image or PDF name, or reaches outside the two folders", async () => {
    const data = withFiles()
    writeFileSync(join(data, "wa", "note.png"), PNG, { mode: 0o600 })
    writeFileSync(join(data, "wa", "media", "page.svg"), "<svg/>", { mode: 0o600 })
    writeFileSync(join(data, "whatsapp", "inside.png"), PNG, { mode: 0o600 })
    for (const name of [
      "../note.png",
      "page.svg",
      ".png",
      "missing.png",
      "../../whatsapp/inside.png",
      "a/b.png",
    ]) {
      expect(await readChatFile(name, live, () => data), name).toBeNull()
    }
  })

  test("refuses a file whose bytes are no image or PDF, whatever its name says", async () => {
    const data = withFiles()
    writeFileSync(join(data, "wa", "media", "fake.png"), "<script>alert(1)</script>", {
      mode: 0o600,
    })
    expect(await readChatFile("fake.png", live, () => data)).toBeNull()
  })

  test("refuses a symlink, a second link and another user's file", async () => {
    const data = withFiles()
    symlinkSync(join(data, "wa", "media", "photo.png"), join(data, "wa", "media", "link.png"))
    linkSync(join(data, "wa", "outbox", "report.pdf"), join(data, "wa", "outbox", "twice.pdf"))
    expect(await readChatFile("link.png", live, () => data)).toBeNull()
    expect(await readChatFile("twice.pdf", live, () => data)).toBeNull()
    expect(
      await readChatFile("photo.png", live, () => data, (process.getuid?.() ?? 0) + 1),
    ).toBeNull()
  })

  test("a hosted or refused stack serves no file", async () => {
    const data = withFiles()
    for (const source of [{ kind: "hosted" }, { kind: "refused", reason: "test" }] as const) {
      expect(await readChatFile("photo.png", source, () => data)).toBeNull()
    }
  })
})
