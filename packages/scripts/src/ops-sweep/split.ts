// Pure: the accounts login-flip.py's split gives a share of new sessions while it is under 30 minutes old, as spawn.sh reads it, else usage.json's account, each as the file writes it; flip and usage are the two files' parsed JSON, anything else reading as empty.
export const splitAccounts = (flip: unknown, usage: unknown, nowSeconds: number): string[] => {
  const split = (flip as { split?: { at?: unknown; shares?: unknown } } | null)?.split
  const shares = typeof split?.at === "number" && nowSeconds - split.at < 1800 ? split.shares : null
  if (shares && typeof shares === "object")
    return Object.entries(shares).flatMap(([account, share]) =>
      Number(share) > 0 ? [account] : [],
    )
  const account = (usage as { account?: unknown } | null)?.account
  return typeof account === "string" ? [account] : []
}
