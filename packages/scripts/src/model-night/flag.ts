import { homedir } from "node:os"

import type { Peer } from "@packages/config/org"

import { thisMachine } from "../local-model/state"
import { clusterOf, envKeysOf } from "../ops-peer-relay/relay"

// model-night.json, in the data folder's ops/: Ops' reservation of a machine for an eval night, {"machine","from","until","by","reason"} in UTC ISO; while it stands run-slot sends no run to that machine and a local start through the tunnel falls back to this machine's own model (PG-3921).
export const FLAG = "model-night.json"

export type Reservation = { machine: string; until: string }

// Pure: the reservation standing at <now>: none for a missing file or a window not yet open or past, and a warning for a file that does not read, which counts as none.
export const reservationOf = (
  text: string | null,
  now: Date,
): Reservation | null | { warning: string } => {
  if (text === null) return null
  let flag: Record<string, unknown>
  try {
    flag = JSON.parse(text)
  } catch {
    return { warning: "is no JSON" }
  }
  if (!flag || typeof flag !== "object" || Array.isArray(flag)) return { warning: "is no object" }
  const { from, machine, until } = flag
  if (typeof machine !== "string" || !machine) return { warning: "names no machine" }
  const start = typeof from === "string" ? Date.parse(from) : NaN
  const end = typeof until === "string" ? Date.parse(until) : NaN
  if (!Number.isFinite(start) || !Number.isFinite(end))
    return { warning: "has a from or until that is no date" }
  if (now.getTime() < start || now.getTime() >= end) return null
  return { machine, until: until as string }
}

// Pure: whether the reservation holds the machine at <host> (run-slot's runner host), or the peer the tunnel reaches when no host is given: never this machine; a machine PLAYGROUND_PEERS maps holds only its own address, and one it cannot map holds every machine but this one, so an eval night stays idle.
export const holds = (
  reservation: Reservation,
  host: string | null,
  peers: Peer[] | null,
  here: string,
): boolean => {
  if (reservation.machine === here) return false
  const peer = peers?.find((each) => each.name === reservation.machine)
  if (!peer || host === null) return true
  return peer.target.split("@")[1] === host
}

// The reservation in <path> that holds the machine at <host> now (the tunnel's peer when no host is given), else null, with one warning through <warn>, stderr by default, for a file that does not read; PLAYGROUND_PEERS comes from the environment when set, else from the .env peerEnvText reads, and only when a host is given.
export const standing = async (
  path: string,
  host = "",
  warn: (line: string) => void = (line) => console.error(line),
): Promise<Reservation | null> => {
  const text = await Bun.file(path)
    .text()
    .catch(() => null)
  const reservation = reservationOf(text, new Date())
  if (reservation && "warning" in reservation) {
    warn(`model-night: ${path} ${reservation.warning}, so it counts as no reservation`)
    return null
  }
  if (!reservation) return null
  let peers: Peer[] | null = null
  if (host) {
    const keys =
      process.env.PLAYGROUND_PEERS !== undefined
        ? { PLAYGROUND_PEERS: process.env.PLAYGROUND_PEERS }
        : envKeysOf(await (await import("../local-model/live")).peerEnvText())
    const cluster = clusterOf(keys, process.env.HOME || homedir())
    if (!("why" in cluster)) peers = cluster.peers
  }
  return holds(reservation, host || null, peers, thisMachine()) ? reservation : null
}

// `bun flag.ts <flag file> [<host>]`: prints "<machine> <until> <file>" and exits 0 while standing() holds that machine, else exits 1.
if (import.meta.main) {
  const [path = "", host = ""] = process.argv.slice(2)
  const reservation = await standing(path, host)
  if (!reservation) process.exit(1)
  console.log(`${reservation.machine} ${reservation.until} ${path}`)
}
