import { afterAll, describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"

import { CARVE_OUTS } from "../../../../../packages/safe-delete/src"
import {
  extensionOf,
  hearer,
  keep,
  mediaAddress,
  mediaDir,
  modelPath,
  NOTE_MINUTES,
  noteHearer,
  type Run,
  stdoutRun,
  transcriber,
  within,
} from "../../../../../packages/scripts/src/ops-wa/media"

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { force: true, recursive: true })
})
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), "ops-wa-media-"))
  dirs.push(dir)
  return dir
}

describe("where a photo or voice note is kept", () => {
  test("beside whatsapp/, never inside it, so the dispatcher opens the path", () => {
    expect(mediaDir("/data")).toBe("/data/wa/media")
    expect(modelPath("/data")).toBe("/data/wa/whisper-model.bin")
  })

  test.each([
    ["image/jpeg", "jpg"],
    ["image/png", "png"],
    ["audio/ogg; codecs=opus", "ogg"],
    [undefined, "bin"],
    ["application/x-made-up", "bin"],
  ])("%s is kept as .%s", (mime, extension) => {
    expect(extensionOf(mime)).toBe(extension)
  })

  test.each([
    ["application/pdf", "Report.PDF", "pdf"],
    ["application/x-made-up", "plan.docx", "docx"],
    ["application/pdf", "no extension", "pdf"],
    [undefined, "no extension", "bin"],
  ])(
    "%s named %s is kept as .%s: the name's own extension wins, lowercased",
    (mime, name, extension) => {
      expect(extensionOf(mime, name)).toBe(extension)
    },
  )

  test("each one is a new file, mode 600, in a folder of mode 700", async () => {
    const dir = join(scratch(), "wa", "media")
    const at = Date.parse("2026-11-11T19:00:00Z")
    const a = await keep(dir, at, "image/jpeg", new TextEncoder().encode("one"))
    const b = await keep(dir, at, "image/jpeg", new TextEncoder().encode("two"))
    expect(a).not.toBe(b)
    expect(a).toStartWith(join(dir, "2026-11-11T19-00-00-000Z-"))
    expect(await Bun.file(a).text()).toBe("one")
    expect(statSync(a).mode & 0o777).toBe(0o600)
    expect(statSync(dir).mode & 0o777).toBe(0o700)
  })

  test("each name, and its transcription's wav, is one the nightly clean may move", async () => {
    const dir = join(scratch(), "wa", "media")
    const { folder, name } = CARVE_OUTS["wa-media"]!
    expect(mediaDir("/data")).toBe(join("/data", folder))
    for (const [mime, given] of [
      ["audio/ogg; codecs=opus", undefined],
      [undefined, "made up.DOCX"],
      [undefined, undefined],
    ]) {
      const path = await keep(dir, Date.now(), mime, new Uint8Array(1), given)
      expect(basename(path)).toMatch(name!)
      expect(`${basename(path)}.wav`).toMatch(name!)
    }
  })
})

