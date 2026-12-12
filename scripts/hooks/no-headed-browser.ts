// PreToolUse hook for every session run from this repo, through guards.ts: refuses an agent-browser call that opens a headed window, as scripts/hooks/README.md's section states. Red-first stub: it refuses nothing yet.
import { input } from "./input"

type Environment = Record<string, string | undefined>

export async function check(
  _raw: string,
  _environment: Environment = process.env,
): Promise<string | undefined> {
  return undefined
}

if (import.meta.main) {
  const reason = await check(await input("no-headed-browser", "guard"))
  if (reason) {
    console.error(reason)
    process.exit(2)
  }
}
