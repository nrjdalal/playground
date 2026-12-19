// PreToolUse hook on Bash, acting for a factory session alone (role.ts): refuses a call that launches the reachability watcher, playground alerts-wait, as a persistent process, matched as text: the word alerts-wait with a loop word (for, while, until), a detach word (nohup, setsid, disown, tmux, screen, cron, crontab, systemd-run, watch) or a lone background & anywhere in the same call. The watcher is a one-shot: it blocks until the next line addressed to its name, prints it and exits, and the harness wakes the session on exit, so in a loop or detached it never exits, the session never wakes, and the owner's message waits. It fails closed on a hook input it cannot read.
import { input } from "./input"
import { fromFactory } from "./role"

type Environment = Record<string, string | undefined>

const WATCHER = /(?<![\w-])alerts-wait(?![\w-])/
const LOOP = /(?<![\w-])(for|while|until)(?![\w-])/
const PERSIST =
  /(?<![\w-])(nohup|setsid|disown|tmux|screen|cron|crontab|systemd-run|watch)(?![\w-])/
// A background &, never one of &&, a redirect (2>&1, &>, >&2, <&3) or a stderr pipe (|&)
const BACKGROUND = /(?<![&<>|])&(?![&>])/

export async function check(
  raw: string,
  _environment: Environment = process.env,
): Promise<string | undefined> {
  try {
    const { tool_input: toolInput, tool_name: tool } = JSON.parse(raw) as {
      tool_input?: { command?: unknown }
      tool_name?: unknown
    }
    if (tool !== "Bash" || typeof toolInput?.command !== "string") return undefined
    const text = toolInput.command
    if (!WATCHER.test(text)) return undefined
    if (!(LOOP.test(text) || PERSIST.test(text) || BACKGROUND.test(text))) return undefined
    return `no-keepalive-watcher hook refuses to launch a reachability watcher (playground alerts-wait) as a persistent process: a for, while or until loop, a background &, or a nohup, setsid, disown, tmux, screen, crontab, systemd-run or watch wrapper makes the watcher never exit, so the harness never wakes the session and the owner's message waits instead of reaching you. It is a one-shot: it blocks until the next line addressed to its name, prints it and exits, and the harness wakes the session on exit. Run it plain, or let the harness run it in the background, and start a fresh one each time it fires. A call that only names both words in its text, such as a commit message or a PR body, passes written through a file: git commit -F <file>, gh pr create --body-file <file>.`
  } catch {
    // Fails closed: a hook input it cannot read may hold a watcher it cannot judge.
    return "no-keepalive-watcher hook cannot read this call's hook input, so it refuses it rather than let a looped or detached playground alerts-wait through; run the call again, and tell your lead if the refusal repeats."
  }
}

if (import.meta.main) {
  const raw = await input("no-keepalive-watcher", "guard")
  const reason = (await fromFactory(raw)) ? await check(raw) : undefined
  if (reason) {
    console.error(reason)
    process.exit(2)
  }
}
