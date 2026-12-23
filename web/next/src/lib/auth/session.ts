// How long a session read waits on an API that is restarting (a dashboard roll takes seconds) before the page says that it can't reach the API, never the first-run pane.
export const SESSION_WAIT_MS = 20_000
const SESSION_RETRY_MS = 1_000

export const API_UNAVAILABLE = "API_UNAVAILABLE"

// The API gave no answer, a 404 or a 5xx for the whole wait, or an answer that says nothing of the session: it is unknown, not gone.
export class ApiUnavailable extends Error {
  // The one part of a server error a production build sends the browser, so the error page knows this one
  digest = API_UNAVAILABLE

  constructor() {
    super("The API is not answering; the session could not be read")
    this.name = "ApiUnavailable"
  }
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

type Answer = { status: number; text: string }

// One try, its body included, bounded by the time the wait has left: an API that takes the connection and never answers, or never ends its answer, is aborted and read as no answer.
async function tryOnce(
  fetchOnce: (signal: AbortSignal) => Promise<Response>,
  ms: number,
): Promise<Answer | null> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const read = async (): Promise<Answer> => {
    const response = await fetchOnce(controller.signal)
    const { status } = response
    return { status, text: status === 200 ? await response.text() : "" }
  }
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      controller.abort()
      resolve(null)
    }, ms)
  })
  try {
    return await Promise.race([read().catch(() => null), late])
  } finally {
    clearTimeout(timer)
  }
}

// The session a 200's body holds, or null when the API says there is none: no body or a JSON null. Any other body is no word on the session.
function sessionIn<S>(text: string): S | null {
  if (!text) return null
  let body: { session?: unknown; user?: unknown } | null
  try {
    body = JSON.parse(text)
  } catch {
    throw new ApiUnavailable()
  }
  if (body === null) return null
  if (!body.session || !body.user) throw new ApiUnavailable()
  return body as S
}

// The session from one get-session call, retried while the API restarts, as the outbox waits out NETWORK_ERROR: no answer, a 5xx, or the 404 that the local proxy gives while the API is down is tried again each second until SESSION_WAIT_MS, then ApiUnavailable. Each try gets only the time left, so a hung request never holds the page past the wait. Signed out (null) only on the API's own word: a 401, or a 200 that holds no session. Any other answer is ApiUnavailable at once: a 429, since a retry would spend the budget it waits on, and another app's page, which comes from a proxy on the way.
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
    const answer = await tryOnce(fetchOnce, Math.max(0, until - now()))
    if (answer && answer.status < 500 && answer.status !== 404) {
      if (answer.status === 401) return null
      if (answer.status !== 200) throw new ApiUnavailable()
      return sessionIn<S>(answer.text)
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
