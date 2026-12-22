import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { chatOf, readChat } from "../../../../../../api/hono/src/lib/apps/whatsapp"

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

  test("any other stack reads an empty chat, never this machine's record", async () => {
    for (const source of [
      { kind: "live", rule: "own" },
      { kind: "live", rule: "live-branch" },
      { kind: "hosted" },
    ] as const) {
      expect(await readChat(undefined, source, () => dir)).toEqual({ lines: [] })
    }
  })
})
