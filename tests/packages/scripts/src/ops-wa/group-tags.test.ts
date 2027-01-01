import { afterAll, expect, test } from "bun:test"
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { sender } from "../../../../../packages/scripts/src/ops-wa/bridge"
import { ALERT, fakeSocket, groupJid, jid, OWNER, SPARE, STRANGER } from "./fake-socket"

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { force: true, recursive: true })
})

const GROUP = groupJid("120363000000000001")
const GRACE_LID = "99000000000002@lid"
const NAMES = { ada: ALERT, grace: STRANGER, linus: "+15550100009" }
const NUMBERS = [OWNER, ALERT, STRANGER, NAMES.linus, GRACE_LID].map((id) => id.replace(/\D/g, ""))

// A sender in the one shared group, where Ada is listed by number, Grace by LID and Linus not at all, beside a names file.
const harness = (names: string | undefined = JSON.stringify(NAMES), mode = 0o600) => {
  const data = mkdtempSync(join(tmpdir(), "ops-wa-tags-"))
  dirs.push(data)
  const file = join(data, "wa", "group-names.json")
  mkdirSync(join(data, "wa"))
  writeFileSync(file, names)
  chmodSync(file, mode)
  const fake = fakeSocket()
  fake.groups[GROUP] = {
    id: GROUP,
    participants: [
      { id: jid(SPARE) },
      { id: jid(OWNER) },
      { id: jid(ALERT) },
      { id: GRACE_LID, phoneNumber: jid(STRANGER) },
    ],
  }
  const { groupText } = sender({
    device: SPARE,
    dir: join(data, "whatsapp"),
    now: () => Date.parse("2026-11-11T03:00:00Z"),
    owner: OWNER,
    sleep: async () => {},
    sock: fake.sock,
  })
  const refusal = (text: string) =>
    groupText(text).then(
      () => "sent",
      (error: Error) => error.message,
    )
  return { data, fake, file, groupText, refusal }
}

test("two names become WhatsApp's mentions, each by the id the group lists, and the line names them", async () => {
  const h = harness()
  const text = "@Ada please send the receipts.\nThanks (@grace), and @ada: ada@example.com is fine"
  expect(await h.groupText(text)).toEqual({
    ids: ["m1"],
    said: "sent to the group, 4 members, tagged ada, grace",
  })
  expect(h.fake.sent.map(({ content, jid: to }) => ({ content, to }))).toEqual([
    {
      content: {
        linkPreview: null,
        mentions: [jid(ALERT), GRACE_LID],
        text: "@15550100003 please send the receipts.\nThanks (@99000000000002), and @15550100003: ada@example.com is fine",
      },
      to: GROUP,
    },
  ])
})

test.each([
  "*@ada*",
  "hi,@ada",
  "@ada.",
  "@ada's turn",
  "@ADA",
  "_@ada_ hi",
  "\u26a0\ufe0f@ada",
  "*_@ada_*",
])("%s is a tag", async (text) => {
  const h = harness()
  await h.groupText(text)
  expect(h.fake.sent[0]!.content).toMatchObject({
    mentions: [jid(ALERT)],
    text: text.replace(/@ada/i, "@15550100003"),
  })
})

test.each([
  "x@ada",
  "1@ada",
  "x.@ada",
  "x_@ada",
  "x__@ada",
  "e\u0301@ada",
  "a_@example.com",
  "x+@ada",
  "x-@ada",
  "example.com/@ada",
  "7 @ 9",
])("%s is no tag, and goes as written", async (text) => {
  const h = harness()
  await h.groupText(text)
  expect(h.fake.sent[0]!.content).toEqual({ linkPreview: null, text })
})

test("a text with no tag goes with no names file", async () => {
  const h = harness()
  rmSync(h.file)
  expect(await h.groupText("hello")).toEqual({ ids: ["m1"], said: "sent to the group, 4 members" })
  expect(h.fake.sent[0]!.content).toEqual({ linkPreview: null, text: "hello" })
})

test.each([
  ["a name the file does not hold", "@ada and @mary", "does not hold @mary, so nothing went"],
  ["everybody", "@all", "does not hold @all, so nothing went"],
  ["everybody, in WhatsApp's other word", "@everyone", "does not hold @everyone"],
  ["a number typed as a name, which the line hides", "@15550100003", "does not hold @..., so"],
  ["a longer name that starts with a known one", "@ada-ji hello", "does not hold @ada-ji, so"],
  ["a known name with a word stuck to it", "@ada.please look", "does not hold @ada.please, so"],
  ["a number with its plus", "@+15550100003", "does not hold @..., so"],
  ["a number with hyphens", "@1555-010-0003", "does not hold @..., so"],
  ["a number with dots", "@1555.010.0003", "does not hold @..., so"],
  ["a person who is not in the group", "@ada and @linus", "does not show @linus, so nothing went"],
])("%s: nothing goes, and the same words can go later", async (_, text, line) => {
  const h = harness()
  expect(await h.refusal(text)).toContain(line)
  expect(h.fake.sent).toEqual([])
  expect(readdirSync(h.data)).toEqual(["wa"])
})

test.each([
  ["cut short", '{"ada": "+1555'],
  ["null", "null"],
  ["a number with no +", '{"ada": "15550100003"}'],
  ["a number that is not text", '{"ada": 15550100003}'],
  ["a name with a space", `{"ada l": "${ALERT}"}`],
  ["a name twice, spelled the same", `{"ada": "${ALERT}", "ada": "${STRANGER}"}`],
  ["a name that is a number", `{"1555-010-0003": "${ALERT}"}`],
  ["a name twice, by case", `{"ada": "${ALERT}", "Ada": "${STRANGER}"}`],
])("a names file that is %s: nothing goes", async (_, names) => {
  const h = harness(names)
  expect(await h.refusal("@ada hello")).toContain("does not read as short names")
  expect(h.fake.sent).toEqual([])
})

test.each([0o640, 0o604, 0o620])("a names file of mode %o: nothing goes", async (mode) => {
  const h = harness(undefined, mode)
  expect(await h.refusal("@ada hello")).toContain("give it mode 600")
  expect(h.fake.sent).toEqual([])
})

test("no names file: nothing goes", async () => {
  const h = harness()
  rmSync(h.file)
  expect(await h.refusal("@ada hello")).toContain("there is no wa/group-names.json")
  expect(h.fake.sent).toEqual([])
})

test("the same words, tags as written, go once in 24 hours", async () => {
  const h = harness()
  await h.groupText("@ada hello")
  expect(await h.refusal("@ada hello")).toContain("these words went to the group")
  expect(h.fake.sent).toHaveLength(1)
})

test("no line and no file written shows a number or an id", async () => {
  const h = harness()
  const lines = [JSON.stringify(await h.groupText("@ada and @grace, the receipts are in"))]
  for (const text of ["@ada and @grace, the receipts are in", "@linus", "@mary", "@15550100003"])
    lines.push(await h.refusal(text))
  chmodSync(h.file, 0o644)
  lines.push(await h.refusal("@ada one"))
  writeFileSync(h.file, `{"ada": "${ALERT}`)
  chmodSync(h.file, 0o600)
  lines.push(await h.refusal("@ada two"))
  const dir = join(h.data, "whatsapp")
  const files = readdirSync(dir).map((name) => readFileSync(join(dir, name), "utf8"))
  expect(files.length).toBeGreaterThan(0)
  expect(lines).not.toContain("sent")
  for (const held of [...lines, ...files])
    for (const number of NUMBERS) expect(held).not.toContain(number)
})
