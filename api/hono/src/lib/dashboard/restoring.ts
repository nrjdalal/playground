import { readFileSync, statSync } from "node:fs"
import { join } from "node:path"

// Whether a herdr server's restore can still bring a session back, read by the board (restoring() in herdr.ts) and by playground dispatcher's start, which imports this file relatively, so it imports nothing but node:.

// A restore has 5 minutes from its owe to write its first run's lines, so a server whose start or restore never runs gives Start back; a restored session has 2 minutes for its pane to read live.
const RESTORE_RUN_MS = 5 * 60_000
const RESTORED_MS = 2 * 60_000

const RESTORE_LINE = /^(restored|skipped|waiting|not restored) (\S+?)(?::|$)/

// Pure: whether a server's owed restore can still bring a session back, from the owe's time and its newest run's lines (spawn.sh restore's): before a run that names any session, for up to RESTORE_RUN_MS; while that run's line for the session reads waiting; or restored, for RESTORED_MS. A line that skipped or failed it, or none, is a restore that will not, whatever else still waits.
export const bringsBack = ({
  log,
  logAt,
  now,
  owedAt,
  session,
}: {
  log: string
  logAt: number | null
  now: number
  owedAt: number
  session: string
}): boolean => {
  const lines =
    logAt === null || logAt < owedAt
      ? []
      : log.split("\n").flatMap((line) => {
          const read = RESTORE_LINE.exec(line)
          return read ? [{ kind: read[1], name: read[2] }] : []
        })
  if (lines.length === 0) return now - owedAt < RESTORE_RUN_MS
  const kind = lines.find((line) => line.name === session)?.kind
  return kind === "waiting" || (kind === "restored" && now - (logAt ?? 0) < RESTORED_MS)
}

const mtimeOf = (path: string): number | null => {
  try {
    return statSync(path).mtimeMs
  } catch {
    return null
  }
}

// ops-herdr keeps <server>.restore beside a server's socket (owedFile) from the server's start until no session its restore owes waits on a gate or focus, and writes each run's lines to <server>.restore.log beside it.
export const restoreBrings = ({
  dir,
  now = Date.now(),
  server,
  session,
}: {
  dir: string
  now?: number
  server: string
  session: string
}): boolean => {
  const owedAt = mtimeOf(join(dir, `${server}.restore`))
  if (owedAt === null) return false
  const path = join(dir, `${server}.restore.log`)
  const logAt = mtimeOf(path)
  const log = logAt === null ? "" : readFileSync(path, "utf8")
  return bringsBack({ log, logAt, now, owedAt, session })
}

// The words a start answers with while the restore brings its session back, which the Dashboard's Start tells from a session already running.
export const bringingBack = (session: string): string => `the restore is bringing ${session} back`
