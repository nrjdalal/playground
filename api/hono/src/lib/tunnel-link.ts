import { createHash, randomBytes } from "node:crypto"
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"

// The one-time sign-in link's token, the only way an owner signs in while a tunnel is set: one live at a time, kept as its hash in the data folder, good once and for a few minutes.
export const LINK_TTL_MS = 5 * 60_000
export const LINK_FILE = "tunnel-link.json"
export const LINK_PATH = "/api/v1/tunnel/sign-in"

const hashOf = (token: string) => createHash("sha256").update(token).digest("base64url")

export function mintLink(dir: string, now = Date.now()): string {
  const token = randomBytes(32).toString("base64url")
  mkdirSync(dir, { mode: 0o700, recursive: true })
  writeFileSync(
    join(dir, LINK_FILE),
    JSON.stringify({ expiresAt: now + LINK_TTL_MS, hash: hashOf(token) }),
    { mode: 0o600 },
  )
  return token
}

// The link's URL on the web origin that asked: the token rides in the fragment, which no server is sent, so no log holds it.
export const linkUrl = (origin: string, token: string): string =>
  `${origin}${LINK_PATH}#token=${token}`

const URL_RE =
  /^https?:\/\/[A-Za-z0-9.-]+(:\d+)?\/api\/v1\/tunnel\/sign-in#token=[A-Za-z0-9_-]{43}$/

// Pure: opens the link in a browser, on the tunnel's far end over ssh when a target is named, else on this machine; a URL of another shape is refused, since ssh hands its words to the far shell.
export const openArgv = (url: string, target: string | null, platform: string): string[] => {
  if (!URL_RE.test(url)) throw new Error("not a sign-in link")
  if (!target) return [platform === "darwin" ? "open" : "xdg-open", url]
  return ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "--", target, `open '${url}'`]
}

// Runs the opener and answers its exit code, its output dropped so the link reaches no log.
export const runOpener = async (argv: string[]): Promise<number> =>
  Bun.spawn(argv, { stderr: "ignore", stdin: "ignore", stdout: "ignore", timeout: 20_000 }).exited

// A wrong token leaves the live link as it is; the right one is removed before it is judged, so it never signs in twice.
export function takeLink(dir: string, token: string, now = Date.now()): boolean {
  const path = join(dir, LINK_FILE)
  try {
    const kept = JSON.parse(readFileSync(path, "utf8")) as { expiresAt: number; hash: string }
    if (kept.hash !== hashOf(token)) return false
    unlinkSync(path)
    return now < kept.expiresAt
  } catch {
    return false
  }
}
