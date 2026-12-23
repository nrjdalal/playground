"use client"

import { RiPushpinLine, RiWhatsappLine } from "@remixicon/react"
import { Fragment, type ReactNode } from "react"

import { Bubble } from "@/app/(protected)/dashboard/apps/whatsapp/components/bubble"
import {
  MessageScroller,
  MessageScrollerContent,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller"
import { useNow } from "@/lib/dashboard"
import { type Bubble as BubbleData, dayLabel, previewOf } from "@/lib/whatsapp-chat"

// The chat as your phone shows it: Playground's name over what the chat is, the pinned message, each day's bubbles under its day, and a footer. The bubbles alone scroll: they open at the newest, and a new one is followed only from the end. onQuote and onVote, which the sandbox alone gives, let you quote a message and vote on a poll.
export function Phone({
  bubbles,
  footer,
  onQuote,
  onVote,
  pinned,
  status,
}: {
  bubbles: BubbleData[]
  footer: ReactNode
  onQuote?: (bubble: BubbleData) => void
  onVote?: (of: string, values: string[]) => void
  pinned: BubbleData | null
  status: string
}) {
  const now = new Date(useNow())
  return (
    <>
      <div data-bar="name" className="bg-card flex items-center gap-2 border-b px-3 py-2">
        <span className="bg-muted grid size-8 place-items-center rounded-full">
          <RiWhatsappLine className="size-4" />
        </span>
        <div className="min-w-0">
          <p className="text-sm font-medium">Playground</p>
          <p className="text-muted-foreground text-xs">{status}</p>
        </div>
      </div>
      {pinned ? (
        <div
          data-bar="pinned"
          className="bg-card text-muted-foreground flex items-center gap-2 border-b px-3 py-1.5 text-xs"
        >
          <RiPushpinLine className="size-3 shrink-0" />
          <span className="truncate">{previewOf(pinned)}</span>
        </div>
      ) : null}
      <MessageScrollerProvider autoScroll defaultScrollPosition="end">
        <MessageScroller className="bg-muted/40 flex-1">
          <MessageScrollerViewport
            aria-label="WhatsApp chat"
            className="focus-visible:ring-ring/50 outline-none focus-visible:ring-3 focus-visible:ring-inset"
          >
            <MessageScrollerContent className="gap-1.5 p-3">
              {bubbles.length === 0 ? (
                <p className="text-muted-foreground self-center py-8 text-xs">
                  No messages to show
                </p>
              ) : null}
              {bubbles.map((bubble, i) => {
                const day = dayLabel(bubble.at, now)
                return (
                  <Fragment key={bubble.id}>
                    {i === 0 || dayLabel(bubbles[i - 1]!.at, now) !== day ? (
                      <span className="bg-card text-muted-foreground my-1 self-center rounded-md px-2 py-0.5 text-xs">
                        {day}
                      </span>
                    ) : null}
                    <Bubble bubble={bubble} onQuote={onQuote} onVote={onVote} />
                  </Fragment>
                )
              })}
            </MessageScrollerContent>
          </MessageScrollerViewport>
        </MessageScroller>
      </MessageScrollerProvider>
      <div
        data-bar="footer"
        className="bg-card text-muted-foreground framed:px-4 framed:pb-4 border-t px-3 py-2 text-xs"
      >
        {footer}
      </div>
    </>
  )
}
