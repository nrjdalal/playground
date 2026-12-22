import { join } from "node:path"

import { extScopeSchema, loginOf } from "@packages/settings"

import { peerOf } from "../local-model/peer"
import type { Run } from "../ops-tick/tick"
import { LAUNCH_PATH } from "../playground/peer-check"
import { ssh } from "../playground/peer-sync"

// playground owner-run's steps (ADR 0048): the closed list of guarded commands ops-wa runs on the owner's yes, each a fixed argv on this machine or a peer PLAYGROUND_PEERS names. A caller picks a row and a peer's name and words nothing else.
type Step = {
  args: (data: string) => string[]
  // the output line that proves the step did its work, since ext sync exits 0 when it leaves a scope on this machine
  did: (line: string, data: string) => boolean
  effect: (both: boolean) => string
  // whether a run on a peer runs here first
  hereFirst: boolean
  // whether --dry-run must first find the private repository, which no step may make
  needsRepo: boolean
}
const login = (data: string) => extScopeSchema.parse(loginOf(data))
const STEPS: Record<string, Step> = {
  "ext-init": {
    args: () => ["ext", "init"],
    did: (line) => /^(?:cloned|started) | is already a clone$/.test(line),
    effect: () => "it copies your private settings repo there",
    hereFirst: false,
    needsRepo: true,
  },
  "ext-sync": {
    args: (data) => ["ext", "sync", login(data)],
    did: (line, data) => line.startsWith(`${login(data)} synced with `),
    effect: (both) => `it syncs your settings${both ? " on both" : ""} with your private repo`,
    hereFirst: true,
    needsRepo: false,
  },
}

const CLI = join(import.meta.dir, "..", "playground", "cli.ts")
const CHECK_MS = 60_000
const RUN_MS = 15 * 60_000
const LINE_CHARS = 300

export type StepsIo = {
  data: string
  // the .env that names the peers, read afresh for each ask and each run
  envText: () => Promise<string>
  // this machine's name, as the owner reads it
  here: string
  home: string
  run: Run
  // a run's result line to the owner's WhatsApp, the ids of its messages back
  tell: (line: string) => Promise<readonly string[]>
}

const linesOf = (out: string) =>
  out
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
const cut = (line = "it printed nothing") => line.slice(0, LINE_CHARS)

export const ownerSteps = (io: StepsIo) => {
  // Each machine a step runs on, in order, with its argv: no shell here, and through ssh on a peer; a step or a peer not on its list throws.
  const planOf = async (step: string, on?: string) => {
    const row = Object.hasOwn(STEPS, step) ? STEPS[step] : undefined
    if (!row) throw new Error(`no step ${step}: owner-run runs ${Object.keys(STEPS).join(" or ")}`)
    const words = row.args(io.data)
    const calls = []
    if (on === undefined || row.hereFirst)
      calls.push({
        argv: [
          "env",
          `PLAYGROUND_DATA_DIR=${io.data}`,
          process.execPath,
          "--no-env-file",
          CLI,
        ].concat(words),
        machine: io.here,
      })
    if (on !== undefined) {
      const peer = on ? peerOf(await io.envText(), io.home, on) : { why: "--on names no machine" }
      if ("why" in peer) throw new Error(peer.why)
      calls.push({
        argv: ssh(peer.key, peer.target, ["env", LAUNCH_PATH, "playground", ...words]),
        machine: peer.name,
      })
    }
    const what = words.slice(0, 2).join(" ")
    const name = `${what} on ${calls.map((call) => call.machine).join(", then on ")}`
    return { calls, name, row, what }
  }
  return {
    // The step's name and question, once its list, its peer and its private repository check out.
    ask: async (step: string, on?: string) => {
      const { calls, name, row } = await planOf(step, on)
      for (const { argv, machine } of row.needsRepo ? calls : []) {
        const { code, out } = await io.run([...argv, "--dry-run"], CHECK_MS)
        if (code !== 0)
          throw new Error(
            `the dry run on ${machine} failed (exit ${code}): ${cut(linesOf(out).at(-1))}`,
          )
        if (!/"exists":\s*true/.test(out))
          throw new Error(
            `the private settings repo is not on GitHub for ${machine}'s login, and owner-run makes none`,
          )
      }
      return { name, question: `run ${name}? ${row.effect(calls.length > 1)}. Reply yes or no` }
    },
    // The step run machine by machine, stopping at the first that does not prove its work, as one line for the owner.
    run: async (step: string, on?: string) => {
      const { calls, row, what } = await planOf(step, on)
      const done: string[] = []
      for (const [i, { argv, machine }] of calls.entries()) {
        const { code, out } = await io.run(argv, RUN_MS)
        const lines = linesOf(out)
        const proof = code === 0 ? lines.find((line) => row.did(line, io.data)) : undefined
        const said = `${machine} (exit ${code}): ${cut(proof ?? lines.at(-1))}`
        if (!proof) {
          const left = calls.slice(i + 1).map((call) => `. it did not run on ${call.machine}`)
          const before = done.map((line) => `. it ran on ${line}`)
          return `${what} did not finish on ${said}${[...before, ...left].join("")}`
        }
        done.push(said)
      }
      return `done: ${what} on ${done.join(", then on ")}`
    },
    tell: io.tell,
  }
}
