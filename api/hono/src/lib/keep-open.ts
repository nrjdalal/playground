import type { Context } from "hono"

// Lets this one request wait for its answer past Bun.serve's 10 s idle limit; on another server it does nothing.
export const keepOpen = (c: Context) =>
  (c.env as { timeout?: (request: Request, seconds: number) => void } | undefined)?.timeout?.(
    c.req.raw,
    0,
  )
