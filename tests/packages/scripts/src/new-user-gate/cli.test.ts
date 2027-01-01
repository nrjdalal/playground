import { afterAll, describe, expect, spyOn, test } from "bun:test"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"

import { verdictOf } from "../../../../../packages/config/src/verdicts"
import { MARKER } from "../../../../../packages/safe-delete/src"
import {
  accountKept,
  afterRoom,
  alphaClick,
  alphaReading,
  BOX_LOAD_MULT,
  boxContainer,
  boxContainers,
  boxExit,
  boxJobPid,
  boxPath,
  Browser,
  capacityRefusals,
  clean,
  clickInViewScript,
  databaseChange,
  databaseCheck,
  type DatabaseReading,
  dockerRefusal,
  dropBox,
  endBox,
  groupLimit,
  gateDrift,
  hostPorts,
  hostTools,
  INSTALL_LIMIT_S,
  firstUsage,
  followsReading,
  gated,
  installReading,
  installSpawn,
  installEnv,
  judgeStep,
  leftForYou,
  LOAD_EXIT,
  LOCK_EXIT,
  makeBox,
  overLine,
  ownDatabaseVerdict,
  plantLogin,
  postgresUrl,
  pushHeads,
  readAfter,
  report,
  resultLine,
  roomReadings,
  scriptsGroup,
  scriptsReading,
  slotArgv,
  slotRefusal,
  seedArgv,
  shotAfter,
  spawnOrFault,
  startBox,
  startCopy,
  startJob,
  STEP_COUNT,
  type Step,
  stopBox,
  stopJob,
  strayStandIns,
  urlPort,
  usageWords,
  verdictLine,
  verdictPost,
  waitForRoom,
  zshStartup,
} from "../../../../../packages/scripts/src/new-user-gate/cli"
import { GATE_LOCK, withGateLock } from "../../../../../packages/scripts/src/new-user-gate/lock"
import {
  CouldNotAct,
  installChange,
  type Proof,
  prove,
} from "../../../../../packages/scripts/src/new-user-gate/proof"
import { stubs, usageReading } from "../../../../../packages/scripts/src/new-user-gate/stubs"
import { liveSettings } from "../../../../../packages/settings/src/live"
import { checkSetting } from "../../../../../packages/settings/src/settings"
import { withFakeAgentBrowser } from "../../../../agent-browser-fake"
import { machineTest, zshMissing } from "../../../../machine"
import { scratchEnv } from "../../../../scratch-env"
import { procDir } from "../../../../scripts/fixtures/proc"

describe("the new-user gate's reads", () => {
  test("reads install.sh's Left for you lines, and none from a clean finish", () => {
    expect(
      leftForYou(
        "Playground needs git...\nLeft for you:\n  - node: brew install node\ninstall.sh exit 1",
      ),
    ).toEqual(["node: brew install node"])
    expect(leftForYou("Playground is ready.\ninstall.sh exit 0")).toEqual([])
  })

  test("takes a usage reading as shown, and No usage windows read as none", () => {
    expect(usageWords("Alpha\nClaude usage: week 12% left, 5-hour 80% left\n")).toBe(
      "week 12% left, 5-hour 80% left",
    )
    expect(usageWords("Alpha\nClaude usage: No usage windows read\n")).toBeNull()
    expect(usageWords("Alpha\nClaude usage: Not read yet\n")).toBeNull()
    expect(usageWords("Alpha")).toBeNull()
  })

  test("finds the Scripts group by its header, with or without its count, and not by a row's words", () => {
    expect(scriptsGroup("Alpha\nScripts\n2\nClaude usage readings")).toBe(true)
    expect(scriptsGroup("Alpha\nScripts 2\n")).toBe(true)
    expect(scriptsGroup("Alpha\nScripts2\n")).toBe(true)
    expect(scriptsGroup("Alpha is not running\nEvery agent's state is on the System page.")).toBe(
      false,
    )
    expect(scriptsGroup("Script · Failing · every minute")).toBe(false)
  })

  test("prints PASS or FAIL per step with its detail, then the count", () => {
    expect(
      report([
        { detail: "", name: "curl | bash exits 0", ok: true },
        { detail: "no usage reading", name: "Usage shows", ok: false },
      ]),
    ).toBe("PASS 1. curl | bash exits 0\nFAIL 2. Usage shows: no usage reading\n1 of 2 passed")
  })

  test("names a shot the step could not take on its line, and leaves a taken shot's path off it", () => {
    expect(
      report([
        {
          detail: "",
          name: "curl | bash exits 0",
          ok: true,
          shot: "no shot: agent-browser wait: timed out after 25000ms",
        },
        { detail: "", name: "Usage shows", ok: true, shot: "/box/shots/5-usage.png" },
      ]),
    ).toBe(
      "PASS 1. curl | bash exits 0 (no shot: agent-browser wait: timed out after 25000ms)\nPASS 2. Usage shows\n2 of 2 passed",
    )
  })
})

// #1674: step 1 opened the page and waited for networkidle inside its check, so a slow page failed an install that passed.
describe("a step's screenshot settle", () => {
  const settleFails = () => {
    throw new Error("agent-browser wait: timed out after 25000ms")
  }

  const capacity = { busy: () => null, log: "/no/capacity.jsonl", since: "" }
  // the install step as main judges it: no log before it, then log
  const judged = async (log: string, shot: () => string) => {
    const steps: Step[] = []
    let ran: string | null = null
    await judgeStep(
      steps,
      "the install",
      {
        act: () => {
          ran = log
        },
        after: () => installReading(ran),
        before: () => installReading(ran),
        change: installChange,
      },
      capacity,
      shot,
    )
    return steps[0]!
  }

  test("a settle wait that throws leaves a passing install step passing, and names itself in the shot's place", async () => {
    const taken: string[] = []
    const got = await judged("Playground is ready.\ninstall.sh exit 0", () =>
      shotAfter(() => {
        taken.push("1-install")
        return "/box/shots/1-install.png"
      }, settleFails),
    )
    expect(got).toEqual({
      detail: "",
      name: "the install",
      ok: true,
      shot: "no shot: agent-browser wait: timed out after 25000ms",
    })
    expect(taken).toEqual([])
  })

  test("a failing install still fails, its shot taken once", async () => {
    const order: string[] = []
    const got = await judged(
      "Left for you:\n  - node: brew install node\ninstall.sh exit 1",
      () => {
        order.push("shot")
        return "/box/shots/1-install.png"
      },
    )
    expect(got.ok).toBe(false)
    expect(got.detail).toBe("exit 1; left for you: node: brew install node")
    expect(order).toEqual(["shot"])
  })

  test("a screenshot that throws is named in the shot's place, and one that settles gives its path", () => {
    expect(
      shotAfter(() => {
        throw new Error("agent-browser screenshot: no page")
      }),
    ).toBe("no shot: agent-browser screenshot: no page")
    expect(
      shotAfter(
        () => "/box/shots/7-follows-main.png",
        () => {},
      ),
    ).toBe("/box/shots/7-follows-main.png")
  })

  test("a settle wait that throws inside a step's read loop still reads the page, so the step judges its text", () => {
    expect(readAfter(settleFails, () => "Usage 12% of the week")).toBe("Usage 12% of the week")
    const order: string[] = []
    expect(
      readAfter(
        () => order.push("settle"),
        () => {
          order.push("read")
          return "Scripts 2"
        },
      ),
    ).toBe("Scripts 2")
    expect(order).toEqual(["settle", "read"])
  })
})

// #1767: step 2 clicked Start the database once before the button rendered, so under load the step failed while the app was fine.
describe("step 2's database click", () => {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), "gate-dbclick-")))
  afterAll(() => rmSync(parent, { force: true, recursive: true }))

  test("a fake browser that shows the button only on its third poll passes", async () => {
    const env = join(parent, ".env")
    let polls = 0
    const got = await databaseCheck(
      () => {
        polls++
        if (polls < 3) return false
        writeFileSync(env, "POSTGRES_URL=postgres://gate:gate@127.0.0.1:5432/gate\n")
        return true
      },
      () => existsSync(env) && /^POSTGRES_URL=\S/m.test(readFileSync(env, "utf8")),
      { buttonMs: 60_000, pollMs: 1, urlMs: 2_000 },
    )
    expect(got).toEqual({ detail: "", ok: true })
    expect(polls).toBe(3)
  })

  test("a page read as a 404 until its second reopen shows the button then and passes", async () => {
    const env = join(parent, "reopen.env")
    let opens = 0
    const got = await databaseCheck(
      () => {
        if (opens < 2) return false
        writeFileSync(env, "POSTGRES_URL=postgres://gate:gate@127.0.0.1:5432/gate\n")
        return true
      },
      () => existsSync(env) && /^POSTGRES_URL=\S/m.test(readFileSync(env, "utf8")),
      { buttonMs: 1_000, pollMs: 1, urlMs: 2_000 },
      () => opens++,
    )
    expect(got).toEqual({ detail: "", ok: true })
    expect(opens).toBe(2)
  })

  test("a fake browser that never shows the button gives up at the button's deadline, before the URL's", async () => {
    const started = Date.now()
    const got = await databaseCheck(
      () => false,
      () => false,
      {
        buttonMs: 100,
        pollMs: 1,
        urlMs: 2_000,
      },
    )
    expect(got).toEqual({
      detail: "the Start the database button never showed in 0.1s",
      ok: false,
    })
    expect(Date.now() - started).toBeLessThan(2_000)
  })

  test("a shown button whose URL never lands waits the URL's deadline out and names it", async () => {
    const got = await databaseCheck(
      () => true,
      () => false,
      {
        buttonMs: 100,
        pollMs: 1,
        urlMs: 2_000,
      },
    )
    expect(got).toEqual({
      detail: "no POSTGRES_URL in the desk's .env after 2s",
      ok: false,
    })
  })
})

