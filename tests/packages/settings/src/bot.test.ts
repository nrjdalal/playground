import { expect, test } from "bun:test"

import "../../../../packages/settings/src/bot"
import { settingFields } from "../../../../packages/settings/src/settings"

const { schema } = settingFields().find((f) => f.key === "bot.rooms")!.field

test("bot.rooms takes a bot's name to one issue as owner/name#number, and nothing else", () => {
  for (const good of [
    {},
    { "example-bot": "example/room#1" },
    { a: "example/room.js#12", [`a${"0".repeat(29)}`]: "example/room.js#1" },
  ])
    expect(schema.safeParse(good).success).toBe(true)
  for (const name of ["", "Example", "1bot", "a_bot", "a/bot", "../bot", `a${"0".repeat(30)}`])
    expect([name, schema.safeParse({ [name]: "example/room#1" }).success]).toEqual([name, false])
  for (const issue of [
    "example/room",
    "example/room#0",
    "example/room#1x",
    "example#1",
    "example/room/x#1",
    "x example/room#1",
    "https://github.com/example/room#1",
  ])
    expect([issue, schema.safeParse({ a: issue }).success]).toEqual([issue, false])
})

test("two bots cannot share one issue, whatever its letter case", () => {
  const read = schema.safeParse({ a: "example/room#1", b: "Example/Room#1" })
  expect(read.error?.issues[0]?.message).toBe("two bots share one issue: give each its own room")
})
