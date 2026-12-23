import { type Query, QueryCache, QueryClient } from "@tanstack/react-query"

// The message the API's rate limiter answers a 429 with (api/hono/src/middlewares/rate-limiter.ts); every read throws its error's message, so this is how a read knows it was limited.
export const RATE_LIMITED_MESSAGE = "Too Many Requests"

// A limited read is retried after 2, 4, 8 and 16 seconds: 30 seconds holding its last data with no error before the read gives up and its page shows the failure.
export const RATE_LIMIT_DELAYS_MS = [2_000, 4_000, 8_000, 16_000]

// React Query's own default for any other failure: three retries.
const DEFAULT_RETRIES = 3

export const isRateLimited = (error: unknown): boolean =>
  error instanceof Error && error.message === RATE_LIMITED_MESSAGE

// Pure: whether the API refused a read, since the person is signed out or has lost access (readError's code).
export const isRefused = (error: unknown): boolean =>
  ["FORBIDDEN", "UNAUTHORIZED"].includes((error as { code?: string } | null)?.code ?? "")

export const queryRetry = (failureCount: number, error: unknown): boolean =>
  !isRefused(error) &&
  failureCount < (isRateLimited(error) ? RATE_LIMIT_DELAYS_MS.length : DEFAULT_RETRIES)

export const queryRetryDelay = (failureCount: number, error: unknown): number =>
  isRateLimited(error)
    ? (RATE_LIMIT_DELAYS_MS[failureCount] ?? RATE_LIMIT_DELAYS_MS.at(-1) ?? 0)
    : Math.min(1000 * 2 ** failureCount, 30_000)

type Read = { error: Error | null; isLoadingError: boolean; isRefetchError: boolean }

// Pure: what a section drawn from several reads says: the error of one that has never landed, else whether one keeps what it holds after a failed read.
export const failedOf = (reads: Read[]) => {
  const error = reads.find((read) => read.isLoadingError)?.error
  return { error, stale: !error && reads.some((read) => read.isRefetchError) }
}

// Every page's reads share these: a 429 is transient, so a read keeps its last data and backs off rather than showing an error at once. A refused read is not tried again, and what it held goes with it, so its page shows the refusal alone, and still shows it while the next read runs: React Query sets a read that holds nothing back to pending as it starts, which would swap the refusal for a first load on every timed read. Writes (mutations) keep React Query's default of no retry.
export function makeQueryClient() {
  const refusals = new WeakMap<Query<unknown, unknown, unknown>, Error>()
  const queryCache = new QueryCache({
    onError: (error, query) => {
      if (!isRefused(error)) return void refusals.delete(query)
      refusals.set(query, error)
      query.setState({ data: undefined })
    },
    onSuccess: (_, query) => void refusals.delete(query),
  })
  queryCache.subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "fetch") return
    const error = refusals.get(event.query)
    if (error && event.query.state.data === undefined)
      event.query.setState({ error, status: "error" })
  })
  return new QueryClient({
    defaultOptions: { queries: { retry: queryRetry, retryDelay: queryRetryDelay } },
    queryCache,
  })
}
