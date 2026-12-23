// preload for folder.test.ts: holds a call at its first move of a lock it judged stale; it marks <LOCK_GATE>.at when it gets there and goes on once <LOCK_GATE>.go exists.
// require alone: an import here fixes the built-in's named exports before renameSync is set, so folder.ts would read the real one.
const fs = require("node:fs") as typeof import("node:fs")
const { existsSync, renameSync, writeFileSync } = fs
const gate = process.env.LOCK_GATE!
let held = false
fs.renameSync = (from, to) => {
  if (!held && String(to).includes(".lock.stale-")) {
    held = true
    writeFileSync(`${gate}.at`, "")
    while (!existsSync(`${gate}.go`)) Bun.sleepSync(5)
  }
  renameSync(from, to)
}
export {}
