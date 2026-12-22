import { rm } from "node:fs/promises"

import { writeAtomic } from "../write-atomic"
import type { Held, Link } from "./tunnel"

// ps's lstart is 24 characters wide, as "Wed Dec 23 00:51:59 2026"
const STAMP_WIDTH = 24
const POLL_MS = 1000
const GONE_WAIT_MS = 3000

// A pid's start stamp and command line from one ps call, read in UTC and the C locale so a changed zone or language never reads a healthy process as another; null when no process runs.
export const look: Link["look"] = async (pid) => {
  const proc = Bun.spawn(["ps", "-o", "lstart=", "-o", "args=", "-p", String(pid)], {
    env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
    stderr: "ignore",
    stdin: "ignore",
    stdout: "pipe",
  })
  const out = await new Response(proc.stdout).text()
  if ((await proc.exited) !== 0) return null
  const line = out.replace(/\n$/, "")
  const started = line.slice(0, STAMP_WIDTH).trim()
  const command = line.slice(STAMP_WIDTH).trim()
  return started && command ? { command, started } : null
}

const owns = async (held: Held) => {
  const seen = await look(held.pid)
  return seen !== null && seen.started === held.started && seen.command === held.argv.join(" ")
}

// TERM to the pid once ps still shows the record's start stamp and command, then waits for it to go; a pid that is gone, or now another process, is left alone.
export const end = async (held: Held): Promise<void> => {
  if (!(await owns(held))) return
  try {
    process.kill(held.pid, "SIGTERM")
  } catch {
    return
  }
  for (let waited = 0; waited < GONE_WAIT_MS && (await owns(held)); waited += 100)
    await Bun.sleep(100)
}

// The record of the ssh a stop left up, kept at heldPath, and the reads and signals that go with it.
export const linkAt = (heldPath: string): Link => ({
  clear: () => rm(heldPath, { force: true }),
  end,
  follow: (held) => {
    const exited = (async () => {
      for (;;) {
        await Bun.sleep(POLL_MS)
        if (!(await owns(held))) return 255
      }
    })()
    return { exited, kill: () => void end(held), pid: held.pid, stderr: Promise.resolve("") }
  },
  look,
  read: () =>
    Bun.file(heldPath)
      .json()
      .catch(() => null),
  write: (held) => writeAtomic(heldPath, JSON.stringify(held)),
})
