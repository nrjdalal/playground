"use client"

import { useQuery } from "@tanstack/react-query"

import { Phone } from "@/app/(protected)/dashboard/apps/whatsapp/components/phone"
import { useDashboard } from "@/components/dashboard/dashboard"
import { OwnerOnly } from "@/components/dashboard/owner-only"
import { PageHeader } from "@/components/shell/page-header"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Spinner } from "@/components/ui/spinner"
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
  if (chat.isError) {
    return (
      <Alert variant="destructive">
        <AlertTitle>The chat did not load</AlertTitle>
        <AlertDescription>{chat.error.message}</AlertDescription>
      </Alert>
    )
  }
  return <Phone {...bubblesOf(chat.data.lines)} />
}

// The WhatsApp app: a read-only mirror of the chat between ops-wa and your number, drawn as your phone draws it.
export function WhatsappView() {
  const { allowed } = useDashboard()
  return (
    <>
      <PageHeader title={title} description={description} />
      {allowed ? (
        <Chat />
      ) : (
        <OwnerOnly title="WhatsApp is yours alone" why="It shows your own chat" />
      )}
    </>
  )
}
