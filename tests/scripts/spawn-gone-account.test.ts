import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"

import { execLine, herdrPin, lw, root, spawn, transcript, usage } from "./spawn-fake"

// Every case runs spawn.sh, which starts fake processes and waits on them; one took 19.9s on the loaded runner box, so each gets twice that.
setDefaultTimeout(60_000)

// An account the factory no longer holds is one `playground accounts list` no longer lists, a usage.accounts Claude row; a session started, resumed or restored on it fails at sign-in.
describe("an --account usage.accounts no longer lists", () => {
  const sid = "aaaaaaaa-0000-4000-8000-0000000000a1"
  const env = {
    // the held account is a second login with its own fresh reading, which the ops tick's other-logins beat writes
    SETTINGS_JSON: JSON.stringify({ "usage.accounts": [{ email: "spare@example.com" }] }),
    SPARE_USAGE_JSON: JSON.stringify(usage({ account: "spare@example.com" })),
  }
  const recorded = (home: string) => {
    herdrPin()(home)
    for (const dir of ["resume", "runtimes", "backends"])
      mkdirSync(lw(home, dir), { recursive: true })
    writeFileSync(
      lw(home, "resume", "worker-a.sh"),
      `#!/bin/bash\n# account: gone@example.com\nexec /x/scripts/spawn.sh resume worker-a ${root} ${sid} --account gone@example.com --model claude-sonnet-5-5\n`,
    )
    writeFileSync(lw(home, "runtimes", "worker-a"), "herdr\n")
    writeFileSync(lw(home, "backends", "worker-a"), "claude\n")
    transcript(home, sid)
  }
  const refusal =
    "--account gone@example.com is not an account the factory holds: playground accounts list lists spare@example.com"

  test("a start on it is refused by name, before any pane opens", async () => {
    const r = await spawn(
      ["worker", "worker-brave-otter", "b.md", "--account", "gone@example.com"],
      [],
      env,
    )
    expect(r.code).toBe(1)
    expect(r.err).toContain(refusal)
    expect(r.roster).toBeUndefined()
  })

  test("a start on a listed account still starts", async () => {
    const r = await spawn(
      ["worker", "worker-brave-otter", "b.md", "--account", "spare@example.com"],
      [],
      env,
    )
    expect(r.code, r.err).toBe(0)
  })

  test("a resume on it is refused by name", async () => {
    const r = await spawn(
      ["resume", "worker-a", root, sid, "--account", "gone@example.com"],
      [],
      env,
      undefined,
      undefined,
      recorded,
    )
    expect(r.code).toBe(1)
    expect(r.err).toContain(refusal)
  })

  test("restore resumes a record naming it on a held account, picked as a start picks", async () => {
    const r = await spawn(["restore"], [], env, undefined, undefined, recorded)
    expect(r.out).toBe("restored worker-a\n")
    expect(r.code).toBe(0)
    const launch = readFileSync(lw(r.home, "launch", "worker-a.sh"), "utf8")
    expect(launch).toContain("spare@example.com")
    expect(launch).not.toContain("gone@example.com")
    expect(execLine(r, "worker-a")).not.toContain("gone@example.com")
  })

  // a lead names this machine's own login to steer a start onto it (playbook's SPAWN.md, --account), listed or not
  const own = {
    ...env,
    CLAUDE_JSON: JSON.stringify({ oauthAccount: { emailAddress: "own@example.com" } }),
    USAGE_JSON: JSON.stringify(usage({ account: "own@example.com" })),
  }

  test("a start naming this machine's own login, which usage.accounts does not list, still starts", async () => {
    const r = await spawn(
      ["worker", "worker-brave-otter", "b.md", "--account", "own@example.com"],
      [],
      own,
    )
    expect(r.code, r.err).toBe(0)
  })

  test("restore keeps a record's --account naming this machine's own login", async () => {
    const r = await spawn(["restore"], [], own, undefined, undefined, (home) => {
      recorded(home)
      writeFileSync(
        lw(home, "resume", "worker-a.sh"),
        `#!/bin/bash\nexec /x/scripts/spawn.sh resume worker-a ${root} ${sid} --account own@example.com\n`,
      )
    })
    expect(r.out).toBe("restored worker-a\n")
    expect(execLine(r, "worker-a")).toContain("--account own@example.com")
  })
})
