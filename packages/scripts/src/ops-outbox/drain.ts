import { readdir } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"

import { configDirOf } from "@packages/env/data-dir"

import { opsDir } from "../ops-job/job"
import { PEER_QUEUE } from "../playground/send"
import { writeAtomic } from "../write-atomic"

// Lines a session already has, by queue file: "<end offset>:<at>" keys, the end offset counted over the file's raw bytes, so a queue cut shorter and grown again hides no new line.
export type LineKeys = Record<string, string[]>

export const lineKey = (end: number, at: string): string => `${end}:${at}`

// The file alerts-wait/<name>.handed: the lines name's watch handed over, which drain leaves out.
export const handedPath = (outbox: string, name: string): string =>
  join(outbox, "alerts-wait", `${name}.handed`)

// The file the relay writes the lines it sends to, which a watch passes over; its keys older than an hour are dropped as drain writes it, but the send queue's, since a watch prints a send line at any age.
export const relayedPath = (outbox: string): string => join(outbox, "relayed.json")
const RELAYED_KEEP_MS = 60 * 60_000

// A keys file read as written; one that is missing, cut off or not JSON holds none, so a line goes out twice at worst.
export async function readKeys(path: string): Promise<LineKeys> {
  try {
    const parsed: unknown = JSON.parse(await Bun.file(path).text())
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {}
    const keys: LineKeys = {}
    for (const [file, list] of Object.entries(parsed))
      if (Array.isArray(list)) keys[file] = list.filter((k) => typeof k === "string")
    return keys
  } catch {
    return {}
  }
}

// A queue's lines past `from` up to `end`, each with the raw-byte offset it ends at, NUL padding stripped from its text.
const linesOf = (bytes: Uint8Array, from: number, end: number): { end: number; text: string }[] => {
  const out: { end: number; text: string }[] = []
  let start = from
  while (start < end) {
    const stop = bytes.indexOf(10, start)
    const text = readNulFree(bytes.subarray(start, stop))
    start = stop + 1
    if (text) out.push({ end: start, text })
  }
  return out
}

export type Queued = { at: string; from?: string; job: string; text: string; to: string }

// A queue's bytes, NUL padding stripped as one read, so drain, pending and newerLine read the same bytes the same way.
const readNulFree = (bytes: Uint8Array): string =>
  new TextDecoder().decode(bytes.filter((byte) => byte !== 0))

// A queue file's job, from its name alone (ops-<job>.jsonl), never from a line it holds.
export const jobOf = (file: string): string => file.slice("ops-".length, -".jsonl".length)

// A line as a session reads it, led by its queue file's job, so the line's own words never name the job that sent it.
export const tagged = (file: string, text: string): string => `[ops-${jobOf(file)}] ${text}`

// A line's words, led by its sender's name when it has one, as a playground send's has.
export const said = (entry: { from?: string; text?: string }): string =>
  `${entry.from ? `${entry.from}: ` : ""}${entry.text ?? ""}`

// The names of this machine's sessions, from Claude Code's registry ({name, sessionId} files, as scripts/hooks/role.ts reads it) in each config dir given, an unreadable one naming none: Ops' own dir and ~/.claude, where spawn.sh starts a session when inscope sets a CLAUDE_CONFIG_DIR for Ops alone.
export async function localNames(
  configDirs: string[] = [...new Set([configDirOf(process.env), join(homedir(), ".claude")])],
): Promise<Set<string>> {
  const names = new Set<string>()
  for (const configDir of configDirs) {
    const dir = join(configDir, "sessions")
    for (const file of await readdir(dir).catch(() => [])) {
      if (!file.endsWith(".json")) continue
      const entry = (await Bun.file(join(dir, file))
        .json()
        .catch(() => null)) as { name?: unknown } | null
      if (typeof entry?.name === "string") names.add(entry.name)
    }
  }
  return names
}