describe("reading a voice note on this Mac", () => {
  const MODEL = "/data/wa/whisper-model.bin"
  const fake = (codes: { ffmpeg?: number; whisper?: number } = {}, words = " ship it \n") => {
    const argvs: string[][] = []
    const run: Run = async (argv) => {
      argvs.push(argv)
      if (argv[0] === "ffmpeg") {
        await Bun.write(argv.at(-1)!, "wav")
        return { code: codes.ffmpeg ?? 0, out: "" }
      }
      return { code: codes.whisper ?? 0, out: words }
    }
    return { argvs, run }
  }

  test.each(["ffmpeg", "whisper-cli"])(
    "with %s missing it runs nothing and the note goes on not transcribed",
    async (gone) => {
      const { argvs, run } = fake()
      const read = transcriber(
        MODEL,
        (c) => c !== gone,
        () => true,
        run,
      )
      expect(await read("/x/note.ogg")).toBeUndefined()
      expect(argvs).toEqual([])
    },
  )

  test("with no model it runs nothing", async () => {
    const { argvs, run } = fake()
    expect(
      await transcriber(
        MODEL,
        () => true,
        () => false,
        run,
      )("/x/note.ogg"),
    ).toBeUndefined()
    expect(argvs).toEqual([])
  })

  test("ffmpeg makes a 16 kHz wav, whisper-cli reads it with the model, and the wav is removed", async () => {
    const note = join(scratch(), "note.ogg")
    const { argvs, run } = fake()
    expect(
      await transcriber(
        MODEL,
        () => true,
        () => true,
        run,
      )(note),
    ).toBe("ship it")
    expect(argvs).toEqual([
      [
        "ffmpeg",
        "-nostdin",
        "-loglevel",
        "error",
        "-y",
        "-i",
        note,
        "-ar",
        "16000",
        "-ac",
        "1",
        `${note}.wav`,
      ],
      ["whisper-cli", "-m", MODEL, "-l", "auto", "-nt", "-np", "-f", `${note}.wav`],
    ])
    expect(existsSync(`${note}.wav`)).toBe(false)
  })

  test.each([
    ["ffmpeg fails", { ffmpeg: 1 }, "words"],
    ["whisper-cli fails", { whisper: 1 }, "words"],
    ["whisper-cli hears nothing", {}, "  \n"],
  ])("%s: the note goes on not transcribed", async (_, codes, words) => {
    const note = join(scratch(), "note.ogg")
    const { run } = fake(codes, words)
    expect(
      await transcriber(
        MODEL,
        () => true,
        () => true,
        run,
      )(note),
    ).toBeUndefined()
    expect(existsSync(`${note}.wav`)).toBe(false)
  })
})

describe("reading a group's voice note (PG-4851)", () => {
  const yes = () => true
  test.each([
    ["audio/ogg", "ogg"],
    ["audio/mp4", "mp4"],
    ["audio/mpeg", "mp3"],
  ])("%s is read as %s alone, from its own file, for 10 minutes of sound", async (type, format) => {
    const note = join(scratch(), "note.bin")
    const argvs: string[][] = []
    const limits: number[] = []
    const hear = noteHearer("/m.bin", yes, yes, (ms) => async (argv) => {
      limits.push(ms)
      argvs.push(argv)
      if (argv[0] === "ffmpeg") {
        await Bun.write(argv.at(-1)!, "wav")
        await Bun.sleep(20)
      }
      return { code: 0, out: " ship it \n" }
    })
    expect(await hear(note, type, 5_000)).toEqual({ stops: false, words: "ship it" })
    expect(argvs[0]!.slice(5, -1)).toEqual(
      ["-protocol_whitelist", "file", "-f", format, "-i", note]
        .concat(["-t", String(NOTE_MINUTES * 60)])
        .concat(["-ar", "16000", "-ac", "1"]),
    )
    // one limit over both runs
    expect(limits[0]).toBeLessThanOrEqual(5_000)
    expect(limits[1]).toBeLessThanOrEqual(limits[0]! - 15)
    expect(existsSync(`${note}.wav`)).toBe(false)
  })

  test("with its time used up, a run still has a limit", async () => {
    const limits: number[] = []
    const hear = noteHearer("/m.bin", yes, yes, (ms) => async () => {
      limits.push(ms)
      return { code: 1, out: "" }
    })
    expect(await hear(join(scratch(), "n"), "audio/ogg", -5)).toBeUndefined()
    expect(limits).toEqual([1])
  })

  test.each([
    [32_000, true],
    [31_999, false],
  ])("a wav of %i bytes at a limit of 1 second: it stops there %p", async (size, stops) => {
    const hear = hearer("/m.bin", yes, yes, async (argv) => {
      if (argv[0] === "ffmpeg") writeFileSync(argv.at(-1)!, new Uint8Array(size))
      return { code: 0, out: "words" }
    })
    const note = join(scratch(), "n")
    expect(await hear(note, { format: "ogg", seconds: 1 })).toEqual({ stops, words: "words" })
    expect(await hear(note)).toEqual({ stops: false, words: "words" })
  })
})

