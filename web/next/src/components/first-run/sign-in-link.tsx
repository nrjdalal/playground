"use client"

import { useState } from "react"

import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { config } from "@/lib/config"
import { refusalOf } from "@/lib/onboard"

export const LINK_ONLY = "link-only"

const SENT =
  "A sign-in link just opened in this machine's default browser. It works once, for 5 minutes."

// The first run's pane while a tunnel is set: the one way in is a one-time link, which this button has the app open on the machine the browser runs on.
export function SignInByLink() {
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle")
  const [refused, setRefused] = useState<string>()

  const send = async () => {
    setState("sending")
    setRefused(undefined)
    const response = await fetch(`${config.api.url}/api/v1/tunnel/send-link`, {
      credentials: "include",
      method: "POST",
    }).catch(() => undefined)
    if (response?.ok) return setState("sent")
    setState("idle")
    setRefused(
      response
        ? refusalOf(await response.json().catch(() => null), response.status)
        : "The API did not answer",
    )
  }

  return (
    <main className="flex min-h-svh flex-col items-center justify-center gap-4 p-4">
      <p className="text-muted-foreground max-w-md text-center text-sm">
        {state === "sent" ? SENT : "With a tunnel set, you sign in with a one-time link."}
      </p>
      {refused && (
        <Alert variant="destructive" className="max-w-md">
          <AlertDescription>{refused}</AlertDescription>
        </Alert>
      )}
      <Button disabled={state === "sending"} onClick={send}>
        {state === "sending" && <Spinner />}
        Send me a sign-in link
      </Button>
    </main>
  )
}