describe("a step failed on spawn.sh's capacity gate", () => {
  // two rows as spawn.sh's gate_capacity writes them to capacity.jsonl: a pass, then the load refusal a box met at load 26.9
  const log = [
    JSON.stringify({
      at: "2026-10-31T01:30:00Z",
      detail: "",
      gate: "",
      readings: { load5: 9.1 },
      verdict: "pass",
    }),
    JSON.stringify({
      at: "2026-10-31T01:31:05Z",
      detail:
        "max(load1, load5) is 26.90 and 0 started in the last 5 minutes, at or over 11.25: 15, the 15 cores at PLAYGROUND_LOAD_MULT 1, less the 3.75 kept for small items (this start is medium). Wait for it to fall, or close a session that is done, and run it again.",
      gate: "load",
      readings: { load5: 26.9 },
      verdict: "refused",
    }),
    "not json",
  ].join("\n")

  test("names each refusal since the step began, by its gate and its words, and none from before it", () => {
    expect(capacityRefusals(log, "2026-10-31T01:31:00Z")).toEqual([
      expect.stringMatching(/^load gate: max\(load1, load5\) is 26\.90 .* at or over 11\.25/),
    ])
    expect(capacityRefusals(log, "2026-10-31T01:32:00Z")).toEqual([])
  })

  test("reads INCONCLUSIVE, not FAIL, and counts it apart", () => {
    expect(
      report([
        { detail: "", name: "curl | bash exits 0", ok: true },
        {
          detail: "spawn.sh's capacity gate refused a start (load gate: …)",
          inconclusive: true,
          name: "Alpha routes",
          ok: false,
        },
      ]),
    ).toBe(
      "PASS 1. curl | bash exits 0\nINCONCLUSIVE 2. Alpha routes: spawn.sh's capacity gate refused a start (load gate: …)\n1 of 2 passed, 1 inconclusive",
    )
  })
})

describe("the gate's Add account on Linux (#2391)", () => {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), "gate-account-")))
  afterAll(() => rmSync(parent, { force: true, recursive: true }))

  test("an account saved through Linux's security, as storeSecret saves it, reads as kept", () => {
    const box = join(parent, "box")
    const home = join(box, "h")
    mkdirSync(home, { recursive: true })
    expect(accountKept(box, home, "gate@example.com")).toBe(false)
    const shim = join(import.meta.dir, "../../../../../packages/scripts/src/security/cli.ts")
    const saved = Bun.spawnSync([process.execPath, "--no-env-file", shim, "-i"], {
      env: scratchEnv(home, { PLAYGROUND_DATA_DIR: undefined }),
      stdin: new TextEncoder().encode(
        'add-generic-password -U -s "playground-claude-oauth" -a "gate@example.com" -w "made-up"\n',
      ),
    })
    expect(saved.exitCode).toBe(0)
    expect(accountKept(box, home, "gate@example.com")).toBe(true)
    expect(accountKept(box, home, "other@example.com")).toBe(false)
  })
})

describe("the box on this host's OS (#2374)", () => {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), "gate-host-")))
  afterAll(() => rmSync(parent, { force: true, recursive: true }))

  test("install.sh reads the host's OS from uname, so on Linux it takes its Linux branch, not brew", () => {
    expect(
      installEnv(join(parent, "box"), join(parent, "box", "h"), "/usr/bin"),
    ).not.toHaveProperty("INSTALL_OS")
  })

  test("the made-up stored login reads through Linux's security, which takes Claude's login from ~/.claude/.credentials.json", () => {
    const box = join(parent, "login")
    const home = join(box, "h")
    mkdirSync(home, { recursive: true })
    const user = process.env.USER ?? "gate"
    plantLogin(box, home, usageReading(user, Date.now()))
    const shim = join(import.meta.dir, "../../../../../packages/scripts/src/security/cli.ts")
    const read = Bun.spawnSync(
      [
        process.execPath,
        "--no-env-file",
        shim,
        "find-generic-password",
        "-a",
        user,
        "-s",
        "Claude Code-credentials",
        "-w",
      ],
      { env: { HOME: home, PATH: process.env.PATH ?? "", PLAYGROUND_DATA_DIR: join(box, "data") } },
    )
    expect(read.exitCode).toBe(0)
    expect(JSON.parse(read.stdout.toString()).claudeAiOauth.accessToken).toBe("made-up")
  })

  test("install.sh's own uv step on Linux finds this host's uv on the box's PATH, so calls.log holds no curl", () => {
    const box = join(parent, "uv")
    mkdirSync(join(box, "stubs"), { recursive: true })
    for (const [name, text] of Object.entries(stubs(box, "", "/bin/false"))) {
      writeFileSync(join(box, "stubs", name), text)
      chmodSync(join(box, "stubs", name), 0o755)
    }
    const uv = join(parent, "host-uv")
    writeFileSync(uv, "#!/bin/sh\necho uv 0.0.0\n")
    chmodSync(uv, 0o755)
    const install = readFileSync(join(import.meta.dir, "../../../../../install.sh"), "utf8")
    const has = install.match(/^has\(\) \{.*\}$/m)?.[0]
    const step = install.match(/^install_tool\(\) \{\n[\s\S]*?\n\}$/m)?.[0]
    const ran = Bun.spawnSync(["bash", "-c", `${has}\n${step}\nOS=Linux\ninstall_tool uv`], {
      env: { HOME: join(box, "h"), PATH: boxPath(box, hostTools(box, uv)) },
    })
    const calls = existsSync(join(box, "calls.log"))
      ? readFileSync(join(box, "calls.log"), "utf8")
      : ""
    expect({ calls, code: ran.exitCode }).toEqual({ calls: "", code: 0 })
    expect(realpathSync(join(box, "tools", "uv"))).toBe(uv)
  })
})

describe("the gate's browser", () => {
  test("tries an open again after a network change, through networkChangedWait", () => {
    const cli = join(import.meta.dir, "../../../../../packages/scripts/src/new-user-gate/cli.ts")
    const run = withFakeAgentBrowser(
      1,
      "net::ERR_NETWORK_CHANGED at http://dashboard/",
      `import { Browser } from ${JSON.stringify(cli)}; new Browser("/nowhere").cmd("open", "http://dashboard/")`,
    )
    expect(run.err).toContain("net::ERR_NETWORK_CHANGED, retry 1 of 2")
    expect(run.code).toBe(0)
    expect(run.calls).toHaveLength(2)
  })
})

describe("the box", () => {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), "gate-box-")))
  afterAll(() => rmSync(parent, { force: true, recursive: true }))

  test("is a marked scratch folder named for its sha, which dropBox removes, and dropBox leaves an unmarked folder, logging why (#545)", () => {
    const box = makeBox("abcdef1234567890", parent)
    expect(basename(box)).toStartWith("pg-gate-abcdef1-")
    expect(existsSync(join(box, MARKER))).toBe(true)
    dropBox(box)
    expect(existsSync(box)).toBe(false)
    const other = join(parent, "pg-gate-other")
    mkdirSync(other)
    const said = spyOn(console, "error").mockImplementation(() => {})
    try {
      dropBox(other)
      expect(existsSync(other)).toBe(true)
      expect(String(said.mock.calls[0]?.[0])).toContain(`has no ${MARKER} marker`)
    } finally {
      said.mockRestore()
    }
  })

  test("with agent-browser missing, the browser's close throws nothing and clean still removes the box, stopping only the box's proxy with none of the machine's live state", () => {
    const box = makeBox("abcdef1234567890", parent)
    const bin = join(parent, "bin")
    const calls = join(parent, "portless-calls")
    mkdirSync(join(box, "h", ".portless"), { recursive: true })
    writeFileSync(join(box, "h", ".portless", "proxy.pid"), "4194999")
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, "docker"), "#!/bin/sh\nexit 0\n")
    writeFileSync(join(bin, "portless"), `#!/bin/sh\n{ echo "argv $*"; env; } >> '${calls}'\n`)
    chmodSync(join(bin, "docker"), 0o755)
    chmodSync(join(bin, "portless"), 0o755)
    const live = {
      HERDR_SOCKET_PATH: "/run/user/1000/herdr.sock",
      PATH: `${bin}:/usr/bin:/bin`,
      PLAYGROUND_DATA_DIR: "/home/owner/.playground",
      PORTLESS_STATE_DIR: "/home/owner/.portless/fallback",
    }
    const saved = Object.fromEntries(Object.keys(live).map((key) => [key, process.env[key]]))
    Object.assign(process.env, live)
    try {
      expect(() => new Browser(join(box, "shots")).close()).not.toThrow()
      clean(box, join(box, "h"), join(bin, "portless"))
    } finally {
      for (const [key, value] of Object.entries(saved))
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
    }
    expect(existsSync(box)).toBe(false)
    const said = readFileSync(calls, "utf8")
    expect(said).toContain("argv proxy stop -p 14155")
    expect(said).toContain(`HOME=${join(box, "h")}`)
    for (const key of ["HERDR_SOCKET_PATH", "PLAYGROUND_DATA_DIR", "PORTLESS_STATE_DIR"])
      expect(said).not.toContain(`${key}=`)
  })

  test("every child the gate starts takes its env from boxEnv's allowlist, never a spread of process.env", async () => {
    const source = await Bun.file(
      join(import.meta.dir, "../../../../../packages/scripts/src/new-user-gate/cli.ts"),
    ).text()
    expect(source).not.toContain("...process.env")
  })
})

