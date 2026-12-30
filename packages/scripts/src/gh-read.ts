import { readFileSync } from "node:fs"
import { join } from "node:path"

import { dataDir } from "@packages/env/data-dir"

// gh's cap on one read, since every gh call on a locked keyring once hung until its caller's own timeout: past it, ghRead stops gh and answers as its comment says.
export const GH_TIMEOUT_MS = 10_000
// The cap on a gh call that takes longer than one read: a merge, a paginated or bulk read, a tarball.
export const GH_LONG_MS = 60_000
export const GH_HANGS = "gh hangs: keyring locked"
export const KEYRING_LOCKED = "sign in at the desktop to unlock the keyring"
export const ghTimedOut = (ms: number): string => `gh timed out after ${ms / 1000} s`
// The gh-auth beat rewrites its result each minute while gh fails, so a failed one older than this means ops-tick has stopped, and reads go back to gh rather than freeze while gh may be fine.
export const GH_STALE_MS = 15 * 60_000

// The gh-auth beat's last result: when, whether gh read, why not, the Inbox alert it posted while it failed, when it last ran gh while it failed (a beat that waits on a locked keyring writes at, not probed), and since when each probe has read the network as down.
export type GhAuth = {
  at: string
  by?: string
  id?: string
  offlineSince?: string
  ok: boolean
  probed?: string
  reason?: string
}

export const ghAuthPath = (data = dataDir()): string => join(data, "ops", "tick", "gh-auth.json")

// Why gh fails, from the beat's last result while it reads failed and is fresh, else null, so no caller floods a broken gh; it stays fresh on a locked keyring with no desktop, where the beat starts no gh that reaches the keyring and rewrites its result each minute, probing again once the keyring opens, on Linux gh's login lies in its own file, or a desktop session is up, after a boot, or 6 hours on.
export const ghDown = (path = ghAuthPath(), now = Date.now()): string | null => {
  try {
    const last = JSON.parse(readFileSync(path, "utf8")) as Partial<GhAuth>
    return last.ok === false && now - Date.parse(String(last.at)) <= GH_STALE_MS
      ? last.reason || "gh fails"
      : null
  } catch {
    return null
  }
}

// A gh read ghRead skipped or stopped, with why.
export type Unreachable = { unreachable: string }

export type GhRead = { code: number; out: string } | Unreachable

export const isUnreachable = (value: unknown): value is Unreachable =>
  typeof value === "object" && value !== null && "unreachable" in value

// The line a gh caller answers in place of gh while ghDown names why, else null.
export const ghSkipped = (): string | null => {
  const down = ghDown()
  return down ? `gh unreachable: ${down}` : null
}

// Why a gh stopped at its cap of <ms> gave no answer: the keyring failure while a fresh beat names one, else the timeout.
export const ghStopped = (ms: number): string => {
  const beat = ghDown()
  return beat && [GH_HANGS, KEYRING_LOCKED].some((words) => beat.includes(words))
    ? beat
    : ghTimedOut(ms)
}

export type GhCall = { code: number; stderr: string; stdout: Buffer; unreachable?: string }

// One gh call for a caller that reads its stderr too, skipped and stopped as ghRead is, either one as exit 1 with "gh unreachable: <why>" on stderr.
export const ghCall = (
  args: string[],
  { cwd, timeoutMs = GH_TIMEOUT_MS }: { cwd?: string; timeoutMs?: number } = {},
): GhCall => {
  const unreachable = (why: string): GhCall => ({
    code: 1,
    stderr: `gh unreachable: ${why}`,
    stdout: Buffer.alloc(0),
    unreachable: why,
  })
  const down = ghDown()
  if (down) return unreachable(down)
  const run = Bun.spawnSync(["gh", ...args], {
    cwd,
    env: process.env,
    stderr: "pipe",
    stdout: "pipe",
    timeout: timeoutMs,
  })
  if (run.exitedDueToTimeout) return unreachable(ghStopped(timeoutMs))
  return { code: run.exitCode ?? 1, stderr: run.stderr.toString(), stdout: run.stdout }
}

// One gh read: skipped while ghDown names a reason, else gh under GH_TIMEOUT_MS, a read past it unreachable as the timeout, or as a keyring failure only while a fresh beat names one; out is stdout alone, and env is passed so gh is found on PATH as it stands now, not as the process started.
export const ghRead = (
  args: string[],
  options: { cwd?: string; timeoutMs?: number } = {},
): GhRead => {
  const { code, stdout, unreachable } = ghCall(args, options)
  return unreachable === undefined ? { code, out: stdout.toString() } : { unreachable }
}