// The outbox lines notify.sh queued since the last drain that no manager's watch handed over (alerts-wait/<name>.handed), oldest first, for Ops' sweep to send whole (a script cannot SendMessage, ADR 0010), each its job and its text's lead tag read from its queue file (`tagged`); cursor.json holds each queue's byte offset, and is rewritten only when it moved, the move relay-watch in ops-tick reads; a first run starts it at every queue's end. An ops-peer line goes out only when its to is one of this machine's sessions, the backstop for one with no alerts-wait running; every other one stays in its file, read on the other machine, and the cursor moves past it. NUL padding from an unclean shutdown is stripped before a line parses, so padding is skipped not a bad line.
export async function drain(outbox: string, here?: Set<string>): Promise<Queued[]> {
  if (await Bun.file(join(outbox, "relay.py")).exists())
    throw new Error(`${outbox}/relay.py owns cursor.json here: its relay sends these lines`)
  const cursorPath = join(outbox, "cursor.json")
  const raw = await Bun.file(cursorPath)
    .text()
    .catch(() => null)
  const cursor: Record<string, number> = raw ? JSON.parse(raw) : {}
  const queues = (await readdir(outbox).catch(() => []))
    .filter((f) => /^ops-.+\.jsonl$/.test(f))
    .sort()
  const next = { ...cursor }
  const out: Queued[] = []
  const handed = new Map<string, LineKeys>()
  const sent: LineKeys = {}
  for (const file of queues) {
    const bytes = new Uint8Array(await Bun.file(join(outbox, file)).arrayBuffer())
    if (raw === null) {
      next[file] = bytes.length
      continue
    }
    const from = (cursor[file] ?? 0) > bytes.length ? 0 : (cursor[file] ?? 0)
    const end = bytes.lastIndexOf(10) + 1
    if (end <= from) continue
    for (const line of linesOf(bytes, from, end)) {
      let queued: Queued
      try {
        queued = JSON.parse(line.text) as Queued
      } catch {
        throw new Error(`${file}: unreadable line at byte ${from}: ${line.text.slice(0, 120)}`)
      }
      if (file === PEER_QUEUE && !(here ??= await localNames()).has(queued.to)) continue
      const key = lineKey(line.end, queued.at)
      if (!handed.has(queued.to))
        handed.set(queued.to, await readKeys(handedPath(outbox, queued.to)))
      if (handed.get(queued.to)![file]?.includes(key)) continue
      out.push({ ...queued, job: jobOf(file), text: tagged(file, said(queued)) })
      ;(sent[file] ??= []).push(key)
    }
    next[file] = end
  }
  if (out.length > 0) await writeRelayed(outbox, sent)
  if (raw === null || queues.some((file) => next[file] !== cursor[file]))
    await writeAtomic(cursorPath, JSON.stringify(next))
  return out.sort((a, b) => a.at.localeCompare(b.at))
}

// The keys the relay sent, added to relayed.json before the cursor moves, so a crash between the two repeats a line and loses none.
async function writeRelayed(outbox: string, sent: LineKeys): Promise<void> {
  const kept = await readKeys(relayedPath(outbox))
  const floor = Date.now() - RELAYED_KEEP_MS
  const next: LineKeys = {}
  for (const file of new Set([...Object.keys(kept), ...Object.keys(sent)])) {
    const keys = [...(kept[file] ?? []), ...(sent[file] ?? [])].filter(
      (key) =>
        file === PEER_QUEUE ||
        Date.parse(key.slice(key.indexOf(":") + 1)) >= floor ||
        sent[file]?.includes(key),
    )
    if (keys.length > 0) next[file] = keys
  }
  await writeAtomic(relayedPath(outbox), JSON.stringify(next))
}

// The queues holding a whole line past cursor.json's offset, which the next drain would send, read without moving the cursor. Before a first drain, which starts every queue at its end, a relay that has never run: the queues holding a line stamped at or after `since`, none without it.
export async function pending(outbox: string, since?: string): Promise<string[]> {
  const raw = await Bun.file(join(outbox, "cursor.json"))
    .text()
    .catch(() => null)
  if (raw === null && !since) return []
  const cursor: Record<string, number> = raw ? JSON.parse(raw) : {}
  const waiting: string[] = []
  const handed = new Map<string, LineKeys>()
  for (const file of (await readdir(outbox).catch(() => []))
    .filter((f) => /^ops-.+\.jsonl$/.test(f))
    .sort()) {
    const bytes = new Uint8Array(await Bun.file(join(outbox, file)).arrayBuffer())
    if (raw === null) {
      if (newerLine(bytes, Date.parse(since!))) waiting.push(file)
      continue
    }
    const from = (cursor[file] ?? 0) > bytes.length ? 0 : (cursor[file] ?? 0)
    const end = bytes.lastIndexOf(10) + 1
    for (const line of linesOf(bytes, from, end)) {
      let held = false
      try {
        const queued = JSON.parse(line.text) as Queued
        if (!handed.has(queued.to))
          handed.set(queued.to, await readKeys(handedPath(outbox, queued.to)))
        held = !!handed.get(queued.to)![file]?.includes(lineKey(line.end, queued.at))
      } catch {}
      if (!held) {
        waiting.push(file)
        break
      }
    }
  }
  return waiting
}

// Whether a queue's lines, NUL padding stripped, hold one whose `at` is at or after `since`, an unreadable line counting as none.
const newerLine = (bytes: Uint8Array, since: number): boolean =>
  readNulFree(bytes)
    .split("\n")
    .slice(0, -1)
    .some((line) => {
      try {
        return Date.parse((JSON.parse(line) as Queued).at) >= since
      } catch {
        return false
      }
    })

if (import.meta.main)
  for (const q of await drain(join(opsDir(), "outbox"))) console.log(JSON.stringify(q))
