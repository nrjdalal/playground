"use client"

import { MAX_TEXT, MESSAGE_KINDS, RETENTION_DAYS } from "@packages/message"
import { RiArrowUpLine } from "@remixicon/react"
import { useQueryClient } from "@tanstack/react-query"
import { cn } from "cn"
import Link from "next/link"
import { type ReactNode, useEffect, useRef, useState } from "react"

import { STREAM_ROW } from "@/components/dashboard/chat-scroll"
import { sendsOnEnter } from "@/components/dashboard/composer"
import { LastReadLine } from "@/components/dashboard/last-read-line"
import { Hint } from "@/components/hint"
import { PageShell } from "@/components/shell/page-shell"
import { TranscriptMessage } from "@/components/transcript-message"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from "@/components/ui/input-group"
import { MessageFooter } from "@/components/ui/message"
import {
  MessageScroller,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { CenterSpinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import { MessageLinks } from "@/components/yard/message-links"
import { HOLDS_RELOAD } from "@/lib/build-reload"
import { config } from "@/lib/config"
import {
  approveHref,
  canPost,
  channelTitle,
  isMine,
  messagesKey,
  upsertMessage,
  type YardChannel,
  type YardMessage,
  type YardShell,
} from "@/lib/yard"
import { CHANNELS_KEY, useYardChannels, useYardMe, useYardMessages, yardApi } from "@/lib/yard-api"

type Kind = (typeof MESSAGE_KINDS)[number]

const SEND_HINT = "Enter to send, Shift+Enter for a new line"

// A channel or DM in the chat pane: every message is untrusted data, shown through the transcript renderer (links shown, opened only on a click, images from elsewhere left unloaded) behind its from line and kind tag.
export function ChannelView({
  id,
  role,
  shell,
}: {
  id: string
  role: string | null | undefined
  shell: YardShell
}) {
  const { data: channels, error, isLoadingError, isPending, isRefetchError } = useYardChannels()
  const channel = channels?.find((row) => row.id === id)
  const read = useYardMessages(id)
  const { data: messages } = read
  const { data: me } = useYardMe()
  const client = useQueryClient()
  const count = messages?.length
  // Marks the channel read once its messages show, and again as more arrive, while the tab is in view, and again on its return, so a mention that lands while you are away stays unread; a failed mark leaves the badge, read again next time.
  useEffect(() => {
    if (count === undefined) return
    const mark = () => {
      if (document.visibilityState !== "visible") return
      yardApi
        .read(id)
        .then(() => client.invalidateQueries({ queryKey: CHANNELS_KEY }))
        .catch(() => {})
    }
    mark()
    document.addEventListener("visibilitychange", mark)
    return () => document.removeEventListener("visibilitychange", mark)
  }, [client, id, count])
  if (isPending) return <CenterSpinner />
  if (isLoadingError)
    return (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>The channel could not be read</EmptyTitle>
          <EmptyDescription>{error.message}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    )
  // a channel you have not joined is listed too, but its messages are refused you
  if (!channel || (channel.kind === "channel" && !channel.joined))
    return (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>No such channel</EmptyTitle>
          <EmptyDescription>It is gone, or you are not in it.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    )
  const now = new Date()
  // the chat's page box, rows and composer place (dashboard-view.tsx, worker-stream.tsx, composer.tsx; the design skill's Chat layout): the same gutter, 16px between rows, 36px under the last, the composer under the stream with 8px below it
  return (
    <PageShell size="full" className="flex h-full flex-col py-0 sm:py-0 md:px-7">
      <header className="border-b py-3">
        <div className="flex min-w-0 items-baseline gap-2">
          <h1 className="max-w-full shrink-0 text-sm font-medium">{channelTitle(channel)}</h1>
          {(isRefetchError || read.isRefetchError) && <LastReadLine className="truncate" />}
        </div>
        {channel.topic && <p className="text-muted-foreground text-xs">{channel.topic}</p>}
      </header>
      {/* opens at the newest message and follows a new one only while the reader is at the end; each row at its real height (STREAM_ROW), so the stock 10rem guess for a row off screen never moves the view */}
      <MessageScrollerProvider autoScroll defaultScrollPosition="end">
        <MessageScroller className="-mx-1 min-h-0 w-auto flex-1">
          <MessageScrollerViewport
            aria-label={`${channelTitle(channel)}'s messages`}
            className="px-1"
          >
            <MessageScrollerContent className="gap-4 pt-3 pb-9">
              {read.isLoadingError && (
                <Empty>
                  <EmptyHeader>
                    <EmptyTitle>The messages could not be read</EmptyTitle>
                    <EmptyDescription>{read.error.message}</EmptyDescription>
                  </EmptyHeader>
                </Empty>
              )}
              {messages?.length === 0 && (
                <Empty>
                  <EmptyHeader>
                    <EmptyTitle>No messages yet</EmptyTitle>
                    <EmptyDescription>Messages stay for {RETENTION_DAYS} days.</EmptyDescription>
                  </EmptyHeader>
                </Empty>
              )}
              {messages?.map((message) => (
                <MessageScrollerItem key={message.id} className={STREAM_ROW} messageId={message.id}>
                  <YardMessageView message={message} mine={isMine(message, me)} now={now}>
                    <Status message={message} />
                  </YardMessageView>
                </MessageScrollerItem>
              ))}
            </MessageScrollerContent>
          </MessageScrollerViewport>
        </MessageScroller>
      </MessageScrollerProvider>
      {/* on a phone Yard's own shell's floating Menu sits 64 to 96px up the right edge (SidebarFloatingTrigger), so the composer rests 8px above it; the dashboard's tab bar holds its Menu instead */}
      <div className={cn("mb-2", shell === "yard" && "max-md:mb-26")}>
        {canPost(channel, role) ? (
          <YardComposer channel={channel} />
        ) : (
          <p className="text-muted-foreground text-xs">
            Only the owner posts in {channelTitle(channel)}.
          </p>
        )}
      </div>
    </PageShell>
  )
}

// One Yard message as the channel and the approve page show it: untrusted text read as written, behind its from line, its links under it, then what the page adds; your own (mine) sits on the right in a bubble, as yours does in the chat.
export function YardMessageView({
  children,
  message,
  mine = false,
  now,
}: {
  children?: ReactNode
  message: YardMessage
  mine?: boolean
  now: Date
}) {
  return (
    <TranscriptMessage
      at={message.at}
      now={now}
      plain
      text={message.text}
      variant={mine ? "default" : "muted"}
      who={<FromLine message={message} />}
    >
      {/* under your own bubble they end on the right, snug as the chat's footer sits under yours */}
      {mine ? (
        <MessageFooter className="flex-col items-end">
          <MessageLinks links={message.links} />
          {children}
        </MessageFooter>
      ) : (
        <>
          <MessageLinks links={message.links} />
          {children}
        </>
      )}
    </TranscriptMessage>
  )
}

// Who sent it, from which device, and what kind of message it is.
export function FromLine({ message }: { message: YardMessage }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      {message.from.login}
      <span className="text-muted-foreground font-normal">{message.from.device}</span>
      {message.kind !== "text" && (
        <span className="text-muted-foreground font-normal">{message.kind}</span>
      )}
    </span>
  )
}

// A tier-two post waits, seen by its sender alone, until that sender's signed-in web session approves it; a denied one stays with them, marked.
function Status({ message }: { message: YardMessage }) {
  if (message.status === "pending") {
    const href = approveHref(message, config.hosted)
    return (
      <p className="text-muted-foreground mt-1 text-xs">
        {href ? (
          <>
            Waiting for your approval ·{" "}
            <Link className="underline" href={href}>
              Review
            </Link>
          </>
        ) : (
          "Waiting for your approval on Yard's web"
        )}
      </p>
    )
  }
  if (message.status === "denied")
    return <p className="text-muted-foreground mt-1 text-xs">Denied: only you can see it</p>
  return null
}

// Playground's composer box, at its sizes, with the message's kind in place of the session's mode.
function YardComposer({ channel }: { channel: YardChannel }) {
  const [text, setText] = useState("")
  const [kind, setKind] = useState<Kind>("text")
  const client = useQueryClient()
  const label = channelTitle(channel)
  // one post at a time, so a quick second Enter sends nothing twice
  const sending = useRef(false)
  const send = async () => {
    const words = text.trim()
    if (!words || sending.current) return
    sending.current = true
    try {
      const { message } = await yardApi.post(channel.id, { kind, text: words })
      client.setQueryData<YardMessage[]>(messagesKey(channel.id), (list) =>
        upsertMessage(list ?? [], message),
      )
      setText("")
    } catch (error) {
      toast.add({ title: (error as Error).message, type: "error" })
    } finally {
      sending.current = false
    }
  }
  return (
    <form
      {...{ [HOLDS_RELOAD]: "" }}
      onSubmit={(event) => {
        event.preventDefault()
        void send()
      }}
    >
      <InputGroup className="border-border">
        <InputGroupTextarea
          aria-description={SEND_HINT}
          aria-label={`Message ${label}`}
          className="field-sizing-content max-h-[40vh] min-h-0 overflow-y-auto px-3 pt-2 pb-1"
          maxLength={MAX_TEXT}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            const { ctrlKey, key, metaKey, nativeEvent, shiftKey } = event
            const { isComposing, keyCode } = nativeEvent
            if (!sendsOnEnter({ ctrlKey, isComposing, key, keyCode, metaKey, shiftKey })) return
            event.preventDefault()
            void send()
          }}
          placeholder={`Message ${label}`}
          rows={1}
          value={text}
        />
        <InputGroupAddon
          align="block-end"
          className="px-2 pt-1 pb-2 [&_button[data-size=icon-sm]]:size-7 [&_svg]:size-3.5!"
        >
          <NativeSelect
            aria-label="Kind"
            size="sm"
            value={kind}
            onChange={(event) => setKind(event.target.value as Kind)}
          >
            {MESSAGE_KINDS.map((option) => (
              <NativeSelectOption key={option} value={option}>
                {option}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <span className="text-muted-foreground ml-auto text-xs tabular-nums">
            {text.length > MAX_TEXT * 0.9 ? `${text.length} / ${MAX_TEXT}` : null}
          </span>
          {/* the box's own aria-description already speaks the key hint */}
          <Hint content={SEND_HINT} description={null}>
            <InputGroupButton
              aria-label={`Send to ${label}`}
              className="rounded-full"
              size="icon-sm"
              type="submit"
              variant="default"
            >
              <RiArrowUpLine />
            </InputGroupButton>
          </Hint>
        </InputGroupAddon>
      </InputGroup>
    </form>
  )
}
