import { describe, expect, test } from "bun:test"
import { readdirSync } from "node:fs"
import { join } from "node:path"

import { runnerProblems } from "../../../../packages/scripts/src/workflow-runners"

const DIR = join(import.meta.dir, "../../../../.github/workflows")

// A made-up workflow with one job, its runs-on and anything else given as YAML lines.
const workflow = (runsOn: string, extra = "", on = "push") =>
  `on: ${on}\njobs:\n  build:\n    runs-on: ${runsOn}\n${extra}    steps:\n      - run: echo hi\n`

// GitHub's list of the events that start a workflow (docs.github.com, events that trigger workflows, read 22 Dec): those refused, and those accepted.
const OPEN = [
  "branch_protection_rule",
  "check_run",
  "check_suite",
  "create",
  "delete",
  "deployment",
  "deployment_status",
  "discussion",
  "discussion_comment",
  "fork",
  "gollum",
  "image_version",
  "issue_comment",
  "issues",
  "label",
  "milestone",
  "page_build",
  "public",
  "pull_request_review",
  "pull_request_review_comment",
  "pull_request_target",
  "registry_package",
  "release",
  "repository_dispatch",
  "status",
  "watch",
  "workflow_run",
]
const ACCEPTED = [
  "merge_group",
  "pull_request",
  "push",
  "schedule",
  "workflow_call",
  "workflow_dispatch",
]

const rules = (text: string) => runnerProblems("x.yml", text).map((p) => p.match(/rule (\d)/)![1])

