import { describe, expect, test } from "bun:test"
import { mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  checkQueueHints,
  QUEUED_HINTS,
  unknownHints,
} from "../../../../../../api/hono/src/lib/dashboard/queue-hints"

const bytes = (text: string) => new TextEncoder().encode(text)
const NOW = "Press up to edit queued messages, Enter to send them now"

describe("unknownHints", () => {
  test("a binary holding only known hints, quoted as a script bundle holds them, has none unknown", () => {
    const bin = bytes([...QUEUED_HINTS].map((hint) => `x="${hint}";`).join("\0"))
    expect(unknownHints(bin)).toEqual({ found: QUEUED_HINTS.size, unknown: [] })
  })

  // Claude Code 2.1.341's binary runs its one hint straight into the next string, with no quote between
  test("a known hint run into the next string, as 2.1.341's binary holds it, is known", () => {
    expect(unknownHints(bytes(`\0${NOW}tengu_saved_model\0`))).toEqual({ found: 1, unknown: [] })
  })

  // the PG-3701 refusal: 2.1.341's hint against the set as it stood before it
  test("the 2.1.341 hint against the set before it is unknown, named by its text", () => {
    const before = new Set([...QUEUED_HINTS].filter((hint) => hint !== NOW))
    expect(unknownHints(bytes(`\0${NOW}"`), before)).toEqual({ found: 1, unknown: [NOW] })
  })

  test("a known hint carried on with more words, or a hint of new words, is unknown", () => {
    expect(unknownHints(bytes('"Press up to edit queued messages, Enter to go"')).unknown).toEqual([
      "Press up to edit queued messages, Enter to go",
    ])
    expect(unknownHints(bytes('"Press up to pick a queued message"')).unknown).toEqual([
      "Press up to pick a queued message",
    ])
  })

  // 2.1.300 to 2.1.337 follow each string with the next entry's header byte, then \0: "…immediately:\0" and "…them now \0"
  test("a known hint followed by a string table's header byte and \\0, as 2.1.300 to 2.1.337 hold it, is known", () => {
    const bin = bytes(`\0${NOW}:\0Press up to edit queued messages \0`)
    expect(unknownHints(bin)).toEqual({ found: 2, unknown: [] })
  })

  test('a "Press up to" string with no queue in it is no queue hint', () => {
    const bin = bytes(`\0Your message "hi" was taken back. Press up to find its text.\0${NOW}\0`)
    expect(unknownHints(bin)).toEqual({ found: 1, unknown: [] })
  })

  // the string table keeps a string holding a character past Latin-1 as UTF-16LE
  test("a hint stored as UTF-16LE is read too", () => {
    const wide = Buffer.from(
      `Press up to edit queued messages … Enter to send them now\0`,
      "utf16le",
    )
    const bin = Buffer.concat([Buffer.from(`\0Press up to edit queued messages\0`, "latin1"), wide])
    expect(unknownHints(bin)).toEqual({
      found: 2,
      unknown: ["Press up to edit queued messages … Enter to send them now"],
    })
  })

  test("a binary with no queue hint finds none", () => {
    expect(unknownHints(bytes("claude"))).toEqual({ found: 0, unknown: [] })
  })
})

describe("checkQueueHints", () => {
  test("no claude installed passes and says so", async () => {
    const result = await checkQueueHints(null)
    expect(result.ok).toBe(true)
    expect(result.message).toContain("no claude")
  })

  test("a binary is read from its path: all known passes, an unknown one or none fails", async () => {
    const dir = await mkdtemp(join(tmpdir(), "queue-hints-"))
    const write = async (name: string, text: string) => {
      const path = join(dir, name)
      await writeFile(path, text)
      return path
    }
    expect((await checkQueueHints(await write("known", `"${NOW}"`))).ok).toBe(true)
    const unknown = await checkQueueHints(
      await write("unknown", '"Press up to pick a queued message"'),
    )
    expect(unknown.ok).toBe(false)
    expect(unknown.message).toContain("Press up to pick a queued message")
    const none = await checkQueueHints(await write("none", "#!/bin/sh"))
    expect(none.ok).toBe(false)
    expect(none.message).toContain("no queue hint")
  })
})
