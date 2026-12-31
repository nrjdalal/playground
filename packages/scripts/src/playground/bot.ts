import { dataDir } from "@packages/env/data-dir"
import { machineSettings, readPolicyOrDefaults, secretIn } from "@packages/settings"

import { keychainItem } from "../../../../api/hono/src/lib/keychain"
import { answerOf, lockRoom, readRoom, type Room, roomsOf, saveRoom } from "../bot-room"
import { GH_LONG_MS, GH_TIMEOUT_MS, ghAuthPath, ghDown } from "../gh-read"
import { thisMachine } from "../local-model/state"
import { run, sendAs } from "../ops-job/job"
import type { Run, Send } from "../ops-tick/tick"

// playground bot send <name> [--re <comment link>] "<text>": one comment in an outside bot's room (bot.rooms), then one call to the bot's webhook, which holds no words, so the bot reads them in the room. Nothing is sent twice, whatever fails.

export type BotIo = {
  data: string
  err: (line: string) => void
  fetch: (url: string, init: RequestInit) => Promise<Response>
  gh: Run
  machine: string
  out: (line: string) => void
  // a value of this computer's secret store, read in this process alone
  secret: (item: string) => Promise<string | null>
  // one line to Ops through the ops relay
  tell: Send
  // the most a send may wait on the room's lock, and the bot's webhook may take to answer
  waitMs: number
  webhookMs: number
}

const USAGE = 'usage: playground bot send <name> [--re <comment link>] "<text>"'
// GitHub's own limit is 65,536 characters
const MAX_COMMENT = 60_000

// re is the link of the comment it answers, and comment is what goes out: the text under its heading.
type Words = { comment: string; re?: string; text: string }

// The heading is for people alone, since anyone can copy it: which comments are ours stays with their ids (bot-room.ts).
const wordsOf = (words: string[]): Words => {
  const re = words[0] === "--re" ? words[1] : undefined
  const text = words.slice(re === undefined ? 0 : 2).join(" ")
  return {
    comment: `**Playground** · ${re === undefined ? "new" : `re ${re}`}\n\n${text}`,
    re,
    text,
  }
}

// The room to post in, or why nothing may be sent.
const roomFor = async (
  name: string,
  { comment, re, text }: Words,
  io: BotIo,
): Promise<Room | string> => {
  const read = readPolicyOrDefaults(io.data)
  if (read.refusal !== undefined) return read.refusal
  if (machineSettings.get(read.settings, "machine.role")[io.machine] === "peer")
    return "this machine is a peer: send from the factory machine, which keeps the ids of our comments"
  const rooms = roomsOf(io.data)
  const room = rooms.find((r) => r.name === name)
  if (!room) {
    const set = rooms.map((r) => [r.name, `${r.repo}#${r.issue}`])
    const all = Object.fromEntries([...set, [name, "owner/name#number"]])
    return `bot.rooms names no ${name}: playground settings set bot.rooms '${JSON.stringify(all)}' --reason "<why>"`
  }
  if (!text.trim()) return "the text is empty"
  const link = `https://github.com/${room.repo}/issues/${room.issue}#issuecomment-`
  // GitHub gives a link in the repo's own case, which bot.rooms may not have
  if (re !== undefined && !new RegExp(`^${RegExp.escape(link)}\\d+$`, "i").test(re))
    return `--re takes the link of a comment in ${name}'s room: ${link}<id>`
  if (comment.length > MAX_COMMENT) return `the comment is over ${MAX_COMMENT} characters`
  const secret = secretIn(comment)
  if (secret) return `the comment holds ${secret}`
  const down = ghDown(ghAuthPath(io.data))
  if (down) return `gh unreachable: ${down}`
  const { out } = await io.gh(
    ["gh", "api", `repos/${room.repo}`, "--jq", ".private"],
    GH_TIMEOUT_MS,
  )
  return out.trim() === "true" ? room : `${room.repo} does not read as a private repo`
}

// Posts the comment under the room's lock: its text is kept in the state before anything goes out, and its id takes that place, so the look knows it as ours even when this process ends between the two. True once the comment is posted.
const post = async (room: Room, comment: string, io: BotIo): Promise<boolean> => {
  const until = Date.now() + io.waitMs
  let lock = lockRoom(io.data, room)
  while ("held" in lock && Date.now() < until) {
    await Bun.sleep(250)
    lock = lockRoom(io.data, room)
  }
  if ("held" in lock) {
    io.err("Nothing was sent: the room is in use; try again in a minute")
    return false
  }
  try {
    const before = await readRoom(io.data, room).catch((error: Error) => error.message)
    if (typeof before === "string") {
      io.err(`Nothing was sent: ${before}`)
      return false
    }
    await saveRoom(io.data, room, {
      ...before,
      sending: [...before.sending, { at: new Date().toISOString(), text: comment }],
    })
    const at = `repos/${room.repo}/issues/${room.issue}/comments`
    const { out } = await io.gh(
      ["gh", "api", "-i", "--method", "POST", at, "--input", "-"],
      GH_LONG_MS,
      JSON.stringify({ body: comment }),
    )
    const { body, status } = answerOf(out)
    if (status === 201) {
      const { html_url, id } = JSON.parse(body)
      await saveRoom(io.data, room, { ...before, ours: [...before.ours, id] })
      io.out(`Posted: ${html_url}`)
      return true
    }
    if (status < 500) {
      await saveRoom(io.data, room, before)
      io.err(`Nothing was posted: GitHub answered ${status}`)
    } else
      io.err(
        `GitHub gave no clear answer, so the comment may be posted: look at https://github.com/${room.repo}/issues/${room.issue} before you send it again`,
      )
    return false
  } finally {
    lock.release()
  }
}

// Calls the bot's webhook once, and answers why it failed, or null. The key goes to the kept address alone, so a redirect is an error, and no reason holds either value.
const call = async (name: string, io: BotIo): Promise<string | null> => {
  const address = await io.secret(`playground-bot-${name}-address`)
  const key = await io.secret(`playground-bot-${name}-webhook`)
  if (!key || !address?.startsWith("https://"))
    return "no https address or no key is kept for it, so it was not called"
  try {
    const { status } = await io.fetch(address, {
      headers: { Authorization: `Bearer ${key}` },
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(io.webhookMs),
    })
    return status === 200 ? null : `it answered ${status}`
  } catch (error) {
    return (error as Error).name === "TimeoutError"
      ? `it gave no answer in ${io.webhookMs / 1000} seconds, so a run may have started`
      : "the call broke off with no clear answer, so a run may have started"
  }
}

export async function runBot([verb, name, ...words]: string[], io: BotIo): Promise<number> {
  if (verb !== "send" || !name || words.length < (words[0] === "--re" ? 3 : 1)) {
    io.err(USAGE)
    return 2
  }
  const said = wordsOf(words)
  const room = await roomFor(name, said, io)
  if (typeof room === "string") {
    io.err(`Nothing was sent: ${room}`)
    return 1
  }
  if (!(await post(room, said.comment, io))) return 1
  const failed = await call(name, io)
  if (!failed) {
    io.out("The bot was called")
    return 0
  }
  const why = `the comment is posted, and the call to ${name}'s webhook failed: ${failed}`
  io.err(why)
  await io.tell("ops", `playground bot send: ${why}`)
  return 1
}

export const botIo = (): BotIo => ({
  data: dataDir(),
  err: console.error,
  fetch,
  gh: run,
  machine: thisMachine(),
  out: console.log,
  secret: (item) => keychainItem(item).read(),
  tell: sendAs("bot-rooms"),
  waitMs: 30_000,
  webhookMs: 10_000,
})
