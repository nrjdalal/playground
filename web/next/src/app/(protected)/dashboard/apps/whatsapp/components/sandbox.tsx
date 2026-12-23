"use client"

import type { SandboxAct } from "@api/hono"
import { RiCloseLine, RiSendPlaneLine } from "@remixicon/react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"

import { Phone } from "@/app/(protected)/dashboard/apps/whatsapp/components/phone"
import { PhoneFrame } from "@/app/(protected)/dashboard/apps/whatsapp/components/phone-frame"
import { HEADER_GAP, LastReadLine } from "@/components/dashboard/last-read-line"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { CenterSpinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import { type Bubble, bubblesOf, previewOf } from "@/lib/whatsapp-chat"
import { openSandbox, playSandbox, SANDBOX_QUERY_KEY } from "@/lib/whatsapp-sandbox"

// The sandbox: made-up cards sent by ops-wa's own code to a phone that is not there, where you reply, quote and vote as you would on yours.
export function Sandbox() {
  const queryClient = useQueryClient()
  const [text, setText] = useState("")
  const [quote, setQuote] = useState<Bubble | null>(null)
  const chat = useQuery({
    queryFn: openSandbox,
    queryKey: SANDBOX_QUERY_KEY,
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
  })
  const play = useMutation({
    mutationFn: (act: SandboxAct) => playSandbox(act),
    onError: (error) => toast.add({ title: error.message, type: "error" }),
    onSuccess: (data, act) => {
      queryClient.setQueryData(SANDBOX_QUERY_KEY, data)
      if (act.kind === "vote") return
      setText("")
      setQuote(null)
    },
  })
  if (chat.isPending) {
    return (
      <PhoneFrame>
        <div aria-busy="true">
          <CenterSpinner />
        </div>
      </PhoneFrame>
    )
  }
  if (chat.isLoadingError) {
    return (
      <PhoneFrame>
        <Alert variant="destructive" className="rounded-none border-0">
          <AlertTitle>The sandbox did not start</AlertTitle>
          <AlertDescription>{chat.error.message}</AlertDescription>
        </Alert>
      </PhoneFrame>
    )
  }
  return (
    <>
      {chat.isRefetchError && <LastReadLine className={HEADER_GAP} />}
      <p className="text-muted-foreground text-xs @max-md/whatsapp:sr-only">
        Made-up cards. Nothing here reaches your phone, your Inbox or an agent.
      </p>
      <Button
        className="justify-self-end @max-3xs/whatsapp:col-span-full @max-3xs/whatsapp:justify-self-start @md/whatsapp:justify-self-start"
        variant="outline"
        size="sm"
        disabled={play.isPending}
        onClick={() => play.mutate({ kind: "open" })}
      >
        Start over
      </Button>
      {/* a fresh deck has the same message ids, so its first line's time tells it from the one before and drops picks not sent */}
      <Phone
        key={chat.data.lines[0]?.at}
        {...bubblesOf(chat.data.lines)}
        status="Sandbox, made-up cards"
        onQuote={setQuote}
        onVote={(of, values) => play.mutate({ kind: "vote", of, values })}
        footer={
          <form
            className="text-foreground flex flex-col gap-2"
            onSubmit={(event) => {
              event.preventDefault()
              if (!text.trim() || play.isPending) return
              play.mutate({ kind: "reply", text, ...(quote && { quote: quote.id }) })
            }}
          >
            {quote ? (
              <div className="bg-muted text-muted-foreground flex items-center gap-2 rounded px-2 py-1 text-xs">
                <span className="flex-1 truncate">{previewOf(quote)}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label="Stop quoting"
                  onClick={() => setQuote(null)}
                >
                  <RiCloseLine />
                </Button>
              </div>
            ) : null}
            <div className="flex items-center gap-2">
              <Input
                aria-label="Reply in the sandbox"
                placeholder="Reply, such as 1 #i1"
                maxLength={2000}
                value={text}
                onChange={(event) => setText(event.target.value)}
              />
              <Button
                type="submit"
                size="icon"
                aria-label="Send in the sandbox"
                disabled={!text.trim() || play.isPending}
              >
                <RiSendPlaneLine />
              </Button>
            </div>
          </form>
        }
      />
    </>
  )
}
