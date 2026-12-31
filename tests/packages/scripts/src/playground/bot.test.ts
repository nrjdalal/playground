import { afterAll, describe, expect, test } from "bun:test"
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { lockRoom, type RoomState } from "../../../../../packages/scripts/src/bot-room"
import { botRooms } from "../../../../../packages/scripts/src/ops-tick/bot-rooms"
import { type BotIo, runBot } from "../../../../../packages/scripts/src/playground/bot"
import { storeWith } from "../../../../scripts/hooks/render-set"
import { type Answer, fakeRun } from "../ops-tick/fake-run"

const DIR = mkdtempSync(join(tmpdir(), "bot-send-"))
const ADDRESS = "https://bot.example/hook"
const KEY = "made-up-key"
const TEXT = "is the build green?\nsay why"
const POSTS = `**Playground** · new\n\n${TEXT}`
const LINK = "https://github.com/example/room/issues/1#issuecomment-7"
const ROOM = { issue: 1, name: "example-bot", repo: "example/room" }

// The bot's webhook as a stub on loopback, which records each call and answers what the test asks; a path under /moved is where a redirect would land.
const calls: { auth: string | null; body: string; method: string; path: string }[] = []
let reply = async (): Promise<Response> => new Response("ok")
const hook = Bun.serve({
  fetch: async (req) => {
    calls.push({
      auth: req.headers.get("authorization"),
      body: await req.text(),
      method: req.method,
      path: new URL(req.url).pathname,
    })
    return reply()
  },
  hostname: "127.0.0.1",
  port: 0,
})
afterAll(async () => {
  await hook.stop(true)
  rmSync(DIR, { force: true, recursive: true })
})

const POSTED: Answer = {
  out: `HTTP/2.0 201 Created\r\nEtag: "x"\r\n\r\n${JSON.stringify({ html_url: "https://github.com/example/room/issues/1#issuecomment-9", id: 9 })}`,
}
type Made = {
  // short for the case that must run out alone, since a busy runner can stall the others past a short limit
  limits?: { waitMs?: number; webhookMs?: number }
  // the settings a test wrote itself stay
  broken?: boolean
  // what GitHub answers to the post, and to the read of the repo
  posted?: Answer
  repo?: string
  role?: string
  secrets?: Record<string, string>
  webhook?: () => Promise<Response>
}
const send = async (
  name: string,
  words: string[],
  {
    broken,
    limits,
    posted = POSTED,
    repo = "true\n",
    role = "factory",
    secrets,
    webhook,
  }: Made = {},
) => {
  const data = join(DIR, name)
  if (!broken)
    storeWith(
      data,
      {},
      {
        "bot.rooms": { "example-bot": "example/room#1" },
        "machine.role": { here: role },
      },
    )
  calls.length = 0
  reply = webhook ?? (async () => new Response("ok"))
  const { inputs, run, runs } = fakeRun({ "--method POST": posted, "--jq .private": repo })
  const said: string[] = []
  const told: string[] = []
  const kept = secrets ?? {
    "playground-bot-example-bot-address": ADDRESS,
    "playground-bot-example-bot-webhook": KEY,
  }
  const io: BotIo = {
    data,
    err: (line) => said.push(line),
    fetch: (url, init) => fetch(url.replace("https://bot.example/", hook.url.href), init),
    gh: run,
    machine: "here",
    out: (line) => said.push(line),
    secret: async (item) => kept[item] ?? null,
    tell: async (to, text) => told.push(`${to}: ${text}`) > 0,
    waitMs: 30_000,
    webhookMs: 10_000,
    ...limits,
  }
  const code = await runBot(words, io)
  const posts = runs.filter((argv) => argv.includes("POST"))
  const all = JSON.stringify([runs, said, told])
  for (const secret of [KEY, "bot.example"]) expect(all).not.toContain(secret)
  return { code, data, inputs, posts, said, told }
}
const statePath = (data: string) => join(data, "bot", "example-bot.json")
const stateOf = (data: string) => JSON.parse(readFileSync(statePath(data), "utf8")) as RoomState

