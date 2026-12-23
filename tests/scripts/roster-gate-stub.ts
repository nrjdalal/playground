// preload for roster.test.ts: holds a roster.ts call at one point, so a row sets the order two calls run in; the call marks <gate>.up as it starts and <gate>.at when it gets there, and goes on once <gate>.go exists.
import { existsSync, writeFileSync } from "node:fs"

const gate = process.env.ROSTER_GATE!
const at = process.env.ROSTER_GATE_AT!
writeFileSync(`${gate}.up`, "")
let held = false
const hold = async () => {
  if (held) return
  held = true
  writeFileSync(`${gate}.at`, "")
  while (!existsSync(`${gate}.go`)) await Bun.sleep(5)
}

// require, not import: an import here fixes the built-in's named exports before these two are set, so roster.ts would read the real ones.
const fs = require("node:fs/promises") as typeof import("node:fs/promises")
const { rename, rm } = fs
// The takeover's remove of a lock it judged stale.
fs.rm = async (target, options) => {
  if (at === "takeover" && String(target).endsWith("roster.json.lock")) await hold()
  return rm(target, options)
}
// The write's last step, past the roster's read.
fs.rename = async (from, to) => {
  if (at === "write" && String(to).endsWith("roster.json")) await hold()
  return rename(from, to)
}

// The check of whether a lock's holder still runs, which is synchronous.
const kill = process.kill.bind(process)
process.kill = (pid, signal) => {
  if (at === "judge" && signal === 0 && !held) {
    held = true
    writeFileSync(`${gate}.at`, "")
    while (!existsSync(`${gate}.go`)) Bun.sleepSync(5)
  }
  return kill(pid, signal)
}
