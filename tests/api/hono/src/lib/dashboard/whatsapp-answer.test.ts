import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { SQL } from "bun"

import {
  CARD_CHANGED,
  shownWords,
} from "../../../../../../api/hono/src/lib/dashboard/approved-words"
import type { Deliver } from "../../../../../../api/hono/src/lib/dashboard/inbox"
import {
  answersDir,
  whatsappAnswer,
} from "../../../../../../api/hono/src/lib/dashboard/whatsapp-answer"
import { cardRefusals } from "../../../../../../packages/scripts/src/pr-merge/inbox-card"
import { testContainerName } from "../../../../../container"

type Database = Parameters<typeof whatsappAnswer>[0]

const ID = "00000000-0000-4000-8000-000000000012"

// A scratch data folder with ops-wa's answers folder, and an answer file in it, mode 600 unless the test says otherwise.
const scratch = () => {
  const data = mkdtempSync(join(tmpdir(), "wa-answer-"))
  mkdirSync(answersDir(data), { mode: 0o700, recursive: true })
  const write = (body: object, name = "a.json", mode = 0o600, dir = answersDir(data)) => {
    const path = join(dir, name)
    writeFileSync(path, JSON.stringify(body))
    chmodSync(path, mode)
    return path
  }
  return { data, write }
}

// the file checks refuse before the database is read, so these need none
const NO_DB = {} as Database

describe("ask whatsapp takes ops-wa's own file alone", () => {
  test("a file outside ops-wa's answers folder answers nothing", async () => {
    const { data, write } = scratch()
    const elsewhere = mkdtempSync(join(tmpdir(), "wa-elsewhere-"))
    const path = write({ action: "approve", id: ID }, "a.json", 0o600, elsewhere)
    const result = await whatsappAnswer(NO_DB, path, { data })
    expect(result).toMatchObject({ ok: false })
    expect(existsSync(path)).toBe(true)
  })

  test("a link in the answers folder to a file outside it answers nothing", async () => {
    const { data, write } = scratch()
    const outside = write(
      { action: "approve", id: ID },
      "x.json",
      0o600,
      mkdtempSync(join(tmpdir(), "wa-out-")),
    )
    const link = join(answersDir(data), "link.json")
    symlinkSync(outside, link)
    expect(await whatsappAnswer(NO_DB, link, { data })).toMatchObject({ ok: false })
  })

  test("a file others can read answers nothing", async () => {
    const { data, write } = scratch()
    const path = write({ action: "approve", id: ID }, "a.json", 0o644)
    expect(await whatsappAnswer(NO_DB, path, { data })).toEqual({
      message: "the answer file is not ops-wa's own: a regular file, mode 600, this user's",
      ok: false,
    })
  })

  test("a file of another user's answers nothing", async () => {
    const { data, write } = scratch()
    const path = write({ action: "approve", id: ID })
    expect(await whatsappAnswer(NO_DB, path, { data, uid: 4242 })).toMatchObject({ ok: false })
  })

  test("a file that is no answer is deleted and answers nothing", async () => {
    const { data, write } = scratch()
    const path = write({ action: "discard", id: ID })
    expect(await whatsappAnswer(NO_DB, path, { data })).toEqual({
      message: "the answer file is not an answer ops-wa writes",
      ok: false,
    })
    expect(existsSync(path)).toBe(false)
  })
})

