import { afterAll, describe, expect, spyOn, test } from "bun:test"
import { createHash } from "node:crypto"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  keepMessage,
  keptFile,
  wordHashes,
  wordKey,
  wordKeyFile,
} from "../../../../../packages/scripts/src/ops-wa/alert-set"
import { bridge, type Inbox, sender } from "../../../../../packages/scripts/src/ops-wa/bridge"
import { type Card, NO_ID } from "../../../../../packages/scripts/src/ops-wa/cards"
import {
  requestOwnerRun,
  requestSettingPropose,
  requestSettingSet,
  serve,
  socketPath,
} from "../../../../../packages/scripts/src/ops-wa/server"
import {
  type Answered,
  applyOwnerSetting,
  CONFIRM_MS,
  confirm as confirmOf,
  holds,
  ownerResets,
  ownerSettings,
  settingPropose,
  settingSet,
  type SettingSetIo,
} from "../../../../../packages/scripts/src/ops-wa/setting-set"
import { type Io, runStore } from "../../../../../packages/scripts/src/playground/store"
import { guardedSetting } from "../../../../../packages/settings/src/jobs"
import { scopeDir } from "../../../../../packages/settings/src/rendered"
import { ALERT, fakeSocket, jid, OWNER, SPARE, STRANGER } from "./fake-socket"

process.env.PLAYGROUND_LOGIN = "made-up-me"

const scratch = mkdtempSync(join(tmpdir(), "ops-wa-setting-"))
// a unix socket's path must stay short, so a test that serves ops-wa's socket takes its data folder under /tmp
const short: string[] = []
afterAll(() => {
  for (const dir of [scratch, ...short]) rmSync(dir, { force: true, recursive: true })
})
let n = 0

const HOUR = 3_600_000
const START = Date.parse("2026-11-11T03:00:00Z")

// The settings CLI on a data folder of its own, as settings.test.ts runs it.
const cli = (data: string) => async (words: string[]) => {
  const out: string[] = []
  const err: string[] = []
  const io: Io = { data, out: (l) => out.push(l), stdin: async () => "", write: Bun.write }
  const code = await runStore("settings", words, io, (l) => err.push(l))
  return { code, err: err.join("\n"), out: out.join("\n") }
}

// The login scope's stored values, none before its first write.
const stored = (data: string): Record<string, unknown> => {
  const path = join(scopeDir(data, "made-up-me"), "settings.json")
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {}
}

// A data folder and ops-wa's folder in it, the setting-set io over them, each line told to the owner, and a clock a test moves.
const owned = (data = join(scratch, `data-${n++}`)) => {
  const dir = join(data, "whatsapp")
  const told: string[] = []
  const logged: string[] = []
  let now = START
  let questions = 0
  const io: SettingSetIo = {
    apply: (key: string, value: string, id: string, proposed?: boolean) =>
      applyOwnerSetting(data, key, value, id, proposed),
    dir,
    log: (line: string) => void logged.push(line),
    now: () => now,
    // a question to the owner, given the id WhatsApp gives the message it sent: q1, q2 and on
    question: async (line, keep) => {
      told.push(line)
      const id = `q${++questions}`
      await keep(id)
      return id
    },
    repeat: async (line) => (told.push(line), [`r${told.length}`]),
    resets: ownerResets(data),
    tell: async (line: string) => void told.push(line),
  }
  return { advance: (ms: number) => (now += ms), data, dir, io, logged, run: cli(data), told }
}

// the owner's answer, typed a second after now unless the test says when
const confirm = (io: SettingSetIo, text: string, reaction?: string, answered: Answered = {}) =>
  confirmOf(io, text, reaction, { typed: io.now() + 1000, ...answered })

const COMPUTER = process.platform === "darwin" ? "Mac" : "computer"

describe("the kept record", () => {
  test("keeps a hash of each word of every owner text, in an owner-only file, never the text", async () => {
    const o = owned()
    expect(await keepMessage(o.dir, "own1", "Set the theme to dark, please.", START, OWNER)).toBe(
      false,
    )
    const raw = readFileSync(keptFile(o.dir), "utf8")
    expect(raw).not.toContain("dark")
    expect(raw).not.toContain("theme")
    const { kept } = JSON.parse(raw) as { kept: { id: string; words: string[] }[] }
    expect(kept[0]!.id).toBe("own1")
    expect(kept[0]!.words).toHaveLength(6)
    expect(statSync(keptFile(o.dir)).mode & 0o777).toBe(0o600)
  })

  test("a value matches the message's words in a row, past case, quotes and stops", async () => {
    const o = owned()
    await keepMessage(o.dir, "own1", 'Reply policy: "Factory status only." thanks', START, OWNER)
    const { kept } = (await Bun.file(keptFile(o.dir)).json()) as { kept: { words: string[] }[] }
    const key = (await wordKey(o.dir))!
    expect(holds(kept[0]!.words, "factory status only", key)).toBe(true)
    expect(holds(kept[0]!.words, "status", key)).toBe(true)
    expect(holds(kept[0]!.words, "factory only", key)).toBe(false)
    expect(holds(kept[0]!.words, "  ", key)).toBe(false)
  })

  test("the word hashes are keyed by ops-wa's own random key, an owner-only file, so a plain sha256 word list matches none", async () => {
    const o = owned()
    await keepMessage(o.dir, "own1", "set the reply policy to factory status", START, OWNER)
    const key = await wordKey(o.dir)
    expect(key).toHaveLength(32)
    expect(statSync(wordKeyFile(o.dir)).mode & 0o777).toBe(0o600)
    const { kept } = (await Bun.file(keptFile(o.dir)).json()) as { kept: { words: string[] }[] }
    const plain = ["set", "the", "reply", "policy", "to", "factory", "status"].map((word) =>
      createHash("sha256").update(word).digest("hex").slice(0, 16),
    )
    expect(kept[0]!.words.filter((hash) => plain.includes(hash))).toEqual([])
    expect(wordHashes("factory status", key!)).not.toEqual(
      wordHashes("factory status", Buffer.alloc(32, 7)),
    )
    expect(wordHashes("factory status", key!)).toEqual(kept[0]!.words.slice(-2))
  })

  test("a missing or unreadable key applies no setting", async () => {
    const o = owned()
    await keepMessage(o.dir, "own1", "point the repo at made-up-me/new", START, OWNER)
    rmSync(wordKeyFile(o.dir))
    await expect(settingSet(o.io, "own1", "factory.repo", "made-up-me/new")).rejects.toThrow(
      "no word key",
    )
    writeFileSync(wordKeyFile(o.dir), "short", { mode: 0o600 })
    await expect(settingSet(o.io, "own1", "factory.repo", "made-up-me/new")).rejects.toThrow(
      "no word key",
    )
    expect(stored(o.data)["factory.repo"]).toBeUndefined()
    expect(o.told).toEqual([])
  })
})

