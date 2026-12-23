// SessionStart hook, matcher "compact": after a compaction it puts what to reread in front of a factory session (playbook's **context** rule), since Claude Code re-attaches a skill after a compaction cut short or not at all; the rules hook puts the standing rules beside it.

import { existsSync, readdirSync, readFileSync, utimesSync } from "node:fs"
import { dirname, join } from "node:path"

import { dataDirOf } from "../../packages/env/src/data-dir"
import { input } from "./input"
import { fromFactory, MANAGER_ROLES, sessionOf, sessionRole } from "./role"

export const REREAD =
  "Your context was just compacted. Invoke the playbook skill again with the Skill tool, since a compaction cuts it or drops it. Before you act, reread your roster entry (~/.playground/roster.json: task, pr, branch, eta, asks), the Inbox items its asks names that are still open, and each of your PRs' head, review and CI state, plus the decisions register (.agents/decisions.md in Playground's own repo), then carry on from what those say."

// A manager's added line: with its waiter down, a stuck session's alert reached its lead 5m50s late on 7 Nov, past a built-in prompt's 120s timeout.
export const WAITER =
  "As a manager, check that your `playground alerts-wait <your name>` task still runs, and start it again if it does not (playbook SESSIONS.md, Keep the sweep running), so a stuck session reaches you in seconds."

// Every file under a skill's folder with its text, so two copies compare whole, a script's change included.
const contents = (skill: string) =>
  JSON.stringify(
    readdirSync(skill, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .sort()
      .map((path) => [path.slice(skill.length), readFileSync(path, "latin1")]),
  )

// A long session keeps the skill copies its start wrote, so its scripts and text grow old: which skills changed since, and the folder that holds them now, resolved from this checkout as spawn.sh does for a new start in the session's folder; nothing when none did, when that is another set than the session started with, or when the resolver fails or runs past its limit. A new skill the session's checkout lists itself is left out, since the resolver leaves it to the checkout. The copy named is dated now, since the nightly clean takes one over 7 days old that no process was started with.
async function staleSkills(
  environment: Record<string, string | undefined>,
  limit: number,
): Promise<string | undefined> {
  const { CLAUDE_PROJECT_DIR: repo, PLAYGROUND_SKILLS: own } = environment
  if (!repo || !own || !existsSync(own)) return
  const resolver = join(import.meta.dir, "../../packages/scripts/src/playground/orgs.ts")
  const run = Bun.spawn([process.execPath, "--no-env-file", resolver, "resolve", "--repo", repo], {
    env: { ...environment, PLAYGROUND_DATA_DIR: dataDirOf(environment) },
    stderr: "ignore",
    stdout: "pipe",
    timeout: limit,
  })
  const folder = join((await new Response(run.stdout).text()).trim(), "skills")
  if ((await run.exited) !== 0 || folder === own) return
  if (dirname(dirname(folder)) !== dirname(dirname(own))) return
  const changed = readdirSync(folder)
    .sort()
    .filter((name) =>
      existsSync(join(own, name))
        ? contents(join(own, name)) !== contents(join(folder, name))
        : !existsSync(join(repo, ".claude", "skills", name)),
    )
  if (!changed.length) return
  utimesSync(dirname(folder), new Date(), new Date())
  return `These skills changed since your start wrote your copies: ${changed.join(", ")}. Before you next use one, read its files under ${folder}, and run its scripts from there. Your next resume loads them all.`
}

// The hook's output, or nothing for a session outside the factory: the owner's own sessions load this hook too, from the project settings, and need no instruction. Fails open, so a compaction never waits on this hook.
export async function check(
  raw: string,
  environment: Record<string, string | undefined> = process.env,
  limit = 5_000,
): Promise<string | undefined> {
  try {
    if (!(await fromFactory(raw, environment))) return undefined
    const manager = MANAGER_ROLES.has(await sessionRole(environment, sessionOf(raw)))
    const stale = await staleSkills(environment, limit).catch(() => undefined)
    return JSON.stringify({
      hookSpecificOutput: {
        additionalContext: [REREAD, manager && WAITER, stale].filter(Boolean).join(" "),
        hookEventName: "SessionStart",
      },
    })
  } catch {
    return undefined
  }
}

if (import.meta.main) {
  const out = await check(await input("after-compact", "recorder"))
  if (out) console.log(out)
}
