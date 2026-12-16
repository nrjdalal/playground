import { RiCheckDoubleLine, RiCheckLine, RiForbidLine } from "@remixicon/react"
import { cn } from "cn"

import { FileTile, LocationTile } from "@/app/(protected)/dashboard/apps/whatsapp/components/media"
import { Poll } from "@/app/(protected)/dashboard/apps/whatsapp/components/poll"
import { Runs } from "@/app/(protected)/dashboard/apps/whatsapp/components/runs"
import { type Bubble as BubbleData } from "@/lib/whatsapp-chat"

const clock = (at: string) =>
  new Date(at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })

function Meta({ bubble }: { bubble: BubbleData }) {
  const Tick = bubble.receipt === "sent" ? RiCheckLine : RiCheckDoubleLine
  return (
    <span className="text-2xs text-muted-foreground mt-0.5 flex items-center justify-end gap-1">
      {bubble.edited ? <span>Edited</span> : null}
      <time dateTime={bubble.at}>{clock(bubble.at)}</time>
      {bubble.receipt ? (
        <Tick
          aria-label={bubble.receipt}
          className={cn("size-3", bubble.receipt === "read" && "text-info")}
        />
      ) : null}
    </span>
  )
}

function Body({ bubble }: { bubble: BubbleData }) {
  const { body } = bubble
  switch (body.kind) {
    case "deleted":
      return (
        <span className="text-muted-foreground flex items-center gap-1 italic">
          <RiForbidLine className="size-3" />
          {bubble.from === "owner" ? "You deleted this message" : "This message was deleted"}
        </span>
      )
    case "file":
      return <FileTile file={body.file} caption={body.caption} />
    case "location":
      return <LocationTile {...body} />
    case "poll":
      return <Poll {...body} />
    case "text":
      return (
        <>
          {body.quote ? (
            <span className="border-foreground/30 bg-muted mb-1 block rounded border-l-4 px-2 py-1 text-xs">
              <span className="block font-medium">
                {body.quote.from === "owner" ? "You" : "Playground"}
              </span>
              <span className="text-muted-foreground line-clamp-2">{body.quote.text}</span>
            </span>
          ) : null}
          <span className="whitespace-pre-wrap">
            <Runs text={body.text} />
          </span>
        </>
      )
  }
}

// One message as your phone draws it: Playground's on the left, yours on the right, with its time, an edit, its ticks and the reactions on it.
export function Bubble({ bubble }: { bubble: BubbleData }) {
  const mine = bubble.from === "owner"
  return (
    <div
      className={cn(
        "relative max-w-xs rounded-lg border px-2.5 py-1.5 text-sm break-words",
        mine ? "self-end bg-primary/10" : "self-start bg-background",
        bubble.reactions.length > 0 && "mb-3",
      )}
    >
      <Body bubble={bubble} />
      <Meta bubble={bubble} />
      {bubble.reactions.length > 0 ? (
        <span className="bg-background absolute -bottom-3 left-2 rounded-full border px-1 text-xs">
          {bubble.reactions.join(" ")}
        </span>
      ) : null}
    </div>
  )
}
