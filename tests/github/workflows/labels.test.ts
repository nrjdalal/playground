import { describe, expect, test } from "bun:test"
import { readdirSync } from "node:fs"
import { join } from "node:path"

const DIR = join(import.meta.dir, "../../../.github/workflows")
const workflows = readdirSync(DIR).filter((name) => /\.ya?ml$/.test(name))
const text = (name: string) => Bun.file(join(DIR, name)).text()

type Job = { if?: string; name?: string; needs?: string | string[]; uses?: string; with?: object }
type Workflow = {
  jobs: Record<string, Job>
  on?: {
    pull_request?: { branches?: string[]; types?: string[] }
    workflow_dispatch?: object | null
  }
  permissions?: Record<string, string>
}

describe("the checks on a pull request", () => {
  test("run on every pull request into canary, with no label to start them", async () => {
    for (const name of ["auto-check-build.yml", "auto-test.yml"]) {
      const body = await text(name)
      const { on, permissions } = Bun.YAML.parse(body) as Workflow
      expect(on?.pull_request?.types?.toSorted()).toEqual(["opened", "reopened", "synchronize"])
      expect(on?.pull_request?.branches?.toSorted()).toEqual(["canary"])
      expect(permissions).toEqual({ contents: "read" })
    }
  })

  // ship:merge reads a run by hand as the ship's full run, so none may leave a job, a shard or a package out (#4648)
  test("a run by hand takes no input and skips no job, and only the daily run asks for the clock-ahead pass alone", async () => {
    const DAILY = "!inputs.clock-only"
    for (const name of ["auto-check-build.yml", "auto-test.yml"]) {
      const { jobs, on } = Bun.YAML.parse(await text(name)) as Workflow
      expect(on).toHaveProperty("workflow_dispatch", null)
      for (const job of Object.values(jobs))
        expect([undefined, `\${{ ${DAILY} }}`, `\${{ !cancelled() && ${DAILY} }}`]).toContain(
          job.if,
        )
    }
    const jobs = await Promise.all(
      workflows.map(async (name) => {
        const workflow = Bun.YAML.parse(await text(name)) as Workflow
        return Object.values(workflow.jobs)
      }),
    )
    const calls = jobs.flat().filter((job) => job.uses?.endsWith("/auto-check-build.yml"))
    expect(calls.map((job) => job.with)).toEqual([{ "clock-only": true }])
  })

  test("a run with no base branch checks the types and builds every package", async () => {
    expect(await text("auto-check-build.yml")).toMatch(
      /if \[ -n "\$BASE_REF" \]; then\n.*--filter=.*\n\s+else\n\s+bunx turbo run check-types build\n\s+fi\n/,
    )
  })

  test("Audit, Lint, and Build waits for the lint job and the suite", async () => {
    const { jobs } = Bun.YAML.parse(await text("auto-check-build.yml")) as Workflow
    const gate = Object.values(jobs).find((job) => job.name === "Audit, Lint, and Build")
    expect(gate?.needs).toEqual(["auto-check-build", "suite"])
  })

  test("no workflow waits on a label, or runs a fork's code with the base's token", async () => {
    for (const name of workflows) {
      const body = await text(name)
      expect(body).not.toMatch(/labels\.\*\.name|event\.label\.name/)
      expect(body).not.toContain("pull_request_target:")
    }
  })
})
