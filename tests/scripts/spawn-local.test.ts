import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { SOURCES } from "../glm-refused-sources"
import { OLD } from "../session-names"
import { execLine, FACTORY_SETTINGS, placing, root, spawn } from "./spawn-fake"
import { ID, command, local, modelState, pinOf } from "./spawn-local-fake"

// Every case runs spawn.sh, which starts fake processes and waits on them; one took 19.9s on the loaded runner box, so each gets twice that.
setDefaultTimeout(40_000)

// What each effort sets for the local model, whose template reads no effort: thinking off at low, a cap of 8192 thinking tokens at medium, and thinking uncapped from high.
const THINKING: Record<string, string> = {
  high: "thinking uncapped; ",
  low: `thinking off; CLAUDE_CODE_EXTRA_BODY='{"thinking":{"type":"disabled"}}' `,
  max: "thinking uncapped; ",
  medium:
    "thinking capped at 8192 tokens; CLAUDE_CODE_MODEL_CAPABILITIES=local=-adaptive_thinking MAX_THINKING_TOKENS=8192 ",
  xhigh: "thinking uncapped; ",
}
const env_ = (effort = "high", context = 122880) =>
  `: effort ${effort}, ${THINKING[effort]}ANTHROPIC_BASE_URL=http://127.0.0.1:8000 ANTHROPIC_AUTH_TOKEN=local ANTHROPIC_DEFAULT_OPUS_MODEL=local ANTHROPIC_DEFAULT_SONNET_MODEL=local ANTHROPIC_DEFAULT_HAIKU_MODEL=local CLAUDE_CODE_MAX_CONTEXT_TOKENS=${context} CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS=8000 ENABLE_TOOL_SEARCH=true `

