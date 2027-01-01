import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { liveSock, sender } from "../../../../../packages/scripts/src/ops-wa/bridge"
import { typingMs } from "../../../../../packages/scripts/src/ops-wa/habits"
import { outboxDir } from "../../../../../packages/scripts/src/ops-wa/outbound"
import { readPhoto } from "../../../../../packages/scripts/src/ops-wa/photo"
import { UNKNOWN } from "../../../../../packages/scripts/src/ops-wa/shared-group"
import { fakeSocket, groupJid, jid, OWNER, SPARE, STRANGER } from "./fake-socket"

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { force: true, recursive: true })
})

const DAY = 24 * 3_600_000
const START = Date.parse("2026-11-11T03:00:00Z")
const GROUP = groupJid("120363000000000001")
const OTHER = groupJid("120363000000000002")
const LID = "99000000000001@lid"
const ONE = "ops-wa sees no group that holds its own number and the owner's"

// A sender over a fake socket in a scratch data folder, in the one group given, its send or its picture call failing when told to.
const harness = (members: { id: string; phoneNumber?: string }[] = [{ id: jid(OWNER) }]) => {
  const data = mkdtempSync(join(tmpdir(), "ops-wa-group-"))
  dirs.push(data)
  const outbox = outboxDir(data)
  mkdirSync(outbox, { recursive: true })
  const fake = fakeSocket()
  fake.groups[GROUP] = { id: GROUP, participants: [{ id: jid(SPARE) }, ...members] }
  const fails: { groups?: unknown; photo?: unknown; text?: unknown } = {}
  const slept: number[] = []
  let now = START
  const send = sender({
    device: SPARE,
    dir: join(data, "whatsapp"),
    now: () => now,
    owner: OWNER,
    photo: readPhoto,
    random: () => 0.5,
    sleep: async (ms) => void slept.push(ms),
    sock: {
      ...fake.sock,
      groupFetchAllParticipating: async () => {
        if (fails.groups) throw fails.groups
        return fake.sock.groupFetchAllParticipating()
      },
      sendMessage: async (to, content) => {
        const sent = await fake.sock.sendMessage(to, content as never)
        if (fails.text) throw fails.text
        return sent
      },
      updateProfilePicture: async (to, content) => {
        if (fails.photo) throw fails.photo
        return fake.sock.updateProfilePicture(to, content)
      },
    },
  })
  const picture = join(outbox, "group.png")
  writeFileSync(picture, "made-up picture bytes")
  return { data, fails, fake, picture, send, slept, wait: (ms: number) => (now += ms) }
}

