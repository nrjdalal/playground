import { RiCheckDoubleLine, RiForbidLine, RiReplyLine } from "@remixicon/react"
import { cn } from "cn"

import { FileTile, LocationTile } from "@/app/(protected)/dashboard/apps/whatsapp/components/media"
import { Poll } from "@/app/(protected)/dashboard/apps/whatsapp/components/poll"
import { Runs } from "@/app/(protected)/dashboard/apps/whatsapp/components/runs"
import { Button } from "@/components/ui/button"
import { type Bubble as BubbleData, previewOf } from "@/lib/whatsapp-chat"

const clock = (at: string) =>
  new Date(at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })

function Meta({ bubble }: { bubble: BubbleData }) {
  return (
    <span className="text-2xs text-muted-foreground mt-0.5 flex items-center justify-end gap-1">
      {bubble.edited ? <span>Edited</span> : null}
      <time dateTime={bubble.at}>{clock(bubble.at)}</time>
      {bubble.receipt ? <RiCheckDoubleLine aria-label={bubble.receipt} className="size-3" /> : null}
    </span>
  )
}

type Vote = (of: string, values: string[]) => void

function Body({ bubble, onVote }: { bubble: BubbleData; onVote?: Vote }) {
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
      return <Poll {...body} onVote={onVote && ((values) => onVote(bubble.id, values))} />
    case "text":
      return (
        <>
          {body.quote ? (
            <span className="border-foreground/30 bg-muted mb-1 block rounded border-l-4 px-2 py-1 text-xs">
              {body.quote.from ? (
                <span className="block font-medium">
                  {body.quote.from === "owner" ? "You" : "Playground"}
                </span>
              ) : null}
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

// One message as your phone draws it: Playground's on the left with whether you got and read it, yours on the right, with its time, an edit and the reactions on it, and in the sandbox a button that quotes it.
export function Bubble({
  bubble,
  onQuote,
  onVote,
}: {
  bubble: BubbleData
  onQuote?: (bubble: BubbleData) => void
  onVote?: Vote
}) {
  const mine = bubble.from === "owner"
  return (
    <div
      className={cn(
        "relative max-w-[min(20rem,100%)] rounded-lg border px-2.5 py-1.5 text-sm break-words",
        mine ? "self-end bg-primary/10" : "self-start bg-background",
        bubble.reactions.length > 0 && "mb-3",
        onQuote && !mine && "mr-7",
      )}
    >
      <Body bubble={bubble} onVote={onVote} />
      <Meta bubble={bubble} />
      {onQuote && !mine ? (
        <Button
          variant="ghost"
          size="icon-xs"
          className="text-muted-foreground absolute top-1/2 left-full ml-1 -translate-y-1/2"
          aria-label={`Quote ${previewOf(bubble)}`}
          onClick={() => onQuote(bubble)}
        >
          <RiReplyLine />
        </Button>
      ) : null}
      {bubble.reactions.length > 0 ? (
        <span className="bg-background absolute -bottom-3 left-2 rounded-full border px-1 text-xs">
          {bubble.reactions.join(" ")}
        </span>
      ) : null}
    </div>
  )
}
