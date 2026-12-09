import { DEFAULT_CONNECTION_CONFIG, fetchLatestWaWebVersion, type WAVersion } from "baileys"

export const BUNDLED = DEFAULT_CONNECTION_CONFIG.version
export const KEEP_MS = 6 * 3_600_000
const TIMEOUT_MS = 10_000

const sound = (version: unknown): version is WAVersion =>
  Array.isArray(version) &&
  version.length === 3 &&
  version.every((part) => Number.isSafeInteger(part) && part > 0)

// WhatsApp refuses a WhatsApp Web revision once it ages out, often before a Baileys release bundles a newer one (WhiskeySockets/Baileys#2942), so each connect takes the live revision web.whatsapp.com serves, kept for KEEP_MS; a failed ask falls back to the bundled one, and the next connect asks again.
export const waVersion = ({
  fetchLive = fetchLatestWaWebVersion,
  log = console.error,
  now = Date.now,
}: {
  fetchLive?: typeof fetchLatestWaWebVersion
  log?: (line: string) => void
  now?: () => number
} = {}) => {
  let kept: { at: number; version: WAVersion } | undefined
  return async (): Promise<WAVersion> => {
    if (kept && now() - kept.at < KEEP_MS) return kept.version
    const live = await fetchLive({ signal: AbortSignal.timeout(TIMEOUT_MS) }).catch(
      (error: unknown) => ({ error, isLatest: false, version: BUNDLED }),
    )
    if (live.isLatest && sound(live.version)) {
      kept = { at: now(), version: live.version }
      return live.version
    }
    const error = live.error as { message?: unknown } | undefined
    const why = error ? String(error.message ?? error) : `it answered ${String(live.version)}`
    log(
      `ops-wa: asking web.whatsapp.com for the live WhatsApp Web version failed (${why}), so it connects with Baileys' bundled ${BUNDLED.join(".")}, which WhatsApp may have refused by now`,
    )
    return BUNDLED
  }
}
