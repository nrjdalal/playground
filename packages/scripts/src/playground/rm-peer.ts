import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, join, resolve } from "node:path"

import { dataDir } from "@packages/env/data-dir"
import { deleteWeights, isWeights, type Roots } from "@packages/safe-delete"

import STATUSES from "../../../../scripts/roster-statuses.json"
import { dropPaths, readRecord } from "../machine-record/record"
import { mainCheckout } from "../main-checkout"
import { CARD_ID } from "../ops-tick/unused-card"
import { sessionName } from "../trash"
import { removePath, rmArgs, type RmDeps, rmDeps } from "./rm"
import { removeSet, shardSet, sizesOf } from "./shards"

// The far end of an approved removal on a peer's own machine, run from there by the ssh `peerArgv` shapes: <path> <bytes> <card>, a path on the record or under a recorded folder at the card's exact size, re-checked here before the same deleteWeights drops it.
export const RM_PEER_USAGE =
  "usage: playground rm --card <id> --peer <machine> <path> (a far end takes <path> <bytes> <card>, or --bytes <path> to read its size alone) | [--worktree] <path> --peer <machine> (a far end takes --session <name> then rm's words, the roster on stdin)"

export type RmPeerDeps = {
  data: string
  home: string
  main: string
  session: () => Promise<string> | string
}

// This peer's machine record and the folders on it.
const recordOf = async (deps: RmPeerDeps) => {
  const { entries } = await readRecord(deps.data).catch(() => ({ entries: [] }))
  return {
    entries,
    folders: entries.filter((entry) => entry.kind === "folder").map((entry) => entry.path),
  }
}

// --bytes <path>: the sizes a delete decision's removal is held to, since the decision names none, each file the path names as "<bytes> <ms anything in it last changed> <path>"; read-only, and only for model weights, the one kind a peer's card removes.
const printSizes = async (path: string, deps: RmPeerDeps): Promise<number> => {
  if (!isWeights(path, deps.home, (await recordOf(deps)).folders)) {
    console.error(
      `playground: ${path} is no model weights here, all a card removes on a peer, so it stays`,
    )
    return 1
  }
  try {
    for (const file of sizesOf(path)) console.log(`${file.bytes} ${file.newest} ${file.path}`)
    return 0
  } catch (error) {
    console.error(
      `playground: ${path} does not read whole (${(error as Error).message}), so it stays`,
    )
    return 1
  }
}

// The peer's far end: <path> <bytes> <card>, or why the bytes or card do not read, a path on the record or under a recorded folder at its exact size, re-checked on this peer and deleted with the same deleteWeights, its record entry dropped.
export async function runRmPeer(words: string[], deps: RmPeerDeps): Promise<number> {
  if (words[0] === "--bytes" && words.length === 2) return printSizes(words[1]!, deps)
  if (words.length < 3) {
    console.error(`playground: ${RM_PEER_USAGE}`)
    return 2
  }
  const [path, bytesText, card] = words
  const bytes = Number(bytesText)
  if (!/^\d+$/.test(bytesText) || !Number.isInteger(bytes) || bytes <= 0) {
    console.error(`playground: ${bytesText} is not ${path}'s bytes`)
    return 2
  }
  if (!CARD_ID.test(card)) {
    console.error(`playground: ${card} is not a card's id`)
    return 2
  }
  // recorded: the path is on this peer's own machine record, or isWeights accepts it under ~/models or a recorded folder, so the peer uses the one shared rule
  const { entries, folders } = await recordOf(deps)
  if (!entries.some((entry) => entry.path === path) && !isWeights(path, deps.home, folders)) {
    console.error(`playground: ${path} is not on the machine record, so it stays`)
    return 1
  }
  const roots: Roots = { home: deps.home, main: deps.main, trash: join(deps.data, "trash") }
  const session = await deps.session()
  const set = shardSet(path)
  if (!set) {
    const done = deleteWeights(
      path,
      { approved: { bytes, card }, folders, reason: `card ${card}`, session },
      roots,
    )
    if ("refused" in done) {
      console.error(`playground: ${done.refused}`)
      // a protected or tripwire refusal exits 3, so the near end tells the dispatcher of it as a local one does
      return done.kind === "refused" ? 1 : 3
    }
    const logged = `Deleted ${path} outright (${done.size} bytes), as card ${card} approved on the peer; ${join(roots.trash, "deleted.jsonl")} logs it`
    const dropped = await dropPaths(deps.data, [path]).catch(() => [])
    console.log(dropped.length ? `${logged}; its machine record entry is dropped` : logged)
    return 0
  }
  const done = removeSet(set, { bytes, card }, { folders, reason: `card ${card}`, session }, roots)
  if ("refused" in done) {
    console.error(`playground: ${done.refused}`)
    // a protected or tripwire refusal exits 3, so the near end tells the dispatcher of it as a local one does
    return done.kind === "refused" ? 1 : 3
  }
  const logged = `Deleted the ${set.length} shards outright (${done.size} bytes), as card ${card} approved on the peer; ${join(roots.trash, "deleted.jsonl")} logs it`
  const dropped = await dropPaths(deps.data, set).catch(() => [])
  console.log(dropped.length ? `${logged}; its machine record entries are dropped` : logged)
  return 0
}

