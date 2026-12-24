import type { SandboxAct } from "@api/hono"

import { apiClient, readError, unwrap } from "@/lib/api/client"

export const SANDBOX_QUERY_KEY = ["apps", "whatsapp", "sandbox"] as const

// One act in the sandbox, whose answer is its whole chat after it: open deals a fresh deck of made-up cards.
export async function playSandbox(act: SandboxAct) {
  const { data, error } = await unwrap(apiClient.v1.apps.whatsapp.sandbox.$post({ json: act }))
  if (error) throw readError(error)
  return data
}

export const openSandbox = () => playSandbox({ kind: "open" })
