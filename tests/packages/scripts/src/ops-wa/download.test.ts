import { afterEach, describe, expect, test } from "bun:test"
import { createCipheriv, hkdfSync, randomBytes } from "node:crypto"

import { fileOfMessage } from "../../../../../packages/scripts/src/ops-wa/download"
import { capped } from "../../../../../packages/scripts/src/ops-wa/media"

const real = globalThis.fetch
afterEach(() => void (globalThis.fetch = real))

// a made-up file as WhatsApp's servers hold it, and each address asked for
const served = (type: "Document" | "Image", words: string) => {
  const mediaKey = randomBytes(32)
  const keys = Buffer.from(hkdfSync("sha256", mediaKey, "", `WhatsApp ${type} Keys`, 112))
  const aes = createCipheriv("aes-256-cbc", keys.subarray(16, 48), keys.subarray(0, 16))
  const body = Buffer.concat([aes.update(words), aes.final(), Buffer.alloc(10)])
  const asked: string[] = []
  globalThis.fetch = Object.assign(
    async (url: unknown) => {
      asked.push(String(url))
      return new Response(body)
    },
    { preconnect: real.preconnect },
  )
  return { asked, mediaKey }
}
const url = "https://media-abc1.cdn.whatsapp.net/v/b"

describe("a message's file (PG-4808)", () => {
  test("a photo from the owner and one from a group come from WhatsApp's own servers", async () => {
    const { asked, mediaKey } = served("Image", "made-up photo")
    const imageMessage = { directPath: "/v/a?oh=1", mediaKey, url }
    for (const message of [{ imageMessage }, { ephemeralMessage: { message: { imageMessage } } }])
      expect((await capped(await fileOfMessage({ message }), 100)).toString()).toBe("made-up photo")
    expect(asked).toEqual(Array(2).fill("https://media-abc1.cdn.whatsapp.net/v/a?oh=1"))
  })

  test("a PDF with its path field alone on WhatsApp's own servers comes by that", async () => {
    const { asked, mediaKey } = served("Document", "%PDF-1.7 made up")
    const documentMessage = { directPath: "/v/a", mediaKey, url: "https://web.example.com/b" }
    const message = { documentWithCaptionMessage: { message: { documentMessage } } }
    expect((await capped(await fileOfMessage({ message }), 100)).toString()).toStartWith("%PDF-")
    expect(asked).toEqual(["https://mmg.whatsapp.net/v/a"])
  })

  test("a photo whose path field is not used comes by its address", async () => {
    const { asked, mediaKey } = served("Image", "made-up photo")
    const message = { imageMessage: { directPath: "@example.com/x", mediaKey, url } }
    expect((await capped(await fileOfMessage({ message }), 100)).toString()).toBe("made-up photo")
    expect(asked).toEqual([url])
  })

  test("a message with no address on WhatsApp's own servers fetches nothing", async () => {
    const { asked, mediaKey } = served("Image", "made-up photo")
    for (const part of [
      { url: "http://127.0.0.1:4000/x" },
      { url: "https://whatsapp.net.example.com/x" },
      { directPath: "@example.com/x" },
      {},
    ])
      await expect(
        fileOfMessage({ message: { imageMessage: { mediaKey, ...part } } }),
      ).rejects.toThrow(/^the message holds no file of WhatsApp's own servers$/)
    await expect(fileOfMessage({ message: null })).rejects.toThrow("holds no file")
    expect(asked).toEqual([])
  })
})
