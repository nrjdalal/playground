import { writeFile } from "node:fs/promises"
import { join } from "node:path"

import { ownFolder } from "./habits"
import { str } from "./text"

export { mediaDir } from "./folders"
// whisper.cpp's model, which the owner puts here to have voice notes read as text
export const modelPath = (data: string) => join(data, "wa", "whisper-model.bin")

const EXTENSIONS: Record<string, string> = {
  "application/pdf": "pdf",
  "audio/mp4": "m4a",
  "audio/mpeg": "mp3",
  "audio/ogg": "ogg",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "video/mp4": "mp4",
}
// A file's extension: a document's own name's, when it is a plain one, else its type's.
export const extensionOf = (mime: string | undefined, name?: string): string =>
  name?.match(/\.([a-z0-9]{1,8})$/i)?.[1]!.toLowerCase() ??
  EXTENSIONS[(mime ?? "").split(";")[0]!.trim()] ??
  "bin"

// Writes a message's bytes to a new file of the owner's alone, named by when it came, and returns its path.
export async function keep(
  dir: string,
  at: number,
  mime: string | undefined,
  bytes: Uint8Array,
  name?: string,
): Promise<string> {
  await ownFolder(dir)
  const stamp = new Date(at).toISOString().replace(/[:.]/g, "-")
  const path = join(dir, `${stamp}-${crypto.randomUUID().slice(0, 8)}.${extensionOf(mime, name)}`)
  await writeFile(path, bytes, { flag: "wx", mode: 0o600 })
  return path
}

// Pure: a photo's or a PDF's type by its first bytes, or undefined for anything else, since a sender can name a file as they like.
export const sniff = (bytes: Uint8Array): string | undefined => {
  const head = Buffer.from(bytes.subarray(0, 12)).toString("latin1")
  if (head.startsWith("%PDF-")) return "application/pdf"
  if (head.startsWith("\xff\xd8\xff")) return "image/jpeg"
  if (head.startsWith("\x89PNG\r\n\x1a\n")) return "image/png"
  if (head.startsWith("RIFF") && head.slice(8) === "WEBP") return "image/webp"
}

// Pure: a voice note's type by its first bytes: Ogg with Opus or Vorbis, mp4 with a sound track and no video one, or mpeg; undefined for anything else. Apart from sniff, so nothing that asks for a photo or a PDF gets sound.
export const soundOf = (bytes: Uint8Array): string | undefined => {
  const all = Buffer.from(bytes)
  const head = all.subarray(0, 36).toString("latin1")
  if (/^OggS[^]{24}(OpusHead|[^]vorbis)/.test(head)) return "audio/ogg"
  if (head.slice(4, 8) === "ftyp") {
    const file = all.toString("latin1")
    return /hdlr[^]{8}soun/.test(file) && !/hdlr[^]{8}vide/.test(file) ? "audio/mp4" : undefined
  }
  // an ID3 tag, or the first frame of MPEG layer III
  if (/^(ID3|\xff[\xe2\xe3\xf2\xf3\xfa\xfb])/.test(head)) return "audio/mpeg"
}

// Pure: where a message's file is fetched from, WhatsApp's own servers alone: its path field on its address's host, as Baileys joins them, else its address; undefined when neither is https on a host of WhatsApp's own.
export const mediaAddress = (
  part: { directPath?: unknown; url?: unknown } | null | undefined,
): string | undefined => {
  const own = (address: string) => {
    const url = URL.parse(address)
    return url?.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      /(^|\.)whatsapp\.net$/.test(url.hostname)
      ? url
      : undefined
  }
  const url = own(str(part?.url) ?? "")
  const path = str(part?.directPath)
  return ((path && own(`https://${url?.hostname ?? "mmg.whatsapp.net"}${path}`)) || url)?.href
}

// A download's bytes, stopped at the first chunk past max, since the size a message states is its sender's word.
export const capped = async (chunks: AsyncIterable<Uint8Array>, max: number): Promise<Buffer> => {
  const kept: Uint8Array[] = []
  let size = 0
  for await (const chunk of chunks) {
    size += chunk.length
    if (size > max) throw new Error(`it is over ${max} bytes`)
    kept.push(chunk)
  }
  return Buffer.concat(kept)
}

