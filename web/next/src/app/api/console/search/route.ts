import { createFromSource } from "fumadocs-core/search/server"

import { getConsoleSession } from "@/lib/auth/console"
import { sessionOrUnavailable, UNAVAILABLE } from "@/lib/auth/session"
import { contentSource } from "@/lib/content"

// Gated console docs search: 404 for anyone without console access so the index never leaks, 503 while the API gives no word on the session; never statically cached.
export const dynamic = "force-dynamic"

const consoleDocs = contentSource("console")

const search = createFromSource(consoleDocs.source, {
  // https://docs.orama.com/docs/orama-js/supported-languages
  language: "english",
})

export async function GET(request: Request) {
  if (!consoleDocs.enabled) return new Response(null, { status: 404 })
  const session = await sessionOrUnavailable(getConsoleSession)
  if (session === UNAVAILABLE) return new Response(null, { status: 503 })
  if (!session) return new Response(null, { status: 404 })
  return search.GET(request)
}