describe("runnerProblems", () => {
  test("a hosted image, as a string or a one-item list, passes", () => {
    expect(runnerProblems("x.yml", workflow("ubuntu-latest"))).toEqual([])
    expect(runnerProblems("x.yml", workflow("[ubuntu-latest]"))).toEqual([])
    expect(runnerProblems("x.yml", workflow("macos-15"))).toEqual([])
  })

  test("a self-hosted label fails rule 2, in a list or as a string", () => {
    for (const runsOn of ["[self-hosted, dispatcher]", "self-hosted", "[self-hosted, mac]"])
      expect(rules(workflow(runsOn))).toContain("2")
    expect(runnerProblems("x.yml", workflow("[self-hosted, dispatcher]"))[0]).toStartWith(
      "x.yml job build:",
    )
  })

  test("a list of more than one label fails rule 1", () => {
    expect(rules(workflow("[ubuntu-latest, gpu]"))).toEqual(["1"])
  })

  test("an expression picks a runner at run time, so it fails rule 3", () => {
    expect(rules(workflow("${{ inputs.runner }}"))).toContain("3")
  })

  test("a matrix counts only when every value it lists is hosted", () => {
    const matrix = (values: string) =>
      workflow("${{ matrix.os }}", `    strategy:\n      matrix:\n        os: ${values}\n`)
    expect(runnerProblems("x.yml", matrix("[ubuntu-latest, macos-latest]"))).toEqual([])
    expect(rules(matrix("[ubuntu-latest, self-hosted]"))).toContain("2")
  })

  const calls = (uses: string, on = "push") => `on: ${on}\njobs:\n  build:\n    uses: ${uses}\n`

  test("a job that calls a workflow file of this repo passes, since that file is checked itself", () => {
    expect(runnerProblems("x.yml", calls("./.github/workflows/auto-check-build.yml"))).toEqual([])
  })

  test.each([
    ["another repo's workflow", "acme/ci/.github/workflows/build.yml@main"],
    ["another repo's workflow with no ref", "acme/ci/.github/workflows/build.yml"],
    ["this repo's file from a ref", "./.github/workflows/auto-check-build.yml@main"],
    ["a path that climbs out of the folder", "./.github/workflows/../../other.yml"],
    ["a file outside the folder", "./.github/actions/install-zsh/action.yml"],
    ["an expression", "${{ inputs.workflow }}"],
  ])("a job that calls %s fails rule 1", (_case, uses) => {
    expect(rules(calls(uses))).toContain("1")
  })

  const checkout = (ref: string, on = "push") =>
    `on: ${on}\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v5\n        with:\n          ref: ${ref}\n`
  const HEAD = "${{ github.event.pull_request.head.sha }}"

  describe.each([
    ...OPEN,
    "[workflow_run]",
    "[push, issues]",
    "{ issues: { types: [opened] } }",
    "an_event_added_later",
    "Push",
  ])("a workflow on %s fails rule 5", (on) => {
    test("when its own steps check out the pull request's head", () => {
      expect(rules(checkout(HEAD, on))).toEqual(["5"])
    })

    test("when it calls a workflow file, which passes alone", () => {
      expect(runnerProblems("callee.yml", checkout(HEAD, "workflow_call"))).toEqual([])
      const caller = `${calls("./.github/workflows/callee.yml", on)}    secrets: inherit\n`
      expect(rules(caller)).toEqual(["5"])
    })
  })

  // the event of a comment holds no pull_request.head, so a workflow on it writes the ref another way
  test.each([
    [
      "a pull request's ref",
      checkout("refs/pull/${{ github.event.issue.number }}/merge", "issue_comment"),
    ],
    [
      "the merge commit",
      checkout("${{ github.event.pull_request.merge_commit_sha }}", "pull_request_target"),
    ],
    [
      "a run step's own fetch",
      workflow("ubuntu-latest", "", "issue_comment").replace("echo hi", "gh pr checkout 1"),
    ],
  ])("a refused trigger fails rule 5 with %s", (_case, text) => {
    expect(rules(text)).toEqual(["5"])
  })

  test("the refusal names the trigger and the list's file, where a new one is added", () => {
    expect(runnerProblems("x.yml", workflow("ubuntu-latest", "", "[push, watch]"))).toEqual([
      "x.yml: rule 5, watch is not in TRIGGERS, packages/scripts/src/workflow-runners.ts",
    ])
  })

  test.each(ACCEPTED)("a %s workflow may call a file and check out a head", (on) => {
    expect(runnerProblems("x.yml", calls("./.github/workflows/callee.yml", on))).toEqual([])
    expect(runnerProblems("x.yml", checkout(HEAD, on))).toEqual([])
  })

  test("a job that names a runner beside the workflow it calls is still held to a hosted one", () => {
    const text = `${calls("./.github/workflows/auto-check-build.yml")}    runs-on: self-hosted\n`
    expect(rules(text)).toContain("2")
  })

  test("the object form reaches runner groups, so it fails rule 4", () => {
    expect(rules(workflow("{ group: ours }"))).toEqual(["4"])
    expect(rules(workflow("{ labels: [ubuntu-latest] }"))).toEqual(["4"])
  })

  test.each([
    ["no on:", workflow("ubuntu-latest").replace("on: push\n", "")],
    ["an empty on:", workflow("ubuntu-latest", "", "")],
    ["two documents", `${workflow("self-hosted")}---\n${workflow("self-hosted")}`],
  ])("a file with %s fails rule 5, since no trigger can be read in it", (_case, text) => {
    expect(rules(text)).toEqual(["5"])
  })

  test("a file that does not parse is a problem, so the guard fails closed", () => {
    expect(runnerProblems("x.yml", "jobs: [")).toHaveLength(1)
  })
})

describe("the real workflows", () => {
  const files = readdirSync(DIR).filter((name) => /\.ya?ml$/.test(name))
  const read = (name: string) => Bun.file(join(DIR, name)).text()

  test("the pull request workflows are auto-check-build, auto-review-label and auto-test, each on hosted runners alone", async () => {
    const gate: string[] = []
    for (const name of files) {
      const text = await read(name)
      const parsed = Bun.YAML.parse(text) as { on?: { pull_request?: unknown } } | null
      if (!parsed?.on?.pull_request) continue
      gate.push(name)
      expect(runnerProblems(name, text)).toEqual([])
    }
    expect(gate.toSorted()).toEqual([
      "auto-check-build.yml",
      "auto-review-label.yml",
      "auto-test.yml",
    ])
  })

  // a self-hosted runner would run a fork's pull request on that machine, so the list stays empty and a new self-hosted workflow fails here
  test("every workflow runs on hosted runners alone", async () => {
    const selfHosted: string[] = []
    for (const name of files)
      if (runnerProblems(name, await read(name)).length) selfHosted.push(name)
    expect(selfHosted).toEqual([])
  })
})