export type Run = (argv: string[]) => Promise<{ code: number; out: string }>

// A run that answers with stdout alone, since whisper-cli logs its model load to stderr and the note's words are stdout's. At its limit it is killed outright, since a stuck decoder can hold a plain stop back.
export const stdoutRun =
  (timeoutMs: number): Run =>
  async (argv) => {
    const proc = Bun.spawn(argv, {
      killSignal: "SIGKILL",
      stderr: "ignore",
      stdin: "ignore",
      stdout: "pipe",
      timeout: timeoutMs,
    })
    const out = await new Response(proc.stdout).text()
    return { code: await proc.exited, out }
  }

// A run that fails once it takes over ms: Baileys sets no limit on a download, and one queue handles every message, so one that hangs would hold back all that come after it.
export const within = async <T>(ms: number, run: Promise<T>): Promise<T> => {
  let timer: Timer | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`took over ${ms / 1000} s`)), ms)
  })
  return Promise.race([run, late]).finally(() => clearTimeout(timer))
}

export type Heard = { stops: boolean; words: string }
// what whisper-cli reads: 16,000 samples a second of 2 bytes each
const WAV_SECOND = 32_000
// A voice note's or a video's words through whisper.cpp on this Mac, after ffmpeg turns it into the 16 kHz wav whisper-cli reads; undefined while ffmpeg, whisper-cli or the model is missing, or either run fails, so the note goes on not transcribed. With only, a file from anyone: ffmpeg reads it as that one format, follows no address in it, and stops after that many seconds of sound, which stops says.
export const hearer =
  (model: string, has: (command: string) => boolean, exists: (path: string) => boolean, run: Run) =>
  async (path: string, only?: { format: string; seconds: number }): Promise<Heard | undefined> => {
    if (!has("ffmpeg") || !has("whisper-cli") || !exists(model)) return undefined
    const wav = `${path}.wav`
    try {
      const made = await run([
        "ffmpeg",
        "-nostdin",
        "-loglevel",
        "error",
        "-y",
        ...(only ? ["-protocol_whitelist", "file", "-f", only.format] : []),
        "-i",
        path,
        ...(only ? ["-t", String(only.seconds)] : []),
        "-ar",
        "16000",
        "-ac",
        "1",
        wav,
      ])
      if (made.code !== 0) return undefined
      const stops = !!only && Bun.file(wav).size >= only.seconds * WAV_SECOND
      const heard = await run(["whisper-cli", "-m", model, "-l", "auto", "-nt", "-np", "-f", wav])
      const words = heard.out.trim()
      return heard.code === 0 && words ? { stops, words } : undefined
    } finally {
      await Bun.file(wav)
        .delete()
        .catch(() => {})
    }
  }

// The owner's own notes and videos, whole.
export const transcriber =
  (...on: Parameters<typeof hearer>) =>
  async (path: string): Promise<string | undefined> =>
    (await hearer(...on)(path))?.words

const FORMATS: Record<string, string> = {
  "audio/mp4": "mp4",
  "audio/mpeg": "mp3",
  "audio/ogg": "ogg",
}
export const NOTE_MINUTES = 10
// A group's voice note, of a type soundOf gave: its first 10 minutes, with one limit of ms over both runs.
export const noteHearer =
  (
    model: string,
    has: (command: string) => boolean,
    exists: (path: string) => boolean,
    runFor: (ms: number) => Run = stdoutRun,
  ) =>
  (path: string, type: string, ms: number): Promise<Heard | undefined> => {
    const end = performance.now() + ms
    const run: Run = (argv) => runFor(Math.max(1, Math.ceil(end - performance.now())))(argv)
    return hearer(
      model,
      has,
      exists,
      run,
    )(path, { format: FORMATS[type]!, seconds: NOTE_MINUTES * 60 })
  }