// A file's text, or none when it cannot be read, which agentsOf then refuses.
const textOf = (path: string): string => {
  try {
    return readFileSync(path, "utf8")
  } catch {
    return ""
  }
}

// A roster's agents list, or null when its text does not parse with one, so a missing or broken roster refuses rather than read as no holder.
const agentsOf = (text: string): unknown[] | null => {
  try {
    const agents = (JSON.parse(text) as { agents?: unknown } | null)?.agents
    return Array.isArray(agents) ? agents : null
  } catch {
    return null
  }
}

type Row = { machine?: unknown; name?: unknown; status?: unknown } | null

// Why a session's scratch folder on this peer stays, or null: its path is not written whole as a real folder directly in this data folder's scratch/ or scratchpad/, reached through no symlink; a live row in either roster names it, as itself or as `<folder>-<role>`; or no row says it ended, in the sent roster or the peer's own (a row there with a machine tells of another one), since a session started after the roster was read has no row yet.
const scratchRefusal = (path: string, data: string, sent: Row[], own: Row[]): string | null => {
  const at = resolve(path)
  const folders = ["scratch", "scratchpad"].map((dir) => join(realpathSync(data), dir))
  if (
    at !== path ||
    !folders.includes(dirname(at)) ||
    !lstatSync(at, { throwIfNoEntry: false })?.isDirectory() ||
    realpathSync(at) !== at
  )
    return `${path} is not a real folder directly in ${folders.join(" or ")}, so it stays`
  const name = basename(at)
  const live = [...sent, ...own].find(
    (row) =>
      STATUSES.live.includes(String(row?.status)) &&
      (row?.name === name || String(row?.name).startsWith(`${name}-`)),
  )
  if (live) return `${path} is held by ${live.name}, which the roster lists as ${live.status}`
  const ended = [...sent, ...own.filter((row) => !row?.machine)].some(
    (row) => row?.name === name && row.status === "ended",
  )
  return ended ? null : `no roster row says ${name} has ended, so ${path} stays`
}

// The peer's far end of rm --peer without a card: --session <name>, then rm's own --worktree words or an ended session's scratch folder (scratchRefusal), its hold check read against the roster the roster's machine sent on stdin and the peer's own (its checkers' rows), merged and written 0600 in a mkdtemp folder of this one removal's own, which goes on every way out; no sent roster, or one that will not parse, refuses, so the peer's own never stands in alone, and a peer's own that will not parse refuses too, while an absent one leaves the sent one alone; a protected or tripwire refusal exits 3, so the roster's machine tells its dispatcher.
export async function runRmPeerMove(
  words: string[],
  roster: string,
  deps: RmDeps,
): Promise<number> {
  const [flag, session, ...rest] = words
  const args =
    flag === "--session" && session && !session.startsWith("--")
      ? rmArgs(rest)
      : { error: RM_PEER_USAGE }
  if (
    "error" in args ||
    !("worktree" in args) ||
    args.peer !== undefined ||
    args.card !== undefined ||
    args.stray
  ) {
    console.error(`playground: ${RM_PEER_USAGE}`)
    return 2
  }
  const what = args.worktree ? "no worktree" : "no folder"
  const sent = agentsOf(roster)
  if (!sent) {
    console.error(
      `playground: no roster reached the peer from the roster's machine, so ${what} is removed`,
    )
    return 1
  }
  const ownPath = join(deps.data, "roster.json")
  const own = existsSync(ownPath) ? agentsOf(textOf(ownPath)) : []
  if (!own) {
    console.error(
      `playground: the peer's own roster ${ownPath} does not parse, so ${what} is removed`,
    )
    return 1
  }
  const kept = args.worktree
    ? null
    : scratchRefusal(args.path, deps.data, sent as Row[], own as Row[])
  if (kept) {
    console.error(`playground: ${kept}`)
    return 1
  }
  const dir = mkdtempSync(join(deps.data, "rm-peer-roster-"))
  const file = join(dir, "roster.json")
  try {
    writeFileSync(file, JSON.stringify({ agents: [...sent, ...own] }), { mode: 0o600 })
    const moved = await removePath(args, session!, { ...deps, roster: file }, (line) =>
      console.log(`playground: ${line}`),
    )
    if (!moved.ok) {
      console.error(`playground: ${moved.line}`)
      return moved.protected ? 3 : 1
    }
    console.log(moved.line)
    return 0
  } finally {
    rmSync(file, { force: true })
    rmdirSync(dir)
  }
}

if (import.meta.main) {
  void (async () => {
    const home = process.env.HOME || homedir()
    const words = process.argv.slice(2)
    const code =
      words[0] === "--session"
        ? await runRmPeerMove(
            words,
            await Bun.stdin.text(),
            rmDeps(join(import.meta.dir, "..", "..", "..", "..")),
          )
        : await runRmPeer(words, {
            data: dataDir(),
            home,
            main: mainCheckout(),
            session: sessionName,
          })
    process.exit(code)
  })()
}
