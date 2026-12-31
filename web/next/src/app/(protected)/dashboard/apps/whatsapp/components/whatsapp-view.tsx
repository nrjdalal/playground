"use client"

import { useQuery } from "@tanstack/react-query"
import { useEffect, useRef, useState } from "react"

import { Phone } from "@/app/(protected)/dashboard/apps/whatsapp/components/phone"
import { PhoneFrame } from "@/app/(protected)/dashboard/apps/whatsapp/components/phone-frame"
import { Sandbox } from "@/app/(protected)/dashboard/apps/whatsapp/components/sandbox"
import { useDashboard } from "@/components/dashboard/dashboard"
import { HEADER_GAP, LastReadLine } from "@/components/dashboard/last-read-line"
import { OwnerOnly } from "@/components/dashboard/owner-only"
import { PageHeader } from "@/components/shell/page-header"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { CenterSpinner } from "@/components/ui/spinner"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { appById } from "@/lib/apps"
import { bubblesOf, fetchChat, WHATSAPP_POLL_MS, WHATSAPP_QUERY_KEY } from "@/lib/whatsapp-chat"

const { description, title } = appById("whatsapp")

function Chat() {
  const chat = useQuery({
    queryFn: fetchChat,
    queryKey: WHATSAPP_QUERY_KEY,
    refetchInterval: WHATSAPP_POLL_MS,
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
          <AlertTitle>The chat did not load</AlertTitle>
          <AlertDescription>{chat.error.message}</AlertDescription>
        </Alert>
      </PhoneFrame>
    )
  }
  return (
    <>
      {chat.isRefetchError && <LastReadLine className={HEADER_GAP} />}
      <Phone
        {...bubblesOf(chat.data.lines)}
        status="Live, read-only"
        footer="Read-only: answer from your phone."
      />
    </>
  )
}

const MODES = { live: "Live", sandbox: "Sandbox" } as const

// How many pixels at the bottom of the box that holds the view, its padding included, a phone's keyboard covers, read from the visual viewport, since iOS shrinks neither the window nor dvh for it; a pinch zoom shrinks that viewport too and covers nothing.
function useCovered() {
  const ref = useRef<HTMLDivElement>(null)
  const [covered, setCovered] = useState(0)
  useEffect(() => {
    const seen = window.visualViewport
    const place = ref.current?.parentElement?.parentElement
    if (!seen || !place) return
    const read = () => {
      const end = place.getBoundingClientRect().bottom
      setCovered(seen.scale > 1 ? 0 : Math.max(0, Math.round(end - seen.offsetTop - seen.height)))
    }
    read()
    seen.addEventListener("resize", read)
    seen.addEventListener("scroll", read)
    return () => {
      seen.removeEventListener("resize", read)
      seen.removeEventListener("scroll", read)
    }
  }, [])
  return { covered, ref }
}

// Live, the chat between ops-wa and your number, read-only, or the sandbox, one picked at a time, so only the one that shows is read. The controls stand on the phone's left in a pane wide enough for both, and in one row above it in a narrower one, where the sandbox's note is for a screen reader alone, and in two rows in a very narrow one, the second free in Live, so the phone has one place in every state.
function Modes() {
  const [mode, setMode] = useState<keyof typeof MODES>("live")
  const { covered, ref } = useCovered()
  return (
    <div
      ref={ref}
      style={{ marginBottom: covered }}
      className="relative grid min-h-0 flex-1 grid-cols-[minmax(0,auto)_minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-4 @max-3xs/whatsapp:grid-rows-[auto_1.75rem_minmax(0,1fr)] @md/whatsapp:grid-cols-[clamp(9rem,30cqw,16rem)_minmax(0,1fr)] @md/whatsapp:grid-rows-[auto_auto_minmax(0,1fr)] @md/whatsapp:items-start @md/whatsapp:gap-x-6 [@media(height<32rem)]:min-h-96"
    >
      <ToggleGroup
        aria-label="Which chat shows"
        variant="outline"
        value={[mode]}
        onValueChange={(value) => {
          const next = value[0]
          if (next === "live" || next === "sandbox") setMode(next)
        }}
      >
        {(["live", "sandbox"] as const).map((m) => (
          <ToggleGroupItem key={m} value={m} className="text-xs">
            {MODES[m]}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      {mode === "live" ? <Chat /> : <Sandbox />}
    </div>
  )
}

// The WhatsApp app, drawn as your phone draws it: a read-only mirror of your real chat, and a sandbox of made-up cards. It brings the box the phone sizes itself by, so the page and the aside's pane, each a place of a set height, draw it alike.
export function WhatsappView() {
  const { allowed } = useDashboard()
  return (
    <div className="@container/whatsapp flex h-full flex-col">
      <PageHeader title={title} description={description} />
      {allowed ? (
        <Modes />
      ) : (
        <OwnerOnly title="WhatsApp is yours alone" why="Its messages are yours" />
      )}
    </div>
  )
}
