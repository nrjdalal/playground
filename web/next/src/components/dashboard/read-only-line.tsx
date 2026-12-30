import { cn } from "cn"

import { READ_ONLY_LINE } from "@/lib/relay"

// One line in place of a composer or a write button: by default the hosted dashboard's, in a browser that keeps no paired key, whose writes the relay never carries.
export function ReadOnlyLine({
  className,
  line = READ_ONLY_LINE,
}: {
  className?: string
  line?: string
}) {
  return <p className={cn("text-muted-foreground text-xs", className)}>{line}</p>
}
