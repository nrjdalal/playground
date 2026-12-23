import { cn } from "cn"

// The one line a page shows over a list it still holds from its last good read, while the newest read has failed.
export function LastReadLine({ className }: { className?: string }) {
  return (
    <p className={cn("text-muted-foreground text-xs", className)}>
      Could not refresh. This is the last list that loaded.
    </p>
  )
}
