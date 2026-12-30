// playground update's last step: each peer's Playground clone moves to the commit this checkout reached, so a job that runs from a peer's clone (the relay) runs the same code.

import { orgOf } from "@packages/config/org"
import { parse } from "dotenv"

import { writeAtomic } from "../write-atomic"

// One ssh call to its end within its timeout: its stdout as its output, with its stderr after it only when it failed, since ssh and git also write warnings there on a success.
export type PeerRun = (argv: string[], timeoutMs: number) => Promise<{ code: number; out: string }>

export const spawnPeerRun: PeerRun = async (argv, timeout) => {
  const proc = Bun.spawn(argv, { stderr: "pipe", stdin: "ignore", stdout: "pipe", timeout })
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { code, out: code === 0 ? out : `${out}${err}` }
}

const SHA = /^[0-9a-f]{40}$/
export const READ_MS = 30_000
const STEP_MS = 15 * 60_000

// where a peer's clone sits, kept beside the peer's config, since the machine record's peer add reads it too
export { cloneOf } from "@packages/config/org"

// ssh's argv to one peer as the System panel's peer read builds it (peerArgv, api/hono/src/lib/system/peer.ts): no prompt, a short connect, and remote words fixed here but the clone's path and the sha, each checked before it gets here
export const ssh = (key: string | undefined, target: string, words: string[]) => [
  "ssh",
  // a key is the only identity tried, as peerArgv tries it, so an agent holding many keys never spends the server's MaxAuthTries
  ...(key ? ["-i", key, "-o", "IdentitiesOnly=yes"] : []),
  "-o",
  "BatchMode=yes",
  "-o",
  // 5 where peerArgv waits 3, since the System panel reads every few seconds and an update reaches a peer once
  "ConnectTimeout=5",
  target,
  ...words,
]

const read = (clone: string) => ["git", "-C", clone, "status", "--porcelain", "--branch"]
// a worktree cut from the clone (a replay run) reads its hooks through the clone's git dir, so a move under it changes what its later runs see
const worktrees = (clone: string) => ["git", "-C", clone, "worktree", "list", "--porcelain"]

const fetch = (clone: string) => ["git", "-C", clone, "fetch", "-q", "origin", "--tags"]
// a commit on the clone's HEAD that no remote branch holds, which a detached HEAD's status never shows and a checkout would drop
const ownCommit = (clone: string) => [
  "git",
  "-C",
  clone,
  "rev-list",
  "-n",
  "1",
  "HEAD",
  "--not",
  "--remotes",
]

// The move, a step at a time, so a failure names its step; each touches the clone alone, bun's own cache aside, which the clone's first install made.
const steps = (clone: string, sha: string): [string, string[]][] => [
  ["checkout", ["git", "-C", clone, "checkout", "-q", "--detach", sha]],
  // no run slot: no factory run shares a peer yet, so nice lets the peer's own work go first; a worker placed on a peer brings run-slot, and this install takes a slot then
  [
    "install",
    [
      "nice",
      "-n",
      "10",
      "~/.bun/bin/bun",
      "install",
      "--frozen-lockfile",
      "--ignore-scripts",
      "--cwd",
      clone,
    ],
  ],
]

const firstLine = (out: string, code: number) =>
  out
    .split("\n")
    .map((line) => line.trim())
    .find(Boolean) ?? `exit ${code}`

