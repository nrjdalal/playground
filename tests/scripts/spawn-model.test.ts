import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { restartArgv, resumeFlags } from "../../api/hono/src/lib/dashboard/restart"
import { PRIORITY_MOVE, resumeCommand } from "../../packages/scripts/src/ops-session-resume/move"
import {
  execLine,
  launchAfterRm,
  launchOf,
  lw,
  placing,
  RAN_ID,
  root,
  scratch,
  spawn,
} from "./spawn-fake"

// Every case starts spawn.sh once, so its limit is the sum of what one start may take: spawn.sh's own timeouts, 120 s on herdr's screen, 13 s on vm_stat and 10 s on top, and 20 s for the rest, 19.9 s being one whole start on the loaded runner box.
setDefaultTimeout(163_000)

describe("--model picks the Claude model a session runs on", () => {
  const command = launchAfterRm
  const MODELS =
    "claude-opus-5-6, claude-opus-5-5, claude-fable-5-2, claude-fable-5-1, claude-sonnet-5-6, claude-sonnet-5-5 or claude-haiku-5-5"
  const claudePin = { name: "worker-brave-otter", backend: "claude" }

  test.each([
    {
      label: "--model claude-sonnet-5-5",
      args: ["worker", "worker-brave-otter", "b.md", "--model", "claude-sonnet-5-5"],
      model: "claude-sonnet-5-5",
    },
    {
      label: "--model claude-haiku-5-5 before the mode",
      args: ["--model", "claude-haiku-5-5", "runner", "runner-calm-heron", "b.md"],
      model: "claude-haiku-5-5",
    },
    {
      label: "--model claude-opus-5-5 on a column",
      args: ["column", "probe", "probe-x", "ops", "w1:p2", "r.md", "--model", "claude-opus-5-5"],
      model: "claude-opus-5-5",
    },
    {
      label: "--model claude-fable-5-2",
      args: ["worker", "worker-brave-otter", "b.md", "--model", "claude-fable-5-2"],
      model: "claude-fable-5-2",
    },
    {
      label: "--model claude-fable-5-1",
      args: ["worker", "worker-brave-otter", "b.md", "--model", "claude-fable-5-1"],
      model: "claude-fable-5-1",
    },
    {
      label: "no --model",
      args: ["worker", "worker-brave-otter", "b.md"],
      model: "claude-opus-5-6",
    },
  ])("$label launches on $model", async ({ args, model }) => {
    const r = await spawn([...args], [])
    expect(r.code).toBe(0)
    expect(command(r).split(" --model ")).toHaveLength(2)
    expect(command(r)).toContain(` --model ${model} --effort high `)
    expect(command(r)).not.toContain("ANTHROPIC_BASE_URL")
  })

  test.each([
    {
      label: "an unknown id",
      args: ["worker", "worker-a", "b.md", "--model", "claude-opus-4"],
      says: `--model takes ${MODELS}, not claude-opus-4`,
    },
    {
      label: "an empty value",
      args: ["worker", "worker-a", "b.md", "--model", ""],
      says: `--model takes one of ${MODELS}, once`,
    },
    {
      label: "a missing value",
      args: ["worker", "worker-a", "b.md", "--model"],
      says: `--model takes one of ${MODELS}, once`,
    },
    {
      label: "a value that starts with --",
      args: ["worker", "worker-a", "b.md", "--model", "--check"],
      says: '--model needs a value; "--check" starts with --',
    },
    {
      label: "a second --model",
      args: [
        "worker",
        "worker-a",
        "b.md",
        "--model",
        "claude-sonnet-5-5",
        "--model",
        "claude-haiku-5-5",
      ],
      says: `--model takes one of ${MODELS}, once`,
    },
  ])("$label is refused before herdr runs", async ({ args, says }) => {
    const r = await spawn([...args], [])
    expect(r.code).not.toBe(0)
    expect(placing(r)).toEqual([])
    expect(r.roster).toBeUndefined()
    expect(r.err).toContain(says)
  })

  test("--model beside --backend glm is refused, since GLM maps every model itself", async () => {
    const r = await spawn(
      ["worker", "worker-brave-otter", "b.md", "--backend", "glm", "--model", "claude-sonnet-5-5"],
      [],
    )
    expect(r.code).toBe(1)
    expect(placing(r)).toEqual([])
    expect(r.err).toContain("a session on GLM takes no --model")
  })

  test("--model on the resume of a session pinned to glm is refused too", async () => {
    const r = await spawn(
      ["resume", "worker-brave-otter", root, "--model", "claude-sonnet-5-5"],
      [],
      {},
      undefined,
      { name: "worker-brave-otter", backend: "glm" },
    )
    expect(r.code).toBe(1)
    expect(placing(r)).toEqual([])
    expect(r.err).toContain("a session on GLM takes no --model")
  })

  // one start a row, as every other row here runs, since three in one row passed 40 s at load (#3473)
  test("a resume takes --model afresh: on Sonnet with it", async () => {
    const sonnet = await spawn(
      ["resume", "worker-brave-otter", root, "--model", "claude-sonnet-5-5"],
      [],
      {},
      undefined,
      claudePin,
    )
    expect(sonnet.code).toBe(0)
    expect(command(sonnet)).toStartWith(
      `(env PLAYGROUND_ROLE=worker claude --resume ${RAN_ID} -n worker-brave-otter --model claude-sonnet-5-5 --effort high `,
    )
  })

  test("a resume takes --model afresh: on Opus without it", async () => {
    const plain = await spawn(["resume", "worker-brave-otter", root], [], {}, undefined, claudePin)
    expect(plain.code).toBe(0)
    expect(command(plain)).toContain(" --model claude-opus-5-6 --effort high ")
  })

  // A start on Sonnet leaves only the backend pin behind, so nothing carries the model to a resume.
  test("a start on Sonnet records no model", async () => {
    const start = await spawn(
      ["worker", "worker-brave-otter", "b.md", "--model", "claude-sonnet-5-5"],
      [],
    )
    expect(start.code).toBe(0)
    const pins = join(start.home, ".playground", "backends")
    expect(readdirSync(pins)).toEqual(["worker-brave-otter"])
    expect(readFileSync(join(pins, "worker-brave-otter"), "utf8")).toBe("claude-code claude\n")
  })

  test.each(
    ["claude-fable-5-2", "claude-fable-5-1"].flatMap((model) => [
      {
        label: "a worker",
        args: ["worker", "worker-brave-otter", "b.md"],
        model,
        name: "worker-brave-otter",
      },
      {
        label: "a planner",
        args: ["column", "lead", "planner", "dispatcher", "w1:p2", "handoff.md"],
        model,
        name: "planner",
      },
    ]),
  )("$label passes --check on $model", async ({ args, model, name }) => {
    const r = await spawn([...args, "--model", model, "--check"], [])
    expect(r.code).toBe(0)
    expect(r.out).toContain(`ok: ${name} can start`)
    expect(placing(r)).toEqual([])
  })

  test("the usage header names --model and its seven ids", async () => {
    const r = await spawn([], [])
    expect(r.code).toBe(2)
    expect(r.err).toContain("--model <id>")
    expect(r.err).toContain("claude-opus-5-5")
    expect(r.err).toContain("claude-opus-5-6")
    expect(r.err).toContain("claude-fable-5-2")
    expect(r.err).toContain("claude-fable-5-1")
    expect(r.err).toContain("claude-sonnet-5-6")
    expect(r.err).toContain("claude-sonnet-5-5")
    expect(r.err).toContain("claude-haiku-5-5")
  })

  // A checker never runs on a fast small model: a checker's verdict gates a merge, so it stays on Opus.
  const checkerColumn = (role: string, name: string): string[] => [
    "--pr",
    "1",
    "column",
    role,
    name,
    "worker-x",
    "w1:p2",
    "r.md",
  ]
  test.each([
    {
      label: "a reviewer column on claude-sonnet-5-5",
      args: [...checkerColumn("reviewer", "reviewer-x"), "--model", "claude-sonnet-5-5"],
      role: "reviewer",
      pin: undefined,
    },
    {
      label: "a tester column on claude-haiku-5-5",
      args: [...checkerColumn("tester", "tester-x"), "--model", "claude-haiku-5-5"],
      role: "tester",
      pin: undefined,
    },
    {
      label: "a reviewer column on claude-fable-5-2",
      args: [...checkerColumn("reviewer", "reviewer-x"), "--model", "claude-fable-5-2"],
      role: "reviewer",
      pin: undefined,
    },
    {
      label: "a tester column on claude-fable-5-2",
      args: [...checkerColumn("tester", "tester-x"), "--model", "claude-fable-5-2"],
      role: "tester",
      pin: undefined,
    },
    {
      label: "a reviewer column on claude-fable-5-1",
      args: [...checkerColumn("reviewer", "reviewer-x"), "--model", "claude-fable-5-1"],
      role: "reviewer",
      pin: undefined,
    },
    {
      label: "a tester column on claude-fable-5-1",
      args: [...checkerColumn("tester", "tester-x"), "--model", "claude-fable-5-1"],
      role: "tester",
      pin: undefined,
    },
    {
      label: "a reviewer's resume on claude-haiku-5-5",
      args: ["resume", "reviewer-x", root, "--model", "claude-haiku-5-5", "--pr", "1"],
      role: "reviewer",
      pin: { name: "reviewer-x", backend: "claude" },
    },
    {
      label: "a tester's resume on claude-sonnet-5-5",
      args: ["resume", "tester-x", root, "--model", "claude-sonnet-5-5", "--pr", "1"],
      role: "tester",
      pin: { name: "tester-x", backend: "claude" },
    },
  ])("$label is refused before herdr runs, naming why", async ({ args, role, pin }) => {
    const r = await spawn([...args], [], {}, undefined, pin)
    expect(r.code).toBe(1)
    expect(placing(r)).toEqual([])
    expect(r.roster).toBeUndefined()
    expect(r.err).toContain(`a ${role} runs on claude-opus-5-6, since its verdict gates a merge`)
  })

  test.each([
    {
      label: "a reviewer column",
      args: [...checkerColumn("reviewer", "reviewer-x"), "--model", "claude-opus-5-6"],
      pin: undefined,
    },
    {
      label: "a tester's resume",
      args: ["resume", "tester-x", root, "--model", "claude-opus-5-6", "--pr", "1"],
      pin: { name: "tester-x", backend: "claude" },
    },
  ])("$label takes --model claude-opus-5-6", async ({ args, pin }) => {
    const r = await spawn([...args], [], {}, undefined, pin)
    expect(r.code).toBe(0)
    expect(command(r)).toContain(" --model claude-opus-5-6 --effort high ")
  })

  // The models are settings: a render set that sets them changes what spawn.sh takes and launches, with no edit to spawn.sh.
  const withModels = (values: Record<string, unknown>) => ({
    SETTINGS_JSON: JSON.stringify(values),
  })

  const added = withModels({
    "models.claude": ["claude-opus-5-5", "claude-opus-6"],
    "models.default": "claude-opus-6",
  })
  test("a model models.claude adds launches", async () => {
    const r = await spawn(
      ["worker", "worker-brave-otter", "b.md", "--model", "claude-opus-6"],
      [],
      added,
    )
    expect(r.code, r.err).toBe(0)
    expect(command(r)).toContain(" --model claude-opus-6 --effort high ")
  })

  test("a Claude start names models.claude's first Sonnet for its helpers, none when it lists none", async () => {
    const listed = await spawn(["worker", "worker-brave-otter", "b.md"], [])
    expect(launchOf(listed)).toContain("export ANTHROPIC_DEFAULT_SONNET_MODEL=claude-sonnet-5-6\n")
    const unlisted = await spawn(["worker", "worker-brave-otter", "b.md"], [], added)
    expect(unlisted.code, unlisted.err).toBe(0)
    expect(launchOf(unlisted)).not.toContain("ANTHROPIC_DEFAULT_SONNET_MODEL")
  })

  test("models.default names the model a start that gives none runs on", async () => {
    const r = await spawn(["worker", "worker-brave-otter", "b.md"], [], added)
    expect(r.code, r.err).toBe(0)
    expect(command(r)).toContain(" --model claude-opus-6 --effort high ")
  })

  test("a model models.claude leaves out is refused, naming the ones it takes", async () => {
    const r = await spawn(["worker", "worker-a", "b.md", "--model", "claude-sonnet-5-5"], [], added)
    expect(r.code).toBe(1)
    expect(r.err).toContain("--model takes claude-opus-5-5 or claude-opus-6, not claude-sonnet-5-5")
  })

  const checkers = withModels({
    "models.checker": "claude-opus-6",
    "models.claude": ["claude-opus-5-5", "claude-opus-6"],
  })
  test("a checker given no --model runs on models.checker", async () => {
    const r = await spawn(checkerColumn("reviewer", "reviewer-x"), [], checkers)
    expect(r.code, r.err).toBe(0)
    expect(command(r)).toContain(" --model claude-opus-6 --effort high ")
  })

  test("a checker given another --model is refused, naming models.checker", async () => {
    const r = await spawn(
      [...checkerColumn("tester", "tester-x"), "--model", "claude-opus-5-5"],
      [],
      checkers,
    )
    expect(r.code).toBe(1)
    expect(r.err).toContain("a tester runs on claude-opus-6, since its verdict gates a merge")
  })

  test("models.glm is the model a GLM session runs on, its key under models.glmKeychainService", async () => {
    const env = withModels({
      "models.glm": "glm-6-flash",
      "models.glmKeychainService": "acme-glm",
    })
    const r = await spawn(["worker", "worker-brave-otter", "b.md", "--backend", "glm"], [], env)
    expect(r.code, r.err).toBe(0)
    expect(command(r)).toContain(" --model 'glm-6-flash[1m]' --effort high ")
    expect(command(r)).toContain("ANTHROPIC_DEFAULT_HAIKU_MODEL=glm-6-flash ")
    expect(command(r)).toContain('tk="$(security find-generic-password -s acme-glm -a zai -w)"')
    expect(r.security).toEqual(["find-generic-password -s acme-glm -a zai"])
  })
})

