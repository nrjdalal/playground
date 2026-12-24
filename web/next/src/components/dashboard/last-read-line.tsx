import { cn } from "cn"

// Where the line sits on a page with a gap of 24px over its content: in that gap, so nothing moves as it comes and goes; the content's box is relative.
export const HEADER_GAP = "absolute inset-x-0 -top-5 truncate"

// The one line a page shows over what it still holds from its last good read, while the newest read has failed.
export function LastReadLine({ className }: { className?: string }) {
  return (
    <p className={cn("text-muted-foreground text-xs", className)}>
      Could not refresh. This is the last list that loaded.
    </p>
  )
}
