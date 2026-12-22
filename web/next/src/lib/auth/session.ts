// How long a session read waits on an API that is restarting (a dashboard roll takes seconds) before the page shows an error, never the first-run pane.
export const SESSION_WAIT_MS = 20_000
const SESSION_RETRY_MS = 1_000

// The API gave no answer or a 5xx for the whole wait, or an answer that says nothing of the session: it is unknown, not gone.
export class ApiUnavailable extends Error {
  constructor() {
    super("The API is not answering; the session could not be read")
    this.name = "ApiUnavailable"
  }
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

// One try, bounded by the time the wait has left: an API that takes the connection and never answers is aborted and read as no answer.
async function tryOnce(
  fetchOnce: (signal: AbortSignal) => Promise<Response>,
  ms: number,
): Promise<Response | null> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      controller.abort()
      resolve(null)
    }, ms)
  })
  try {
    return await Promise.race([fetchOnce(controller.signal).catch(() => null), late])
  } finally {
    clearTimeout(timer)
  }
}

// The session from one get-session call, retried while the API restarts, as the outbox waits out NETWORK_ERROR: no answer or a 5xx is tried again each second until SESSION_WAIT_MS, then ApiUnavailable. Each try gets only the time left, so a hung request never holds the page past the wait. Signed out (null) only on the API's own word: a 401, or a 200 that holds no session. Any other answer is ApiUnavailable at once: a 429, since a retry would spend the budget it waits on, and a 404 or another app's page, which come from a proxy on the way.
export async function readSession<S>(
  fetchOnce: (signal: AbortSignal) => Promise<Response>,
  {
    now = Date.now,
    sleep = wait,
    waitMs = SESSION_WAIT_MS,
  }: { now?: () => number; sleep?: (ms: number) => Promise<void>; waitMs?: number } = {},
): Promise<S | null> {
  const until = now() + waitMs
  for (;;) {
    const response = await tryOnce(fetchOnce, Math.max(0, until - now()))
    if (response && response.status < 500) {
      if (response.status === 401) return null
      if (!response.ok) throw new ApiUnavailable()
      const text = await response.text()
      try {
        return text ? (JSON.parse(text) as S | null) : null
      } catch {
        throw new ApiUnavailable()
      }
    }
    if (now() >= until) throw new ApiUnavailable()
    await sleep(SESSION_RETRY_MS)
  }
}

export const UNAVAILABLE = "unavailable"

// The session, or UNAVAILABLE when the API did not answer, so a page draws its retry state in place of throwing into next's error document, which reloads on every dev sync.
export async function sessionOrUnavailable<S>(
  read: () => Promise<S | null>,
): Promise<S | null | typeof UNAVAILABLE> {
  try {
    return await read()
  } catch (error) {
    if (error instanceof ApiUnavailable) return UNAVAILABLE
    throw error
  }
}