describe("the version of a card WhatsApp showed (#4280)", () => {
  const PREVIEW = { options: [{ label: "Go" }], text: "Merge it?", type: "ask" }
  const words = (text: string, over: object = {}, title = "Merge?") =>
    shownWords({ preview: { ...PREVIEW, ...over, text }, title })
  const block = (rows: string, kind = "progress", fence = "```") =>
    `Merge it?\n\n${fence}${kind}\n${rows}\n${fence}\n\nThen ship.`
  const ROW = "Build | 40 | tests run | 11 pm"
  const NEXT = "Build | 90 | review | 11 pm | done"

  test("leaves out the rows of a progress block, and nothing else of the card", () => {
    expect(words(block(ROW))).toBe(words(block(`${NEXT}\n${ROW}`)))
    expect(words(block(ROW))).not.toBe(words("Merge it?\n\nThen ship."))
    expect(words(block(ROW))).not.toBe(words(block(ROW).replace("Then", "Now")))
    expect(words(block(ROW))).not.toBe(words(block(ROW), { options: [{ label: "Stop" }] }))
    expect(words(block(ROW))).not.toBe(words(block(ROW), {}, "Merge both?"))
    expect(words(block(ROW))).not.toBe(words(block(ROW), { attachments: ["a"] }))
  })

  test.each([
    ["another kind of block", (row: string) => block(row, "text")],
    [
      "a progress block with other text in it",
      (row: string) => block(`${row}\nand delete the logs`),
    ],
    [
      "a progress line inside another block",
      (row: string) => block(`\`\`\`progress\n${row}`, "text"),
    ],
    [
      "a progress line after another fence line inside a block",
      (row: string) => block(`\`\`\`ts\n\`\`\`progress\n${row}`, "text"),
    ],
    ["a block with a longer fence", (row: string) => block(block(row), "md", "````")],
    ["a block with tilde fences", (row: string) => block(block(row), "md", "~~~")],
    ["a progress block left open", (row: string) => `Merge it?\n`.concat("```progress\n", row)],
  ])("counts %s whole", (_, text) => {
    expect(words(text(ROW))).not.toBe(words(text(NEXT)))
  })
})

const PASSWORD = crypto.randomUUID()
const MIGRATIONS = join(import.meta.dir, "../../../../../../packages/db/drizzle")
const dockerUp = (): boolean =>
  Bun.which("docker") !== null &&
  Bun.spawnSync(["docker", "info"], { stderr: "ignore", stdout: "ignore" }).exitCode === 0

