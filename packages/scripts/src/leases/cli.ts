import { homedir } from "node:os"
import { join } from "node:path"
import { parseArgs } from "node:util"

import type { Peer } from "@packages/config/org"
import { dataDirOf } from "@packages/env/data-dir"

import { thisMachine } from "../local-model/state"
import { clusterOf, envKeysOf } from "../ops-peer-relay/relay"
import { FILE, type Lease, list, machineOf, RESOURCE, release, standing, take } from "./table"

const USAGE = `usage: bun run leases take <resource> --holder <name> --reason <why> [--for <n>m|<n>h] [--shared]
       bun run leases release --holder <name> [<resource>]
       bun run leases list
       bun run leases holds <cpu|gpu|model> [<host>]
a resource is cpu:<machine>, gpu:<machine> or model:<machine>:<port>; take also reads 'cpu --host <address>' and 'model --tunnel <local port>'; --file <path> names another table than ops/${FILE}`

// Pure: the exclusive rows of <kind> that keep <host> from taking work: never one on this machine; with a host, a row on the machine PLAYGROUND_PEERS maps to that address, and a host or machine it cannot map counts every machine but this one as held, so a night stays idle; with no host, the tunnel's peer, any row on another machine.
const holdings = (
  rows: Lease[],
  kind: string,
  host: string | null,
  peers: Peer[] | null,
  here: string,
  now: Date,
): Lease[] =>
  standing(rows, now).filter((row) => {
    if (row.mode !== "exclusive" || !row.resource.startsWith(`${kind}:`)) return false
    const machine = machineOf(row.resource)
    if (machine === here) return false
    const peer = peers?.find((each) => each.name === machine)
    if (!peer || host === null) return true
    return peer.target.split("@")[1] === host
  })

// Pure: the first of them, else null.
export const holding = (...args: Parameters<typeof holdings>): Lease | null =>
  holdings(...args)[0] ?? null

// The leases that hold the peer's model now; a table that does not read counts as none, with one line.
const modelLeases = async (path: string, warn: (line: string) => void): Promise<Lease[]> => {
  try {
    return holdings(await list(path), "model", null, null, thisMachine(), new Date())
  } catch {
    warn(`leases: ${path} does not read, so it counts as no lease`)
    return []
  }
}

// Whether an eval night's or a started `model-eval serve`'s exclusive model lease holds the peer's model now, which sends a tunnel start back to this machine's own.
export const modelHeld = async (
  path: string,
  warn: (line: string) => void = console.error,
): Promise<boolean> => (await modelLeases(path, warn)).length > 0

// When the peer's model went down for the leases that hold it now, the earliest one's start in epoch ms, else null.
export const modelHeldSince = async (path: string): Promise<number | null> => {
  const starts = (await modelLeases(path, console.error)).map((row) => Date.parse(row.from))
  return starts.length ? Math.min(...starts) : null
}

const peersOf = async (): Promise<Peer[] | null> => {
  const keys =
    process.env.PLAYGROUND_PEERS !== undefined
      ? { PLAYGROUND_PEERS: process.env.PLAYGROUND_PEERS }
      : envKeysOf(await (await import("../local-model/live")).peerEnvText())
  const cluster = clusterOf(keys, process.env.HOME || homedir())
  return "why" in cluster ? null : cluster.peers
}

if (import.meta.main) {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      file: { type: "string" },
      for: { default: "90m", type: "string" },
      holder: { type: "string" },
      host: { type: "string" },
      reason: { default: "", type: "string" },
      shared: { default: false, type: "boolean" },
      tunnel: { type: "string" },
    },
  })
  const [command, arg] = positionals
  const path = values.file ?? join(dataDirOf(process.env), "ops", FILE)
  const fail = (line: string, code = 2): never => {
    console.error(`leases: ${line}`)
    process.exit(code)
  }
  if (command === "take") {
    // `take cpu --host <address>` names the machine PLAYGROUND_PEERS maps to that address, else the address itself
    const peerName = async () => (await peersOf())?.[0]?.name ?? "peer"
    const named =
      arg === "model" && /^[1-9][0-9]*$/.test(values.tunnel ?? "")
        ? `model:${await peerName()}:${Number(values.tunnel) - 10000}`
        : arg && /^(?:cpu|gpu)$/.test(arg) && values.host
          ? `${arg}:${(await peersOf())?.find((each) => each.target.split("@")[1] === values.host)?.name ?? values.host}`
          : arg
    if (!named || !RESOURCE.test(named) || !values.holder || !values.reason) fail(USAGE)
    const span = /^([1-9][0-9]*)([mh])$/.exec(values.for)
    if (!span) fail("--for takes a count of minutes or hours above 0, such as 90m or 4h")
    const minutes = Number(span![1]) * (span![2] === "h" ? 60 : 1)
    const got = await take(path, {
      holder: values.holder!,
      minutes,
      mode: values.shared ? "shared" : "exclusive",
      reason: values.reason,
      resource: named!,
    })
    if (!got.ok)
      fail(
        `${named} is held: ${got.held.map((row) => `${row.holder} (${row.mode}, until ${row.until}, ${row.reason})`).join("; ")}`,
        1,
      )
    else console.log(`${got.lease.resource} ${got.lease.holder} ${got.lease.until}`)
  } else if (command === "release") {
    if (!values.holder || (arg && !RESOURCE.test(arg))) fail(USAGE)
    console.log(`released ${await release(path, values.holder!, arg)}`)
  } else if (command === "list") {
    for (const row of await list(path))
      console.log(`${row.resource} ${row.holder} ${row.mode} until ${row.until} ${row.reason}`)
  } else if (command === "holds") {
    if (!arg || !["cpu", "gpu", "model"].includes(arg)) fail(USAGE)
    const rows = await list(path).catch(() => null)
    if (!rows) {
      console.error(`leases: ${path} does not read, so it counts as no lease`)
      process.exit(1)
    }
    const row = holding(
      rows,
      arg!,
      positionals[2] ?? null,
      positionals[2] ? await peersOf() : null,
      thisMachine(),
      new Date(),
    )
    if (!row) process.exit(1)
    console.log(`${machineOf(row!.resource)} ${row!.until} ${row!.holder}`)
  } else fail(USAGE)
}
