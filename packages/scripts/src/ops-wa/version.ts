import { DEFAULT_CONNECTION_CONFIG, fetchLatestWaWebVersion, type WAVersion } from "baileys"

export const BUNDLED = DEFAULT_CONNECTION_CONFIG.version
export const KEEP_MS = 6 * 3_600_000

export const waVersion =
  (_io: {
    fetchLive?: typeof fetchLatestWaWebVersion
    log?: (line: string) => void
    now?: () => number
  }) =>
  async (): Promise<WAVersion> =>
    BUNDLED
