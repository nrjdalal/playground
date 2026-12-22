import { join } from "node:path"

// The owner's photos, voice notes, videos and documents: outside the whatsapp/ folder no-raw-wa keeps every session out of, so the dispatcher opens the path its line names, and never the attachments folder (ADR 0023).
export const mediaDir = (data: string) => join(data, "wa", "media")

// The one folder wa send takes a file from, beside the media folder and outside whatsapp/, so a file goes over WhatsApp only once a session has put it there (ADR 0036).
export const outboxDir = (data: string) => join(data, "wa", "outbox")