// Pure: what status --porcelain --branch says of the clone: its branch, null on a detached HEAD, and whether it holds changes of its own.
export const cloneState = (out: string) => {
  const [head = "", ...rest] = out.split("\n")
  const name = head.replace(/^## /, "").split(/\.\.\.| /)[0] ?? ""
  return {
    branch: name === "HEAD" || name === "" ? null : name,
    changed: rest.some((line) => line.trim() !== ""),
  }
}

// The peer's extensions root and its policy.json, the two files readRenderedSync reads (readRenderedSync in packages/settings/src/rendered.ts): no root is the default path, a root with no policy.json is the refusal every guard gives; either way the clone stays until ext init has run there.
export const EXTENSIONS_ROOT = "~/.playground/extensions"
export const missingExtensions = async (
  run: PeerRun,
  key: string | undefined,
  target: string,
): Promise<string | null> => {
  if ((await run(ssh(key, target, ["test", "-d", EXTENSIONS_ROOT]), READ_MS)).code !== 0)
    return `no extensions root (${EXTENSIONS_ROOT})`
  const policy = `${EXTENSIONS_ROOT}/policy.json`
  if ((await run(ssh(key, target, ["test", "-f", policy]), READ_MS)).code !== 0)
    return `the extensions root holds no policy.json (${policy})`
  return null
}

// One peer to the sha, as one line: at <sha7>, left as it is and why, or the step that failed.
const syncPeer = async (
  run: PeerRun,
  key: string | undefined,
  { name: peer, target }: { name: string; target: string },
  clone: string,
  sha: string,
): Promise<string> => {
  const state = await run(ssh(key, target, read(clone)), READ_MS)
  // ssh exits 255 for its own failures; any other code is git's on the peer, which ssh reached
  if (state.code !== 0)
    return `${state.code === 255 ? "not reached" : "read failed"}: ${firstLine(state.out, state.code)}`
  const { branch, changed } = cloneState(state.out)
  if (changed) return "local changes, left as it is"
  if (branch !== null && branch !== "main") return `on ${branch}, not main, left as it is`
  const listed = await run(ssh(key, target, worktrees(clone)), READ_MS)
  if (listed.code !== 0) return `worktree list failed: ${firstLine(listed.out, listed.code)}`
  // a worktree whose folder is gone reads prunable until git worktree prune, and uses nothing
  const others =
    listed.out
      .split("\n\n")
      .filter((block) => /^worktree /m.test(block) && !/^prunable/m.test(block)).length - 1
  if (others > 0)
    return `${others} ${others === 1 ? "worktree uses" : "worktrees use"} the clone, left as it is`
  const noExtensions = await missingExtensions(run, key, target)
  if (noExtensions)
    return `${noExtensions}, so every guard there would refuse a call once the clone moves: run playground owner-run ext-init --on ${peer} first, clone left as it is`
  const fetched = await run(ssh(key, target, fetch(clone)), STEP_MS)
  if (fetched.code !== 0) return `fetch failed: ${firstLine(fetched.out, fetched.code)}`
  const own = await run(ssh(key, target, ownCommit(clone)), READ_MS)
  if (own.code !== 0) return `commit read failed: ${firstLine(own.out, own.code)}`
  const ownSha = own.out.trim()
  if (ownSha) return `commits of its own at ${ownSha.slice(0, 7)}, left as it is`
  for (const [name, words] of steps(clone, sha)) {
    const done = await run(ssh(key, target, words), STEP_MS)
    if (done.code === 0) continue
    // a frozen lockfile that does not match fails as itself, never as a plain install
    const why =
      name === "install" && /lockfile/i.test(done.out) ? "lockfile" : firstLine(done.out, done.code)
    return `${name} failed: ${why}`
  }
  return `at ${sha.slice(0, 7)}`
}

// Each peer's last sync, as ops/peer-sync.json keeps it: its line less the peer's name, the sha of each ship in a row it was left behind on, and whether Ops was told; the health beat reads it.
type PeerEntry = { alerted?: true; line: string; missed: string[] }
export type PeerRecord = Record<string, PeerEntry>
// Where the record goes, and the one line to Ops once a peer has stayed behind past one ship.
type Keep = { file: string; send: (text: string) => Promise<unknown> }

// Pure: a peer's entry after a sync to sha: a move clears it, a peer already at sha stays as it was; any other line adds sha to its missed ships, once, so the same ship's update run again is no second ship.
const nextEntry = (prev: PeerEntry | undefined, line: string, sha: string): PeerEntry => {
  if (line.startsWith("at ")) return { line, missed: [] }
  if (prev?.line === `at ${sha.slice(0, 7)}`) return prev
  const old = Array.isArray(prev?.missed) ? prev.missed : []
  const missed = old.includes(sha) ? old : [...old, sha]
  return { ...(prev?.alerted ? { alerted: true as const } : {}), line, missed }
}

// Writes each peer's entry, a record that does not parse starting over, and tells Ops once for each peer that has missed 2 ships or more; a send that fails is logged and tried again at the next update.
const keepRecord = async (
  keep: Keep,
  sha: string,
  lines: { line: string; name: string }[],
  log: (line: string) => void,
) => {
  const read: unknown = await Bun.file(keep.file)
    .json()
    .catch(() => null)
  const prev = (read !== null && typeof read === "object" ? read : {}) as PeerRecord
  const next: PeerRecord = {}
  for (const { line, name } of lines) {
    const entry = nextEntry(prev[name], line, sha)
    if (entry.missed.length >= 2 && !entry.alerted)
      try {
        await keep.send(
          `peer ${name}'s Playground clone has stayed behind main for ${entry.missed.length} ships (main is at ${sha.slice(0, 7)}): ${line}`,
        )
        entry.alerted = true
      } catch (error) {
        log(`peer sync: the alert to Ops did not send: ${(error as Error).message}`)
      }
    next[name] = entry
  }
  await writeAtomic(keep.file, `${JSON.stringify(next, null, 2)}\n`)
}

// Every peer the .env at envPath names, all at once, each clone at `clone` (cloneOf), one line each in their order, then each peer's entry in keep's record, which a .env with no peer left empties; it never throws, so the update's own result stands.
export const syncPeers = async (
  envPath: string,
  sha: string,
  clone: string | null,
  {
    keep,
    log = console.log,
    run = spawnPeerRun,
  }: { keep?: Keep; log?: (line: string) => void; run?: PeerRun } = {},
): Promise<void> => {
  const file = Bun.file(envPath)
  let cluster
  try {
    cluster = orgOf((await file.exists()) ? parse(await file.text()) : {}).cluster
  } catch (error) {
    log(
      `peer sync: ${envPath}'s PLAYGROUND_PEERS does not read, so no peer moved: ${(error as Error).message}`,
    )
    return
  }
  if (!cluster.peers.length) {
    if (keep && (await Bun.file(keep.file).exists()))
      await keepRecord(keep, sha, [], log).catch((error: Error) =>
        log(`peer sync: the record did not write: ${error.message}`),
      )
    return
  }
  if (!SHA.test(sha)) {
    log(`peer sync: ${sha} is not a commit sha, so no peer moved`)
    return
  }
  if (clone === null) {
    log(
      "peer sync: this checkout's path is not a plain path under the home folder, so no peer moved",
    )
    return
  }
  const lines = await Promise.all(
    cluster.peers.map((peer) =>
      syncPeer(run, cluster.key, peer, clone, sha).catch(
        (error: Error) => `failed: ${error.message}`,
      ),
    ),
  )
  cluster.peers.forEach(({ name }, i) => log(`peer ${name}: ${lines[i]}`))
  if (keep)
    await keepRecord(
      keep,
      sha,
      cluster.peers.map(({ name }, i) => ({ line: lines[i]!, name })),
      log,
    ).catch((error: Error) => log(`peer sync: the record did not write: ${error.message}`))
}
