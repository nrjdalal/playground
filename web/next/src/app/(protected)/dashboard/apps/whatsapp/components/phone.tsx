"use client"

import { RiPushpinLine, RiWhatsappLine } from "@remixicon/react"
import { Fragment, type ReactNode } from "react"

import { Bubble } from "@/app/(protected)/dashboard/apps/whatsapp/components/bubble"
import { PhoneFrame } from "@/app/(protected)/dashboard/apps/whatsapp/components/phone-frame"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import {
  MessageScroller,
  MessageScrollerContent,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller"
import { useNow } from "@/lib/dashboard"
import { type Bubble as BubbleData, dayLabel, previewOf } from "@/lib/whatsapp-chat"

const DOWN_KEYS = new Set(["ArrowDown", "End", "PageDown", " "])

// The stock scroller stops following on any wheel, touch or scroll key and starts again on a scroll event, which a view already at its end never fires, so an act there with nothing to scroll fires one.
function followAtEnd({ currentTarget: view }: { currentTarget: HTMLElement }) {
  if (view.scrollHeight - view.clientHeight - view.scrollTop <= 8) {
    view.dispatchEvent(new Event("scroll"))
  }
}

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
    <PhoneFrame>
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
            onKeyDown={(e) => {
              // with Shift, Space alone scrolls, and up; the others select text
              const stays = e.shiftKey ? e.key !== " " : DOWN_KEYS.has(e.key)
              if (stays || e.currentTarget.scrollTop <= 0) followAtEnd(e)
            }}
            onTouchEnd={followAtEnd}
            onWheel={(e) => {
              if (e.deltaY >= 0 || e.currentTarget.scrollTop <= 0) followAtEnd(e)
            }}
          >
            <MessageScrollerContent className="gap-1.5 p-3">
              {bubbles.length === 0 ? (
                <Empty>
                  <EmptyHeader>
                    <EmptyTitle>No messages in the last 24 hours</EmptyTitle>
                    <EmptyDescription>
                      Write to Playground on WhatsApp, and it shows here.
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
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
        className="bg-card text-muted-foreground framed:px-4 framed:pb-4 sticky bottom-0 border-t px-3 py-2 text-xs"
      >
        {footer}
      </div>
    </PhoneFrame>
  )
}