describe("the gate's stand-ins preflight", () => {
  const box = realpathSync(mkdtempSync(join(tmpdir(), "gate-preflight-")))
  afterAll(() => rmSync(box, { force: true, recursive: true }))
  const home = join(box, "h")
  mkdirSync(join(box, "stubs"), { recursive: true })
  mkdirSync(home, { recursive: true })
  const names = Object.keys(stubs(box, ""))
  for (const [name, text] of Object.entries(stubs(box, ""))) {
    writeFileSync(join(box, "stubs", name), text)
    chmodSync(join(box, "stubs", name), 0o755)
  }

  // the preflight's zsh runs with a PATH of its own, so the system folders, where macOS keeps zsh, are where it must be
  const NO_ZSH = zshMissing("/usr/bin:/bin")

  machineTest(
    NO_ZSH,
    "with no startup files, the box's zsh finds security outside the stubs folder, and the preflight names it",
    () => {
      const stray = strayStandIns(box, home, names)
      expect(stray.filter((line) => /^-l?c security\b/.test(line))).toHaveLength(2)
    },
  )

  // a test that narrows this process's PATH and leaves it narrowed changes nothing here, since Bun finds the preflight's zsh on the PATH its child gets
  machineTest(
    NO_ZSH,
    "the preflight still finds zsh after a test narrowed this process's PATH to a folder without it",
    () => {
      const was = process.env.PATH
      process.env.PATH = join(box, "stubs")
      try {
        expect(Bun.which("zsh", { PATH: process.env.PATH })).toBeNull()
        const stray = strayStandIns(box, home, names)
        expect(stray.filter((line) => /^-l?c security\b/.test(line))).toHaveLength(2)
      } finally {
        process.env.PATH = was
      }
    },
  )

  machineTest(
    NO_ZSH,
    "the box's startup relaxes spawn.sh's load gate by BOX_LOAD_MULT, read as a number over 1",
    () => {
      const set = Bun.spawnSync(
        ["zsh", "-c", `${zshStartup(box)}print -r -- $PLAYGROUND_LOAD_MULT`],
        {
          env: { HOME: home, PATH: "/usr/bin:/bin" },
        },
      )
      expect(set.stdout.toString().trim()).toBe(String(BOX_LOAD_MULT))
      expect(BOX_LOAD_MULT).toBeGreaterThan(1)
    },
  )

  machineTest(
    NO_ZSH,
    "with the box's startup files, every stand-in resolves to the stubs folder in a plain and a login zsh",
    () => {
      for (const rc of [".zshenv", ".zprofile"]) writeFileSync(join(home, rc), zshStartup(box))
      expect(strayStandIns(box, home, names)).toEqual([])
    },
  )

  test("the box's startup sends the profile read and ops-usage's probe to a closed loopback port, and ops-usage's stored-login reads to the box's usage reading", () => {
    expect(zshStartup(box)).toContain("export PLAYGROUND_PROFILE_URL=http://127.0.0.1:9/profile\n")
    expect(zshStartup(box)).toContain(
      "export PLAYGROUND_PROBE_URL=http://127.0.0.1:9/v1/messages\n",
    )
    expect(zshStartup(box)).toContain(
      `export PLAYGROUND_USAGE_API=file://${join(box, "usage-api")}\n`,
    )
  })
})

describe("the gate's last line, which ship:merge reads (#1659)", () => {
  const SHA = "a11fb8850c8304a91ab714b2ff46ad89fe7411a7"
  const step = (name: string, ok: boolean, inconclusive?: boolean): Step => ({
    detail: "",
    name,
    ok,
    ...(inconclusive && { inconclusive }),
  })
  const all = () => Array.from({ length: STEP_COUNT }, (_, i) => step(`step ${i + 1}`, true))

  test("a run whose every step passed reads PASS", () => {
    expect(resultLine(SHA, all())).toBe(`New-user gate at ${SHA}: PASS`)
  })

  // a step that never ran is no pass, so ship:merge holds the ship on it as on FAIL (PG-3549)
  test("a run that reached every step with none reading FAIL and one INCONCLUSIVE reads INCONCLUSIVE", () => {
    const unsure = [...all().slice(1), step("Usage", false, true)]
    expect(resultLine(SHA, unsure)).toBe(`New-user gate at ${SHA}: INCONCLUSIVE`)
  })

  test("a step reading FAIL, or a run that stopped short of its last step, reads FAIL", () => {
    expect(resultLine(SHA, [...all().slice(1), step("Usage", false)])).toBe(
      `New-user gate at ${SHA}: FAIL`,
    )
    expect(resultLine(SHA, [])).toBe(`New-user gate at ${SHA}: FAIL`)
    expect(resultLine(SHA, all().slice(1))).toBe(`New-user gate at ${SHA}: FAIL`)
  })

  // a PR touching the installer or first run merges only on this word at its head, and INCONCLUSIVE waits like FAIL there (PG-2496).
  test("the PR's verdict reads PASS, FAIL or INCONCLUSIVE at the sha7, naming each step that did not pass", () => {
    expect(verdictLine(SHA, all())).toBe(`## NewUserGate · PASS at a11fb88 · 7 of 7 passed`)
    expect(
      verdictLine(SHA, [
        ...all().slice(1),
        { ...step("Usage", false, true), detail: "spawn refused" },
      ]),
    ).toBe(
      `## NewUserGate · INCONCLUSIVE at a11fb88 · 6 of 7 passed, 1 inconclusive; 7. Usage: spawn refused`,
    )
    expect(
      verdictLine(SHA, [
        ...all().slice(2),
        step("Usage", false, true),
        { ...step("Scripts", false), detail: "no group" },
      ]),
    ).toBe(
      `## NewUserGate · FAIL at a11fb88 · 5 of 7 passed, 1 inconclusive; 6. Usage; 7. Scripts: no group`,
    )
    expect(verdictLine(SHA, all().slice(1))).toBe(
      `## NewUserGate · FAIL at a11fb88 · 6 of 7 passed; stopped after 6 of 7 steps`,
    )
  })

  // A passed step whose shot is `no shot:` was dropped from the verdict, so the PR post named a step that reached it with none.
  test("a passing run whose step 2 took no shot names that shot, and reads PASS even so", () => {
    const two = all().map((s, i) =>
      i === 1
        ? {
            ...s,
            shot: "no shot: agent-browser screenshot: CDP error (Page.captureScreenshot): Cannot take screenshot with 0 width.",
          }
        : s,
    )
    expect(verdictLine(SHA, two)).toBe(
      `## NewUserGate · PASS at a11fb88 · 7 of 7 passed; 2. step 2: no shot (agent-browser screenshot: CDP error (Page.captureScreenshot): Cannot take screenshot with 0 width.)`,
    )
  })

  test("a passing run with every shot taken reads PASS and names no missing shot, the line unchanged", () => {
    const taken = all().map((s, i) => ({ ...s, shot: `/box/shots/${i + 1}-shot.png` }))
    expect(verdictLine(SHA, taken)).toBe(`## NewUserGate · PASS at a11fb88 · 7 of 7 passed`)
  })

  test("--pr posts the verdict from a file, its literal path passed to gh pr comment --body-file", () => {
    const dir = mkdtempSync(join(tmpdir(), "gate-verdict-"))
    try {
      const line = verdictLine(SHA, all())
      const argv = verdictPost(2496, line, dir)
      expect(argv).toEqual([
        "gh",
        "pr",
        "comment",
        "2496",
        "--body-file",
        join(dir, "new-user-verdict-2496.md"),
      ])
      expect(readFileSync(join(dir, "new-user-verdict-2496.md"), "utf8")).toBe(`${line}\n`)
    } finally {
      rmSync(dir, { force: true, recursive: true })
    }
  })

  test("STEP_COUNT is the number of steps main checks", async () => {
    const source = await Bun.file(
      join(import.meta.dir, "../../../../../packages/scripts/src/new-user-gate/cli.ts"),
    ).text()
    expect(source.match(/\bawait check\((?!\))/g)?.length).toBe(STEP_COUNT)
  })
})