// A session's resume record keeps the model it started on, so a settings change that takes that model out of models.claude leaves the record naming one a typed start is refused.
describe("a resume whose record names a model models.claude no longer lists", () => {
  const name = "worker-brave-otter"
  const gone = "claude-opus-4-5"
  const said = `spawn.sh: ${name} resumes on claude-opus-5-6, since models.claude no longer lists ${gone}, the model its resume record names`
  const line = `exec /x/scripts/spawn.sh resume ${name} ${root} ${RAN_ID} --model ${gone} --effort low`
  const record = `#!/bin/bash\n# server: playground\n${line}\n`
  const recorded = (home: string) => {
    for (const dir of ["backends", "resume"]) mkdirSync(lw(home, dir), { recursive: true })
    writeFileSync(lw(home, "backends", name), "claude-code claude\n")
    writeFileSync(lw(home, "resume", `${name}.sh`), record)
    writeFileSync(lw(home, PRIORITY_MOVE), "{}\n")
  }
  const resumed = (args: string[]) => spawn(args, [], {}, undefined, undefined, recorded)

  test("an account move's resume comes back on models.default, naming both, and its new record names no model", async () => {
    const moved = resumeCommand(record, "spare@example.com", false)!.replaceAll("'", "").split(" ")
    expect(moved).toContain(gone)
    const r = await resumed(moved.slice(1))
    expect(r.code, r.err).toBe(0)
    expect(r.err.split("\n").filter((l) => l.includes(gone))).toEqual([said])
    expect(launchAfterRm(r)).toContain(" --model claude-opus-5-6 --effort low ")
    expect(execLine(r, name)).not.toContain("--model")
  })

  test("a restore brings it back the same way, naming both on its one line", async () => {
    const r = await resumed(["restore"])
    expect(r.out).toBe(`restored ${name}: ${said.replace("spawn.sh: ", "")}\n`)
    expect(r.code).toBe(0)
    expect(launchAfterRm(r)).toContain(" --model claude-opus-5-6 --effort low ")
  })

  test("Restart passes the record's model on, and its resume comes back the same way", async () => {
    const data = mkdtempSync(join(scratch, "restart-"))
    mkdirSync(join(data, "resume"))
    writeFileSync(join(data, "resume", `${name}.sh`), record)
    const flags = resumeFlags(name, { data })
    expect(flags).toEqual({ effort: "low", model: gone })
    const [, resume] = restartArgv("/p", { cwd: root, name, sessionId: RAN_ID, ...flags })
    const r = await resumed(resume!.slice(1))
    expect(r.code, r.err).toBe(0)
    expect(r.err).toContain(said)
    expect(launchAfterRm(r)).toContain(" --model claude-opus-5-6 --effort low ")
  })

  test("a typed resume on an unlisted model its record does not name is refused", async () => {
    const r = await resumed(["resume", name, root, RAN_ID, "--model", "claude-opus-4"])
    expect(r.code).toBe(1)
    expect(placing(r)).toEqual([])
    expect(r.err).toContain("not claude-opus-4\n")
  })

  test("a typed start under the record's name is refused too", async () => {
    const r = await resumed(["worker", name, "b.md", "--model", gone])
    expect(r.code).toBe(1)
    expect(placing(r)).toEqual([])
    expect(r.err).toContain(`not ${gone}\n`)
  })
})

