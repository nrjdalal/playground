// PreToolUse hook, for every session: refuses a CronCreate or ScheduleWakeup (a /loop's two forms) whose prompt names a skill snapshot, `<data>/orgs/<set>/<16 hex>/`, since a snapshot never changes, so the job would run the scripts of the ship that wrote it; its reason names `$(playground ext which <skill>)`, the folder that follows each ship. Input it cannot read lets the call run.
import { input } from "./input"

const TOOLS = new Set(["CronCreate", "ScheduleWakeup"])
const SNAPSHOT =
  /\S*orgs\/[\w.-]+\/[0-9a-f]{16}(?![\w.-])(?:\/skills\/([\w.-]+))?(\/[^\s'"`;|&)]*)?/

export function check(raw: string): string | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return
  }
  if (typeof parsed !== "object" || parsed === null) return
  const { tool_input: toolInput, tool_name: tool } = parsed as Record<string, unknown>
  if (typeof tool !== "string" || !TOOLS.has(tool)) return
  const prompt = (toolInput as Record<string, unknown> | null)?.prompt
  if (typeof prompt !== "string") return
  const found = SNAPSHOT.exec(prompt)
  if (!found) return
  const [path, skill, rest] = found
  const folder = `$(playground ext which ${skill ?? "<skill>"})${skill ? (rest ?? "") : ""}`
  return `no-snapshot-cron hook refuses the ${tool} prompt naming ${path}: that is a skill snapshot, which never changes, so every run would use the scripts of the ship that wrote it. Name the skill's folder through ext which instead, so each run reads the latest: ${folder}`
}

if (import.meta.main) {
  const reason = check(await input("no-snapshot-cron", "guard"))
  if (reason) {
    console.error(reason)
    process.exit(2)
  }
}