// The install's spawn threw ENOENT from posix_spawn on #2875's first run, which read as 0 of 7 failed checks, a false red on a merge gate (#3049).
describe("a spawn the gate cannot start (#3049)", () => {
  const SHA = "a11fb8850c8304a91ab714b2ff46ad89fe7411a7"
  const dir = mkdtempSync(join(tmpdir(), "gate-spawn-"))
  afterAll(() => rmSync(dir, { force: true, recursive: true }))

  test("a program missing from the made-up PATH is a gate environment fault naming it, never a throw", () => {
    const started = spawnOrFault("pg-gate-no-such-program", dir, () =>
      Bun.spawn(["pg-gate-no-such-program", "1"], { cwd: dir, env: { PATH: join(dir, "bin") } }),
    )
    expect("fault" in started && started.fault).toStartWith(
      "gate environment fault: could not start pg-gate-no-such-program in ",
    )
  })

  // the exact form #2875's run met: Bun's posix_spawn fails once the lookup found the program, as a missing folder makes it (measured on Bun 1.4.4)
  test("a folder the spawn runs in that is missing is a fault naming the folder, though the program is found", () => {
    const gone = join(dir, "gone")
    const started = spawnOrFault("bash", gone, () =>
      Bun.spawn(["bash", "-c", "true"], { cwd: gone, env: { PATH: "/usr/bin:/bin" } }),
    )
    expect("fault" in started && started.fault).toContain(
      `could not start bash in ${gone}, which is missing`,
    )
    expect("fault" in started && started.fault).toContain("posix_spawn")
  })

  test("a spawn that starts gives its child, which runs", async () => {
    const started = spawnOrFault("bash", dir, () =>
      Bun.spawn(["bash", "-c", "exit 3"], { cwd: dir, env: { PATH: "/usr/bin:/bin" } }),
    )
    expect("child" in started && (await started.child.exited)).toBe(3)
  })

  test("a fault's verdict reads INCONCLUSIVE with the fault, not 0 of 7 failed checks", () => {
    const fault = "gate environment fault: could not start bash in /box/h, which is missing: ENOENT"
    expect(verdictLine(SHA, [], fault)).toBe(`## NewUserGate · INCONCLUSIVE at a11fb88 · ${fault}`)
    expect(resultLine(SHA, [])).toBe(`New-user gate at ${SHA}: FAIL`)
  })

  test("install runs bash alone in a process group of its own, under the gate's limit, so no coreutils timeout is needed", () => {
    expect(installSpawn()).toEqual({
      argv: ["bash"],
      detached: true,
      limitMs: INSTALL_LIMIT_S * 1000,
    })
  })

  // Bun's own spawn timeout signals bash alone, so a hung grandchild kept the pipes open 30 s past a 2 s limit (measured on Bun 1.4.4)
  test("the limit stops bash's whole group, so a hung grandchild holding the pipes ends at the limit too", async () => {
    const child = Bun.spawn(["bash"], {
      cwd: dir,
      detached: true,
      env: { PATH: "/usr/bin:/bin" },
      stderr: "pipe",
      stdin: new Blob(["sleep 30; echo done\n"]),
      stdout: "pipe",
    })
    const t0 = Date.now()
    groupLimit(child, 500)
    const [out, , code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ])
    expect(Date.now() - t0).toBeLessThan(10_000)
    expect(code).toBe(143)
    expect(out).toBe("")
  })

  test("a child that exits before the limit is never signalled", async () => {
    const sent: number[] = []
    const child = { exited: Promise.resolve(0), pid: 4242 }
    const stops = process.listenerCount("SIGTERM")
    groupLimit(child, 20, (pid) => void sent.push(pid))
    expect(process.listenerCount("SIGTERM")).toBe(stops + 1)
    await Bun.sleep(60)
    expect(sent).toEqual([])
    // nor by a later stop of the run, when its pid can be another's
    expect(process.listenerCount("SIGTERM")).toBe(stops)
  })
})

// The wait for room reads the load and the cores as spawn.sh's load gate does: sysctl, else /proc's text, and a reading neither gives is null, never 0 or NaN, which waited for nothing (#2201).
describe("the gate's room readings", () => {
  const saved = process.env.PLAYGROUND_PROC
  afterAll(() => {
    process.env.PLAYGROUND_PROC = saved
  })
  const linux = (name: string) => ({
    code: 255,
    out: `sysctl: cannot stat /proc/sys/${name.replaceAll(".", "/")}: No such file or directory\n`,
  })

  test("macOS's sysctl gives the cores and max(load1, load5)", () => {
    const mac = (name: string) => ({
      code: 0,
      out: name === "hw.ncpu" ? "15\n" : "{ 3.00 16.50 9.00 }\n",
    })
    expect(roomReadings(mac)).toEqual({ cores: 15, load: 16.5 })
  })

  test("Linux's /proc/stat and /proc/loadavg give them where sysctl does not", () => {
    process.env.PLAYGROUND_PROC = procDir({ cores: 20, load1: 12.5, load5: 4 })
    expect(roomReadings(linux)).toEqual({ cores: 20, load: 12.5 })
  })

  test.each([
    ["sysctl exits non-zero", linux],
    ["sysctl prints nothing", () => ({ code: 0, out: "" })],
    ["sysctl prints no numbers", () => ({ code: 0, out: "{ x y z }\n" })],
  ])("%s and /proc gives neither: both are null", (_, answer) => {
    process.env.PLAYGROUND_PROC = procDir({}, ["loadavg", "stat"])
    expect(roomReadings(answer)).toEqual({ cores: null, load: null })
  })
})

