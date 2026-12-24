"use client"

import { useQuery } from "@tanstack/react-query"
import { useState } from "react"

import { Phone } from "@/app/(protected)/dashboard/apps/whatsapp/components/phone"
import { Sandbox } from "@/app/(protected)/dashboard/apps/whatsapp/components/sandbox"
import { useDashboard } from "@/components/dashboard/dashboard"
import { HEADER_GAP, LastReadLine } from "@/components/dashboard/last-read-line"
import { OwnerOnly } from "@/components/dashboard/owner-only"
import { PageHeader } from "@/components/shell/page-header"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Spinner } from "@/components/ui/spinner"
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
      <div aria-busy="true" className="flex justify-center py-8">
        <Spinner />
      </div>
    )
  }
  if (chat.isLoadingError) {
    return (
      <Alert variant="destructive">
        <AlertTitle>The chat did not load</AlertTitle>
        <AlertDescription>{chat.error.message}</AlertDescription>
      </Alert>
    )
  }
  return (
    <div className="relative">
      {chat.isRefetchError && <LastReadLine className={HEADER_GAP} />}
      <Phone
        {...bubblesOf(chat.data.lines)}
        status="Live, read-only"
        footer="Read-only: answer from your phone."
      />
    </div>
  )
}

const MODES = { live: "Live", sandbox: "Sandbox" } as const

// Live, the chat between ops-wa and your number, read-only, or the sandbox, one picked at a time, so only the one that shows is read.
function Modes() {
  const [mode, setMode] = useState<keyof typeof MODES>("live")
  return (
    <div className="flex flex-col gap-6">
      <ToggleGroup
        aria-label="Which chat shows"
        className="mx-auto"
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

// The WhatsApp app, drawn as your phone draws it: a read-only mirror of your real chat, and a sandbox of made-up cards.
export function WhatsappView() {
  const { allowed } = useDashboard()
  return (
    <>
      <PageHeader title={title} description={description} />
      {allowed ? (
        <Modes />
      ) : (
        <OwnerOnly title="WhatsApp is yours alone" why="Its messages are yours" />
      )}
    </>
  )
}
