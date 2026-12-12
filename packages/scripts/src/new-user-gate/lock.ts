export const GATE_LOCK = "new-user-gate.lock"

export type Wait = {
  everyMs?: number
  now?: () => number
  say?: (line: string) => void
  sleep?: (ms: number) => Promise<void>
  waitMs?: number
}

export const withGateLock = async (
  _dir: string,
  body: () => Promise<number>,
  _wait: Wait = {},
): Promise<number> => body()