// A run that went ahead over the line after its wait read the host's load as a code FAIL, and held a ship twice (#3528).
// The ship runs measured between the two lines passed, so a run waits at the lower and is refused at the higher alone.
describe("a run whose machine stays over the load line", () => {
  const SHA = "a11fb8850c8304a91ab714b2ff46ad89fe7411a7"
  // each read takes the next load, the last one standing
  const loads = (...left: number[]) => {
    return () => ({ cores: 10, load: left.length > 1 ? left.shift()! : left[0]! })
  }
  // a step that goes from 0 to 1, its change taken or refused
  const counted = (ok: boolean): Proof<number> => {
    let n = 0
    return {
      act: () => {
        n++
      },
      after: () => n,
      before: () => n,
      change: () => (ok ? null : "it failed"),
    }
  }
  const ended = async (room: () => Promise<string | null>, box = async () => 0) => {
    const said: string[] = []
    const posted: string[] = []
    let boxes = 0
    const log = spyOn(console, "log").mockImplementation((line) => void said.push(line))
    const err = spyOn(console, "error").mockImplementation((line) => void said.push(line))
    try {
      const start = async () => {
        boxes++
        return box()
      }
      const code = await afterRoom(SHA, room, start, (line) => void posted.push(line))
      return { boxes, code, posted, said }
    } finally {
      log.mockRestore()
      err.mockRestore()
    }
  }

  test("over the refuse line past its wait, it ends INCONCLUSIVE on an exit code of its own, naming the load and that line, and makes no box", async () => {
    const { boxes, code, posted, said } = await ended(() => waitForRoom(loads(99), 0))
    expect(boxes).toBe(0)
    expect(code).toBe(LOAD_EXIT)
    expect([0, 1, 2]).not.toContain(LOAD_EXIT)
    expect(said.at(-1)).toBe(`New-user gate at ${SHA}: INCONCLUSIVE`)
    expect(posted).toHaveLength(1)
    expect(posted[0]).toMatch(
      /^## NewUserGate · INCONCLUSIVE at a11fb88 · load 99\.00 is still over the refuse line 12\.5, so no box ran; run it again once the load falls$/,
    )
    expect(verdictOf(posted[0]!)).toMatchObject({ gate: "new-user", pass: false })
  })

  test.each([
    ["under the wait line at once", loads(0)],
    ["back under the wait line within its wait", loads(99, 0)],
  ])("%s, it runs its box and returns the box's own exit", async (_, read) => {
    const { boxes, code, posted } = await ended(() => waitForRoom(read, 5_000))
    expect({ boxes, code, posted }).toEqual({ boxes: 1, code: 0, posted: [] })
  })

  test("under the wait line, it starts with no wait and says nothing of the load", async () => {
    expect((await ended(() => waitForRoom(loads(7.4), 5_000))).said).toEqual([])
  })

  test.each([7.5, 10, 12.5])(
    "between the two lines past its wait, at a load of %p, it runs its box and prints the load and both lines",
    async (load) => {
      const { boxes, code, posted, said } = await ended(() => waitForRoom(loads(load), 0))
      expect({ boxes, code, posted }).toEqual({ boxes: 1, code: 0, posted: [] })
      expect(said.at(-1)).toBe(
        `gate: waited 0s; load ${load.toFixed(2)} is at or over the wait line 7.5 and not over the refuse line 12.5, so the box runs; read a step that fails with that load in mind`,
      )
    },
  )

  // once the box is made, only a refusal by spawn.sh's capacity gate reads INCONCLUSIVE, and either word exits 1, never LOAD_EXIT
  test.each([
    ["a step spawn.sh's capacity gate refused a start in", true, "INCONCLUSIVE"],
    ["any other failed step", false, "FAIL"],
  ])("a load that rises once the box is made: %s exits 1", async (_, refused, word) => {
    const dir = mkdtempSync(join(tmpdir(), "gate-late-load-"))
    const capacity = {
      busy: () => null,
      log: join(dir, "capacity.jsonl"),
      since: "2026-10-31T01:31:00Z",
    }
    const refusal = {
      at: "2026-10-31T01:31:05Z",
      detail: "26.90",
      gate: "load",
      verdict: "refused",
    }
    if (refused) writeFileSync(capacity.log, `${JSON.stringify(refusal)}\n`)
    const steps: Step[] = []
    const { code } = await ended(
      () => waitForRoom(loads(0, 99), 0),
      async () => {
        for (let i = 0; i < STEP_COUNT; i++)
          await judgeStep(steps, "step", counted(i !== 3), capacity)
        return boxExit(steps, false)
      },
    )
    rmSync(dir, { force: true, recursive: true })
    expect(code).toBe(1)
    expect(resultLine(SHA, steps)).toBe(`New-user gate at ${SHA}: ${word}`)
  })

  test.each([
    [
      "the gate's own action could not run, over the refuse line",
      new CouldNotAct("the job stayed"),
      99,
      "INCONCLUSIVE",
    ],
    [
      "the gate's own action could not run, between the two lines",
      new CouldNotAct("the job stayed"),
      12.5,
      "FAIL",
    ],
    [
      "the gate's own action could not run, under both lines",
      new CouldNotAct("the job stayed"),
      0,
      "FAIL",
    ],
    ["the build failed, over the refuse line", new Error("no Alpha link"), 99, "FAIL"],
  ])("a step reads by its cause and the load: %s", async (_, error, load, word) => {
    const steps: Step[] = []
    const proof = { ...counted(true), act: () => Promise.reject(error) }
    const busy = () => overLine(loads(load))
    await judgeStep(steps, "step", proof, { busy, log: "/no/capacity.jsonl", since: "" })
    expect(report(steps)).toStartWith(`${word} 1. step: ${error.message}`)
    expect(steps[0]!.detail.includes("load 99.00 is over the refuse line 12.5")).toBe(
      word === "INCONCLUSIVE",
    )
  })

  test("a box whose every step passed exits 0, and 1 when its verdict did not post", () => {
    const passed: Step[] = [{ detail: "", name: "step", ok: true }]
    expect(boxExit(passed, false)).toBe(0)
    expect(boxExit(passed, true)).toBe(1)
  })

  // A gate held its run slot through a 600s wait and then made no box (#4264).
  describe("the run slot", () => {
    // taken is whether another gate run holds the lock at each ask for it from inside a slot
    const gate = async (held: boolean, queued: boolean, load: () => number, taken = [false]) => {
      const did: string[] = []
      const said = await ended(
        async () => null,
        () =>
          gated({
            box: async () => {
              did.push(`box, ${held ? "in a slot" : "in no slot"}`)
              return 0
            },
            held,
            lock: (body, inSlot) => {
              did.push(inSlot ? "lock asked once" : "lock waited for")
              return inSlot && taken[0] ? Promise.resolve(LOCK_EXIT) : body()
            },
            post: (line) => void did.push(line),
            queue: queued
              ? async () => {
                  did.push("queue")
                  return taken.shift() ? LOCK_EXIT : 0
                }
              : null,
            read: () => {
              did.push(`load read, ${held ? "in a slot" : "in no slot"}`)
              return { cores: 10, load: load() }
            },
            sha: SHA,
            waitMs: 5_000,
          }),
      )
      return { code: said.code, did }
    }

    test("a run waits for another gate's lock and for the load with no slot held, and takes its slot after both", async () => {
      const left = [99, 99, 0]
      const { code, did } = await gate(false, true, () => left.shift() ?? 0)
      expect(did).toEqual(["lock waited for", ...Array(3).fill("load read, in no slot"), "queue"])
      expect(code).toBe(0)
    })

    test("a run another gate beat to the lock leaves its slot, and waits for that lock outside again", async () => {
      const { code, did } = await gate(false, true, () => 0, [true, false])
      const round = ["lock waited for", "load read, in no slot", "queue"]
      expect(did).toEqual([...round, ...round])
      expect(code).toBe(0)
      expect(await gate(true, false, () => 0, [true])).toEqual({
        code: LOCK_EXIT,
        did: ["lock asked once"],
      })
    })

    test("the copy a run starts in a slot reads the load once, whichever way it goes on", async () => {
      expect(await gate(true, false, () => 10)).toEqual({
        code: 0,
        did: ["lock asked once", "load read, in a slot", "box, in a slot"],
      })
      const { code, did } = await gate(true, false, () => 99)
      expect(did.slice(0, 2)).toEqual(["lock asked once", "load read, in a slot"])
      expect(did).toHaveLength(3)
      expect(did[2]).toContain("INCONCLUSIVE at a11fb88 · load 99.00 is still over the refuse line")
      expect(code).toBe(LOAD_EXIT)
    })

    test("a load that never falls ends the run with exit 3 before it asks for a slot", async () => {
      const { code, did } = await gate(false, true, () => 99)
      expect(code).toBe(LOAD_EXIT)
      expect(did).not.toContain("queue")
      expect(did.at(-1)).toContain("## NewUserGate · INCONCLUSIVE at a11fb88")
    }, 15_000)

    const HELD = { RUN_SLOT_HELD: "/ops/run-slot-1 4242" }

    // A session that read an old brief starts the gate inside run-slot, so the refusal gives the command that waits outside one.
    test("a run started inside run-slot is refused before it reads the load, naming the command to run", () => {
      const cli = join(import.meta.dir, "../../../../../packages/scripts/src/new-user-gate/cli.ts")
      const started = Bun.spawnSync(["bun", cli, SHA, "--pr", "7"], {
        env: { ...process.env, ...HELD },
      })
      expect(started.exitCode).toBe(2)
      expect(started.stdout.toString()).toBe("")
      expect(started.stderr.toString()).toBe(
        `gate: a run started inside run-slot is refused, since its waits would hold that slot; run \`bun run gate:new-user ${SHA} --pr 7 --slot <your name>\` outside run-slot, which takes a slot once its waits end\n`,
      )
      expect(slotRefusal(HELD, [SHA, "--slot", "ops-ship"])).toContain(
        `\`bun run gate:new-user ${SHA} --slot ops-ship\``,
      )
    })

    test("a machine with no zsh stops at once naming it, with no slot asked and no verdict posted, and one with it goes on", () => {
      const home = realpathSync(mkdtempSync(join(tmpdir(), "gate-zsh-")))
      const [bin, data] = [join(home, "bin"), join(home, "data")]
      const calls = join(home, "calls.log")
      const program = (file: string, body: string) =>
        writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 })
      mkdirSync(bin)
      mkdirSync(join(data, "ops"), { recursive: true })
      // git answers for a commit whose gate code is this checkout's, and sysctl for a quiet machine; sysctl, run-slot and gh write down each call
      program(join(bin, "git"), `[ "$1" != rev-parse ] || echo ${"a".repeat(40)}`)
      program(
        join(bin, "sysctl"),
        `echo load >> "${calls}"; [ "$2" = hw.ncpu ] && echo 10 || echo "{ 1.00 1.00 1.00 }"`,
      )
      program(join(bin, "gh"), `echo gh >> "${calls}"`)
      program(join(data, "ops", "run-slot.sh"), `echo slot >> "${calls}"`)
      const gateRun = () => {
        const ran = Bun.spawnSync(
          [
            process.execPath,
            join(import.meta.dir, "../../../../../packages/scripts/src/new-user-gate/cli.ts"),
            SHA,
            "--pr",
            "7",
            "--slot",
            "ops-ship",
          ],
          {
            env: scratchEnv(home, { PATH: bin, PLAYGROUND_DATA_DIR: data }),
          },
        )
        return { code: ran.exitCode, err: ran.stderr.toString(), out: ran.stdout.toString() }
      }
      try {
        expect(gateRun()).toEqual({
          code: 2,
          err: "gate: needs zsh, which is not installed here; run it on a machine that has it\n",
          out: "",
        })
        expect(existsSync(calls)).toBe(false)
        program(join(bin, "zsh"), "exit 0")
        expect(gateRun().code).toBe(0)
        expect(readFileSync(calls, "utf8")).toBe("load\nload\nslot\n")
      } finally {
        rmSync(home, { force: true, recursive: true })
      }
    })

    test("the copy a run starts through run-slot is not refused, nor is a run outside one", () => {
      const argv = slotArgv("/ops/run-slot.sh", "ops-ship", [SHA, "--slot", "ops-ship"])
      const [name, value] = argv[argv.indexOf("env") + 1]!.split("=")
      expect(slotRefusal({ ...HELD, [name!]: value }, [SHA])).toBeNull()
      expect(slotRefusal({}, [SHA])).toBeNull()
    })

    test("a copy that ends leaves its run's own stop as it was, and one that cannot start is a fault", async () => {
      const faults: string[] = []
      const stops = () => ["SIGINT", "SIGTERM"].map((signal) => process.listenerCount(signal))
      const before = stops()
      const copy = startCopy(["sh", "-c", `exit ${LOCK_EXIT}`], (why) => void faults.push(why))
      expect(stops()).toEqual(before.map((n) => n + 1))
      expect(await copy).toBe(LOCK_EXIT)
      expect(stops()).toEqual(before)
      expect(faults).toEqual([])
      expect(await startCopy(["/no/run-slot.sh"], (why) => void faults.push(why))).toBe(1)
      expect(faults[0]).toStartWith("gate environment fault: could not start /no/run-slot.sh in ")
      expect(stops()).toEqual(before)
    })

    test("run-slot starts the same run again, under the name --slot gave and without it", () => {
      const argv = slotArgv("/ops/run-slot.sh", "ops-ship", [
        SHA,
        "--slot",
        "ops-ship",
        "--pr",
        "7",
      ])
      expect(argv.slice(0, 3)).toEqual(["/ops/run-slot.sh", "ops-ship", "--"])
      expect(argv.slice(-4)).toEqual(["gate:new-user", SHA, "--pr", "7"])
    })
  })

  test("a load that does not read stops the run, since it is never 0", async () => {
    await expect(waitForRoom(() => ({ cores: 10, load: null }), 0)).rejects.toThrow("vm.loadavg")
  })
})