describe("a file's address (PG-4808)", () => {
  const HOST = "https://media-abc1.cdn.whatsapp.net"
  const withPart = (part: { password?: string; username?: string }) =>
    Object.assign(new URL("https://mmg.whatsapp.net/x"), part).href
  test("the path field goes on the address's own host, or on WhatsApp's first one", () => {
    expect(mediaAddress({ directPath: "/v/t62/a?oh=1", url: `${HOST}/v/t62/b` })).toBe(
      `${HOST}/v/t62/a?oh=1`,
    )
    expect(mediaAddress({ url: `${HOST}/v/t62/b` })).toBe(`${HOST}/v/t62/b`)
    for (const url of [undefined, "", "https://web.example.com/b", "no address"])
      expect(mediaAddress({ directPath: "/v/a", url })).toBe("https://mmg.whatsapp.net/v/a")
    expect(mediaAddress({ url: "https://whatsapp.net/b" })).toBe("https://whatsapp.net/b")
  })

  test.each([
    "http://127.0.0.1:4000/x",
    "https://127.0.0.1/x",
    "http://mmg.whatsapp.net/x",
    "https://mmg.whatsapp.net:8080/x",
    withPart({ username: "made" }),
    withPart({ password: "up" }),
    "https://whatsapp.net.example.com/x",
    "https://examplewhatsapp.net/x",
    "https://example.com/mmg.whatsapp.net",
    "https://example.com\\.whatsapp.net/x",
    "file:///mmg.whatsapp.net/x",
  ])("%s is no address of a file", (url) => {
    expect(mediaAddress({ url })).toBeUndefined()
  })

  test.each(["@example.com/x", ".example.com/x", ":8080/x", ":up@example.com/x", "x/y"])(
    "the path field %s is not used: the address alone counts",
    (directPath) => {
      expect(mediaAddress({ directPath })).toBeUndefined()
      expect(mediaAddress({ directPath, url: `${HOST}/b` })).toBe(`${HOST}/b`)
    },
  )

  test("a path with two slashes, a backslash or a line break stays on the host", () => {
    for (const directPath of ["//example.com/x", "/\\example.com/x", "/\n/example.com/x"])
      expect(new URL(mediaAddress({ directPath })!).hostname).toBe("mmg.whatsapp.net")
  })

  test("no part and no word is no address", () => {
    for (const part of [undefined, null, {}, { directPath: 5, url: {} }])
      expect(mediaAddress(part)).toBeUndefined()
  })
})

describe("a download's time limit", () => {
  test("one that ends in time gives its bytes, and one that fails gives its own error", async () => {
    expect(await within(10_000, Promise.resolve("bytes"))).toBe("bytes")
    await expect(within(10_000, Promise.reject(new Error("media gone")))).rejects.toThrow(
      "media gone",
    )
  })

  test("one that never ends fails at the limit, so the next message is not held back", async () => {
    await expect(within(20, new Promise(() => {}))).rejects.toThrow("took over 0.02 s")
  })
})

describe("whisper-cli's run", () => {
  test("keeps stdout's words alone, so the model-load log whisper-cli writes to stderr never reaches the note's line", async () => {
    const heard = await stdoutRun(10_000)([
      "sh",
      "-c",
      "echo 'whisper_init_from_file: loading model' >&2; printf ' ship it'; echo 'system_info: n_threads = 4' >&2",
    ])
    expect(heard).toEqual({ code: 0, out: " ship it" })
  })

  test("one that ignores a plain stop is killed at its limit", async () => {
    const heard = await stdoutRun(50)(["sh", "-c", "trap '' TERM; while :; do :; done"])
    expect(heard.code).not.toBe(0)
  })
})
