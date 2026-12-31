import { join } from "node:path"

import { botSettings, readPolicyOrDefaults } from "@packages/settings"
import { z } from "zod"

import { takeLock } from "./playground/spawn"
import { writeAtomic } from "./write-atomic"

// An outside bot's room is one GitHub issue: playground bot send writes there, and ops-tick's bot-rooms beat hands each comment we did not post to the dispatcher. Both keep one state file, <data>/bot/<name>.json, under one lock.
export type Room = { issue: number; name: string; repo: string }

// Each room bot.rooms names, A to Z.
export const roomsOf = (data: string): Room[] => {
  const read = readPolicyOrDefaults(data)
  if (read.refusal !== undefined) throw new Error(read.refusal)
  return Object.entries(botSettings.get(read.settings, "bot.rooms"))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, at]) => {
      const [repo, issue] = at.split("#")
      return { issue: Number(issue), name, repo: repo! }
    })
}

// ours and sending alone say which comments are ours: the bot posts with the owner's own GitHub account, so an author check proves nothing, and anyone can copy a mark in the text. sending holds the text of a post that has no id yet and when it went out, so a send that broke off is still known by its words; etag answers the last read, and last is the newest comment handled.
const stateSchema = z.strictObject({
  etag: z.string().optional(),
  issue: z.string(),
  last: z.strictObject({ at: z.string(), id: z.number() }).optional(),
  ours: z.array(z.number()),
  sending: z.array(z.strictObject({ at: z.string(), text: z.string() })),
})
export type RoomState = z.infer<typeof stateSchema>

const statePath = (data: string, name: string) => join(data, "bot", `${name}.json`)

export const saveRoom = (data: string, { name }: Room, state: RoomState) =>
  writeAtomic(statePath(data, name), `${JSON.stringify(state)}\n`)

// The room's state, empty with no file, so a new room is read from its first comment. A file that does not read, or that is for another issue, throws, since a fresh start would hand over every comment again, ours included.
export const readRoom = async (data: string, { issue, name, repo }: Room): Promise<RoomState> => {
  const path = statePath(data, name)
  const at = `${repo}#${issue}`
  const file = Bun.file(path)
  if (!(await file.exists())) return { issue: at, ours: [], sending: [] }
  const state = stateSchema.safeParse(await file.json().catch(() => undefined))
  if (!state.success) throw new Error(`${path} does not read as a room's state`)
  if (state.data.issue !== at) throw new Error(`${path} is for another issue than bot.rooms names`)
  return state.data
}

// What gh api -i prints, as its status, its tag and its body; the status is NaN when no answer came.
export const answerOf = (out: string) => {
  const [head = "", ...body] = out.split(/\r?\n\r?\n/)
  return {
    body: body.join("\n\n"),
    etag: /etag: *([^\r\n]+)/i.exec(head)?.[1],
    status: Number(/^HTTP\/\S+ (\d{3})\b/.exec(head)?.[1]),
  }
}

export const lockRoom = (data: string, { name }: Room) =>
  takeLock(join(data, "bot"), `${name}.lock`)