describe("a worker brief's Class: line picks its model and effort", () => {
  const start = ["worker", "worker-brave-otter", "b.md"]
  const record = (home: string) =>
    readFileSync(join(home, ".playground", "resume", "worker-brave-otter.sh"), "utf8")

  test.each([
    { line: "Class: opus", model: "claude-opus-5-6", effort: "high" },
    { line: "Class: sonnet", model: "claude-sonnet-5-6", effort: "high" },
    { line: "Class: haiku", model: "claude-haiku-5-5", effort: "medium" },
    { line: "Class: sonnet medium", model: "claude-sonnet-5-6", effort: "medium" },
    { line: "Class: local", model: "local", effort: "high" },
  ])("$line launches on $model at $effort", async ({ line, model, effort }) => {
    const r = await spawn([...start], [], { BRIEF_CLASS: line })
    expect(r.code).toBe(0)
    expect(launchAfterRm(r)).toContain(` --model ${model} --effort ${effort} `)
    expect(launchAfterRm(r).includes("ANTHROPIC_BASE_URL")).toBe(model === "local")
  })

  test.each([
    { args: ["--model", "claude-opus-5-5"], launches: "claude-opus-5-5 --effort medium" },
    { args: ["--effort", "low"], launches: "claude-sonnet-5-6 --effort low" },
  ])("$args wins over Class: sonnet medium", async ({ args, launches }) => {
    const r = await spawn([...start, ...args], [], { BRIEF_CLASS: "Class: sonnet medium" })
    expect(r.code).toBe(0)
    expect(launchAfterRm(r)).toContain(` --model ${launches} `)
  })

  test.each([
    { args: ["--model", "claude-haiku-5-5"], launches: "claude-haiku-5-5" },
    { args: ["--backend", "claude"], launches: "claude-opus-5-6" },
  ])("$args wins over Class: local", async ({ args, launches }) => {
    const r = await spawn([...start, ...args], [], { BRIEF_CLASS: "Class: local" })
    expect(r.code).toBe(0)
    expect(launchAfterRm(r)).toContain(` --model ${launches} --effort high `)
    expect(launchAfterRm(r)).not.toContain("ANTHROPIC_BASE_URL")
  })

  test("--backend glm keeps GLM's high effort under Class: haiku", async () => {
    const r = await spawn([...start, "--backend", "glm"], [], { BRIEF_CLASS: "Class: haiku" })
    expect(r.code).toBe(0)
    expect(launchAfterRm(r)).toContain(" --effort high ")
  })

  test("the resume record keeps the class's model and effort, so a restore runs on them", async () => {
    const r = await spawn([...start], [], { BRIEF_CLASS: "Class: sonnet medium" })
    expect(record(r.home)).toContain("--model claude-sonnet-5-6 --effort medium")
  })

  test("Class: sonnet takes the claude-sonnet model models.claude lists, not an id typed into spawn.sh", async () => {
    const env = {
      BRIEF_CLASS: "Class: sonnet",
      SETTINGS_JSON: JSON.stringify({ "models.claude": ["claude-opus-5-5", "claude-sonnet-6"] }),
    }
    const r = await spawn([...start], [], env)
    expect(r.code, r.err).toBe(0)
    expect(launchAfterRm(r)).toContain(" --model claude-sonnet-6 --effort high ")
  })

  test("Class: haiku with no claude-haiku model in models.claude is refused, naming the class and the setting", async () => {
    const env = {
      BRIEF_CLASS: "Class: haiku",
      SETTINGS_JSON: JSON.stringify({ "models.claude": ["claude-opus-5-5", "claude-sonnet-5-5"] }),
    }
    const r = await spawn([...start], [], env)
    expect(r.code).toBe(1)
    expect(placing(r)).toEqual([])
    expect(r.err).toContain("Class: haiku, and models.claude lists no claude-haiku model")
  })

  test.each([
    { label: "no Class: line", line: "" },
    { label: "an effort word after local", line: "Class: local medium" },
    { label: "prose that starts Class:", line: "Class: a curl write to GitHub" },
    { label: "an unknown class", line: "Class: fable" },
    { label: "two Class: lines", line: "Class: sonnet\nClass: opus" },
  ])("a brief with $label is refused before herdr runs", async ({ line }) => {
    const r = await spawn([...start], [], { BRIEF_CLASS: line })
    expect(r.code).toBe(1)
    expect(placing(r)).toEqual([])
    expect(r.roster).toBeUndefined()
    expect(r.err).toContain("needs one Class: line: opus, sonnet, haiku or local")
  })

  test("a reviewer's start reads no Class: line", async () => {
    const r = await spawn(
      ["column", "reviewer", "reviewer-x", "worker-x", "w1:p2", "r.md", "--pr", "1"],
      [],
      { BRIEF_CLASS: "Class: haiku" },
    )
    expect(r.code).toBe(0)
    expect(launchAfterRm(r)).toContain(" --model claude-opus-5-6 --effort high ")
  })
})
