// PreToolUse check on Bash, run by guards: refuses a foreground sleep of 30 s or more followed by a status read, and a foreground `gh pr checks --watch`, since each such turn re-reads the session's whole context.

import { type Env, knownVariables, lex, run } from "./shell"

const LOOPS = new Set(["for", "until", "while"])
const UNITS: Record<string, number> = { "": 1, d: 86_400, h: 3_600, m: 60, s: 1 }
const OUTPUT_FILE = /\.(?:log|out|output)$|\/tasks\//
const MIN_SLEEP = 30

const refuse = (what: string) =>
  `no-sleep-poll hook refuses ${what}: every turn that only reads status re-reads the whole context. Wait with playground ci-wait <pr> (checks), a background playground alerts-wait <your name>, or the task notification of a run_in_background command.`

const seconds = (words: string[]): number =>
  words.reduce((total, word) => {
    if (/^inf(?:inity)?$/.test(word)) return Infinity
    const [, count, unit] = /^(\d*\.?\d+)([smhd]?)$/.exec(word) ?? []
    return total + (count ? Number(count) * UNITS[unit] : 0)
  }, 0)

const after = (words: string[], first: string, ...second: string[]) =>
  words.some((word, k) => word === first && second.includes(words[k + 1]))

const reads = (name: string, words: string[]): boolean => {
  if (name === "tail") return true
  if (name === "cat") return words.some((word) => OUTPUT_FILE.test(word))
  return name === "gh" && (after(words, "pr", "checks", "view") || after(words, "run", "view"))
}

async function inspect(raw: string, environment: Record<string, string | undefined>) {
  const { cwd, tool_input: input, tool_name: tool } = JSON.parse(raw)
  const command = input?.command
  if (tool !== "Bash" || typeof command !== "string" || input.run_in_background === true) return
  if (!/sleep|--watch/.test(command)) return
  const env: Env = {
    cwd,
    files: new Map(),
    known: knownVariables(command, environment, cwd),
    process: environment,
    vars: new Map(),
  }
  const lexed = lex(command, env.known)
  const loops = lexed.commands.some((cmd) => LOOPS.has(cmd.words[0]?.value))
  let slept = false
  let read = false
  let readAfter = false
  let watched = false
  await run(lexed, env, async (_cmd, { args, name }) => {
    const words = args.map((word) => word.value)
    if (name === "sleep") slept ||= seconds(words) >= MIN_SLEEP
    if (reads(name, words)) {
      read = true
      readAfter ||= slept
    }
    watched ||=
      name === "gh" &&
      after(words, "pr", "checks") &&
      words.some((w) => /^--watch(=true)?$/.test(w))
    return undefined
  })
  if (watched) return refuse("gh pr checks --watch in the foreground")
  if (readAfter || (loops && slept && read)) return refuse("a sleep-then-status poll")
}

// Fails open: it saves usage and guards nothing, so a call it cannot read runs.
export async function check(
  raw: string,
  environment: Record<string, string | undefined> = process.env,
): Promise<string | undefined> {
  try {
    return await inspect(raw, environment)
  } catch {
    return undefined
  }
}
