import { extname } from "node:path"

import sharp from "sharp"

import { inOutbox } from "./outbound"

// The types wa photo takes, which WhatsApp's profile photo is cut from.
const PHOTO_TYPES = ["jpeg", "jpg", "png", "webp"]

// A photo wa photo names, read whole: refused unless it is a png, jpg, jpeg or webp regular file in the outbox.
export async function readPhoto(outbox: string, path: string): Promise<Buffer> {
  if (!PHOTO_TYPES.includes(extname(path).slice(1).toLowerCase()))
    throw new Error(`wa photo takes a file of these types alone: ${PHOTO_TYPES.join(", ")}`)
  const real = await inOutbox(outbox, path, "wa photo")
  const bytes = Buffer.from(await Bun.file(real).arrayBuffer())
  // the library cuts the square without reading EXIF orientation (measured), so a phone's picture is turned upright first; bytes sharp cannot read go on as they are
  const turned = await sharp(bytes)
    .metadata()
    .then((meta) => ((meta.orientation ?? 1) > 1 ? sharp(bytes).rotate().toBuffer() : bytes))
    .catch(() => bytes)
  return turned
}
