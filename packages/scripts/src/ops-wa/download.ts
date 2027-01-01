import {
  downloadContentFromMessage,
  extractMessageContent,
  getContentType,
  type MediaType,
  type proto,
} from "baileys"

import { mediaAddress } from "./media"

// A message's file as its bytes come, fetched from WhatsApp's own servers alone. Baileys gets the whole address and no path field, since it would join that one itself.
export const fileOfMessage = async (m: { message?: Record<string, unknown> | null }) => {
  const message = extractMessageContent(m.message as proto.IMessage | null | undefined)
  const kind = getContentType(message)
  const part = (kind && message?.[kind]) as
    | { directPath?: unknown; mediaKey?: Uint8Array; url?: unknown }
    | undefined
  const url = mediaAddress(part)
  if (!kind || !url) throw new Error("the message holds no file of WhatsApp's own servers")
  return downloadContentFromMessage(
    { mediaKey: part?.mediaKey, url },
    kind.replace("Message", "") as MediaType,
  )
}