describe("a text for the one shared group (PG-4810)", () => {
  test("goes once, to that group, and prints its id and nothing of the group", async () => {
    const h = harness()
    expect(await h.send.groupText("the receipts are in")).toEqual({
      ids: ["m1"],
      said: "sent to the group",
    })
    expect(h.fake.sent.map(({ content, jid: to }) => ({ text: content.text, to }))).toEqual([
      { text: "the receipts are in", to: GROUP },
    ])
  })

  test("the owner's number beside a LID counts", async () => {
    const h = harness([{ id: LID, phoneNumber: jid(OWNER) }])
    await h.send.groupText("hello")
    expect(h.fake.sent[0]!.jid).toBe(GROUP)
  })

  test("a second group without the owner changes nothing", async () => {
    const h = harness()
    h.fake.groups[OTHER] = { id: OTHER, participants: [{ id: jid(SPARE) }, { id: jid(STRANGER) }] }
    await h.send.groupText("hello")
    expect(h.fake.sent[0]!.jid).toBe(GROUP)
  })

  test.each([
    ["no member with the owner's number", [{ id: jid(STRANGER) }]],
    ["a member whose number ends in the owner's", [{ id: jid("+4415550100001") }]],
    ["a member list with no numbers", [{ id: LID }]],
    ["the owner's digits as a LID", [{ id: "15550100001@lid" }]],
  ])("%s: nothing goes", async (_, members) => {
    const h = harness(members)
    await expect(h.send.groupText("hello")).rejects.toThrow(ONE)
    await expect(h.send.groupPhoto(h.picture)).rejects.toThrow(ONE)
    expect([h.fake.sent, h.fake.photos]).toEqual([[], []])
  })

  test("no group, and two that fit: nothing goes", async () => {
    const none = harness()
    delete none.fake.groups[GROUP]
    await expect(none.send.groupText("hello")).rejects.toThrow(ONE)
    const two = harness()
    two.fake.groups[OTHER] = { id: OTHER, participants: [{ id: jid(OWNER) }] }
    await expect(two.send.groupText("hello")).rejects.toThrow("more than one group")
    await expect(two.send.groupPhoto(two.picture)).rejects.toThrow("more than one group")
    expect([none.fake.sent, two.fake.sent, two.fake.photos]).toEqual([[], [], []])
  })

  test("the same words go again only after 24 hours, and other words go at once", async () => {
    const h = harness()
    await h.send.groupText("hello")
    await expect(h.send.groupText("hello")).rejects.toThrow("these words went to the group")
    await h.send.groupText("hello again")
    await expect(h.send.groupText("hello")).rejects.toThrow("these words went to the group")
    h.wait(DAY)
    await h.send.groupText("hello")
    expect(h.fake.sent.map(({ content }) => content.text)).toEqual([
      "hello",
      "hello again",
      "hello",
    ])
  })

  test("two calls at once with the same words post once", async () => {
    const h = harness()
    const both = await Promise.allSettled([h.send.groupText("hello"), h.send.groupText("hello")])
    expect(both.map(({ status }) => status)).toEqual(["fulfilled", "rejected"])
    expect(h.fake.sent).toHaveLength(1)
  })

  test("waits a typist's time first, and goes exactly as written", async () => {
    const h = harness()
    await h.send.groupText("**bold** ".repeat(10).trim())
    expect(h.slept).toEqual([typingMs(89, () => 0.5)])
    expect(h.fake.sent[0]!.content.text).toBe("**bold** ".repeat(10).trim())
  })

  test("no list of groups: nothing goes, in one line of ours, and the words can go later", async () => {
    const h = harness()
    h.fails.groups = new Error(`Connection Closed at ${GROUP}`)
    const line = new Error("WhatsApp gave no list of groups, so nothing went")
    await expect(h.send.groupText("hello")).rejects.toThrow(line)
    await expect(h.send.groupPhoto(h.picture)).rejects.toThrow(line)
    h.fails.groups = undefined
    await h.send.groupText("hello")
    expect(h.fake.sent).toHaveLength(1)
  })

  test("a lost answer says what is known, and a second call posts nothing", async () => {
    const h = harness()
    h.fails.text = new Error(`Timed Out at ${GROUP}`)
    await expect(h.send.groupText("hello")).rejects.toThrow(new Error(UNKNOWN))
    h.fails.text = undefined
    await expect(h.send.groupText("hello")).rejects.toThrow("or may have")
    expect(h.fake.sent).toHaveLength(1)
  })

  test("a list of sent texts that does not read sends nothing, and stays as it is", async () => {
    const h = harness()
    await h.send.groupText("hello")
    const list = join(h.data, "whatsapp", "group-texts.json")
    writeFileSync(list, '{"texts":{"cut')
    await expect(h.send.groupText("hello")).rejects.toThrow("so it sends nothing")
    expect(readFileSync(list, "utf8")).toBe('{"texts":{"cut')
    expect(h.fake.sent).toHaveLength(1)
  })

  test("the words are kept as a hash alone", async () => {
    const h = harness()
    await h.send.groupText("the receipts are in")
    const dir = join(h.data, "whatsapp")
    expect(readFileSync(join(dir, "group-texts.json"), "utf8")).toMatch(/[0-9a-f]{64}/)
    for (const file of readdirSync(dir))
      expect(readFileSync(join(dir, file), "utf8")).not.toContain("receipts")
  })

  test("a token and a text over 3,500 characters do not go, and can go once they are fixed", async () => {
    const h = harness()
    await expect(h.send.groupText(`ghp_${"a".repeat(36)}`)).rejects.toThrow("never goes over")
    await expect(h.send.groupText("x".repeat(3501))).rejects.toThrow("3500 characters at most")
    await h.send.groupText("x".repeat(3500))
    expect(h.fake.sent).toHaveLength(1)
  })
})

describe("the shared group's picture (PG-4810)", () => {
  test("is set on the group, never on ops-wa's own number", async () => {
    const h = harness()
    expect(await h.send.groupPhoto(h.picture)).toBe("set for the group")
    expect(h.fake.photos.map((p) => p.jid)).toEqual([GROUP])
  })

  test("a file outside the outbox is refused", async () => {
    const h = harness()
    const outside = join(h.data, "group.png")
    writeFileSync(outside, "made-up")
    await expect(h.send.groupPhoto(outside)).rejects.toThrow(/^wa photo takes /)
    expect(h.fake.photos).toEqual([])
  })

  test.each([
    [401, "lets only an admin"],
    [403, "lets only an admin"],
    [406, "refused the picture (code 406)"],
    [{ stack: "x" }, "the picture may be set: look at the group"],
  ])("WhatsApp's answer %j gives one line, with nothing of the group", async (data, line) => {
    const h = harness()
    h.fails.photo = Object.assign(new Error(`failed at ${GROUP}`), { data })
    const said = await h.send.groupPhoto(h.picture).catch((error: Error) => error.message)
    expect(said).toContain(line)
    expect(said).not.toContain(GROUP)
    expect(said).not.toContain("\n")
  })
})

test("the live socket asks the current one for its groups, and refuses while none is", async () => {
  const fake = fakeSocket()
  let current: typeof fake.sock | undefined
  const live = liveSock(() => current)
  expect(() => live.groupFetchAllParticipating()).toThrow("not connected")
  current = fake.sock
  expect(await live.groupFetchAllParticipating()).toEqual({})
})
