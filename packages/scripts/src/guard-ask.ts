// One question to the Bash guards a checkout or a version's folder holds: would a session with this role, or with none, get the plain call `true` through? It imports types alone, since must-wake reads its line and the jobs that ask it import must-wake
import type { Context } from "./ops-tick/tick"

export type GuardAnswer = { answer: "passes" } | { answer: "refused" | "slow"; words: string }

// The words a guard that ran out of time refuses with, which tell a busy machine from a fault
export const SLOW = /did not (answer|arrive) by its deadline|(past|inside) the hook's time/
// The runner's 15 s in a real session, so an answer past it is slow, as no session would wait for it
const TIMEOUT_MS = 15_000
// what a run stopped at its timeout exits with
const STOPPED = 143

const INPUT = {
  hook_event_name: "PreToolUse",
  // no registry and no roster names it, so with no role set the session reads as none
  session_id: "guard-ask",
  tool_input: { command: "true" },
  tool_name: "Bash",
}

// A guard's script as its wrapper runs it from its folder, $1, by its name, $2: the bundle, or else its source
export const RUNS_GUARD =
  'cd -P "$1" && s="scripts/hooks/bundled/$2.js" && { [ -f "$s" ] || s="scripts/hooks/$2.ts"; }'

// a crash prints its error among Bun's own lines, a refusal opens with its words
export const firstWords = (out: string) => {
  const lines = out.split("\n").map((line) => line.trim())
  return lines.find((line) => /^error:/i.test(line)) ?? lines.find(Boolean)
}

const once = async (folder: string, role: string, run: Context["run"]): Promise<GuardAnswer> => {
  const { code, out } = await run(
    [
      "sh",
      "-c",
      // with no script, the wrapper passes a session with no role
      `${RUNS_GUARD} && { [ -f "$s" ] || [ -n "$3" ] || exit 0; } && PLAYGROUND_ROLE="$3" exec bun --no-env-file "$s"`,
      "guard-ask",
      folder,
      "guards",
      role,
    ],
    TIMEOUT_MS,
    JSON.stringify({ ...INPUT, cwd: folder }),
  )
  if (code === 0) return { answer: "passes" }
  if (code === STOPPED) return { answer: "slow", words: `no answer in ${TIMEOUT_MS / 1000} s` }
  const said = out.trim()
  const paragraphs = said.split("\n\n")
  if (paragraphs.every((paragraph) => SLOW.test(paragraph))) return { answer: "slow", words: said }
  return { answer: "refused", words: firstWords(said) ?? `exit ${code}` }
}

// role is "" for a session with none; a slow answer is asked once more, and the second one stands
export async function askGuards(
  folder: string,
  role: string,
  run: Context["run"],
): Promise<GuardAnswer> {
  const first = await once(folder, role, run)
  return first.answer === "slow" ? once(folder, role, run) : first
}

// who did not get the plain call through, and how, as the line says it and the job keys it
export const whoFailed = (failed: { answer: "refused" | "slow"; name: string }[]) =>
  failed.map(({ answer, name }) => `${answer} ${name}`).join(", ")

// The guard probe's line while the leak guard can read no skill name
export const noSkillNameLine = (repo: string, data: string): string =>
  `No skill name can be read, so no-playground-leak refuses each factory write with text to a guarded org. Core's skill folders in ${repo} hold no skill, or a skill folder in ${repo} or ${data}/extensions cannot be opened: restore it, or fix the folders in packages/scripts/src/playground/orgs.ts.`

// The guard probe's line: who does not get the plain call through, then what to do while every word still fits notify.sh's 400 characters, then the guards' own words
export const guardsRefuseLine = (
  failed: { answer: "refused" | "slow"; name: string; words: string }[],
  repo: string,
): string => {
  const fix = failed.some(({ answer }) => answer === "refused")
    ? ` Each refused session is stuck: from a terminal outside a session run playground update --to <version> in ${repo}.`
    : ""
  const words = [...new Set(failed.map(({ words }) => words.replace(/\s+/g, " ")))].join(" | ")
  return `Guards on the plain call true: ${whoFailed(failed)}.${fix} ${words}`
}