// Step 4's find took the first Alpha on the page and refused it when it sat outside the viewport (#3528).
describe("step 4's click on Alpha", () => {
  // a made-up page 100 tall: each control sits at its top until a scroll brings it to 0, which one off the page's side (stuck) never answers
  const page = (controls: { stuck?: boolean; text: string; top: number }[]) => {
    const clicked: string[] = []
    const els = controls.map(({ stuck, text, top }) => ({
      box: { height: 20, width: 20, x: 0, y: top },
      click() {
        clicked.push(`${text} at ${this.box.y}`)
      },
      contains(other: unknown) {
        return other === this
      },
      getBoundingClientRect() {
        return this.box
      },
      scrollIntoView() {
        if (!stuck) this.box.y = 0
      },
      textContent: text,
    }))
    const document = {
      elementFromPoint: (_: number, y: number) =>
        y < 0 || y > 100 ? null : (els.find((el) => y >= el.box.y && y <= el.box.y + 20) ?? null),
      querySelectorAll: () => els,
    }
    const landed = new Function("document", `return ${clickInViewScript("Alpha")}`)(document)
    return { clicked, landed }
  }

  test("one that starts below the viewport is scrolled in, then clicked", () => {
    expect(page([{ text: "Alpha", top: 900 }])).toEqual({ clicked: ["Alpha at 0"], landed: true })
  })

  test("a match no scroll brings into view is passed over for the next one", () => {
    const got = page([
      { stuck: true, text: "Alpha in a closed drawer", top: -400 },
      { text: "Alpha", top: 900 },
    ])
    expect(got).toEqual({ clicked: ["Alpha at 0"], landed: true })
  })

  test("none in view, or none by that name, clicks nothing", () => {
    expect(page([{ stuck: true, text: "Alpha", top: 900 }])).toEqual({ clicked: [], landed: false })
    expect(page([{ text: "Bravo", top: 0 }])).toEqual({ clicked: [], landed: false })
  })

  test("a page whose every match stays out of reach reads FAIL, never INCONCLUSIVE, since a new user cannot click it either", async () => {
    const got = await alphaClick(() => page([{ stuck: true, text: "Alpha", top: 900 }]).landed, 0)
    expect(got.ok).toBe(false)
    expect(report([{ name: "Alpha routes one small task", ...got }])).toStartWith(
      "FAIL 1. Alpha routes one small task: no Alpha link a click would reach",
    )
    expect((await alphaClick(() => page([{ text: "Alpha", top: 900 }]).landed, 0)).ok).toBe(true)
  })

  test("step 4 clicks through it, never agent-browser's own find", async () => {
    const source = await Bun.file(
      join(import.meta.dir, "../../../../../packages/scripts/src/new-user-gate/cli.ts"),
    ).text()
    expect(source).toContain('browser.clickInView("Alpha")')
    expect(source).not.toContain('"find", "text"')
  })
})

// The box shares this Mac's Docker, so a run once reused the live dashboard's running database as first run's own (#2787).
describe("the box's own database", () => {
  const box = "/tmp/pg-gate-5d358fd-Vlv9UN"
  const own = boxContainer(box)

  test("is named after the box's folder, never the live dashboard's default, and passes live.container's schema", () => {
    expect(own).toBe("pg-gate-5d358fd-Vlv9UN-db")
    expect(own.startsWith("playground-dashboard-db")).toBe(false)
    expect(liveSettings.get({ schemaVersion: 1, values: {} }, "live.container")).toBe(
      "playground-dashboard-db",
    )
    expect(checkSetting("live.container", own)).toMatchObject({ ok: true })
  })

  test("counts only containers first run made under the box's name, never the host's live one", () => {
    const listed = [
      "playground-dashboard-db-sY08",
      "playground-dashboard-db-sY08-old",
      `${own}-Ab12`,
      `${own}-Ab12-old`,
      "pg-gate-5d358fd-Other1-db-Zz99",
      "",
    ].join("\n")
    expect(boxContainers(listed, own)).toEqual([`${own}-Ab12`])
    expect(boxContainers("playground-dashboard-db-sY08\n", own)).toEqual([])
  })

  test("is set as the box's live.container with its own checkout's CLI, a reason given", () => {
    expect(seedArgv("/b/h", own)).toEqual([
      "bun",
      "--no-env-file",
      "/b/h/playground/packages/scripts/src/playground/cli.ts",
      "settings",
      "set",
      "live.container",
      own,
      "--reason",
      "the new-user gate's box keeps a database of its own",
    ])
  })

  // OwnDatabaseVerdict: the box shares this Mac's Docker, so a step 2 verdict fails closed when the box has no database of its own.
  test("a failed seed fails, so the box never reused the host's database", () => {
    expect(
      ownDatabaseVerdict({
        error: "the settings set failed",
        made: 1,
        own,
        saved: { detail: "", ok: true },
        seeded: false,
      }),
    ).toEqual({
      detail: `the box could not set its own live.container ${own}: the settings set failed`,
      ok: false,
    })
  })

  test("a saved database with no container of the box's own fails", () => {
    expect(
      ownDatabaseVerdict({
        error: "",
        made: 0,
        own,
        saved: { detail: "", ok: true },
        seeded: true,
      }),
    ).toEqual({
      detail: `first run saved a database, but no container of the box's own (${own}-<4>) exists`,
      ok: false,
    })
  })

  test("a saved database with a container of the box's own passes", () => {
    expect(
      ownDatabaseVerdict({
        error: "",
        made: 1,
        own,
        saved: { detail: "", ok: true },
        seeded: true,
      }),
    ).toEqual({ detail: "", ok: true })
  })

  test("a saved URL's port must be a host port of the box's own containers", () => {
    expect(
      ownDatabaseVerdict({
        error: "",
        made: 1,
        own,
        saved: { detail: "", ok: true },
        seeded: true,
        port: 45313,
        ports: [33210],
      }),
    ).toEqual({
      detail: `the saved database's port 45313 is not a host port of the box's own containers`,
      ok: false,
    })
  })

  test("a saved URL that names no port fails, since no host port of the box's own containers matches it", () => {
    expect(
      ownDatabaseVerdict({
        error: "",
        made: 1,
        own,
        saved: { detail: "", ok: true },
        seeded: true,
        port: NaN,
        ports: [33210],
      }),
    ).toEqual({
      detail: `the saved database's port NaN is not a host port of the box's own containers`,
      ok: false,
    })
  })

  test("a refused docker call fails even with a saved URL on a host port of the box's own container", () => {
    expect(
      ownDatabaseVerdict({
        error: "",
        made: 1,
        own,
        saved: { detail: "", ok: true },
        seeded: true,
        port: 33210,
        ports: [33210],
        refused: `the box's docker refused inspect ${own}; a container or call the box did not make`,
      }),
    ).toEqual({
      detail: `the box did not make its own database: the box's docker refused inspect ${own}; a container or call the box did not make`,
      ok: false,
    })
  })
})

// Each reading is taken the same way before and after its step's action (#2811).
describe("what each step reads", () => {
  test("the install reads no exit before install.sh has run", () => {
    expect(installReading(null)).toEqual({ exit: null, left: [] })
    expect(installReading("ready\ninstall.sh exit 0")).toEqual({ exit: 0, left: [] })
    expect(installReading("cut short")).toEqual({ exit: -1, left: [] })
  })

  test("the database step passes on a container and URL it made, and fails when both were there before it", async () => {
    const own = "pg-gate-a11fb88-x-db"
    const none: DatabaseReading = {
      made: [],
      port: NaN,
      ports: [],
      refused: null,
      saved: { detail: "", ok: false },
    }
    const good = {
      ...none,
      made: [`${own}-Ab12`],
      port: 33210,
      ports: [33210],
      saved: { detail: "", ok: true },
    }
    const change = databaseChange(own)
    const proof = (was: DatabaseReading) => {
      let now = was
      return {
        act: () => {
          now = good
        },
        after: () => now,
        before: () => now,
        change,
      }
    }
    expect(await prove(proof(none))).toEqual({ detail: "", ok: true })
    expect((await prove(proof(good))).ok).toBe(false)
  })

  test("the page reads Alpha and first run's checks apart", () => {
    expect(alphaReading("Let's check this Mac\nContinue")).toEqual({ alpha: false, firstRun: true })
    expect(alphaReading("Let's check this computer\nContinue").firstRun).toBe(true)
    expect(alphaReading("Alpha\nScripts 2")).toEqual({ alpha: true, firstRun: false })
  })

  test("the Scripts group names each Down or Failing row by the line above its state", () => {
    const page =
      "Scripts\n4\nClaude usage readings\nScript\u00a0· Down\u00a0· every 5 min\nSweep\nScript\u00a0· Failing\nTick\nScript\u00a0· Running"
    expect(scriptsReading(page)).toEqual({
      broken: ["Claude usage readings", "Sweep"],
      failing: ["Script\u00a0· Failing"],
      listed: true,
    })
    expect(scriptsReading("Alpha is not running")).toEqual({
      broken: [],
      failing: [],
      listed: false,
    })
  })

  test("no usage reading from the install's own job stops step 5 before it acts, so it reads FAIL at any load", async () => {
    let acted = false
    const steps: Step[] = []
    const proof: Proof<string | null> = {
      act: () => {
        acted = true
      },
      after: () => null,
      before: () => firstUsage(null),
      change: () => null,
    }
    const busy = () => "load 99.00 is over the refuse line 12.5"
    await judgeStep(steps, "Usage shows", proof, { busy, log: "/no/capacity.jsonl", since: "" })
    expect(acted).toBe(false)
    expect(report(steps)).toStartWith("FAIL 1. Usage shows: no usage reading")
    expect(firstUsage("week 90% left")).toBe("week 90% left")
  })

  test("the supervisor's log gives the last head main moved to, and any roll on canary", () => {
    const log = "armed at a1a1a1a\nmain moved: a1a1a1a -> b2b2b2b\nmain moved: b2b2b2b -> c3c3c3c\n"
    expect(followsReading(log, "main")).toEqual({
      canary: false,
      moved: "c3c3c3c",
      upstream: "main",
    })
    expect(followsReading("canary moved: a1 -> b2", "canary")).toMatchObject({
      canary: true,
      moved: null,
    })
  })
})

