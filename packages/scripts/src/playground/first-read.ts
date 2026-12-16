#!/usr/bin/env -S bun --no-env-file
// The dispatcher's first read (scripts/briefs/dispatcher.md step 2): the Dashboard's health and the open Inbox, read in the Dashboard's checkout, never the clone root, since the clone's .env leaves POSTGRES_URL empty and `playground status` reads no Inbox.

export const FINDS =
  'R="${PLAYGROUND_REPO:-$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")}"; B="$(playground settings get live.branch | bun -e \'console.log(JSON.parse(await Bun.stdin.text()).value)\')"; [ -n "$B" ] || { echo "could not read the live.branch setting, so neither read ran"; exit 1; }; D="$(git -C "$R" worktree list | grep -F "[$B]" | cut -d\' \' -f1)"; [ -n "$D" ] || { echo "no worktree is on $B, so no Dashboard is set up yet"; exit 0; }; P="$(bun --no-env-file -e "console.log((await import(\'$R/api/hono/src/lib/dev/proxy.ts\')).portlessDir())")"; C="$P/ca.pem"; [ -f "$C" ] || C='

export const HEALTH =
  'curl -sS ${C:+--cacert} ${C:+"$C"} "$(cd "$D" && PORTLESS_STATE_DIR="$P" bunx portless get api.playground)/api/health"'

export const INBOX = 'bun run --cwd "$D" ask open'

// The sources /api/health names in `dashboard` (api/hono/src/local.ts), printed beside the verdict, since a bare `db ok` let a fixture stack's Inbox read as the live one.
const SOURCES = ["fixture", "hosted", "live", "refused"]

export const healthOf = (answer: string): string => {
  try {
    const read =
      (JSON.parse(answer) as { data?: { dashboard?: unknown; db?: unknown; setup?: unknown } })
        .data ?? {}
    const source = SOURCES.includes(read.dashboard as string) ? ` (${read.dashboard})` : ""
    if (read.setup === true) return "setup"
    if (read.db === "ok") return `db ok${source}`
    if (read.db === "unreachable") return `db unreachable${source}`
  } catch {}
  return `down: ${JSON.stringify(answer.trim())}`
}

if (import.meta.main) {
  const found = Bun.spawnSync(["bash", "-c", `${FINDS}; printf '\\0%s\\0%s\\0%s' "$D" "$P" "$C"`], {
    stderr: "inherit",
    stdout: "pipe",
  })
  const [said, dir, state, ca] = found.stdout.toString().split("\0")
  if (said) process.stdout.write(said)
  if (dir === undefined) process.exit(found.exitCode ?? 1)
  const env = { ...process.env, C: ca, D: dir, P: state }
  const answer = Bun.spawnSync(["bash", "-c", HEALTH], { env, stderr: "inherit", stdout: "pipe" })
  console.log(`Dashboard: ${healthOf(answer.stdout.toString())}`)
  console.log("Inbox:")
  const asked = Bun.spawnSync(["bash", "-c", INBOX], { env, stderr: "inherit", stdout: "inherit" })
  process.exit(asked.exitCode ?? 1)
}
