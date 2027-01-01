import { reachesConsole } from "@packages/auth/access"
import { notFound } from "next/navigation"

// The dashboard's pages exist on a local stack alone, so its layout calls this first and the hosted build answers each with the app's 404 before anything else is read.
export const localPagesOnly = (hosted: boolean) => {
  if (hosted) notFound()
}

// A signed-in page opens for an active account alone, so any other visit answers the app's 404.
export const activeAccountOnly = (user: { banned?: boolean | null; role?: string | null }) => {
  if (!reachesConsole(user, "user")) notFound()
}

// Its mirror: Yard's own pages under /yard exist on the hosted build alone, so a local stack answers each with the app's 404.
export const hostedPagesOnly = (hosted: boolean) => {
  if (!hosted) notFound()
}