describe("the actions steps 5 to 7 take in the box", () => {
  const box = realpathSync(mkdtempSync(join(tmpdir(), "pg-gate-act-")))
  const home = join(box, "h")
  const ops = join(home, ".playground", "ops")
  mkdirSync(ops, { recursive: true })
  afterAll(() => rmSync(box, { force: true, recursive: true }))
  const beat = (pid: unknown) => writeFileSync(join(ops, "ops-usage.json"), JSON.stringify({ pid }))

  test("stops the job the box's heartbeat records, by that pid", async () => {
    const job = join(home, "run.sh")
    writeFileSync(job, "for i in {1..15}; do sleep 1; done\n")
    const child = Bun.spawn(["bash", job], { stderr: "ignore", stdout: "ignore" })
    beat(child.pid)
    expect(boxJobPid(home, "ops-usage")).toBe(child.pid)
    await stopJob(home, "ops-usage", 5_000)
    expect(await child.exited).not.toBe(0)
    expect(boxJobPid(home, "ops-usage")).toBeNull()
  })

  test("never signals a pid whose command runs outside the box, a missing beat or one that names no pid", async () => {
    beat(process.pid)
    expect(boxJobPid(home, "ops-usage")).toBeNull()
    await expect(stopJob(home, "ops-usage", 0)).rejects.toBeInstanceOf(CouldNotAct)
    for (const pid of [0, 1, -1, "x", null]) {
      beat(pid)
      expect(boxJobPid(home, "ops-usage")).toBeNull()
    }
    expect(boxJobPid(home, "ops-none")).toBeNull()
  })

  test("a start whose up.py never ends stops at its limit and reads as an action that could not run", async () => {
    const scripts = join(home, "playground", ".claude", "worktrees", "desk", "scripts", "ops")
    mkdirSync(scripts, { recursive: true })
    writeFileSync(join(scripts, "up.py"), "import time\ntime.sleep(20)\n")
    const started = Date.now()
    const error = await startJob(home, process.env.PATH ?? "", "ops-usage", 300).catch((e) => e)
    expect(error).toBeInstanceOf(CouldNotAct)
    expect(error.message).toBe("up.py still ran 0.3s after it was asked to start ops-usage")
    expect(Date.now() - started).toBeLessThan(10_000)
  })

  // up.py keeps a start made up to 10s before its call, so an ask inside that time can start nothing
  test.each([
    ["9s ago waits until it is over 10s old", 9, 1_500, 10_000],
    ["20s ago is asked for at once", 20, 0, 10_000],
  ])("a job whose last start was %s", async (_, ago, least, most) => {
    const scripts = join(home, "playground", ".claude", "worktrees", "desk", "scripts", "ops")
    mkdirSync(scripts, { recursive: true })
    writeFileSync(join(scripts, "up.py"), "import sys\nsys.exit(3)\n")
    const asked = Date.now()
    writeFileSync(join(ops, "up-state.json"), JSON.stringify({ "ops-usage": asked / 1000 - ago }))
    await expect(startJob(home, process.env.PATH ?? "", "ops-usage")).rejects.toThrow(
      "up.py exited 3",
    )
    expect(Date.now() - asked).toBeGreaterThanOrEqual(least)
    expect(Date.now() - asked).toBeLessThan(most)
  })

  test("moves main and canary by one commit each, and says when a branch is missing", () => {
    const source = join(box, "source.git")
    const git = (...args: string[]) =>
      Bun.spawnSync([
        "git",
        "-C",
        source,
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@example.com",
        ...args,
      ])
        .stdout.toString()
        .trim()
    Bun.spawnSync(["git", "init", "-q", "--bare", source])
    const tree = git("hash-object", "-t", "tree", "-w", "/dev/null")
    const first = git("commit-tree", tree, "-m", "first")
    for (const branch of ["canary", "main"]) git("update-ref", `refs/heads/${branch}`, first)
    pushHeads(source, ["canary", "main"])
    for (const branch of ["canary", "main"]) {
      expect(git("rev-parse", branch)).not.toBe(first)
      expect(git("rev-parse", `${branch}^`)).toBe(first)
    }
    expect(() => pushHeads(source, ["gone"])).toThrow(CouldNotAct)
  })
})

describe("from the host's own docker and the desk's .env", () => {
  test("postgresUrl returns the value set, and '' when none is set", () => {
    expect(postgresUrl("POSTGRES_URL=postgres://a:b@127.0.0.1:45313/db\nfoo=bar\n")).toBe(
      "postgres://a:b@127.0.0.1:45313/db",
    )
    expect(postgresUrl("# nothing set\n")).toBe("")
  })

  test("urlPort takes the port a postgres:// URL names, and NaN when it names none or does not parse", () => {
    expect(urlPort("postgres://gate:pw@127.0.0.1:45313/db")).toBe(45313)
    expect(urlPort("postgres://gate:pw@127.0.0.1/db")).toBeNaN()
    expect(urlPort("postgres://gate:p#w@127.0.0.1:45313/db")).toBeNaN()
    expect(urlPort("")).toBeNaN()
  })

  test("hostPorts takes the host ports a docker port list binds, de-duped", () => {
    expect(hostPorts("127.0.0.1:33210\n[::]:45313\n")).toEqual([33210, 45313])
    expect(hostPorts("0.0.0.0:33210\n[::]:33210\n")).toEqual([33210])
    expect(hostPorts("\n")).toEqual([])
  })
})

