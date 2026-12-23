import { reachesConsole } from "@packages/auth/access"
import { site } from "@packages/config/site"
import { RiCloseLine } from "@remixicon/react"
import Link from "next/link"
import { redirect } from "next/navigation"

import { ApiRetry } from "@/components/common/api-retry"
import { Alert, AlertAction, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { auth } from "@/lib/auth"
import { sessionOrUnavailable, UNAVAILABLE } from "@/lib/auth/session"
import { config } from "@/lib/config"
import { yardGate } from "@/lib/yard"

// The dashboard is the home: a visit with no session gets its first-run pane there. On the hosted build the home is the way in, the navbar's Sign in with GitHub: a signed-in owner goes on to the dashboard, read through the relay, where a channel opens beside the sessions, and another member to Yard, the rung read past the cookie cache as Yard's pages read it. A sign-in cancelled or refused at GitHub comes back here with an error in the address, which the page never shows.
export default async function Home({ searchParams }: PageProps<"/">) {
  if (!config.hosted) redirect("/dashboard")
  const session = await sessionOrUnavailable(() =>
    auth.api.getSession({ disableCookieCache: true }),
  )
  if (session === UNAVAILABLE) return <ApiRetry />
  const gate = yardGate(session?.user)
  if (gate === "app")
    redirect(session?.user && reachesConsole(session.user, "owner") ? "/dashboard" : "/yard")
  if (gate === "invite") redirect("/yard/invite")
  const failed = "error" in (await searchParams)
  return (
    <main className="flex flex-col items-center gap-2 px-6 py-32 text-center">
      <h1 className="text-2xl font-semibold">{site.name}</h1>
      <p className="text-muted-foreground text-sm">Sign in with GitHub to continue.</p>
      {failed && (
        <Alert variant="destructive" className="mt-4 max-w-sm">
          <AlertDescription>Sign-in failed. Please try again.</AlertDescription>
          <AlertAction>
            <Button
              aria-label="Dismiss"
              role="link"
              size="icon-xs"
              variant="ghost"
              render={<Link href="/" replace scroll={false} />}
            >
              <RiCloseLine aria-hidden="true" />
            </Button>
          </AlertAction>
        </Alert>
      )}
    </main>
  )
}
