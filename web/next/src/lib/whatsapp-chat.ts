import type { ChatLine } from "@api/hono"

import { apiClient, unwrap } from "@/lib/api/client"

export const WHATSAPP_QUERY_KEY = ["apps", "whatsapp", "chat"] as const

// The pane reads the chat again every 2 seconds while it is open, 30 reads a minute.
export const WHATSAPP_POLL_MS = 2000

export async function fetchChat() {
  const { data, error } = await unwrap(apiClient.v1.apps.whatsapp.chat.$get({ query: {} }))
  if (error) throw new Error(error.message)
  return data
}

type Sender = ChatLine["from"]

export type FileInfo = Extract<ChatLine, { kind: "file" }>["file"]

export type PollOption = { mine: boolean; value: string; votes: number }

// What one bubble draws, every update to its message folded in.
export type Bubble = {
  at: string
  body:
    | { kind: "deleted" }
    | { caption?: string; file: FileInfo; kind: "file" }
    | { kind: "location"; latitude: number; longitude: number; name?: string }
    | { kind: "poll"; name: string; options: PollOption[]; selectableCount: 0 | 1 }
    | { kind: "text"; quote?: { from?: Sender; id: string; text: string }; text: string }
  edited: boolean
  from: Sender
  id: string
  reactions: string[]
  receipt: "delivered" | "read" | "sent" | null
}

export function bubblesOf(_lines: ChatLine[]): { bubbles: Bubble[]; pinned: Bubble | null } {
  throw new Error("not built")
}

export type Run =
  | string
  | { children: Run[]; style: "bold" | "code" | "italic" | "mono" | "strike" }

export function runsOf(_text: string): Run[] {
  throw new Error("not built")
}

export function dayLabel(_at: string, _now: Date, _locale?: string): string {
  throw new Error("not built")
}

export function sizeLabel(_bytes: number): string {
  throw new Error("not built")
}

export function previewOf(_bubble: Bubble): string {
  throw new Error("not built")
}