describe("playground bot send", () => {
  test("it posts the text under its heading as JSON on stdin, keeps the id, then calls the webhook once with no words", async () => {
    const { code, data, inputs, posts, said, told } = await send("sends", [
      "send",
      "example-bot",
      TEXT,
    ])
    expect(code).toBe(0)
    expect(posts).toEqual([
      [
        "gh",
        "api",
        "-i",
        "--method",
        "POST",
        "repos/example/room/issues/1/comments",
        "--input",
        "-",
      ],
    ])
    expect(inputs.map((input) => JSON.parse(input))).toEqual([{ body: POSTS }])
    expect(calls).toEqual([{ auth: `Bearer ${KEY}`, body: "", method: "POST", path: "/hook" }])
    expect(said).toEqual([
      "Posted: https://github.com/example/room/issues/1#issuecomment-9",
      "The bot was called",
    ])
    expect(told).toEqual([])
    expect(stateOf(data)).toEqual({ issue: "example/room#1", ours: [9], sending: [] })
    expect(statSync(statePath(data)).mode & 0o777).toBe(0o600)
  })

  test("--re names the comment it answers, in whatever case the link holds the room", async () => {
    for (const [name, link] of [
      ["re", LINK],
      ["re-case", LINK.replace("example/room", "Example/Room")],
    ] as const) {
      const { code, inputs } = await send(name, ["send", "example-bot", "--re", link, TEXT])
      expect(code).toBe(0)
      expect(inputs.map((input) => JSON.parse(input))).toEqual([
        { body: `**Playground** · re ${link}\n\n${TEXT}` },
      ])
    }
  })

  test("--re with anything but a link to a comment in that room sends nothing and shows the form", async () => {
    for (const [i, link] of [
      "7",
      "https://github.com/example/room/issues/1",
      "https://github.com/example/room/issues/1#issuecomment-",
      "https://github.com/example/room/issues/12#issuecomment-7",
      "https://github.com/example/other/issues/1#issuecomment-7",
      `${LINK} and more`,
      `${LINK}\n`,
      `see ${LINK}`,
    ].entries()) {
      const words = ["send", "example-bot", "--re", link, TEXT]
      const { code, posts, said } = await send(`re-wrong-${i}`, words)
      expect([link, code, posts, calls]).toEqual([link, 1, [], []])
      expect(said).toEqual([
        "Nothing was sent: --re takes the link of a comment in example-bot's room: https://github.com/example/room/issues/1#issuecomment-<id>",
      ])
    }
  })

  test("each refusal says why and sends nothing", async () => {
    const LONGEST = 60_000 - (POSTS.length - TEXT.length)
    const token = `xoxp-${"1".repeat(12)}`
    const refusals: [string, string[], Made, string][] = [
      ["peer", ["example-bot", TEXT], { role: "peer" }, "this machine is a peer"],
      [
        "no-room",
        ["other-bot", TEXT],
        {},
        `bot.rooms names no other-bot: playground settings set bot.rooms '{"example-bot":"example/room#1","other-bot":"owner/name#number"}' --reason "<why>"`,
      ],
      ["empty", ["example-bot", " \n"], {}, "the text is empty"],
      ["empty-re", ["example-bot", "--re", LINK, " \n"], {}, "the text is empty"],
      [
        "long",
        ["example-bot", "x".repeat(LONGEST + 1)],
        {},
        "the comment is over 60000 characters",
      ],
      ["secret", ["example-bot", `use ${token}`], {}, "the comment holds a Slack token"],
      [
        "public",
        ["example-bot", TEXT],
        { repo: "false\n" },
        "example/room does not read as a private",
      ],
      [
        "unread",
        ["example-bot", TEXT],
        { repo: "gh: Not Found (HTTP 404)" },
        "example/room does not read as a private",
      ],
    ]
    for (const [name, words, made, why] of refusals) {
      const { code, posts, said } = await send(`refuses-${name}`, ["send", ...words], made)
      expect([code, posts, calls]).toEqual([1, [], []])
      expect(said).toEqual([expect.stringContaining(`Nothing was sent: ${why}`)])
      expect(said[0]).not.toContain(token)
    }
    const down = { at: new Date().toISOString(), ok: false, reason: "gh hangs" }
    mkdirSync(join(DIR, "gh-down", "ops", "tick"), { recursive: true })
    writeFileSync(join(DIR, "gh-down", "ops", "tick", "gh-auth.json"), JSON.stringify(down))
    const unread = await send("gh-down", ["send", "example-bot", TEXT])
    expect([unread.posts, unread.said]).toEqual([
      [],
      ["Nothing was sent: gh unreachable: gh hangs"],
    ])
    expect((await send("usage", ["send", "example-bot"])).code).toBe(2)
    expect((await send("usage-re", ["send", "example-bot", "--re"])).code).toBe(2)
    expect((await send("usage-link", ["send", "example-bot", "--re", LINK])).code).toBe(2)
    expect((await send("verb", ["read", "example-bot", TEXT])).code).toBe(2)
    expect((await send("longest", ["send", "example-bot", "x".repeat(LONGEST)])).code).toBe(0)
  })

  test("settings that do not read send nothing", async () => {
    const data = join(DIR, "settings")
    storeWith(data, {})
    const policy = join(data, "extensions", "policy.json")
    chmodSync(dirname(policy), 0o755)
    chmodSync(policy, 0o644)
    writeFileSync(policy, "{")
    const { code, posts, said } = await send("settings", ["send", "example-bot", TEXT], {
      broken: true,
    })
    expect([code, posts, calls]).toEqual([1, [], []])
    expect(said).toEqual([expect.stringMatching(/^Nothing was sent: .*policy\.json/)])
  })

  test("it waits for a room that is in use for a moment", async () => {
    const lock = lockRoom(join(DIR, "waits"), ROOM)
    setTimeout(() => "release" in lock && lock.release(), 50)
    expect((await send("waits", ["send", "example-bot", TEXT])).code).toBe(0)
  })

  test("a room in use, or a state file that does not read, sends nothing", async () => {
    const data = join(DIR, "in-use")
    const lock = lockRoom(data, ROOM)
    const held = await send("in-use", ["send", "example-bot", TEXT], { limits: { waitMs: 300 } })
    expect([held.code, held.posts, calls]).toEqual([1, [], []])
    expect(held.said[0]).toContain("the room is in use")
    if ("release" in lock) lock.release()
    mkdirSync(dirname(statePath(data)), { recursive: true })
    writeFileSync(statePath(data), "{")
    const broken = await send("in-use", ["send", "example-bot", TEXT])
    expect([broken.code, broken.posts, calls]).toEqual([1, [], []])
    expect(broken.said[0]).toContain("does not read as a room's state")
    expect(readFileSync(statePath(data), "utf8")).toBe("{")
  })

  test("a post that GitHub refused leaves no text behind, and one with no clear answer does, each with no call", async () => {
    const refused = await send("refused", ["send", "example-bot", TEXT], {
      posted: {
        code: 1,
        err: "gh: Forbidden (HTTP 403)\n",
        out: "HTTP/2.0 403 Forbidden\r\n\r\n{}",
      },
    })
    expect(refused.said).toEqual(["Nothing was posted: GitHub answered 403"])
    expect(stateOf(refused.data).sending).toEqual([])
    for (const [name, posted] of [
      ["timed-out", { code: 143, out: "" }],
      ["server-error", { code: 1, out: "HTTP/2.0 502 Bad Gateway\r\n\r\n{}" }],
    ] as const) {
      const unclear = await send(name, ["send", "example-bot", TEXT], { posted })
      expect(unclear.said[0]).toContain("look at https://github.com/example/room/issues/1 before")
      expect([unclear.code, unclear.posts.length]).toEqual([1, 1])
      expect(stateOf(unclear.data)).toMatchObject({ ours: [], sending: [{ text: POSTS }] })
    }
    expect(calls).toEqual([])
  })

  test("after a send that broke off once its comment was up, the look takes that comment as ours", async () => {
    const { data } = await send("crash", ["send", "example-bot", TEXT], { posted: { code: 137 } })
    const at = new Date().toISOString().replace(/\.\d{3}Z$/, "Z")
    const comments = [{ body: POSTS, created_at: at, html_url: "https://github.com/x", id: 9 }]
    const lines: string[] = []
    await botRooms(async (_, text) => lines.push(text) > 0)({
      now: new Date(),
      ops: join(data, "ops"),
      repo: "/repo",
      run: fakeRun({ gh: `HTTP/2.0 200 OK\r\n\r\n${JSON.stringify(comments)}` }).run,
      send: async (_, text) => lines.push(text) > 0,
    })
    expect(lines).toEqual([])
    expect(stateOf(data)).toMatchObject({ last: { at, id: 9 }, sending: [] })
  })
})

