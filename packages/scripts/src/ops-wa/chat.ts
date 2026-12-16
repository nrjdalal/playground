type Base = { at: string; from: "owner" | "playground"; id: string }
export type ChatLine = Base &
  (
    | { kind: "delete"; of: string }
    | { kind: "edit"; of: string; text: string }
    | {
        caption?: string
        file: { kind: "image" | "pdf" | "video" | "voice"; name: string; size: number }
        kind: "file"
      }
    | { kind: "location"; latitude: number; longitude: number; name?: string }
    | { kind: "pin"; of: string; on: boolean }
    | { kind: "poll"; name: string; selectableCount: 0 | 1; values: string[] }
    | { kind: "react"; of: string; text: string }
    | { kind: "receipt"; of: string; status: "delivered" | "read" }
    | { kind: "text"; quote?: { id: string; text: string }; text: string }
    | { kind: "vote"; of: string; values: string[] }
  )

export const CHAT_KEEP_MS = 0
export const chatFile = (_dir: string): string => ""
export const writeChat = async (_dir: string, _line: ChatLine, _now?: number): Promise<void> => {}
export const readChat = async (_dir: string, _since: string): Promise<ChatLine[]> => []

// Red-first stub: the record's writer and reader are not built yet.
throw new Error("chat.ts is not built yet")
