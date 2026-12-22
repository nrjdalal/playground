import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { sender } from "../../../../../packages/scripts/src/ops-wa/bridge"
import { outboxDir } from "../../../../../packages/scripts/src/ops-wa/outbound"
import { fakeSocket, OWNER, SPARE } from "./fake-socket"

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { force: true, recursive: true })
})

const BYTES = Buffer.from("made-up picture bytes")

// A sender over a fake socket in a scratch data folder with an outbox, and the socket's own chat id.
const harness = (linked = true, refuses?: string) => {
  const data = mkdtempSync(join(tmpdir(), "ops-wa-photo-"))
  dirs.push(data)
  const outbox = outboxDir(data)
  mkdirSync(outbox, { recursive: true })
  const fake = fakeSocket()
  const sock = {
    ...fake.sock,
    updateProfilePicture: async (jid: string, content: Buffer) => {
      if (refuses) throw new Error(refuses)
      return fake.sock.updateProfilePicture(jid, content)
    },
    user: linked ? fake.sock.user : null,
  }
  const send = sender({
    device: SPARE,
    dir: join(data, "whatsapp"),
    now: Date.now,
    owner: OWNER,
    sleep: async () => {},
    sock,
  })
  const file = (name: string) => {
    const path = join(outbox, name)
    writeFileSync(path, BYTES)
    return path
  }
  return { data, fake, file, outbox, send }
}

describe("ops-wa's profile photo", () => {
  test("a png in the outbox reaches updateProfilePicture once, with the socket's own id and the file's bytes, and no message goes", async () => {
    const h = harness()
    expect(await h.send.photo(h.file("me.png"))).toBe("set")
    expect(h.fake.photos).toEqual([{ content: BYTES, jid: h.fake.sock.user.id }])
    expect(h.fake.sent).toEqual([])
  })

  test("a gif, a file outside the outbox, a link out of it, a folder and a missing file are each refused, and the call is never made", async () => {
    const h = harness()
    const outside = join(h.data, "secret.png")
    writeFileSync(outside, BYTES)
    const link = join(h.outbox, "link.png")
    symlinkSync(outside, link)
    mkdirSync(join(h.outbox, "dir.png"))
    for (const path of [
      h.file("me.gif"),
      outside,
      link,
      join(h.outbox, "dir.png"),
      join(h.outbox, "gone.png"),
    ])
      await expect(h.send.photo(path)).rejects.toThrow(/^wa photo takes /)
    expect(h.fake.photos).toEqual([])
  })

  test("a jpg, a jpeg and a webp are taken", async () => {
    const h = harness()
    for (const name of ["a.jpg", "b.JPEG", "c.webp"]) await h.send.photo(h.file(name))
    expect(h.fake.photos).toHaveLength(3)
  })

  test("a socket that is not linked, and a photo WhatsApp refuses, each give one line", async () => {
    const off = harness(false)
    await expect(off.send.photo(off.file("me.png"))).rejects.toThrow("ops-wa is not linked")
    expect(off.fake.photos).toEqual([])
    const refused = harness(true, "bad-request")
    await expect(refused.send.photo(refused.file("me.png"))).rejects.toThrow(
      "WhatsApp refused the photo: bad-request",
    )
  })
})