describe("a webhook that fails", () => {
  const COMMENT = "the comment is posted, and the call to example-bot's webhook failed: "

  test("it is called once, the comment stays, Ops hears why, and the exit is 1", async () => {
    const cases: [string, () => Promise<Response>, string][] = [
      ["status", async () => new Response("no", { status: 401 }), "it answered 401"],
      [
        "slow",
        async () => {
          await Bun.sleep(600)
          return new Response("ok")
        },
        "it gave no answer in 0.2 seconds, so a run may have started",
      ],
      [
        "moved",
        async () => Response.redirect(`${hook.url.href}moved`, 307),
        "the call broke off with no clear answer, so a run may have started",
      ],
    ]
    for (const [name, webhook, why] of cases) {
      const { code, data, posts, said, told } = await send(
        `webhook-${name}`,
        ["send", "example-bot", TEXT],
        { limits: name === "slow" ? { webhookMs: 200 } : {}, webhook },
      )
      expect([code, posts.length, calls.length]).toEqual([1, 1, 1])
      expect(said.at(-1)).toBe(`${COMMENT}${why}`)
      expect(told).toEqual([`ops: playground bot send: ${COMMENT}${why}`])
      expect(stateOf(data).ours).toEqual([9])
    }
  })

  test("with no key, no address, or one that is not https, no call is made", async () => {
    const kept: Record<string, string>[] = [
      { "playground-bot-example-bot-address": ADDRESS },
      { "playground-bot-example-bot-webhook": KEY },
      {
        "playground-bot-example-bot-address": "http://bot.example/hook",
        "playground-bot-example-bot-webhook": KEY,
      },
    ]
    for (const [i, secrets] of kept.entries()) {
      const sent = await send(`no-secret-${i}`, ["send", "example-bot", TEXT], { secrets })
      expect([sent.code, calls]).toEqual([1, []])
      expect(sent.told[0]).toContain(
        "no https address or no key is kept for it, so it was not called",
      )
    }
  })
})