describe("--backend local runs the session on the local model through Claude Code", () => {
  test.each([
    ["worker", ["worker", "worker-brave-otter", "b.md", "--backend", "local"]],
    ["column", ["column", "probe", "probe-x", OLD.ops, "w1:p2", "r.md", "--backend", "local"]],
    ["resume", ["resume", "worker-brave-otter", root, ID, "--backend", "local"]],
    ["a flag before the mode", ["--backend", "local", "runner", "runner-calm-heron", "b.md"]],
  ])(
    "%s: the launch points Claude Code at the local model, on the served name, in a 120k window",
    async (_, args) => {
      const r = await local(args)
      expect(r.code, r.err).toBe(0)
      expect(command(r)).toStartWith(`(${env_()}env PLAYGROUND_ROLE=`)
      expect(command(r)).toContain(" --model local --effort high ")
      expect(command(r)).not.toContain("claude-opus")
      expect(command(r)).not.toContain("--backend")
      const sandbox = /PLAYGROUND_ROLE=probe /.test(command(r)) ? "sandbox-" : ""
      const built = join(r.home, ".playground", `factory-settings-local-${sandbox}120k.json`)
      expect(command(r)).toContain(` --settings ${built} --dangerously-skip-permissions`)
      expect(command(r)).toContain(" --plugin-dir ")
      const settings = JSON.parse(readFileSync(built, "utf8"))
      if (sandbox) delete settings.sandbox
      expect(settings).toEqual({
        ...FACTORY_SETTINGS,
        autoCompactWindow: 120000,
        enabledPlugins: { "vercel@claude-plugins-official": false, "ws-home@ws": false },
        env: {
          ...FACTORY_SETTINGS.env,
          CLAUDE_CODE_ENABLE_TELEMETRY: "0",
          OTEL_METRICS_EXPORTER: "none",
        },
      })
      expect(r.security).toBeUndefined()
      expect(r.curl).toEqual(["-sS --max-time 5 http://127.0.0.1:8000/v1/models"])
    },
  )

  test.each(["low", "medium", "high", "xhigh", "max"])(
    "--effort %s passes through, and the launch line sets and names its thinking",
    async (effort) => {
      const r = await local([
        "worker",
        "worker-brave-otter",
        "b.md",
        "--backend",
        "local",
        "--effort",
        effort,
      ])
      expect(r.code, r.err).toBe(0)
      expect(command(r)).toStartWith(`(${env_(effort)}env PLAYGROUND_ROLE=`)
      expect(command(r)).toContain(` --model local --effort ${effort} `)
    },
  )

  test.each(["low", "medium"])(
    "a Claude launch at --effort %s carries none of the local model's thinking variables",
    async (effort) => {
      const r = await spawn(["worker", "worker-brave-otter", "b.md", "--effort", effort], [])
      expect(r.code, r.err).toBe(0)
      expect(command(r)).not.toContain("MAX_THINKING_TOKENS")
      expect(command(r)).not.toContain("CLAUDE_CODE_MODEL_CAPABILITIES")
    },
  )

  test("a start records the pin claude-code local, which a resume runs on", async () => {
    const started = await local(["worker", "worker-brave-otter", "b.md", "--backend", "local"])
    expect(started.code, started.err).toBe(0)
    expect(pinOf(started, "worker-brave-otter")).toBe("claude-code local\n")
    const resumed = await local(["resume", "worker-brave-otter", root, ID], {}, modelState(), {
      backend: "claude-code local",
      name: "worker-brave-otter",
    })
    expect(resumed.code, resumed.err).toBe(0)
    expect(command(resumed)).toStartWith(`(${env_()}env PLAYGROUND_ROLE=`)
    expect(pinOf(resumed, "worker-brave-otter")).toBe("claude-code local\n")
  })

  test("a local session's resume record keeps no effort, so a restore brings it back at high", async () => {
    const r = await local([
      "worker",
      "worker-brave-otter",
      "b.md",
      "--backend",
      "local",
      "--effort",
      "medium",
    ])
    expect(r.code, r.err).toBe(0)
    expect(command(r)).toContain(" --effort medium ")
    expect(execLine(r, "worker-brave-otter")).not.toContain("--effort")
  })

  test("a resume pinned on local takes no --backend", async () => {
    const r = await local(
      ["resume", "worker-brave-otter", root, ID, "--backend", "claude"],
      {},
      modelState(),
      { backend: "claude-code local", name: "worker-brave-otter" },
    )
    expect(r.code).toBe(1)
    expect(r.err).toContain("the pin decides how worker-brave-otter runs")
    expect(placing(r)).toEqual([])
  })

  test("a local start's prompt says its core tools are already loaded", async () => {
    const r = await local(["worker", "worker-brave-otter", "b.md", "--backend", "local"])
    expect(r.code, r.err).toBe(0)
    expect(command(r)).toContain(
      "read it in full and follow it. Skill, Read, Bash, Edit and Write are already loaded",
    )
  })

  test.each([
    [
      "column reviewer",
      ["column", "reviewer", "reviewer-x", "worker-x", "w1:p2", "r.md", "--pr", "1"],
      "a reviewer runs on Claude, so it takes no --backend local",
    ],
    [
      "column tester",
      ["column", "tester", "tester-x", "worker-x", "w1:p2", "t.md", "--pr", "1"],
      "a tester runs on Claude, so it takes no --backend local",
    ],
    [
      "resume reviewer-x",
      ["resume", "reviewer-x", root, ID, "--pr", "1"],
      "a reviewer runs on Claude, so it takes no --backend local",
    ],
    [
      "planner",
      ["manager", OLD.planner, "b.md"],
      `${OLD.planner}, a manager of the planner kind, plans and routes on Claude (the glm rule), so it takes no --backend local`,
    ],
    [
      "researcher",
      ["worker", "k7m2qd-worker", "b.md"],
      "a researcher researches on Claude, so it takes no --backend local",
    ],
  ])(
    "a %s stays on Claude: --backend local is refused before herdr runs",
    async (_, args, says) => {
      // the roster gives a researcher its kind, whatever its name
      const kinds = {
        agents: [
          { kind: "researcher", name: "k7m2qd-worker", role: "worker", status: "ended", task: "t" },
        ],
      }
      const r = await local([...args, "--backend", "local"], { ROSTER_JSON: JSON.stringify(kinds) })
      expect(r.code).toBe(1)
      expect(r.err).toContain(says)
      expect(placing(r)).toEqual([])
      expect(r.roster).toBeUndefined()
    },
  )

  test.each([
    ["--model", ["--model", "claude-sonnet-5-5"], "a session on a local model takes no --model"],
    ["--account", ["--account", "zai"], "a session on a local model takes no --account"],
  ])("%s beside --backend local is refused before herdr runs", async (_, extra, says) => {
    const r = await local(["worker", "worker-a", "b.md", "--backend", "local", ...extra])
    expect(r.code).toBe(1)
    expect(r.err).toContain(says)
    expect(placing(r)).toEqual([])
  })

  test("an --ssh probe is refused on local, since the model listens on this machine alone", async () => {
    const r = await local(
      [
        "probe",
        "probe-x",
        OLD.ops,
        "b.md",
        "--backend",
        "local",
        "--ssh",
        "pride@spark-bravo",
        "--key",
        "{home}/key",
      ],
      {},
      (home) => {
        modelState()(home)
        writeFileSync(join(home, "key"), "a made-up key\n", { mode: 0o600 })
      },
    )
    expect(r.code).toBe(1)
    expect(r.err).toContain(
      "the local model listens on this machine's loopback alone, so an --ssh probe takes no --backend local",
    )
    expect(placing(r)).toEqual([])
  })

  test("a session in a folder named for an org ext.links guards is refused on local", async () => {
    const r = await local(
      ["worker", "worker-a", "b.md", "--backend", "local", "--in", "{home}/code/acme/app"],
      { SETTINGS_JSON: JSON.stringify({ "ext.links": { acme: ["acme"] } }) },
      (home) => {
        modelState()(home)
        mkdirSync(join(home, "code", "acme", "app"), { recursive: true })
        writeFileSync(join(home, ".playground", "b.md"), "A made-up task.\nClass: opus\n")
      },
    )
    expect(r.code).toBe(1)
    expect(r.err).toContain(
      "worker-a runs in a checkout of acme, an org ext.links guards, so it runs on Claude",
    )
    expect(placing(r)).toEqual([])
  })

  test("a brief naming a listed source is refused on local before herdr runs", async () => {
    const r = await local(["worker", "worker-a", "b.md", "--backend", "local"], {}, (home) => {
      modelState()(home)
      const ext = join(home, ".playground", "extensions")
      mkdirSync(join(ext, "hooks"), { recursive: true })
      writeFileSync(
        join(ext, "policy.json"),
        JSON.stringify({ orgs: {}, schemaVersion: 1, values: {} }),
      )
      writeFileSync(join(ext, "hooks", "glm-refused-sources.json"), JSON.stringify(SOURCES))
      writeFileSync(
        join(home, ".playground", "b.md"),
        "Read the Example team's Linear board.\nClass: opus\n",
      )
    })
    expect(r.code).toBe(1)
    expect(r.err).toContain(
      "b.md names linear, a source glm-refused-sources keeps off the local model, so it runs on Claude",
    )
    expect(placing(r)).toEqual([])
  })

  test.each([
    [
      "the model server does not answer",
      { FAKE_LOCAL_DOWN: "1" },
      "the local model at http://127.0.0.1:8000 did not answer in 5 s",
    ],
    [
      "the model server lists no served name",
      { FAKE_LOCAL_MODELS: '{"object":"list","data":[{"id":"other"}]}' },
      "the local model at http://127.0.0.1:8000 serves no model named local",
    ],
    [
      "the model server answers with no model list",
      { FAKE_LOCAL_MODELS: "<html>" },
      "serves no model named local",
    ],
  ])("%s: the start is refused before herdr runs", async (_, extra, says) => {
    const r = await local(["worker", "worker-a", "b.md", "--backend", "local"], extra)
    expect(r.code).toBe(1)
    expect(r.err).toContain(says)
    expect(placing(r)).toEqual([])
    expect(r.roster).toBeUndefined()
  })
})

describe("the local launch declares the model server's own window, so the session compacts inside it", () => {
  const card = (extra: string) => ({
    FAKE_LOCAL_MODELS: `{"object":"list","data":[{"id":"other","max_model_len":32768},{"id":"local"${extra}}]}`,
  })
  test.each([
    ["the served card's max_model_len, less 8192 for the reply", ',"max_model_len":262144', 253952],
    ["120000 for a card with no max_model_len", "", 120000],
    ["120000 for a max_model_len that is no number", ',"max_model_len":"131072"', 120000],
    ["120000 for a max_model_len the reply's room would empty", ',"max_model_len":16384', 120000],
  ])("PG-2592 %s", async (_, extra, context) => {
    const r = await local(["worker", "worker-a", "b.md", "--backend", "local"], card(extra))
    expect(r.code, r.err).toBe(0)
    expect(command(r)).toStartWith(`(${env_("high", context)}env PLAYGROUND_ROLE=`)
  })
})