// A stopped run once left its proxy on the box's port, and the next run took it for its own and met the live one (#4731).
describe("a stopped run", () => {
  const SHA = "647bbfe931cab96aa71eca1bb15b01a26ae3cf69"
  const parent = realpathSync(mkdtempSync(join(tmpdir(), "gate-stop-")))
  afterAll(() => rmSync(parent, { force: true, recursive: true }))
  const until = async (ok: () => boolean) => {
    for (const end = Date.now() + 15_000; !ok() && Date.now() < end;) await Bun.sleep(50)
    return ok()
  }

  // Starts a stand-in run and, unless it ends by itself, stops it as an agent session does: signal, then SIGKILL for its whole group half a second on, while the clean's docker call takes a second
  const stopped = async (
    keep: "drop" | "keep",
    how: "blocks" | "ends" | "fails" | "install",
    signal: NodeJS.Signals = "SIGTERM",
  ) => {
    const box = makeBox(SHA, parent)
    const bin = `${box}-bin`
    mkdirSync(bin)
    writeFileSync(join(bin, "docker"), `#!/bin/sh\nsleep 1\necho "$*" >> '${box}.docker'\n`)
    writeFileSync(join(bin, "agent-browser"), `#!/bin/sh\necho "$*" >> '${box}.browser'\n`)
    for (const name of ["agent-browser", "docker"]) chmodSync(join(bin, name), 0o755)
    const child = Bun.spawn(
      [process.execPath, join(import.meta.dir, "stop-child.ts"), box, keep, how],
      {
        detached: true,
        env: scratchEnv(join(parent, "home"), { PATH: `${bin}:${process.env.PATH}` }),
        stderr: "pipe",
        stdout: "pipe",
      },
    )
    const { value } = await child.stdout.getReader().read()
    // a clean that did not wait for the run would say here that it waits for the run's lock
    if (how === "blocks") await Bun.sleep(1_000)
    const early = existsSync(`${box}-clean.log`) && readFileSync(`${box}-clean.log`, "utf8")
    if (how === "blocks" || how === "install") child.kill(signal)
    await Bun.sleep(500)
    try {
      process.kill(-child.pid, "SIGKILL")
    } catch {}
    const code = await child.exited
    // each clean asks docker twice
    const asked = () =>
      existsSync(`${box}.docker`) ? readFileSync(`${box}.docker`, "utf8").split("\n").length - 1 : 0
    return { asked, box, code, early, group: Number(new TextDecoder().decode(value)) }
  }
  const runs = (group: number) => {
    try {
      return process.kill(-group, 0)
    } catch {
      return false
    }
  }
  const lock = join(parent, "home", ".playground", GATE_LOCK)

  test("ends with its install's group gone, and its box is cleaned though its whole group is killed", async () => {
    const { box, code, group } = await stopped("drop", "install")
    expect(code).toBe(143)
    expect(await until(() => !runs(group))).toBe(true)
    expect(await until(() => !existsSync(box))).toBe(true)
    expect(await until(() => !existsSync(`${box}-clean.log`))).toBe(true)
    expect(await until(() => !existsSync(lock))).toBe(true)
    const { session } = new Browser(join(box, "shots"))
    expect(session).toBe(basename(box))
    expect(readFileSync(`${box}.browser`, "utf8")).toBe(`--session ${session} close\n`)
  })

  test.each([
    ["SIGTERM", 143],
    ["SIGKILL", 137],
  ] as const)(
    "is cleaned when %s came while it blocked in a call, and not before",
    async (signal, code) => {
      const run = await stopped("drop", "blocks", signal)
      expect(run.code).toBe(code)
      expect(run.early).toBe("")
      expect(await until(() => !existsSync(run.box))).toBe(true)
      expect(await until(() => !existsSync(`${run.box}-clean.log`))).toBe(true)
    },
  )

  test("is cleaned when its box could not be made ready", async () => {
    const { box, code } = await stopped("drop", "fails")
    expect(code).toBe(1)
    expect(await until(() => !existsSync(box))).toBe(true)
  })

  test("under --keep has its processes stopped and its files kept", async () => {
    const { asked, box } = await stopped("keep", "blocks")
    expect(await until(() => asked() === 2)).toBe(true)
    expect(await until(() => !existsSync(`${box}-clean.log`))).toBe(true)
    expect(readdirSync(box)).toEqual([MARKER])
  })

  test.each(["drop", "keep"] as const)(
    "that ended by itself under %s gets no second clean",
    async (keep) => {
      const { asked, box, code } = await stopped(keep, "ends")
      expect(code).toBe(0)
      await Bun.sleep(2_500)
      expect(asked()).toBe(2)
      expect(existsSync(box)).toBe(keep === "keep")
      expect(existsSync(`${box}-clean.log`)).toBe(false)
    },
  )

  test("a clean that cannot remove the box keeps its log", () => {
    const box = makeBox(SHA, parent)
    rmSync(join(box, MARKER))
    writeFileSync(`${box}-clean.log`, "")
    const said = spyOn(console, "error").mockImplementation(() => {})
    try {
      endBox(box, false)
    } finally {
      said.mockRestore()
    }
    expect(existsSync(box)).toBe(true)
    expect(existsSync(`${box}-clean.log`)).toBe(true)
  })

  test("--clean ends with 1 and its reason on a box it refuses, and with 0 once the box is gone", () => {
    const box = makeBox(SHA, parent)
    const bin = `${box}-bin`
    mkdirSync(bin)
    for (const name of ["agent-browser", "docker"]) {
      writeFileSync(join(bin, name), "#!/bin/sh\n")
      chmodSync(join(bin, name), 0o755)
    }
    const cli = join(import.meta.dir, "../../../../../packages/scripts/src/new-user-gate/cli.ts")
    const env = scratchEnv(join(parent, "home"), { PATH: `${bin}:${process.env.PATH}` })
    const cleaned = () => {
      const { exitCode, stderr } = Bun.spawnSync([process.execPath, cli, "--clean", box], { env })
      return [exitCode, stderr.toString()]
    }
    rmSync(join(box, MARKER))
    expect(cleaned()).toEqual([1, `gate: ${box} has no ${MARKER} marker\n`])
    writeFileSync(join(box, MARKER), "")
    expect(cleaned()).toEqual([0, ""])
    expect(existsSync(box)).toBe(false)
  })

  test("a clean stops the supervisor its pid file names only while that runs from the box", async () => {
    const box = makeBox(SHA, parent)
    const home = join(box, "h")
    const ops = join(home, ".playground", "ops")
    mkdirSync(ops, { recursive: true })
    writeFileSync(join(home, "run.sh"), "sleep 20 & wait\n")
    const other = Bun.spawn(["sleep", "20"])
    const own = Bun.spawn(["sh", join(home, "run.sh")])
    try {
      writeFileSync(join(ops, "ops-dashboard.pid"), `${other.pid}\n`)
      stopBox(box, home, "true", "true")
      writeFileSync(join(ops, "ops-dashboard.pid"), `${own.pid}\n`)
      stopBox(box, home, "true", "true")
      expect(await own.exited).toBe(143)
      expect(other.exitCode ?? other.signalCode).toBeNull()
    } finally {
      other.kill("SIGKILL")
      own.kill("SIGKILL")
    }
  })

  test("a run that finds the box's port held says so and makes no box, and one that finds it free makes its own", async () => {
    const said = spyOn(console, "error").mockImplementation(() => {})
    const held = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } })
    const { port } = held
    const made: string[] = []
    const make = () => {
      made.push(makeBox(SHA, parent))
      return made.at(-1)!
    }
    try {
      expect(await startBox(make, () => ({ home: "h" }), false, port)).toBeNull()
      expect(made).toEqual([])
      expect(String(said.mock.calls[0]?.[0])).toContain(`port ${port}, the box's own, is held`)
      expect(String(said.mock.calls[0]?.[0])).toContain("--clean <box>")
      held.stop(true)
      const got = await startBox(make, () => ({ home: "h" }), false, port)
      expect(got).toEqual({ box: made[0]!, home: "h" })
    } finally {
      held.stop(true)
      said.mockRestore()
    }
  })

  test("a clean of a box that recorded no proxy leaves the port's holder alone", () => {
    const box = makeBox(SHA, parent)
    const bin = join(box, "bin")
    mkdirSync(bin)
    for (const name of ["docker", "portless"]) {
      writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> '${box}.calls'\n`)
      chmodSync(join(bin, name), 0o755)
    }
    clean(box, join(box, "h"), join(bin, "portless"), join(bin, "docker"))
    expect(readFileSync(`${box}.calls`, "utf8")).not.toContain("portless")
  })
})

// An older checkout's gate once ran a box with no live.container seed, which reused the live dashboard's database (#2826).
describe("the box's own docker, in the gate", () => {
  test("step 2 fails on any call the box's docker refused, naming each, and passes a log with none", () => {
    const calls =
      "docker ps\ndocker refused inspect playground-dashboard-db-sY08\ndocker refused volume: not a call the box makes\n"
    expect(dockerRefusal(calls)).toBe(
      "the box's docker refused inspect playground-dashboard-db-sY08; volume: not a call the box makes, a container or call the box did not make",
    )
    expect(dockerRefusal("docker ps\ndocker run\n")).toBeNull()
    expect(dockerRefusal("")).toBeNull()
  })

  test("refuses a checkout whose gate code is not the sha's, naming the detached worktree run, and passes one that is", () => {
    const sha = "647bbfe931cab96aa71eca1bb15b01a26ae3cf69"
    expect(gateDrift(0, sha)).toBeNull()
    const said = gateDrift(1, sha)!
    expect(said).toContain("differs from 647bbfe's")
    expect(said).toContain("git worktree add --detach <dir> 647bbfe")
    expect(said).toContain("bun run --cwd <dir> gate:new-user 647bbfe --slot <your name>")
  })

  test("a --keep run's end stops the box's proxy and containers, keeps its files and frees the gate lock, so the next gate takes it with no wait (#3612)", async () => {
    const parent = realpathSync(mkdtempSync(join(tmpdir(), "gate-keep-")))
    const box = makeBox("647bbfe931cab96aa71eca1bb15b01a26ae3cf69", parent)
    const data = join(parent, "data")
    const bin = join(parent, "bin")
    const log = join(parent, "calls")
    mkdirSync(bin)
    mkdirSync(join(box, "h", ".portless"), { recursive: true })
    writeFileSync(join(box, "h", ".portless", "proxy.pid"), "4194999")
    writeFileSync(join(box, "calls.log"), "claude --session x\n")
    writeFileSync(
      join(bin, "docker"),
      `#!/bin/sh\necho "docker $*" >> '${log}'\ncase "$*" in *"label=playground-gate-box=${basename(box)}"*) echo ${basename(box)}-db-Ab12 ;; esac\nexit 0\n`,
    )
    writeFileSync(join(bin, "portless"), `#!/bin/sh\necho "portless $*" >> '${log}'\nexit 0\n`)
    chmodSync(join(bin, "docker"), 0o755)
    chmodSync(join(bin, "portless"), 0o755)
    try {
      // the run as main ends it under --keep: its processes stopped and its files kept, inside the lock
      const code = await withGateLock(data, async () => {
        stopBox(box, join(box, "h"), join(bin, "portless"), join(bin, "docker"))
        return 0
      })
      expect(code).toBe(0)
      const said = readFileSync(log, "utf8")
      expect(said).toContain("portless proxy stop -p 14155")
      expect(said).toContain(`docker rm -fv ${basename(box)}-db-Ab12`)
      expect(readFileSync(join(box, "calls.log"), "utf8")).toBe("claude --session x\n")
      expect(existsSync(join(data, GATE_LOCK))).toBe(false)
      let sleeps = 0
      const next = await withGateLock(data, async () => 0, {
        sleep: async () => {
          sleeps++
        },
      })
      expect(next).toBe(0)
      expect(sleeps).toBe(0)
    } finally {
      rmSync(parent, { force: true, recursive: true })
    }
  })

  test("clean removes every container carrying the box's label", () => {
    const parent = realpathSync(mkdtempSync(join(tmpdir(), "gate-clean-")))
    const box = makeBox("647bbfe931cab96aa71eca1bb15b01a26ae3cf69", parent)
    const bin = join(parent, "bin")
    const log = join(parent, "docker-calls")
    mkdirSync(bin)
    writeFileSync(
      join(bin, "docker"),
      `#!/bin/sh\necho "$*" >> '${log}'\ncase "$*" in *"label=playground-gate-box=${basename(box)}"*) echo ${basename(box)}-db-Ab12 ;; esac\nexit 0\n`,
    )
    writeFileSync(join(bin, "portless"), "#!/bin/sh\nexit 0\n")
    chmodSync(join(bin, "docker"), 0o755)
    chmodSync(join(bin, "portless"), 0o755)
    try {
      clean(box, join(box, "h"), join(bin, "portless"), join(bin, "docker"))
      const said = readFileSync(log, "utf8")
      expect(said).toContain(
        `ps -a --filter label=playground-gate-box=${basename(box)} --format {{.Names}}`,
      )
      expect(said).toContain(`rm -fv ${basename(box)}-db-Ab12`)
      expect(existsSync(box)).toBe(false)
    } finally {
      rmSync(parent, { force: true, recursive: true })
    }
  })
})
