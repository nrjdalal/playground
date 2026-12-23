import { join } from "node:path"

import { takeLock } from "../playground/spawn"

// One gate run at a time on a host, since every box's portless proxy listens on the same port: the lock is taken before the box is made and let go once its proxy has stopped, and a --clean takes it too, since its proxy stop names that port.
export const GATE_LOCK = "new-user-gate.lock"

export type Wait = {
  busy?: number
  everyMs?: number
  now?: () => number
  say?: (line: string) => void
  sleep?: (ms: number) => Promise<void>
  waitMs?: number
}

// Runs body under the gate lock in dir, waiting every everyMs for up to waitMs while another run holds it, saying so once and then each minute; past the wait it exits busy (2) with no run, and a lock whose holder has gone is taken at once by takeLock.
export const withGateLock = async (
  dir: string,
  body: () => Promise<number>,
  {
    busy = 2,
    everyMs = 5_000,
    now = Date.now,
    say = console.error,
    sleep = Bun.sleep,
    waitMs = 30 * 60_000,
  }: Wait = {},
): Promise<number> => {
  const path = join(dir, GATE_LOCK)
  const start = now()
  const limit = `${Math.round(waitMs / 60_000)} min`
  let said = -1
  let lock = takeLock(dir, GATE_LOCK)
  while ("held" in lock && lock.held !== null) {
    const pid = lock.held
    const waited = now() - start
    if (waited >= waitMs) {
      say(
        waitMs > 0
          ? `gate: another gate run (pid ${pid}) still holds ${path} after ${limit}; run again once it ends`
          : `gate: another gate run (pid ${pid}) holds ${path}`,
      )
      return busy
    }
    const minutes = Math.floor(waited / 60_000)
    if (said < 0)
      say(`gate: another gate run (pid ${pid}) holds ${path}; waiting up to ${limit} for it to end`)
    else if (minutes > said) say(`gate: still waiting for pid ${pid} (${minutes} min)`)
    said = minutes
    await sleep(everyMs)
    lock = takeLock(dir, GATE_LOCK)
  }
  if ("held" in lock) {
    say(`gate: ${path} could not be taken; run again`)
    return 2
  }
  try {
    return await body()
  } finally {
    lock.release()
  }
}
