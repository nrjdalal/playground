import { homedir } from "node:os"
import { join } from "node:path"

import { dataDirOf } from "@packages/env/data-dir"

import { procOf } from "../../../../scripts/hooks/session-state"
import { modelHeld, modelHeldPorts } from "../leases/cli"
import { FILE } from "../leases/table"
import { readModelMetrics } from "../local-model/live"
import { moveCycle } from "./move"
import {
  beat,
  cycle,
  CYCLE_SECONDS,
  liveSessions,
  localBusyOn,
  modelDownOn,
  opsDirOf,
} from "./resume"

const configDir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude")
const beatPath = join(opsDirOf(), "ops-session-resume.json")
const leases = join(opsDirOf(), FILE)
// A working session the local model serves is not quiet while its own server's /metrics reads busy, so a 15-minute compaction is never read as stuck from the pane's idle; only a session whose backend pin reads local is checked, on the port that pin names, or this machine's while an eval night's model lease holds the peer, and an unreadable pin is not local.
const localBusy = async (name: string): Promise<boolean> =>
  localBusyOn(
    await Bun.file(join(dataDirOf(process.env), "backends", name))
      .text()
      .catch(() => ""),
    readModelMetrics,
    () => modelHeld(leases),
  )
const repo = join(import.meta.dir, "..", "..", "..", "..")
// Each pass moves the sessions a usage limit holds first (move.ts), then queues its lines; a move that throws is logged and the lines still go.
const once = async () => {
  await moveCycle({
    live: () => liveSessions(configDir),
    pane: process.env.HERDR_PANE_ID,
    repo,
  }).then(
    (lines) => lines.forEach((line) => console.log(`${new Date().toISOString()} ${line}`)),
    (err) => console.error(err),
  )
  return cycle({
    configDir,
    live: () => liveSessions(configDir),
    localBusy,
    modelDown: ({ pid }) =>
      modelDownOn(
        pid === undefined ? undefined : procOf(pid)?.env.ANTHROPIC_BASE_URL,
        () => modelHeldPorts(leases),
        readModelMetrics,
      ),
  })
}

// --dry-run prints the account move's close, resume, ask and wait lines and changes nothing.
if (process.argv.includes("--dry-run")) {
  const lines = await moveCycle({ dryRun: true, live: () => liveSessions(configDir), repo })
  console.log(lines.length ? lines.join("\n") : "ops-session-resume: no account move due")
  process.exit(0)
}

if (process.argv.includes("--once")) {
  const { result, resumed } = await once()
  console.log(`ops-session-resume: ${result}, ${resumed} resumed`)
  process.exit(result === "ok" ? 0 : 1)
}

const startedAt = new Date()
let lastResult = "ok"
let reading = false

const pulse = (result: string) =>
  beat(beatPath, startedAt, new Date(), result).catch((err) => console.error(err))

const run = async () => {
  if (reading) return
  reading = true
  const { result, resumed } = await once().finally(() => {
    reading = false
  })
  lastResult = result
  if (resumed || result !== "ok")
    console.log(`${new Date().toISOString()} ${result}, ${resumed} resumed`)
  await pulse(result)
}

// The beat runs on its own timer, so a cycle that hangs still beats, as failing, and never runs beside the next.
void run()
setInterval(() => {
  void pulse(reading ? "still resuming from the last cycle" : lastResult)
  void run()
}, CYCLE_SECONDS * 1000)