describe.skipIf(!dockerUp())("an answer from WhatsApp, on the inbox store", () => {
  let container = ""
  let store: typeof import("../../../../../../api/hono/src/lib/dashboard/inbox")
  let db: Database

  beforeAll(async () => {
    container = Bun.spawnSync([
      "docker",
      "run",
      "-d",
      "--rm",
      "--name",
      testContainerName("wa-answer"),
      "-e",
      `POSTGRES_PASSWORD=${PASSWORD}`,
      "-p",
      "127.0.0.1::5432",
      "postgres:18-alpine",
    ])
      .stdout.toString()
      .trim()
    const port = Bun.spawnSync(["docker", "port", container, "5432/tcp"])
      .stdout.toString()
      .trim()
      .split(":")
      .at(-1)
    const url = `postgres://postgres:${PASSWORD}@127.0.0.1:${port}/postgres`
    let admin: SQL | null = null
    for (let i = 0; i < 240; i++) {
      try {
        admin = new SQL(url, { max: 1 })
        await admin`select 1`
        break
      } catch {
        await Bun.sleep(500)
      }
    }
    const journal = await Bun.file(join(MIGRATIONS, "meta/_journal.json")).json()
    for (const { tag } of journal.entries as { tag: string }[])
      for (const statement of (await Bun.file(join(MIGRATIONS, `${tag}.sql`)).text()).split(
        "--> statement-breakpoint",
      ))
        if (statement.trim()) await admin!.unsafe(statement)
    await admin!.close()
    store = await import("../../../../../../api/hono/src/lib/dashboard/inbox")
    db = (await import("../../../../../../packages/db/dist/index.mjs")).createDatabase(
      url,
    ) as Database
  }, 180_000)

  afterAll(() => {
    if (container)
      Bun.spawnSync(["docker", "rm", "-f", "-v", container], { stderr: "ignore", stdout: "ignore" })
  })

  const post = async (preview: object, kind?: "draft") => {
    const posted = await store.postItem(db, {
      from: "builder",
      ...(kind && { kind }),
      preview,
      title: "Merge tonight?",
    })
    if (!posted.ok) throw new Error(posted.message)
    return posted.item
  }
  const DRAFT = {
    link: "https://linear.app/acme/issue/MADEDUNE-2186/x",
    text: "on it, a fix lands tonight",
    to: "a colleague's thread",
  }
  // a delivery adapter that records what it would type and to whom
  const typed: { text: string; to: string }[] = []
  const deliver: Deliver = async ({ text, to }) => {
    typed.push({ text, to })
    return { at: new Date().toISOString(), ok: true, sessionId: "s-1" }
  }

  test("answers the ask through the Inbox's route, types it into its poster and records it as from WhatsApp, once", async () => {
    const item = await post({
      approve: "Merge it",
      deny: "Hold it",
      scope: "factory",
      text: "Merge the fix?",
      type: "ask",
    })
    const { data, write } = scratch()
    const path = write({ action: "approve", id: item.id })
    expect(await whatsappAnswer(db, path, { data, deliver })).toEqual({
      line: `answered #i${item.ref} from WhatsApp`,
      ok: true,
    })
    const read = await store.getItem(db, item.id)
    expect(read?.status).toBe("approved")
    expect(read?.answer).toMatchObject({ choice: "approve", via: "whatsapp" })
    expect(typed.at(-1)?.to).toBe("builder")
    expect(existsSync(path)).toBe(false)
    expect(await whatsappAnswer(db, path, { data, deliver })).toMatchObject({ ok: false })
  })

  // pr:merge's preview gate and ship:merge's waiver (unproven) both read a merge card through cardRefusals (PG-3949)
  describe("a merge card's yes from WhatsApp", () => {
    const ROW = "Merge #12 as shown"
    const card = (label: string) => ({
      from: "dispatcher",
      preview: { options: [{ label }], scope: "factory", text: "Merge it?", type: "ask" },
      title: "Merge the new page?",
    })
    const posted = async (label: string) => {
      const item = await store.postItem(db, card(label))
      if (!item.ok) throw new Error(item.message)
      return item.item
    }
    // the refusals of the gate, then of the waiver, once the owner answers yes on WhatsApp
    const refusals = async (id: string) => {
      const { data, write } = scratch()
      const path = write({ action: "approve", id, option: 0 })
      expect(await whatsappAnswer(db, path, { data, deliver })).toMatchObject({ ok: true })
      const item = await store.getItem(db, id)
      return [false, true].map((unproven) =>
        cardRefusals("the card", item as never, {
          dispatcher: "dispatcher",
          row: ROW,
          takes: (label) => label === ROW,
          unnamed: () => [],
          unproven,
          use: "a test",
        }),
      )
    }

    test("passes both on a card as posted, which ops-wa's own read of the open cards leaves alone", async () => {
      const item = await posted(ROW)
      await Bun.sleep(5)
      const open = await store.openItems(db)
      expect(open.find((o) => o.id === item.id)?.updatedAt).toBe(item.createdAt)
      expect(await refusals(item.id)).toEqual([[], []])
    })

    test("is refused by both on a card changed since its post, saying where to approve it", async () => {
      const item = await posted("Merge #13 as shown")
      await Bun.sleep(5)
      expect((await store.editItem(db, item.id, { ...card(ROW), kind: "decision" })).ok).toBe(true)
      const why = [expect.stringContaining("post a new card and have it approved in the Inbox")]
      expect(await refusals(item.id)).toEqual([why, why])
    })
  })

  // #4280: ops-wa names the version it sent
  describe("an answer that names the version WhatsApp showed", () => {
    const ROW = "Merge #12 as shown"
    const card = (text: string) => ({
      from: "dispatcher",
      kind: "decision",
      preview: { options: [{ label: ROW }], scope: "factory", text, type: "ask" },
      title: "Merge the new page?",
    })
    const refused = (item: unknown) =>
      cardRefusals("the card", item as never, {
        dispatcher: "dispatcher",
        row: ROW,
        takes: (label) => label === ROW,
        unnamed: () => [],
        use: "a test",
      })
    const block = (row: string) => `Merge it?\n\n\`\`\`progress\n${row}\n\`\`\``
    const edited = async (from: string, to: string) => {
      const item = await store.postItem(db, card(from))
      if (!item.ok) throw new Error(item.message)
      await Bun.sleep(5)
      expect((await store.editItem(db, item.item.id, card(to))).ok).toBe(true)
      return item.item
    }

    test("passes the gate on a card edited before it went, and on one whose progress alone moved since", async () => {
      const { data, write } = scratch()
      const item = await edited("Merge it soon?", "Merge it?")
      const shown = shownWords(card("Merge it?"))
      const path = write({ action: "approve", id: item.id, option: 0, shown })
      expect(await whatsappAnswer(db, path, { data, deliver })).toMatchObject({ ok: true })
      expect(refused(await store.getItem(db, item.id))).toEqual([])

      const moved = await edited(
        block("Build | 40 | tests | 11 pm"),
        block("Build | 90 | review | 11 pm"),
      )
      const went = shownWords(card(block("Build | 40 | tests | 11 pm")))
      const next = write({ action: "approve", id: moved.id, option: 0, shown: went }, "b.json")
      expect(await whatsappAnswer(db, next, { data, deliver })).toMatchObject({ ok: true })
      expect(refused(await store.getItem(db, moved.id))).toEqual([])
    })

    test.each(["approve", "deny"])("an older version's %s records nothing", async (action) => {
      const { data, write } = scratch()
      const item = await edited("Merge it soon?", "Merge it?")
      const path = write({ action, id: item.id, shown: shownWords(card("Merge it soon?")) })
      expect(await whatsappAnswer(db, path, { data, deliver })).toEqual({
        message: CARD_CHANGED,
        ok: false,
      })
      const read = await store.getItem(db, item.id)
      expect(read?.status).toBe("open")
      expect(read?.answer).toBeNull()
    })
  })

  test("a deny denies it", async () => {
    const item = await post({ scope: "factory", text: "Merge the fix?", type: "ask" })
    const { data, write } = scratch()
    await whatsappAnswer(db, write({ action: "deny", id: item.id }), { data, deliver })
    expect((await store.getItem(db, item.id))?.status).toBe("denied")
  })

  test("a multiSelect ask's several ticks from WhatsApp approve it with every one (PG-3177)", async () => {
    const item = await post({
      multiSelect: true,
      options: [{ label: "Nudge Ana" }, { label: "Nudge Bo" }, { label: "Nudge Cy" }],
      scope: "factory",
      text: "Who gets a nudge?",
      type: "ask",
    })
    const { data, write } = scratch()
    const path = write({ action: "approve", id: item.id, options: [0, 2] })
    expect(await whatsappAnswer(db, path, { data, deliver })).toMatchObject({ ok: true })
    expect((await store.getItem(db, item.id))?.answer).toMatchObject({
      choice: "approve",
      options: [0, 2],
      via: "whatsapp",
    })
  })

  test.each([
    [
      "an accept",
      { key: "tea", kind: "doc", rev: "3f9a2c1d", scope: "factory", type: "accept", why: "old" },
    ],
    ["a delete", { type: "delete", what: "/tmp/made-up", why: "old" }],
    ["a budget", { amount: "$5", type: "budget", why: "a run" }],
    ["a schema", { shape: "a table", type: "schema" }],
    ["an unscoped ask", { text: "Merge the fix?", type: "ask" }],
    ["an org-scoped ask", { scope: "zyx-org", text: "Merge the fix?", type: "ask" }],
  ])("%s decision takes no answer from WhatsApp, whatever the file says", async (_, preview) => {
    const item = await post(preview)
    const { data, write } = scratch()
    expect(
      await whatsappAnswer(db, write({ action: "approve", id: item.id }), { data, deliver }),
    ).toEqual({
      message: "only a factory-scoped ask decision with one question takes an answer from WhatsApp",
      ok: false,
    })
    expect((await store.getItem(db, item.id))?.status).toBe("open")
  })

  // PG-2873: an org-scoped draft reaches the owner's own WhatsApp, and a reply there sends it through the Inbox's own Send
  test("a draft's send from WhatsApp sends it as written, through the Inbox's route, once", async () => {
    const item = await post(DRAFT, "draft")
    const { data, write } = scratch()
    const path = write({ action: "send", id: item.id })
    expect(await whatsappAnswer(db, path, { data, deliver })).toEqual({
      line: `answered #i${item.ref} from WhatsApp`,
      ok: true,
    })
    const read = await store.getItem(db, item.id)
    expect(read?.status).toBe("sent")
    expect(read?.answer).toMatchObject({ choice: "send", via: "whatsapp" })
    expect(read?.answer).not.toHaveProperty("editedText")
    expect(typed.at(-1)?.to).toBe("builder")
  })

  test("a draft's send with the owner's words sends those in its place", async () => {
    const item = await post(DRAFT, "draft")
    const { data, write } = scratch()
    await whatsappAnswer(db, write({ action: "send", id: item.id, text: "done, thanks" }), {
      data,
      deliver,
    })
    expect((await store.getItem(db, item.id))?.answer).toMatchObject({
      choice: "send",
      editedText: "done, thanks",
    })
  })

  test("a draft already sent in the Inbox takes no second send from WhatsApp", async () => {
    const item = await post(DRAFT, "draft")
    await store.answerItem(db, item.id, { action: "send" }, { actor: { label: "Inbox" }, deliver })
    const { data, write } = scratch()
    expect(
      await whatsappAnswer(db, write({ action: "send", id: item.id }), { data, deliver }),
    ).toMatchObject({ ok: false })
  })

  test("a draft its poster changed after it went to WhatsApp takes no send naming the old words, and one naming the new", async () => {
    const item = await post(DRAFT, "draft")
    const edited = await store.editItem(db, item.id, {
      from: "builder",
      kind: "draft",
      preview: { ...DRAFT, text: "a fix lands tomorrow" },
      title: "Merge tonight?",
    })
    if (!edited.ok) throw new Error(edited.message)
    const { data, write } = scratch()
    expect(
      await whatsappAnswer(db, write({ action: "send", id: item.id, seen: item.updatedAt }), {
        data,
        deliver,
      }),
    ).toEqual({ message: "This item changed since you read it; read it again", ok: false })
    expect((await store.getItem(db, item.id))?.status).toBe("open")
    await whatsappAnswer(
      db,
      write({ action: "send", id: item.id, seen: edited.item.updatedAt }, "b.json"),
      {
        data,
        deliver,
      },
    )
    expect((await store.getItem(db, item.id))?.status).toBe("sent")
  })

  test("a send takes no decision, and an approve takes no draft", async () => {
    const decision = await post({ scope: "factory", text: "Merge the fix?", type: "ask" })
    const draft = await post(DRAFT, "draft")
    const { data, write } = scratch()
    expect(
      await whatsappAnswer(db, write({ action: "send", id: decision.id }), { data, deliver }),
    ).toEqual({ message: "only a draft is sent from WhatsApp", ok: false })
    expect(
      await whatsappAnswer(db, write({ action: "approve", id: draft.id }, "b.json"), {
        data,
        deliver,
      }),
    ).toMatchObject({ ok: false })
    expect((await store.getItem(db, decision.id))?.status).toBe("open")
    expect((await store.getItem(db, draft.id))?.status).toBe("open")
  })
})
