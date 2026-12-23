// The runner guard: a workflow that names a self-hosted runner lets a fork's pull request run its code on that machine, so on a public repo every job runs on a hosted image.

// Labels that only a self-hosted runner carries.
export const FORBIDDEN_LABELS = ["Linux", "X64", "mac", "playground", "self-hosted"]

const HOSTED = /^(ubuntu|macos|windows)-[\w.]+$/
const LOCAL_WORKFLOW = /^\.\/\.github\/workflows\/[\w.-]+\.ya?ml$/
// The triggers a workflow here may have: an account that can write to this repo starts it, a pull request's push starts it, a fork's with a read-only token and no secrets, or its caller answers for it. A review is not one: anyone may review a pull request from inside the repo, whose run gets the secrets. Any other is refused whole, whatever its steps fetch or call, since many run with this repo's secrets on an outsider's act, and so is one GitHub adds later.
const TRIGGERS = [
  "merge_group",
  "pull_request",
  "push",
  "schedule",
  "workflow_call",
  "workflow_dispatch",
]
const MATRIX = /^\$\{\{\s*matrix\.([\w-]+)\s*\}\}$/

type Job = {
  "runs-on"?: unknown
  strategy?: { matrix?: Record<string, unknown> }
  uses?: unknown
}

const triggers = (on: unknown): string[] =>
  typeof on === "string" ? [on] : Array.isArray(on) ? on.map(String) : Object.keys(on ?? {})

// One problem per rule broken, naming the file, the job and the rule: (1) runs-on is one hosted image, a matrix value counting when every value it lists is one, and a job that calls a workflow file of this repo counting by that file's own check; (2) no self-hosted runner's label; (3) no other expression; (4) no object form (group: or labels:); (5) no trigger but those TRIGGERS lists, and at least one, since a file it reads none in may hold jobs it cannot read either.
export const runnerProblems = (name: string, text: string): string[] => {
  let doc: { jobs?: Record<string, Job>; on?: unknown }
  try {
    doc = Bun.YAML.parse(text) as typeof doc
  } catch (error) {
    return [`${name}: does not parse, so no job in it can be checked (${String(error)})`]
  }
  const problems: string[] = []
  const jobs = Object.entries(doc?.jobs ?? {})
  const named = triggers(doc?.on)
  if (!named.length) problems.push(`${name}: rule 5, no trigger could be read`)
  const refused = named.filter((trigger) => !TRIGGERS.includes(trigger))
  if (refused.length)
    problems.push(
      `${name}: rule 5, ${refused.join(", ")} is not in TRIGGERS, packages/scripts/src/workflow-runners.ts`,
    )
  for (const [id, job] of jobs) {
    const at = `${name} job ${id}:`
    const runsOn = job["runs-on"]
    if (runsOn === undefined && LOCAL_WORKFLOW.test(String(job.uses))) continue
    if (runsOn && typeof runsOn === "object" && !Array.isArray(runsOn)) {
      problems.push(`${at} rule 4, runs-on in the object form reaches runner groups`)
      continue
    }
    const labels = (Array.isArray(runsOn) ? runsOn : [runsOn]).map(String)
    const values = labels.flatMap((label) => {
      const listed = job.strategy?.matrix?.[label.match(MATRIX)?.[1] ?? ""]
      return Array.isArray(listed) ? listed.map(String) : [label]
    })
    if (labels.length !== 1 || values.some((value) => !HOSTED.test(value)))
      problems.push(
        `${at} rule 1, runs-on ${JSON.stringify(runsOn ?? null)} is not one hosted image`,
      )
    const forbidden = values.filter((value) => FORBIDDEN_LABELS.includes(value))
    if (forbidden.length)
      problems.push(`${at} rule 2, names a self-hosted runner's label: ${forbidden.join(", ")}`)
    const expressions = values.filter((value) => value.includes("${{"))
    if (expressions.length)
      problems.push(`${at} rule 3, picks its runner by an expression: ${expressions.join(", ")}`)
  }
  return problems
}