describe("settings set from the owner's message", () => {
  test("an owner id whose message holds the value applies it, logs the id and old value, and tells the undo", async () => {
    const o = owned()
    await o.run(["set", "factory.repo", "made-up-me/old", "--reason", "made-up start"])
    await keepMessage(o.dir, "own1", "point the repo at made-up-me/new", START, OWNER)
    const said = await settingSet(o.io, "own1", "factory.repo", "made-up-me/new")
    expect(said).toContain("set factory.repo from the owner's message own1")
    expect(stored(o.data)["factory.repo"]).toBe("made-up-me/new")
    expect(o.logged).toEqual([
      "ops-wa: factory.repo set from the owner's message own1; it was made-up-me/old",
    ])
    expect(o.told).toHaveLength(1)
    expect(o.told[0]).toContain("to undo: playground settings set factory.repo")
  })

  test.each(["wa.owner", "wa.device"])(
    "%s, the number that proves the owner or the one ops-wa links as, refuses, so no message changes it",
    async (key) => {
      const o = owned()
      await keepMessage(o.dir, "own1", "my number is now +15550100999", START, OWNER)
      await expect(settingSet(o.io, "own1", key, "+15550100999")).rejects.toThrow(
        `set ${key} on this ${COMPUTER}`,
      )
      expect(stored(o.data)[key]).toBeUndefined()
      expect(o.told).toEqual([])
    },
  )

  test("a value the message does not hold refuses, and nothing is set", async () => {
    const o = owned()
    await keepMessage(o.dir, "own1", "point the repo at made-up-me/new", START, OWNER)
    await expect(settingSet(o.io, "own1", "factory.repo", "made-up-me/old")).rejects.toThrow(
      "does not hold the value",
    )
    expect(o.told).toEqual([])
  })

  test("an unknown id and one older than 24 hours refuse", async () => {
    const o = owned()
    await keepMessage(o.dir, "own1", "point the repo at made-up-me/new", START, OWNER)
    await expect(settingSet(o.io, "own9", "factory.repo", "made-up-me/new")).rejects.toThrow(
      "no message of the owner's",
    )
    o.advance(25 * HOUR)
    await expect(settingSet(o.io, "own1", "factory.repo", "made-up-me/new")).rejects.toThrow(
      "no message of the owner's",
    )
    expect(o.told).toEqual([])
  })

  test("the undo line restores the old value, and a reset when there was none", async () => {
    const o = owned()
    await o.run(["set", "factory.repo", "made-up-me/old", "--reason", "made-up start"])
    await keepMessage(o.dir, "own1", "repo made-up-me/new and the db made-up-db", START, OWNER)
    const words = (said: string) =>
      [...said.split("to undo: ")[1]!.matchAll(/'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2]!)
    const undo = words(await settingSet(o.io, "own1", "factory.repo", "made-up-me/new"))
    expect(undo.slice(0, 2)).toEqual(["playground", "settings"])
    expect((await o.run(undo.slice(2))).code).toBe(0)
    expect(stored(o.data)["factory.repo"]).toBe("made-up-me/old")
    const reset = words(await settingSet(o.io, "own1", "live.container", "made-up-db"))
    expect(reset.slice(0, 4)).toEqual(["playground", "settings", "reset", "live.container"])
    expect(stored(o.data)["live.container"]).toBe("made-up-db")
    expect((await o.run(reset.slice(2))).code).toBe(0)
    expect(stored(o.data)).not.toHaveProperty("live.container")
  })

  test("a guarded key asks the owner yes or no, and applies on a yes within 10 minutes", async () => {
    const o = owned()
    await keepMessage(o.dir, "own1", "reply policy: factory status only", START, OWNER)
    expect(guardedSetting("wa.replyPolicy")).toBe(true)
    expect(guardedSetting("jobs.ops-wa")).toBe(true)
    expect(guardedSetting("factory.repo")).toBe(false)
    const said = await settingSet(o.io, "own1", "wa.replyPolicy", "factory status only")
    expect(said).toContain("asked the owner on WhatsApp to confirm")
    expect(o.told).toEqual(["set wa.replyPolicy to factory status only? yes or no"])
    expect(stored(o.data)["wa.replyPolicy"]).toBeUndefined()
    o.advance(CONFIRM_MS - 1)
    expect(await confirm(o.io, " Yes ")).toBe(true)
    expect(stored(o.data)["wa.replyPolicy"]).toBe("factory status only")
    expect(o.told[1]).toEndWith("to undo: playground settings reset wa.replyPolicy --propose")
    expect(await confirm(o.io, "yes")).toBe(false)
  })

  test.each(["yes", "Y", "yes do it", "1", "YES."])("%s applies the waiting key", async (yes) => {
    const o = owned()
    await keepMessage(o.dir, "own1", "guest policy: status only", START, OWNER)
    await settingSet(o.io, "own1", "wa.guestPolicy", "status only")
    expect(await confirm(o.io, yes)).toBe(true)
    expect(stored(o.data)["wa.guestPolicy"]).toBe("status only")
  })

  test("a masked key's question shows its last 4 alone", async () => {
    const o = owned()
    await keepMessage(o.dir, "own1", "second number +15550100123", START, OWNER)
    await settingSet(o.io, "own1", "wa.alert", "+15550100123")
    expect(o.told).toEqual(["set wa.alert to ••••0123? yes or no"])
  })

  test("a no drops it and says so, and any other reply drops it and goes on", async () => {
    const o = owned()
    await keepMessage(o.dir, "own1", "reply policy: factory status only", START, OWNER)
    await settingSet(o.io, "own1", "wa.replyPolicy", "factory status only")
    expect(await confirm(o.io, "No")).toBe(true)
    expect(o.told[1]).toBe("left wa.replyPolicy as it was.")
    expect(await confirm(o.io, "yes")).toBe(false)
    await settingSet(o.io, "own1", "wa.replyPolicy", "factory status only")
    expect(await confirm(o.io, "what's the status?")).toBe(false)
    expect(await confirm(o.io, "yes")).toBe(false)
    expect(stored(o.data)["wa.replyPolicy"]).toBeUndefined()
  })

  test("a second guarded ask tells the owner the first no longer waits, and the yes applies the second alone", async () => {
    const o = owned()
    await keepMessage(o.dir, "own1", "reply policy: factory status only", START, OWNER)
    await keepMessage(o.dir, "own2", "guest policy: status only", START, OWNER)
    await settingSet(o.io, "own1", "wa.replyPolicy", "factory status only")
    const said = await settingSet(o.io, "own2", "wa.guestPolicy", "status only")
    expect(said).toContain(`within ${CONFIRM_MS / 60_000} minutes`)
    expect(o.told).toEqual([
      "set wa.replyPolicy to factory status only? yes or no",
      "the question on wa.replyPolicy no longer waits.",
      "set wa.guestPolicy to status only? yes or no",
    ])
    expect(await confirm(o.io, "yes")).toBe(true)
    expect(stored(o.data)["wa.replyPolicy"]).toBeUndefined()
    expect(stored(o.data)["wa.guestPolicy"]).toBe("status only")
  })

  test("silence past 10 minutes drops it, so a late yes applies nothing", async () => {
    const o = owned()
    await keepMessage(o.dir, "own1", "reply policy: factory status only", START, OWNER)
    await settingSet(o.io, "own1", "wa.replyPolicy", "factory status only")
    o.advance(CONFIRM_MS)
    expect(await confirm(o.io, "yes")).toBe(false)
    expect(stored(o.data)["wa.replyPolicy"]).toBeUndefined()
  })
})

describe("settings set --propose, a session's proposal", () => {
  test("asks the owner the key and its whole value, sets nothing yet, and his yes sets exactly that value with the question's id as its reason", async () => {
    const o = owned()
    const said = await settingPropose(o.io, "wa.replyPolicy", "factory status only")
    expect(said).toContain("asked the owner on WhatsApp to confirm wa.replyPolicy")
    expect(o.told).toEqual(["set wa.replyPolicy to factory status only? Reply yes or no"])
    expect(stored(o.data)["wa.replyPolicy"]).toBeUndefined()
    expect(await confirm(o.io, "yes")).toBe(true)
    expect(stored(o.data)["wa.replyPolicy"]).toBe("factory status only")
    expect(o.logged).toEqual([
      "ops-wa: wa.replyPolicy set on the owner's yes to the question q1; it was unset",
    ])
    expect(o.told[1]).toBe(
      "set wa.replyPolicy on your yes. to undo: playground settings reset wa.replyPolicy --propose",
    )
    expect((await o.run(["why", "wa.replyPolicy"])).out).toContain(
      "the owner's WhatsApp yes to the question q1 confirmed it",
    )
  })

  test("a masked key is refused, naming the Inbox secret ask, and the owner is asked nothing", async () => {
    const o = owned()
    await expect(settingPropose(o.io, "wa.alert", "+15550100123")).rejects.toThrow(
      "ask for it with an Inbox secret ask",
    )
    expect(o.told).toEqual([])
    expect(existsSync(join(o.dir, "confirm.json"))).toBe(false)
  })

  test.each(["wa.owner", "wa.device"])(
    "%s is refused, and the owner is asked nothing",
    async (key) => {
      const o = owned()
      await expect(settingPropose(o.io, key, "+15550100999")).rejects.toThrow(
        `set ${key} on this ${COMPUTER}`,
      )
      expect(o.told).toEqual([])
    },
  )

  test("a key no guard reads, or a value its schema refuses, is refused before the owner is asked", async () => {
    const o = owned()
    await expect(settingPropose(o.io, "factory.repo", "made-up-me/new")).rejects.toThrow(
      "no key a guard reads",
    )
    await expect(settingPropose(o.io, "glm.readOnlyLoad5", "many")).rejects.toThrow(
      "glm.readOnlyLoad5",
    )
    expect(o.told).toEqual([])
  })

  test("a second proposal is refused while one waits, naming the open one, and the yes applies the first alone", async () => {
    const o = owned()
    await settingPropose(o.io, "wa.replyPolicy", "factory status only")
    await expect(settingPropose(o.io, "wa.guestPolicy", "status only")).rejects.toThrow(
      "the question on wa.replyPolicy (a session's proposal) still waits",
    )
    expect(o.told).toEqual(["set wa.replyPolicy to factory status only? Reply yes or no"])
    expect(await confirm(o.io, "yes")).toBe(true)
    expect(stored(o.data)["wa.replyPolicy"]).toBe("factory status only")
    expect(stored(o.data)["wa.guestPolicy"]).toBeUndefined()
  })

  test("a no sets nothing and clears it, so a later yes sets nothing and a new proposal goes out", async () => {
    const o = owned()
    await settingPropose(o.io, "wa.replyPolicy", "factory status only")
    expect(await confirm(o.io, "no")).toBe(true)
    expect(o.told[1]).toBe("left wa.replyPolicy as it was.")
    expect(await confirm(o.io, "yes")).toBe(false)
    expect(stored(o.data)).toEqual({})
    await settingPropose(o.io, "wa.guestPolicy", "status only")
    expect(o.told[2]).toBe("set wa.guestPolicy to status only? Reply yes or no")
  })

  test("a yes after 10 minutes sets nothing, and the proposal no longer blocks a new one", async () => {
    const o = owned()
    await settingPropose(o.io, "wa.replyPolicy", "factory status only")
    o.advance(CONFIRM_MS)
    expect(await confirm(o.io, "yes")).toBe(false)
    expect(stored(o.data)).toEqual({})
    await settingPropose(o.io, "wa.guestPolicy", "status only")
    expect(o.told).toHaveLength(2)
  })

  test("two proposals that land together cannot both pass the one-open check", async () => {
    const o = owned()
    const both = await Promise.allSettled([
      settingPropose(o.io, "wa.replyPolicy", "factory status only"),
      settingPropose(o.io, "wa.guestPolicy", "status only"),
    ])
    expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"])
    expect(o.told).toEqual(["set wa.replyPolicy to factory status only? Reply yes or no"])
  })

  test("while either kind of confirm waits the other is refused, naming the open one, and the yes applies only the one its question named", async () => {
    const o = owned()
    await keepMessage(o.dir, "own1", "guest policy: status only", START, OWNER)
    await settingPropose(o.io, "wa.replyPolicy", "factory status only")
    await expect(settingSet(o.io, "own1", "wa.guestPolicy", "status only")).rejects.toThrow(
      "the question on wa.replyPolicy (a session's proposal) still waits",
    )
    expect(await confirm(o.io, "yes")).toBe(true)
    expect(stored(o.data)).toEqual({ "wa.replyPolicy": "factory status only" })

    const p = owned()
    await keepMessage(p.dir, "own1", "guest policy: status only", START, OWNER)
    await settingSet(p.io, "own1", "wa.guestPolicy", "status only")
    await expect(settingPropose(p.io, "wa.replyPolicy", "factory status only")).rejects.toThrow(
      "the question on wa.guestPolicy (the owner's own message) still waits",
    )
    expect(p.told).toEqual(["set wa.guestPolicy to status only? yes or no"])
    expect(await confirm(p.io, "yes")).toBe(true)
    expect(stored(p.data)).toEqual({ "wa.guestPolicy": "status only" })
  })
})

describe("ops-wa's bridge keeps a message and takes a confirm from the owner alone", () => {
  const watched = (o: ReturnType<typeof owned>, inbox?: Inbox) => {
    const fake = fakeSocket()
    fake.setClock(() => o.io.now())
    const relayed: string[] = []
    const replied: string[] = []
    const w = bridge({
      alert: async () => ALERT,
      assistant: async () => undefined,
      busy: async () => false,
      confirm: (text, reaction) => confirm(o.io, text, reaction),
      dir: o.dir,
      inbox,
      log: () => {},
      now: o.io.now,
      on: async () => true,
      owner: OWNER,
      relay: async (_: string, text: string) => void relayed.push(text),
      reply: async (line: string) => (replied.push(line), "sent"),
      sleep: async () => {},
      stuck: async () => null,
    })
    w.attach(fake.sock)
    return { fake, relayed, replied, settle: w.idle }
  }

  test("the owner's line names its id and the settings set, and the owner's yes applies the guarded key", async () => {
    const o = owned()
    const h = watched(o)
    h.fake.upsert([h.fake.message(jid(OWNER), "guest policy: status only", { id: "own1" })])
    await h.settle()
    expect(h.relayed[0]).toContain("--from-owner-msg own1")
    await settingSet(o.io, "own1", "wa.guestPolicy", "status only")
    h.fake.upsert([h.fake.message(jid(OWNER), "yes", { id: "own2" })])
    await h.settle()
    expect(stored(o.data)["wa.guestPolicy"]).toBe("status only")
    expect(h.relayed).toHaveLength(1)
  })

  // An Inbox whose one open card, #i12, went out to the owner with two rows, so a bare number goes to it.
  const cardWaits = (o: ReturnType<typeof owned>, answers: unknown[] = []): Inbox => {
    mkdirSync(o.dir, { recursive: true })
    writeFileSync(
      join(o.dir, "cards.json"),
      JSON.stringify({
        sent: {
          "12": {
            at: START,
            id: "id-12",
            rows: [
              { go: true, label: "Merge it" },
              { go: false, label: "Hold it" },
            ],
          },
        },
      }),
    )
    const card = { id: "id-12", ref: 12, status: "open" } as Card
    return {
      answer: async (id, answer) => void answers.push([id, answer]),
      open: async () => [card],
      terms: async () => undefined,
    }
  }
  const asked = async (o: ReturnType<typeof owned>, h: ReturnType<typeof watched>) => {
    h.fake.upsert([h.fake.message(jid(OWNER), "guest policy: status only", { id: "own1" })])
    await h.settle()
    await settingSet(o.io, "own1", "wa.guestPolicy", "status only")
  }

  test("a bare 1 while a card waits on its rows goes to the card, which asks for its id, and the setting still waits for a yes", async () => {
    const o = owned()
    const answers: unknown[] = []
    const h = watched(o, cardWaits(o, answers))
    await asked(o, h)
    h.fake.upsert([h.fake.message(jid(OWNER), "1", { id: "own2" })])
    await h.settle()
    expect(h.replied).toEqual([NO_ID])
    expect(answers).toEqual([])
    expect(h.relayed).toHaveLength(1)
    expect(stored(o.data)["wa.guestPolicy"]).toBeUndefined()
    h.fake.upsert([h.fake.message(jid(OWNER), "yes", { id: "own3" })])
    await h.settle()
    expect(stored(o.data)["wa.guestPolicy"]).toBe("status only")
  })

  test.each(["yes", "y", "yes do it"])(
    "%s applies the waiting setting while a card waits",
    async (yes) => {
      const o = owned()
      const h = watched(o, cardWaits(o))
      await asked(o, h)
      h.fake.upsert([h.fake.message(jid(OWNER), yes, { id: "own2" })])
      await h.settle()
      expect(stored(o.data)["wa.guestPolicy"]).toBe("status only")
    },
  )

  test("a bare 1 while no card waits applies the waiting setting", async () => {
    const o = owned()
    const h = watched(o, {
      answer: async () => undefined,
      open: async () => [],
      terms: async () => undefined,
    })
    await asked(o, h)
    h.fake.upsert([h.fake.message(jid(OWNER), "1", { id: "own2" })])
    await h.settle()
    expect(stored(o.data)["wa.guestPolicy"]).toBe("status only")
  })

  test("a photo or voice note from the owner drops the waiting setting", async () => {
    const o = owned()
    const h = watched(o)
    await asked(o, h)
    h.fake.upsert([
      {
        ...h.fake.message(jid(OWNER), "", { id: "own2" }),
        message: { imageMessage: { mimetype: "image/jpeg" } },
      },
    ])
    await h.settle()
    h.fake.upsert([h.fake.message(jid(OWNER), "yes", { id: "own3" })])
    await h.settle()
    expect(stored(o.data)["wa.guestPolicy"]).toBeUndefined()
  })

  test("a reaction from the owner, a 👍 meant as yes included, sets nothing, tells the owner to reply yes, and the setting still waits", async () => {
    const o = owned()
    const h = watched(o)
    await asked(o, h)
    const reactionMessage = {
      key: { fromMe: true, id: "ours1", remoteJid: jid(OWNER) },
      text: "👍",
    }
    h.fake.upsert([
      { ...h.fake.message(jid(OWNER), "", { id: "own2" }), message: { reactionMessage } },
    ])
    await h.settle()
    expect(stored(o.data)["wa.guestPolicy"]).toBeUndefined()
    expect(o.told.at(-1)).toBe("not set: reply yes to set wa.guestPolicy")
    h.fake.upsert([h.fake.message(jid(OWNER), "yes", { id: "own3" })])
    await h.settle()
    expect(stored(o.data)["wa.guestPolicy"]).toBe("status only")
  })

  test("a value the owner's message only quotes is not held, so its id refuses", async () => {
    const o = owned()
    const h = watched(o)
    const extendedTextMessage = {
      contextInfo: { quotedMessage: { conversation: "status only" }, stanzaId: "m1" },
      text: "set the guest policy to this",
    }
    h.fake.upsert([
      { ...h.fake.message(jid(OWNER), "", { id: "own1" }), message: { extendedTextMessage } },
    ])
    await h.settle()
    expect(h.relayed[0]).toContain("It answers the message that reads: status only")
    await expect(settingSet(o.io, "own1", "wa.guestPolicy", "status only")).rejects.toThrow()
    expect(stored(o.data)["wa.guestPolicy"]).toBeUndefined()
  })

  test("a yes from the second number or a stranger applies nothing", async () => {
    const o = owned()
    const h = watched(o)
    h.fake.upsert([h.fake.message(jid(OWNER), "guest policy: status only", { id: "own1" })])
    await h.settle()
    await settingSet(o.io, "own1", "wa.guestPolicy", "status only")
    h.fake.upsert([
      h.fake.message(jid(ALERT), "yes", { id: "guest1" }),
      h.fake.message(jid(STRANGER), "yes", { id: "stranger1" }),
    ])
    await h.settle()
    expect(stored(o.data)).toEqual({})
  })

  test("a guest's or a stranger's message is never kept, so its id refuses", async () => {
    const o = owned()
    const h = watched(o)
    h.fake.upsert([
      h.fake.message(jid(ALERT), "repo made-up-me/new", { id: "guest1" }),
      h.fake.message(jid(STRANGER), "repo made-up-me/new", { id: "stranger1" }),
    ])
    await h.settle()
    await expect(settingSet(o.io, "guest1", "factory.repo", "made-up-me/new")).rejects.toThrow(
      "no message of the owner's",
    )
    await expect(settingSet(o.io, "stranger1", "factory.repo", "made-up-me/new")).rejects.toThrow(
      "no message of the owner's",
    )
  })

  describe("a session's proposal", () => {
    test("the CLI proposes through ops-wa's socket, writing nothing, and the owner's yes from his number sets the key and sends the undo", async () => {
      const data = mkdtempSync("/tmp/wa-propose-")
      short.push(data)
      const o = owned(data)
      mkdirSync(o.dir, { recursive: true })
      const server = serve(
        socketPath(data),
        async () => "sent",
        undefined,
        undefined,
        undefined,
        (key, value) => settingPropose(o.io, key, value),
      )
      try {
        const r = await o.run(["set", "wa.guestPolicy", "status only", "--propose"])
        expect(r.err).toBe("")
        expect(r.out).toContain("asked the owner on WhatsApp to confirm wa.guestPolicy")
      } finally {
        server.stop(true)
      }
      expect(o.told).toEqual(["set wa.guestPolicy to status only? Reply yes or no"])
      expect(stored(data)).toEqual({})
      const h = watched(o)
      h.fake.upsert([h.fake.message(jid(OWNER), "yes", { id: "own1" })])
      await h.settle()
      expect(stored(data)["wa.guestPolicy"]).toBe("status only")
      expect(o.told.at(-1)).toEndWith("to undo: playground settings reset wa.guestPolicy --propose")
      expect(h.relayed).toEqual([])
    })

    // The real sender and the bridge on one fake socket, so what counts as a new message in the owner's chat is what the sender sends: the owner writes first, which opens his chat and is the message a plain answer counts from.
    // A second chat over the same folder and socket, with no greeting, is ops-wa after a restart.
    const chat = async (
      o: ReturnType<typeof owned>,
      fake = fakeSocket(),
      sleep = async (ms: number) => void o.advance(ms),
    ) => {
      const restarted = fake.sent.length > 0
      fake.setClock(() => o.io.now())
      const send = sender({
        alert: async () => ALERT,
        device: SPARE,
        dir: o.dir,
        now: o.io.now,
        owner: OWNER,
        random: () => 0.5,
        sleep,
        sock: fake.sock,
      })
      o.io.question = send.card
      o.io.repeat = send.result
      o.io.tell = (line: string) => send.out(line, "reply").then((out) => out.ids)
      // the wiring cli.ts runs, so a dropped argument there fails here
      const settings = ownerSettings(o.io)
      const relayed: string[] = []
      const w = bridge({
        alert: async () => ALERT,
        assistant: async () => undefined,
        busy: async () => false,
        catchUp: send.catchUp,
        confirm: settings.confirm,
        dir: o.dir,
        log: () => {},
        now: o.io.now,
        on: async () => true,
        owner: OWNER,
        relay: async (_: string, text: string) => void relayed.push(text),
        reply: async () => "sent",
        sleep: async () => {},
        stuck: async () => null,
      })
      w.attach(fake.sock)
      let n = 0
      // the owner's text, plain or quoting a message by its id, typed a second after the last thing that happened, or at the time given and handled now, null for a message WhatsApp gave no time
      const says = async (text: string, quoting?: string, typed?: number | null) => {
        const id = `own${++n}`
        if (typed === undefined) o.advance(1000)
        fake.upsert([
          {
            ...fake.message(jid(OWNER), text, { id }),
            ...(quoting && {
              message: { extendedTextMessage: { contextInfo: { stanzaId: quoting }, text } },
            }),
            ...(typed !== undefined && { messageTimestamp: typed && Math.floor(typed / 1000) }),
          },
        ])
        await w.idle()
        return id
      }
      // the owner's reaction on a message by its id, or with no emoji, a reaction taken back
      const reacts = async (on: string, emoji: string) => {
        fake.upsert([
          {
            ...fake.message(jid(OWNER), "", { id: `own${++n}` }),
            message: {
              reactionMessage: {
                key: { fromMe: true, id: on, remoteJid: jid(OWNER) },
                text: emoji,
              },
            },
          },
        ])
        await w.idle()
      }
      if (!restarted) await says("hi")
      const question = async () => {
        await settings.propose("wa.guestPolicy", "status only")
        return `m${fake.sent.length}`
      }
      const pass = () => (w.pass(), w.idle())
      const session = (body: string, extra = {}) => send.session(body, "reply", undefined, extra)
      const texts = () => fake.sent.map((s) => s.content.text)
      const last = () => `m${fake.sent.length}`
      return { fake, last, pass, question, reacts, relayed, says, send, session, settings, texts }
    }
    const yesReached = (relayed: string[]) => relayed.some((line) => line.includes("reads: yes"))

    test("a yes quoting the question applies it, whatever was sent after it", async () => {
      const o = owned()
      const c = await chat(o)
      const asked = await c.question()
      await c.send("a made-up update", "reply")
      await c.says("yes", asked)
      expect(stored(o.data)["wa.guestPolicy"]).toBe("status only")
      expect(yesReached(c.relayed)).toBe(false)
    })

    test("a plain yes applies it while the question is the one message since the owner's last", async () => {
      const o = owned()
      const c = await chat(o)
      await c.question()
      await c.says("yes")
      expect(stored(o.data)["wa.guestPolicy"]).toBe("status only")
      expect(yesReached(c.relayed)).toBe(false)
    })

    test("a plain yes with another message sent since the owner's last sets nothing, reaches the dispatcher, and the proposal still waits", async () => {
      const o = owned()
      const c = await chat(o)
      await c.send("shall I go ahead?", "reply")
      const asked = await c.question()
      await c.says("yes")
      expect(stored(o.data)).toEqual({})
      expect(yesReached(c.relayed)).toBe(true)
      await c.says("yes", asked)
      expect(stored(o.data)["wa.guestPolicy"]).toBe("status only")
    })

    test("a yes quoting another message sets nothing and reaches the dispatcher", async () => {
      const o = owned()
      const c = await chat(o)
      await c.send("shall I go ahead?", "reply")
      const other = `m${c.fake.sent.length}`
      await c.question()
      await c.says("yes", other)
      expect(stored(o.data)).toEqual({})
      expect(yesReached(c.relayed)).toBe(true)
    })

    test("the live status edited after the question adds no message, so a plain yes still applies it", async () => {
      const o = owned()
      const c = await chat(o)
      await c.send.out("3 PRs in review", "reply", undefined, { status: true })
      await c.says("ok")
      await c.question()
      expect(
        await c.send.out("2 PRs in review", "reply", undefined, { status: true }),
      ).toMatchObject({
        said: "edited the live status",
      })
      await c.says("yes")
      expect(stored(o.data)["wa.guestPolicy"]).toBe("status only")
    })

    test("a new status message after the question makes a plain yes go on to the dispatcher", async () => {
      const o = owned()
      const c = await chat(o)
      await c.question()
      expect(
        await c.send.out("3 PRs in review", "reply", undefined, { status: true }),
      ).toMatchObject({
        said: "sent",
      })
      const live = (await Bun.file(join(o.dir, "status.json")).json()) as { id: string }
      expect(live.id).toBe(`m${c.fake.sent.length}`)
      await c.says("yes")
      expect(stored(o.data)).toEqual({})
      expect(yesReached(c.relayed)).toBe(true)
    })

    test("a 👍 on the question gets the reply-yes line, and the plain yes that line asks for applies it", async () => {
      const o = owned()
      const c = await chat(o)
      const asked = await c.question()
      const before = c.fake.sent.length
      await c.reacts(asked, "👍")
      expect(c.fake.sent.length).toBe(before + 1)
      await c.says("yes")
      expect(stored(o.data)["wa.guestPolicy"]).toBe("status only")
      expect(yesReached(c.relayed)).toBe(false)
    })

    test("a yes quoting the reply-yes line a 👍 got applies it, since that line is the proposal's own", async () => {
      const o = owned()
      const c = await chat(o)
      const asked = await c.question()
      await c.reacts(asked, "👍")
      const line = `m${c.fake.sent.length}`
      await c.send("shall I go ahead?", "reply")
      await c.says("yes", line)
      expect(stored(o.data)["wa.guestPolicy"]).toBe("status only")
      expect(yesReached(c.relayed)).toBe(false)
    })

    test("a reaction taken back after another send leaves that send counted, so a plain yes goes on to the dispatcher", async () => {
      const o = owned()
      const c = await chat(o)
      const asked = await c.question()
      await c.send("shall I go ahead?", "reply")
      await c.reacts(asked, "")
      await c.says("yes")
      expect(stored(o.data)).toEqual({})
      expect(yesReached(c.relayed)).toBe(true)
      await c.says("yes", asked)
      expect(stored(o.data)["wa.guestPolicy"]).toBe("status only")
    })

    test("a text held in quiet hours is no new message until its catch-up goes out", async () => {
      const o = owned()
      mkdirSync(o.dir, { recursive: true })
      writeFileSync(
        join(o.dir, "owner.json"),
        JSON.stringify({ jid: jid(OWNER), ownerAt: START - 2 * HOUR }),
        { mode: 0o600 },
      )
      const fake = fakeSocket()
      fake.setClock(() => o.io.now())
      const send = sender({
        alert: async () => ALERT,
        device: SPARE,
        dir: o.dir,
        now: o.io.now,
        owner: OWNER,
        quiet: async () => ({ end: 23, start: 0, zone: "UTC" }),
        random: () => 0.5,
        sleep: async (ms) => void o.advance(ms),
        sock: fake.sock,
      })
      const sentNow = () =>
        existsSync(join(o.dir, "sent.json"))
          ? (JSON.parse(readFileSync(join(o.dir, "sent.json"), "utf8")) as { messages: unknown[] })
              .messages
          : []
      expect(await send("a made-up update", "reply")).toContain("held for quiet hours")
      expect(fake.sent).toEqual([])
      expect(sentNow()).toEqual([])
      writeFileSync(
        join(o.dir, "owner.json"),
        JSON.stringify({ jid: jid(OWNER), ownerAt: o.io.now() }),
        { mode: 0o600 },
      )
      await send.catchUp()
      expect(fake.sent).toHaveLength(1)
      expect(sentNow()).toEqual([{ at: fake.sent[0]!.at, id: "m1" }])
    })

    test("a proposal in quiet hours is refused, since its question would be held, and nothing waits", async () => {
      const o = owned()
      mkdirSync(o.dir, { recursive: true })
      writeFileSync(
        join(o.dir, "owner.json"),
        JSON.stringify({ jid: jid(OWNER), ownerAt: START - 2 * HOUR }),
        { mode: 0o600 },
      )
      const fake = fakeSocket()
      fake.setClock(() => o.io.now())
      const send = sender({
        alert: async () => ALERT,
        device: SPARE,
        dir: o.dir,
        now: o.io.now,
        owner: OWNER,
        quiet: async () => ({ end: 23, start: 0, zone: "UTC" }),
        random: () => 0.5,
        sleep: async (ms) => void o.advance(ms),
        sock: fake.sock,
      })
      o.io.question = send.card
      await expect(settingPropose(o.io, "wa.guestPolicy", "status only")).rejects.toThrow(
        "quiet hours",
      )
      expect(fake.sent).toEqual([])
      expect(existsSync(join(o.dir, "confirm.json"))).toBe(false)
    })

    describe("a yes or a no that cannot be tied to the open question", () => {
      const AGAIN =
        "I can't tell if that was for this question, so nothing ran: set wa.guestPolicy to status only? Reply to this message with yes or no"

      test.each(["yes", "no"])(
        "a plain %s after a session's line gets the question again, sets nothing, and a yes quoting that line sets it",
        async (word) => {
          const o = owned()
          const c = await chat(o)
          await c.question()
          await c.session("a made-up urgent line", { urgent: true })
          await c.says(word)
          expect(c.texts().at(-1)).toBe(AGAIN)
          expect(stored(o.data)).toEqual({})
          expect(c.relayed.at(-1)).toContain(`reads: ${word}`)
          const again = c.last()
          await c.session("another made-up urgent line", { urgent: true })
          await c.says("yes", again)
          expect(stored(o.data)["wa.guestPolicy"]).toBe("status only")
        },
      )

      test("two plain yeses in a row: the first gets the question again, the second sets it once, and a third sets nothing", async () => {
        const o = owned()
        const c = await chat(o)
        await c.question()
        await c.session("a made-up urgent line", { urgent: true })
        await c.says("yes")
        expect(c.texts().at(-1)).toBe(AGAIN)
        expect(stored(o.data)).toEqual({})
        await c.says("yes")
        expect(stored(o.data)["wa.guestPolicy"]).toBe("status only")
        const after = c.fake.sent.length
        await c.says("yes")
        expect(c.fake.sent).toHaveLength(after)
        expect(o.logged.filter((line) => line.includes("wa.guestPolicy set"))).toHaveLength(1)
        expect(c.relayed.filter((line) => line.includes("reads: yes"))).toHaveLength(2)
      })

      test("with the dispatcher's own question open too, a plain yes gets the question again, and one quoting the other message does as well", async () => {
        const o = owned()
        const c = await chat(o)
        await c.session("shall I go ahead?")
        const other = c.last()
        const asked = await c.question()
        await c.says("yes")
        expect(c.texts().at(-1)).toBe(AGAIN)
        await c.says("yes", other)
        expect(c.texts().filter((text) => text === AGAIN)).toHaveLength(2)
        expect(stored(o.data)).toEqual({})
        await c.says("yes", asked)
        expect(stored(o.data)["wa.guestPolicy"]).toBe("status only")
      })

      test("the question again is no answer of the dispatcher's, so the yes still waits for one", async () => {
        const o = owned()
        const c = await chat(o)
        await c.question()
        await c.session("a made-up urgent line", { urgent: true })
        const sends = () => readFileSync(join(o.dir, "sends.json"), "utf8")
        const before = sends()
        await c.says("yes")
        expect(c.texts().at(-1)).toBe(AGAIN)
        expect(sends()).toBe(before)
      })

      test("a yes after 10 minutes gets no question again, and with none open a yes goes to the dispatcher alone", async () => {
        const o = owned()
        const c = await chat(o)
        const asked = await c.question()
        o.advance(CONFIRM_MS)
        const before = c.fake.sent.length
        await c.says("yes", asked)
        await c.says("yes")
        expect(c.fake.sent).toHaveLength(before)
        expect(stored(o.data)).toEqual({})
        expect(c.relayed.filter((line) => line.includes("reads: yes"))).toHaveLength(2)
      })
    })

    describe("a session's send while the question is open", () => {
      const waits = (o: ReturnType<typeof owned>) =>
        existsSync(join(o.dir, "waits.json"))
          ? (JSON.parse(readFileSync(join(o.dir, "waits.json"), "utf8")) as { held: unknown[] })
              .held
          : []

      test("waits and says so, so a plain yes still sets it, and goes once at a later pass, in order", async () => {
        const o = owned()
        const c = await chat(o)
        await c.question()
        const before = c.fake.sent.length
        const { ids, said } = await c.session("first update")
        expect(ids).toEqual([])
        expect(said).toMatch(/^waits: a question waits for the owner's yes or no until 03:1\dZ/)
        await c.session("second update")
        await c.pass()
        expect(c.fake.sent).toHaveLength(before)
        expect(statSync(join(o.dir, "waits.json")).mode & 0o777).toBe(0o600)
        await c.says("yes")
        expect(stored(o.data)["wa.guestPolicy"]).toBe("status only")
        const settled = c.fake.sent.length
        // a send that comes while older ones still wait goes after them
        const third = await c.session("third update")
        for (let i = 0; i < 5; i++) await c.pass()
        expect(c.texts().slice(settled)).toEqual(["first update", "second update", "third update"])
        expect(third.said).toStartWith("waits: older texts")
        expect((await c.session("fourth update")).said).toBe("sent")
      })

      test("goes once the question's 10 minutes run out with no answer", async () => {
        const o = owned()
        const c = await chat(o)
        await c.question()
        await c.session("first update")
        expect(c.texts()).not.toContain("first update")
        o.advance(CONFIRM_MS)
        await c.pass()
        await c.pass()
        expect(c.texts().filter((text) => text === "first update")).toHaveLength(1)
      })

      test("a send that lands while the question is still being typed waits too", async () => {
        const o = owned()
        const c = await chat(o)
        const typing = Promise.withResolvers<void>()
        const typed = Promise.withResolvers<void>()
        const slow = await chat(o, c.fake, async (ms) => {
          typing.resolve()
          await typed.promise
          o.advance(ms)
        })
        const asked = slow.question()
        await typing.promise
        const out = slow.session("first update")
        typed.resolve()
        await asked
        expect((await out).said).toStartWith("waits: ")
        expect(c.texts().at(-1)).toContain("Reply yes or no")
      })

      test("a status waits, the newest alone, and then edits the live one", async () => {
        const o = owned()
        const c = await chat(o)
        await c.session("3 PRs in review", { status: true })
        const live = c.last()
        await c.says("ok")
        await c.question()
        for (const words of ["2 PRs in review", "1 PR in review"])
          expect((await c.session(words, { status: true })).said).toStartWith("waits: ")
        expect(waits(o)).toHaveLength(1)
        await c.says("yes")
        const settled = c.fake.sent.length
        await c.pass()
        await c.pass()
        expect(c.fake.sent).toHaveLength(settled + 1)
        expect(c.fake.sent.at(-1)!.content).toMatchObject({
          edit: { id: live },
          text: "1 PR in review",
        })
      })

      test("an urgent status goes at once and takes the place of the one that waits", async () => {
        const o = owned()
        const c = await chat(o)
        await c.question()
        await c.session("3 PRs in review", { status: true })
        await c.session("1 PR in review", { status: true, urgent: true })
        expect(c.texts().at(-1)).toBe("1 PR in review")
        expect(waits(o)).toEqual([])
      })

      test("an answer to a message the owner sends after the question goes at once, a status still waits, and an answer to an earlier message waits", async () => {
        const o = owned()
        const c = await chat(o)
        await c.question()
        expect((await c.session("answer to hi")).said).toStartWith("waits: ")
        await c.session("a made-up urgent line", { urgent: true })
        await c.says("yes")
        expect((await c.session("3 PRs in review", { status: true })).said).toStartWith("waits: ")
        expect((await c.session("merging it now")).said).toBe("sent")
        expect(c.texts().at(-1)).toBe("merging it now")
      })

      test("an answer to the text that drops the question goes ahead of those that still wait", async () => {
        const o = owned()
        const c = await chat(o)
        await c.question()
        await c.session("first update")
        o.advance(1000)
        await c.says("what is the status?")
        expect((await c.session("all green")).said).toBe("sent")
        await c.pass()
        expect(c.texts().slice(-2)).toEqual(["all green", "first update"])
      })

      test("the owner's message waits behind one of them at most, however many passes come due while it is typed", async () => {
        const o = owned()
        const c = await chat(o)
        await c.question()
        for (const words of ["first update", "second update", "third update"])
          await c.session(words)
        o.advance(CONFIRM_MS)
        const before = c.fake.sent.length
        const typing = Promise.withResolvers<void>()
        const typed = Promise.withResolvers<void>()
        const slow = await chat(o, c.fake, async (ms) => {
          typing.resolve()
          await typed.promise
          o.advance(ms)
        })
        void slow.pass()
        await typing.promise
        for (let i = 0; i < 3; i++) void slow.pass()
        const said = slow.says("stop the deploy")
        typed.resolve()
        await said
        expect(slow.relayed.at(-1)).toContain("reads: stop the deploy")
        expect(slow.texts().slice(before)).toEqual(["first update"])
        await slow.pass()
        await slow.pass()
        expect(slow.texts().slice(before)).toEqual([
          "first update",
          "second update",
          "third update",
        ])
      })

      test("a text counts as the dispatcher's answer once, when it starts to wait, and never when it goes; a status counts at neither", async () => {
        const o = owned()
        const c = await chat(o)
        await c.question()
        const sends = () =>
          (JSON.parse(readFileSync(join(o.dir, "sends.json"), "utf8")) as { sends: number[] }).sends
            .length
        const before = sends()
        await c.session("3 PRs in review", { status: true })
        expect(sends()).toBe(before)
        await c.session("first update")
        expect(sends()).toBe(before + 1)
        o.advance(CONFIRM_MS)
        await c.pass()
        await c.pass()
        expect(c.texts().slice(-2)).toEqual(["3 PRs in review", "first update"])
        expect(sends()).toBe(before + 1)
      })

      test("a status that waited and then edits the live one is not counted either", async () => {
        const o = owned()
        const c = await chat(o)
        await c.session("2 PRs in review", { status: true })
        await c.question()
        const sends = () => readFileSync(join(o.dir, "sends.json"), "utf8")
        const before = sends()
        await c.session("3 PRs in review", { status: true })
        o.advance(CONFIRM_MS)
        await c.pass()
        expect(readFileSync(join(o.dir, "status.json"), "utf8")).toContain("3 PRs in review")
        expect(
          c.fake.sent.filter((s) => JSON.stringify(s).includes("3 PRs in review")),
        ).toHaveLength(1)
        expect(JSON.stringify(c.fake.sent.at(-1))).toContain("edit")
        expect(sends()).toBe(before)
      })

      test("a file, a location or a quote is refused with the reason, and a text that could never go is refused now", async () => {
        const o = owned()
        const c = await chat(o)
        await c.question()
        const before = c.fake.sent.length
        for (const extra of [
          { file: "/x/a.png" },
          { location: { lat: 1, lon: 2 } },
          { quote: "own1" },
        ])
          await expect(c.session("a made-up line", extra)).rejects.toThrow(
            /until 03:1\dZ, and only a text waits/,
          )
        await expect(c.session("x".repeat(4000), { status: true })).rejects.toThrow("fits one")
        await expect(c.session(" ", { status: true })).rejects.toThrow("takes a body")
        expect(waits(o)).toEqual([])
        expect(c.fake.sent).toHaveLength(before)
      })

      test("a restart between the question and the texts that wait keeps their order and sends each once", async () => {
        const o = owned()
        const c = await chat(o)
        await c.question()
        await c.session("first update")
        await c.session("second update")
        const before = c.fake.sent.length
        const after = await chat(o, c.fake)
        await after.pass()
        expect(c.fake.sent).toHaveLength(before)
        await after.says("yes")
        const settled = c.fake.sent.length
        for (let i = 0; i < 4; i++) await after.pass()
        expect(after.texts().slice(settled)).toEqual(["first update", "second update"])
      })

      test("a restart between two parts of a text that waited sends only the part still unsent", async () => {
        const o = owned()
        const c = await chat(o)
        await c.question()
        const parts = ["a".repeat(3000), "b".repeat(3000)]
        await c.session(parts.join("\n\n"))
        o.advance(CONFIRM_MS)
        const before = c.fake.sent.length
        // ops-wa stops in the typing wait of the second part, which never ends
        const stopped = Promise.withResolvers<void>()
        const cut = await chat(o, c.fake, async (ms) => {
          if (c.fake.sent.length > before) {
            stopped.resolve()
            await new Promise(() => {})
          }
          o.advance(ms)
        })
        void cut.pass()
        await stopped.promise
        const after = await chat(o, c.fake)
        await after.pass()
        await after.pass()
        expect(after.texts().slice(before)).toEqual(parts)
        expect(waits(o)).toEqual([])
      })

      test("a send that fails stays, and goes once at the next pass", async () => {
        const o = owned()
        const c = await chat(o)
        await c.question()
        await c.session("first update")
        o.advance(CONFIRM_MS)
        const { sendMessage } = c.fake.sock
        c.fake.sock.sendMessage = async () => {
          throw new Error("made-up drop")
        }
        await c.pass()
        expect(waits(o)).toHaveLength(1)
        c.fake.sock.sendMessage = sendMessage
        await c.pass()
        await c.pass()
        expect(c.texts().filter((text) => text === "first update")).toHaveLength(1)
      })

      test("the texts quiet hours held wait behind the question too", async () => {
        const o = owned()
        const c = await chat(o)
        await c.question()
        writeFileSync(
          join(o.dir, "quiet.json"),
          JSON.stringify({ held: [{ at: START, body: "a night's reply" }] }),
        )
        const before = c.fake.sent.length
        await c.pass()
        expect(c.fake.sent).toHaveLength(before)
        await c.says("yes")
        await c.pass()
        expect(c.texts().some((text) => text?.includes("a night's reply"))).toBe(true)
      })
    })

    test("a yes that came late, plain or quoting the question, reaches the dispatcher as text, and the question stays open (#4293)", async () => {
      const o = owned()
      const c = await chat(o)
      const asked = await c.question()
      const sent = c.fake.sent.length
      c.fake.upsert(
        [
          c.fake.message(jid(OWNER), "yes", { id: "late1" }),
          {
            ...c.fake.message(jid(OWNER), "", { id: "late2" }),
            message: { extendedTextMessage: { contextInfo: { stanzaId: asked }, text: "yes" } },
          },
          c.fake.message(jid(OWNER), "never mind", { id: "late3" }),
        ],
        "append",
      )
      await c.pass()
      expect(stored(o.data)).toEqual({})
      expect(c.relayed.filter((line) => line.includes("It came late"))).toHaveLength(3)
      expect(c.fake.sent).toHaveLength(sent)
      await c.says("yes")
      expect(stored(o.data)["wa.guestPolicy"]).toBe("status only")
    })

    test.each(["yes", "never mind"])(
      "a late placeholder whose words, %s, follow as a live message leaves the question open (#4293)",
      async (words) => {
        const o = owned()
        const c = await chat(o)
        const late = c.fake.message(jid(OWNER), words, { id: "late1" })
        c.fake.upsert([{ ...late, message: undefined }], "append")
        await c.pass()
        o.advance(5000)
        await c.question()
        c.fake.upsert([late])
        await c.pass()
        expect(stored(o.data)).toEqual({})
        await c.says("yes")
        expect(stored(o.data)["wa.guestPolicy"]).toBe("status only")
      },
    )

    test("a late message sent before the question lets no session's text pass it (#4293)", async () => {
      const o = owned()
      const c = await chat(o)
      const late = c.fake.message(jid(OWNER), "one moment", { id: "late1" })
      o.advance(5000)
      await c.question()
      o.advance(5000)
      c.fake.upsert([late], "append")
      await c.pass()
      expect((await c.session("a made-up update")).said).toStartWith("waits: ")
      await c.says("yes")
      expect(stored(o.data)["wa.guestPolicy"]).toBe("status only")
    })

    test("a late message hides no line sent after the question, so the next plain yes gets the question again (#4293)", async () => {
      const o = owned()
      const c = await chat(o)
      await c.question()
      await c.send("shall I go ahead?", "reply")
      o.advance(5000)
      c.fake.upsert([c.fake.message(jid(OWNER), "one moment", { id: "late1" })], "append")
      await c.pass()
      await c.says("yes")
      expect(stored(o.data)).toEqual({})
      expect(c.texts().at(-1)).toStartWith("I can't tell if that was for this question")
    })

    describe("a plain yes or no typed before ops-wa's last line about the question went out (#4247)", () => {
      const AGAIN = "I can't tell if that was for this question, so nothing ran: set wa.guestPolicy"

      test.each(["yes", "no"])(
        "a %s typed before the question and handled after it settles nothing and gets the question again, which a later yes settles",
        async (word) => {
          const o = owned()
          const c = await chat(o)
          const before = o.advance(5000)
          await c.question()
          await c.says(word, undefined, before)
          expect(stored(o.data)).toEqual({})
          expect(c.texts().at(-1)).toStartWith(AGAIN)
          await c.says("yes")
          expect(stored(o.data)["wa.guestPolicy"]).toBe("status only")
        },
      )

      test("after a yes typed before the question, a session's text still waits behind it, so the next yes settles it", async () => {
        const o = owned()
        const c = await chat(o)
        const before = o.advance(5000)
        await c.question()
        o.advance(1000)
        await c.says("yes", undefined, before)
        o.advance(1000)
        expect((await c.session("a note")).said).toStartWith("waits: ")
        await c.says("yes")
        expect(stored(o.data)["wa.guestPolicy"]).toBe("status only")
      })

      test("a second yes typed before the question came again settles nothing either", async () => {
        const o = owned()
        const c = await chat(o)
        await c.question()
        await c.send("shall I go ahead?", "reply")
        await c.says("yes")
        const again = c.fake.sent.length
        expect(c.texts().at(-1)).toStartWith(AGAIN)
        await c.says("yes", undefined, c.fake.sent.at(-1)!.at - 2000)
        expect(stored(o.data)).toEqual({})
        expect(c.fake.sent).toHaveLength(again + 1)
        expect(c.texts().at(-1)).toStartWith(AGAIN)
        await c.says("yes")
        expect(stored(o.data)["wa.guestPolicy"]).toBe("status only")
      })

      test("one typed in the second the question went out settles nothing, since WhatsApp gives whole seconds", async () => {
        const o = owned()
        const c = await chat(o)
        await c.question()
        // the question's time moved to the start of a second, the one a yes in that second shows
        const path = join(o.dir, "confirm.json")
        const last = Math.ceil(c.fake.sent.at(-1)!.at / 1000) * 1000
        await Bun.write(path, JSON.stringify({ ...(await Bun.file(path).json()), last }))
        o.advance(2000)
        await c.says("yes", undefined, last)
        expect(stored(o.data)).toEqual({})
        expect(c.texts().at(-1)).toStartWith(AGAIN)
      })

      test("one typed before the reply-yes line a 👍 got settles nothing", async () => {
        const o = owned()
        const c = await chat(o)
        const asked = await c.question()
        const between = o.advance(2000)
        await c.reacts(asked, "👍")
        await c.says("yes", undefined, between)
        expect(stored(o.data)).toEqual({})
        expect(c.texts().at(-1)).toStartWith(AGAIN)
      })

      test("one with no time of its own settles nothing, and one that quotes the question settles it whenever it was typed", async () => {
        for (const typed of [null, START]) {
          const o = owned()
          const c = await chat(o)
          const asked = await c.question()
          await c.says("yes", undefined, null)
          expect(stored(o.data)).toEqual({})
          expect(c.texts().at(-1)).toStartWith(AGAIN)
          await c.says("yes", asked, typed)
          expect(stored(o.data)["wa.guestPolicy"]).toBe("status only")
        }
      })

      test("the question on the owner's own message takes a later yes alone too", async () => {
        const o = owned()
        const c = await chat(o)
        const own = await c.says("guest policy: status only")
        const before = o.advance(1000)
        await c.settings.set(own, "wa.guestPolicy", "status only")
        await c.says("yes", undefined, before)
        expect(stored(o.data)).toEqual({})
        expect(c.texts().at(-1)).toBe(
          "I can't tell if that was for this question, so nothing ran: set wa.guestPolicy to status only? Reply to this message with yes or no",
        )
        await c.says("yes")
        expect(stored(o.data)["wa.guestPolicy"]).toBe("status only")
      })

      test("a line sent after the owner typed the message before the yes still counts, though ops-wa handled that message later", async () => {
        const o = owned()
        const c = await chat(o)
        const typed = o.advance(5000)
        await c.send("shall I go ahead?", "reply")
        await c.says("one moment", undefined, typed)
        await c.question()
        await c.says("yes")
        expect(stored(o.data)).toEqual({})
        expect(c.texts().at(-1)).toStartWith(AGAIN)
      })
    })

    test("a yes from the second number or a stranger sets nothing, and the proposal still waits for the owner's", async () => {
      const o = owned()
      const h = watched(o)
      await settingPropose(o.io, "wa.guestPolicy", "status only")
      h.fake.upsert([
        h.fake.message(jid(ALERT), "yes", { id: "guest1" }),
        h.fake.message(jid(STRANGER), "yes", { id: "stranger1" }),
      ])
      await h.settle()
      expect(stored(o.data)).toEqual({})
      h.fake.upsert([h.fake.message(jid(OWNER), "yes", { id: "own1" })])
      await h.settle()
      expect(stored(o.data)["wa.guestPolicy"]).toBe("status only")
    })
  })
})

describe("playground settings set --from-owner-msg", () => {
  test("only asks ops-wa, so with ops-wa down it refuses and writes nothing", async () => {
    const o = owned()
    const r = await o.run(["set", "wa.alert", "+15550100444", "--from-owner-msg", "own1"])
    expect(r.code).not.toBe(0)
    expect(r.err).toContain("ops-wa is not running")
    expect(stored(o.data)).toEqual({})
  })

  test("takes no --scope, --by or --reason", async () => {
    const o = owned()
    const r = await o.run([
      "set",
      "factory.repo",
      "a/b",
      "--from-owner-msg",
      "own1",
      "--scope",
      "x",
    ])
    expect(r.code).toBe(2)
    expect(r.err).toContain("--from-owner-msg takes no --scope")
  })
})

describe("settings reset --propose, a session's proposed reset", () => {
  const DEFAULT = "factory status; no secrets or customer personal data"
  const start = async (key: string, value: string, scope = "made-up-me") => {
    const o = owned()
    const r = await o.run(["set", key, value, "--reason", "made-up start", "--scope", scope])
    expect(r.err).toBe("")
    return o
  }

  test("asks the owner with the whole default, resets nothing yet, and the yes resets it at the login's scope as the owner's act", async () => {
    const o = await start("wa.guestPolicy", "status only")
    const said = await settingPropose(o.io, "wa.guestPolicy")
    expect(said).toContain("asked the owner on WhatsApp to confirm wa.guestPolicy")
    expect(o.told).toEqual([`reset wa.guestPolicy to its default, ${DEFAULT}? Reply yes or no`])
    expect(stored(o.data)).toEqual({ "wa.guestPolicy": "status only" })
    expect(await confirm(o.io, "yes")).toBe(true)
    expect(stored(o.data)).toEqual({})
    expect(o.logged).toEqual([
      "ops-wa: wa.guestPolicy reset on the owner's yes to the question q1; it was status only",
    ])
    expect(o.told[1]).toBe(
      `reset wa.guestPolicy on your yes. to undo: playground settings set wa.guestPolicy '"status only"' --propose`,
    )
    const [last] = JSON.parse((await o.run(["why", "wa.guestPolicy"])).out) as object[]
    expect(last).toMatchObject({
      actor: "ops-wa",
      author: "owner",
      reason: "the owner's WhatsApp yes to the question q1 confirmed it",
      scope: "made-up-me",
    })
    expect(await confirm(o.io, "yes")).toBe(false)
  })

  test.each([
    ["wa.alertCheck", "scripts/made-up/check.ts", 'its default, ""'],
    ["ext.repos", '{"acme":"made-up-me/acme-copy"}', "its default, {}"],
  ])("%s, whose default is empty, shows it as it is stored", async (key, value, shows) => {
    const o = owned()
    const set = await o.run(["set", key, value, "--reason", "made-up start"])
    if (set.code !== 0) throw new Error(set.err)
    await settingPropose(o.io, key)
    expect(o.told).toEqual([`reset ${key} to ${shows}? Reply yes or no`])
  })

  test("a no, a yes after 10 minutes and any other message each reset nothing", async () => {
    const o = await start("wa.guestPolicy", "status only")
    await settingPropose(o.io, "wa.guestPolicy")
    expect(await confirm(o.io, "no")).toBe(true)
    expect(o.told[1]).toBe("left wa.guestPolicy as it was.")
    await settingPropose(o.io, "wa.guestPolicy")
    o.advance(CONFIRM_MS)
    expect(await confirm(o.io, "yes")).toBe(false)
    await settingPropose(o.io, "wa.guestPolicy")
    expect(await confirm(o.io, "what is the status?")).toBe(false)
    expect(await confirm(o.io, "yes")).toBe(false)
    expect(stored(o.data)).toEqual({ "wa.guestPolicy": "status only" })
  })

  test("a reaction resets nothing and asks for a yes to reset", async () => {
    const o = await start("wa.guestPolicy", "status only")
    await settingPropose(o.io, "wa.guestPolicy")
    expect(await confirm(o.io, "", "👍")).toBe(false)
    expect(o.told[1]).toBe("not reset: reply yes to reset wa.guestPolicy")
    expect(stored(o.data)).toEqual({ "wa.guestPolicy": "status only" })
  })

  test("a yes that quotes another message, or a plain yes after one, resets nothing, and the question still waits", async () => {
    const o = await start("wa.guestPolicy", "status only")
    await settingPropose(o.io, "wa.guestPolicy")
    writeFileSync(
      join(o.dir, "sent.json"),
      JSON.stringify({
        messages: [
          { at: START, id: "q1" },
          { at: START, id: "m2" },
        ],
      }),
    )
    expect(await confirm(o.io, "yes", undefined, { quoted: "m2" })).toBe(false)
    expect(await confirm(o.io, "yes")).toBe(false)
    expect(stored(o.data)).toEqual({ "wa.guestPolicy": "status only" })
    expect(await confirm(o.io, "yes", undefined, { quoted: "q1" })).toBe(true)
    expect(stored(o.data)).toEqual({})
  })

  test.each([
    ["wa.owner", `set wa.owner on this ${COMPUTER}`],
    ["wa.device", `set wa.device on this ${COMPUTER}`],
    ["wa.alert", "wa.alert is masked"],
    ["factory.repo", "reset it with playground settings reset factory.repo --reason"],
    ["wa.replyPolicy", "has no value at your login's scope"],
    ["jobs.madeUpJob", "it has no default to go back to"],
  ])("%s is refused before the owner is asked", async (key, why) => {
    const o = await start("wa.guestPolicy", "status only")
    await expect(settingPropose(o.io, key)).rejects.toThrow(why)
    expect(o.told).toEqual([])
  })

  test("one confirm waits at a time, a set's or a reset's, and the yes applies the first alone", async () => {
    const o = await start("wa.guestPolicy", "status only")
    await settingPropose(o.io, "wa.guestPolicy")
    await expect(settingPropose(o.io, "wa.replyPolicy", "status")).rejects.toThrow(
      "the question on wa.guestPolicy (a session's proposal) still waits",
    )
    expect(await confirm(o.io, "yes")).toBe(true)
    expect(stored(o.data)).toEqual({})
  })

  test("a value another scope sets is named in place of the default, and a yes after it changed resets nothing", async () => {
    const o = await start("wa.guestPolicy", "status only")
    await o.run(["set", "ext.links", '{"acme":["*"]}', "--reason", "x"])
    await o.run(["set", "ext.order", '["acme"]', "--reason", "x"])
    await o.run(["set", "wa.guestPolicy", "acme's line", "--reason", "x", "--scope", "acme"])
    await settingPropose(o.io, "wa.guestPolicy")
    expect(o.told).toEqual([
      "reset wa.guestPolicy to acme's line, which another scope sets? Reply yes or no",
    ])
    await o.run(["reset", "wa.guestPolicy", "--reason", "x", "--scope", "acme"])
    expect(await confirm(o.io, "yes")).toBe(true)
    expect(o.told[1]).toBe(
      `did not reset wa.guestPolicy: it would now go to its default, ${DEFAULT}, so ask again`,
    )
    expect(stored(o.data)["wa.guestPolicy"]).toBe("status only")
  })
})

describe("the undo line of a key a guard reads", () => {
  // the printed line as a shell splits it
  const words = (line: string) => {
    const { stdout } = Bun.spawnSync([
      "sh",
      "-c",
      `printf '%s\\0' ${line.split("to undo: playground settings ")[1]}`,
    ])
    return stdout.toString().split("\0").slice(0, -1)
  }
  // the settings CLI beside ops-wa's own socket, so each undo runs as printed
  const live = async (run: (o: ReturnType<typeof owned>) => Promise<void>) => {
    const data = mkdtempSync("/tmp/wa-undo-")
    short.push(data)
    const o = owned(data)
    mkdirSync(o.dir, { recursive: true })
    const none = undefined
    const { propose } = ownerSettings(o.io)
    const server = serve(socketPath(data), async () => "sent", none, none, none, propose)
    try {
      await run(o)
    } finally {
      server.stop(true)
    }
  }

  test("run as printed asks the owner and undoes a first set, then its own undo sets it back", () =>
    live(async (o) => {
      const value = 'it\'s status, "plain" $HOME'
      await settingPropose(o.io, "wa.guestPolicy", value)
      await confirm(o.io, "yes")
      const reset = words(o.told.at(-1)!)
      expect(reset).toEqual(["reset", "wa.guestPolicy", "--propose"])
      expect((await o.run(reset)).err).toBe("")
      expect(stored(o.data)).toEqual({ "wa.guestPolicy": value })
      await confirm(o.io, "yes")
      expect(stored(o.data)).toEqual({})
      expect((await o.run(words(o.told.at(-1)!))).err).toBe("")
      expect(stored(o.data)).toEqual({})
      await confirm(o.io, "yes")
      expect(stored(o.data)).toEqual({ "wa.guestPolicy": value })
    }))

  test("run as printed undoes a set over an older value, a job's row too", () =>
    live(async (o) => {
      await o.run(["set", "jobs.opsFlow", '{"enabled":true}', "--reason", "made-up start"])
      const before = stored(o.data)
      await settingPropose(o.io, "jobs.opsFlow", '{"enabled":false}')
      await confirm(o.io, "yes")
      expect(stored(o.data)).not.toEqual(before)
      expect((await o.run(words(o.told.at(-1)!))).err).toBe("")
      await confirm(o.io, "yes")
      expect(stored(o.data)).toEqual(before)
    }))

  test("a masked key's keeps its --reason, since no proposal takes one", async () => {
    const o = owned()
    await keepMessage(o.dir, "own1", "second number +15550100123", START, OWNER)
    await settingSet(o.io, "own1", "wa.alert", "+15550100123")
    await confirm(o.io, "yes")
    expect(o.told.at(-1)).toContain("to undo: playground settings reset wa.alert --reason ")
  })
})

describe("the wait for ops-wa of each ask that ends in a question", () => {
  test("is 10 minutes, so a question that is slow to go reads as asked, never as no answer", async () => {
    const data = mkdtempSync("/tmp/wa-wait-")
    short.push(data)
    mkdirSync(join(data, "whatsapp"), { recursive: true })
    const none = undefined
    const said = async () => "asked"
    const server = serve(socketPath(data), said, none, none, said, said, none, said)
    const timers = spyOn(globalThis, "setTimeout")
    const path = socketPath(data)
    try {
      for (const asked of [
        requestSettingSet(path, "own1", "wa.guestPolicy", "status only"),
        requestSettingPropose(path, "wa.guestPolicy", "status only"),
        requestSettingPropose(path, "wa.guestPolicy"),
        requestOwnerRun(path, "ext-sync"),
      ])
        expect(await asked).toEqual({ note: "asked" })
      const waits = timers.mock.calls.map(([, ms]) => ms)
      expect(waits.filter((ms) => ms === 600_000)).toHaveLength(4)
    } finally {
      timers.mockRestore()
      server.stop(true)
    }
  })
})

describe("ops-wa's socket takes a proposed reset", () => {
  test.each([
    [{ key: "wa.guestPolicy" }],
    [{ key: "wa.guestPolicy", reset: "true" }],
    [{ key: "wa.guestPolicy", reset: true, value: "x" }],
  ])("%j is no reset, so nothing is proposed", async (settingPropose) => {
    const data = mkdtempSync("/tmp/wa-sock-")
    short.push(data)
    mkdirSync(join(data, "whatsapp"), { recursive: true })
    const asked: string[] = []
    const none = undefined
    const propose = async (key: string) => (asked.push(key), "asked")
    const server = serve(socketPath(data), async () => "sent", none, none, none, propose)
    try {
      const answer = Promise.withResolvers<string>()
      const socket = await Bun.connect({
        socket: { data: (_, bytes) => answer.resolve(bytes.toString()) },
        unix: socketPath(data),
      })
      socket.write(`${JSON.stringify({ settingPropose })}\n`)
      expect(JSON.parse(await answer.promise)).toHaveProperty("refusal")
      socket.end()
    } finally {
      server.stop(true)
    }
    expect(asked).toEqual([])
  })
})

describe("playground settings set and reset --propose", () => {
  test("only asks ops-wa, so with ops-wa down it refuses and writes nothing", async () => {
    const o = owned()
    const r = await o.run(["set", "wa.guestPolicy", "status only", "--propose"])
    expect(r.code).not.toBe(0)
    expect(r.err).toContain("ops-wa is not running")
    expect(stored(o.data)).toEqual({})
  })

  test("a reset only asks ops-wa too", async () => {
    const o = owned()
    await o.run(["set", "wa.guestPolicy", "status only", "--reason", "made-up start"])
    const r = await o.run(["reset", "wa.guestPolicy", "--propose"])
    expect(r.code).not.toBe(0)
    expect(r.err).toContain("ops-wa is not running")
    expect(stored(o.data)).toEqual({ "wa.guestPolicy": "status only" })
  })

  test.each([
    ["--reason", "x"],
    ["--scope", "x"],
    ["--by", "x"],
    ["--from-owner-msg", "own1"],
  ])("takes no %s", async (flag, value) => {
    const o = owned()
    for (const call of [
      ["set", "wa.guestPolicy", "status only"],
      ["reset", "wa.guestPolicy"],
    ]) {
      const r = await o.run([...call, "--propose", flag, value])
      expect(r.code).toBe(2)
      expect(r.err).toContain("--propose takes no")
    }
    expect(stored(o.data)).toEqual({})
  })
})
