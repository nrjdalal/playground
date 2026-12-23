import { createHash, randomBytes } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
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

// Every local account can read a process's arguments, so the link is never one: the browser opens an owner-only file that sends it on, removed once read.
export const redirectPage = (url: string): string => {
  if (!URL_RE.test(url)) throw new Error("not a sign-in link")
  return `<!doctype html><meta charset="utf-8"><title>Sign in</title><script>location.replace("${url}")</script>`
}

export const FILE_HELD_MS = 30_000

// Run by the far machine's shell, which reads the page on stdin: mktemp makes a new owner-only folder (in the user's own temp folder on macOS), and noclobber creates the file exclusively, so nothing planted at its path is written or followed.
export const REMOTE_OPEN = `d=$(mktemp -d) && f="$d/sign-in.html" && (set -C; umask 077; cat > "$f") && open "$f"; s=$?; (sleep ${FILE_HELD_MS / 1000}; rm -f "$f"; rmdir "$d") >/dev/null 2>&1 & exit $s`

// Run in the user's own desktop session, whose systemd manager holds the display its browser opens on: with none there it opens nothing and fails, since xdg-open would fall back to a text browser no one sees.
export const SESSION_OPEN = `[ -n "$DISPLAY$WAYLAND_DISPLAY" ] && exec xdg-open "$1"`

// A process with no display of its own (the live dashboard's) opens the file through that manager. KillMode=process leaves the browser open once xdg-open ends.
const linuxOpen = (file: string, env: Record<string, string | undefined>, uid?: number) =>
  env.DISPLAY || env.WAYLAND_DISPLAY
    ? ["xdg-open", file]
    : ["env", `XDG_RUNTIME_DIR=/run/user/${uid}`, "systemd-run", "--user", "--quiet"].concat(
        ["--collect", "--wait", "--property=KillMode=process", "--"],
        ["sh", "-c", SESSION_OPEN, "sh", file],
      )

// What a child ended at `run`'s timeout exits with: 128 and SIGTERM's 15.
export const TIMED_OUT = 143

export type Run = (argv: string[], stdin: string | null) => Promise<number>

const run: Run = async (argv, stdin) =>
  Bun.spawn(argv, {
    stderr: "ignore",
    stdin: stdin === null ? "ignore" : new TextEncoder().encode(stdin),
    stdout: "ignore",
    timeout: 20_000,
  }).exited

// Opens the link in a browser, on the tunnel's far end over ssh when a target is named, else on this machine, and answers the opener's exit code.
export async function openLink(
  url: string,
  target: string | null,
  {
    env = process.env as Record<string, string | undefined>,
    heldMs = FILE_HELD_MS,
    platform = process.platform as string,
    spawn = run,
    uid = process.getuid?.(),
  } = {},
): Promise<number> {
  const page = redirectPage(url)
  if (target) {
    const ssh = ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "--", target]
    return spawn([...ssh, REMOTE_OPEN], page)
  }
  const dir = mkdtempSync(join(tmpdir(), "playground-link-"))
  const file = join(dir, "sign-in.html")
  writeFileSync(file, page, { flag: "wx", mode: 0o600 })
  setTimeout(() => {
    try {
      unlinkSync(file)
      rmdirSync(dir)
    } catch {}
  }, heldMs).unref()
  if (platform === "darwin") return spawn(["open", file], null)
  const code = await spawn(linuxOpen(file, env, uid), null)
  // some desktops run a new browser inside the opener, which then goes on past the timeout
  return code === TIMED_OUT ? 0 : code
}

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
