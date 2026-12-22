import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import {
  bin,
  BRIEF_TEXT,
  capacityLog,
  herdrPin,
  launchOf,
  lw,
  placing,
  scratch,
  script,
  spawn,
  TRUSTED,
} from "./spawn-fake"

// Every case runs spawn.sh twice over, here and as the peer, each starting fake processes and waiting on them.
setDefaultTimeout(60_000)

// A stand-in ssh ahead of spawn-fake's bin: it logs every call's words, keeps the brief copy's stdin, and runs a line naming the main checkout's spawn.sh in bash as the peer's shell would, the peer being this run's own home with this checkout's spawn.sh at the main checkout's path; FAKE_SSH_FAIL fails every call as an unreachable host does. The swap reads its words from variables, since macOS's bash 3.2 finds no match for a quoted path, and the line would run the main checkout's spawn.sh in place of this one's.
const sshBin = join(scratch, "ssh-bin")
mkdirSync(sshBin, { recursive: true })
writeFileSync(
  join(sshBin, "ssh"),
  `#!/bin/bash
printf '%s\\037' "$@" >> "$HOME/ssh.calls"; echo >> "$HOME/ssh.calls"
[ -z "$FAKE_SSH_FAIL" ] || { echo "ssh: connect to host spark-bravo port 22: Connection refused" >&2; exit 255; }
line=\${!#}
case "$line" in
  *"${TRUSTED[0]}/scripts/spawn.sh "*) from="${TRUSTED[0]}/scripts/spawn.sh" to="bash ${script}"; exec bash -c "\${line//$from/$to}" ;;
esac
cat > "$HOME/ssh.stdin"
`,
)
chmodSync(join(sshBin, "ssh"), 0o755)

const farPath = { PATH: `${sshBin}:${bin}:${process.env.PATH}` }
const HOST = "pride@spark-bravo"
const NAME = "k7pq2m-worker"
const key = (home: string) => writeFileSync(join(home, "key"), "fake key\n")
const ssh = ["--ssh", HOST, "--key", "{home}/key"]
const sshCalls = (home: string) =>
  existsSync(join(home, "ssh.calls"))
    ? readFileSync(join(home, "ssh.calls"), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => l.split("\x1f").slice(0, -1))
    : []
const opts = (home: string) => [
  "-i",
  join(home, "key"),
  "-o",
  "IdentitiesOnly=yes",
  "-o",
  "BatchMode=yes",
  HOST,
]
const peerHandle = (home: string) => lw(home, "peers", NAME)
const machineRows = (r: { rosterLog?: string[] }) =>
  (r.rosterLog ?? []).filter((l) => l.includes(`machine=${HOST}`))

describe("a worker start with --ssh runs on the peer through the peer's own spawn.sh", () => {
  test("it copies the brief, then the peer's spawn.sh gates the start, opens the pane on its herdr and reports by playground send", async () => {
    const r = await spawn(
      ["worker", NAME, "b.md", "--reports-to", "builder", ...ssh],
      [],
      farPath,
      undefined,
      undefined,
      key,
    )
    expect(r.err).toBe("")
    expect(r.code).toBe(0)
    const calls = sshCalls(r.home)
    expect(calls).toHaveLength(2)
    // the brief's copy, into the peer's own data folder under the same name
    expect(calls[0]?.slice(0, -1)).toEqual(opts(r.home))
    expect(calls[0]?.at(-1)).toContain('d="${PLAYGROUND_DATA_DIR:-$HOME/.playground}"')
    expect(calls[0]?.at(-1)).toContain('cat > "$d/b.md"')
    expect(readFileSync(join(r.home, "ssh.stdin"), "utf8")).toBe(`${BRIEF_TEXT}\nClass: opus\n`)
    // the start, by the peer's spawn.sh at the main checkout's path, with every word but --ssh and --key
    expect(calls[1]?.slice(0, -1)).toEqual(opts(r.home))
    const line = calls[1]?.at(-1) ?? ""
    expect(line).toContain('PATH="$HOME/.bun/bin:$PATH"')
    expect(line).toContain("PLAYGROUND_FROM_PEER=1")
    expect(line).toContain(`${TRUSTED[0]}/scripts/spawn.sh worker ${NAME} b.md`)
    expect(line).toContain("--reports-to builder")
    expect(line).not.toContain("--ssh")
    expect(line).not.toContain("--key")
    // the peer's gate ran, reading its own run-slot room, and its herdr opened the pane
    expect(capacityLog(r)).toEqual([expect.objectContaining({ session: NAME, verdict: "pass" })])
    expect(placing(r).some((c) => c[0] === "workspace" && c[1] === "create")).toBe(true)
    expect(placing(r).some((c) => c[0] === "pane" && c[1] === "run")).toBe(true)
    // SendMessage reaches no other machine, so the worker reports through the outbox
    expect(launchOf(r)).toContain("Report to builder with: playground send builder <your text>")
    expect(launchOf(r)).toContain(`playground alerts-wait ${NAME}`)
    // this machine's row names the peer, and the handle close and read use is kept
    expect(machineRows(r)).toHaveLength(1)
    expect(machineRows(r)[0]).toContain("reportsTo=builder")
    expect(machineRows(r)[0]).toContain("kind=worker")
    expect(readFileSync(peerHandle(r.home), "utf8")).toBe(`${HOST} ${join(r.home, "key")}\n`)
  })

  test("with no --reports-to, the peer's worker reports to this machine's manager, named on the start", async () => {
    const r = await spawn(["worker", NAME, "b.md", ...ssh], [], farPath, undefined, undefined, key)
    expect(r.code).toBe(0)
    const line = sshCalls(r.home)[1]?.at(-1) ?? ""
    const to = / --reports-to ([a-z0-9-]+)/.exec(line)?.[1]
    expect(to).toBeDefined()
    expect(machineRows(r)[0]).toContain(`reportsTo=${to}`)
  })

  test("--check runs the peer's checks, and writes no row or handle here", async () => {
    const r = await spawn(
      ["worker", NAME, "b.md", "--check", ...ssh],
      [],
      farPath,
      undefined,
      undefined,
      key,
    )
    expect(r.code).toBe(0)
    expect(r.out).toContain(`ok: ${NAME} can start`)
    expect(sshCalls(r.home)[1]?.at(-1)).toContain(" --check")
    expect(placing(r)).toEqual([])
    expect(machineRows(r)).toEqual([])
    expect(existsSync(peerHandle(r.home))).toBe(false)
  })
})

describe("a peer that refuses the start stops it here, naming the peer's words", () => {
  const atCap = {
    FAKE_CPU_IDLE: "80",
    ROSTER_JSON: JSON.stringify({
      agents: [
        { name: "b9dqhp-worker", role: "worker", status: "working", task: "t" },
        { name: "c4xw7n-worker", role: "worker", status: "working", task: "t" },
      ],
    }),
    SETTINGS_JSON: JSON.stringify({ "gates.sessionCap": 2 }),
  }

  test("a peer over its session cap refuses, and no pane, row or handle is made", async () => {
    const r = await spawn(
      ["worker", NAME, "b.md", ...ssh],
      [],
      { ...farPath, ...atCap },
      undefined,
      undefined,
      key,
    )
    expect(r.code).not.toBe(0)
    expect(r.err).toContain("the sessions gate holds it")
    expect(r.err).toContain(`${HOST}'s spawn.sh refused the start`)
    expect(capacityLog(r)).toEqual([
      expect.objectContaining({ gate: "sessions", session: NAME, verdict: "refused" }),
    ])
    expect(placing(r)).toEqual([])
    expect(machineRows(r)).toEqual([])
    expect(existsSync(peerHandle(r.home))).toBe(false)
  })

  test("an --in the peer lacks is the peer's to refuse, and this machine does not read it", async () => {
    const r = await spawn(
      ["worker", NAME, "b.md", "--in", "{home}/code/factory/.claude/worktrees/gone", ...ssh],
      [],
      farPath,
      undefined,
      undefined,
      key,
    )
    expect(r.code).not.toBe(0)
    expect(sshCalls(r.home)).toHaveLength(2)
    expect(sshCalls(r.home)[1]?.at(-1)).toContain(
      "--in {home}/code/factory/.claude/worktrees/gone".replace("{home}", r.home),
    )
    expect(r.err).toContain("--in names no folder")
    expect(r.err).toContain(`${HOST}'s spawn.sh refused the start`)
    expect(machineRows(r)).toEqual([])
  })

  test("a peer ssh cannot reach refuses, naming ssh's words", async () => {
    const r = await spawn(
      ["worker", NAME, "b.md", ...ssh],
      [],
      { ...farPath, FAKE_SSH_FAIL: "1" },
      undefined,
      undefined,
      key,
    )
    expect(r.code).not.toBe(0)
    expect(r.err).toContain("Connection refused")
    expect(placing(r)).toEqual([])
    expect(machineRows(r)).toEqual([])
  })
})

describe("an exclusive cpu lease on the --ssh machine keeps a start off it (PG-4075)", () => {
  const lease = (resource: string) => (home: string) => {
    key(home)
    mkdirSync(lw(home, "ops"), { recursive: true })
    writeFileSync(
      lw(home, "ops", "leases.json"),
      JSON.stringify([
        {
          from: new Date(Date.now() - 60_000).toISOString(),
          holder: "model-eval:a-model",
          mode: "exclusive",
          reason: "a model-eval run",
          resource,
          until: new Date(Date.now() + 3_600_000).toISOString(),
        },
      ]),
    )
  }

  test("a held cpu refuses the start, naming the holder, until and machine, and no ssh call is made", async () => {
    const r = await spawn(
      ["worker", NAME, "b.md", ...ssh],
      [],
      farPath,
      undefined,
      undefined,
      lease("cpu:spark-bravo"),
    )
    expect(r.code).not.toBe(0)
    expect(r.err).toContain(
      `spawn.sh refuses ${NAME}: model-eval:a-model holds spark-bravo's cpu until`,
    )
    expect(sshCalls(r.home)).toEqual([])
    expect(machineRows(r)).toEqual([])
  })

  test("a night's gpu and model leases leave the start going", async () => {
    const r = await spawn(
      ["worker", NAME, "b.md", ...ssh],
      [],
      farPath,
      undefined,
      undefined,
      lease("gpu:spark-bravo"),
    )
    expect(r.code).toBe(0)
    expect(sshCalls(r.home).length).toBeGreaterThan(0)
  })
})

describe("close and read of a peer worker go to the peer's spawn.sh, by the handle the start kept", () => {
  // the peer's pane under the worker's label, its record and pin, which the peer's spawn.sh wrote at the start, and this machine's handle
  const started = (home: string) => {
    key(home)
    herdrPin()(home)
    mkdirSync(lw(home, "runtimes"), { recursive: true })
    mkdirSync(lw(home, "resume"), { recursive: true })
    mkdirSync(lw(home, "peers"), { recursive: true })
    writeFileSync(lw(home, "runtimes", NAME), "herdr\n")
    writeFileSync(
      lw(home, "resume", `${NAME}.sh`),
      `#!/bin/bash\n# server: playground\nexec ${TRUSTED[0]}/scripts/spawn.sh resume ${NAME} /x x\n`,
    )
    writeFileSync(lw(home, "peers", NAME), `${HOST} ${join(home, "key")}\n`)
    writeFileSync(
      join(home, "herdr.panes"),
      JSON.stringify({
        result: {
          panes: [
            { label: NAME, pane_id: "w2:p3", workspace_id: "w2" },
            { label: "other-worker", pane_id: "w2:p4", workspace_id: "w2" },
          ],
        },
      }),
    )
  }

  test("close runs the peer's spawn.sh close by name, which closes the labelled pane, then ends this machine's row", async () => {
    const r = await spawn(["close", NAME], [], farPath, undefined, undefined, started)
    expect(r.code).toBe(0)
    const calls = sshCalls(r.home)
    expect(calls).toHaveLength(1)
    expect(calls[0]?.slice(0, -1)).toEqual(opts(r.home))
    expect(calls[0]?.at(-1)).toContain(`${TRUSTED[0]}/scripts/spawn.sh close ${NAME}`)
    expect(placing(r).filter((c) => c[1] === "close")).toEqual([["pane", "close", "w2:p3"]])
    expect(r.out).toContain(`closed ${NAME} (pane w2:p3 on playground)`)
    // the peer's row, then this machine's, and the handle goes with it
    expect(r.rosterLog).toEqual([`set ${NAME} status=ended`, `set ${NAME} status=ended`])
    expect(existsSync(peerHandle(r.home))).toBe(false)
  })

  test("a worker whose pane the peer already closed ends here too, with its handle", async () => {
    const r = await spawn(["close", NAME], [], farPath, undefined, undefined, (home) => {
      started(home)
      writeFileSync(join(home, "herdr.panes"), JSON.stringify({ result: { panes: [] } }))
    })
    expect(r.code).toBe(0)
    expect(r.err).toContain(`no pane on the herdr server playground carries the label ${NAME}`)
    expect(r.out).toContain(`${NAME} has no pane on ${HOST}, so it has ended there`)
    expect(placing(r).filter((c) => c[1] === "close")).toEqual([])
    expect(r.rosterLog).toEqual([`set ${NAME} status=ended`])
    expect(existsSync(peerHandle(r.home))).toBe(false)
  })

  test.each([["with its pane"], ["whose pane the peer already closed"]])(
    "a parked peer worker %s keeps its row parked",
    async (pane) => {
      const r = await spawn(
        ["close", NAME],
        [],
        {
          ...farPath,
          ROSTER_JSON: JSON.stringify({
            agents: [{ hold: "#12", kind: "worker", name: NAME, status: "parked", task: "t" }],
          }),
        },
        undefined,
        undefined,
        (home) => {
          started(home)
          if (pane !== "with its pane")
            writeFileSync(join(home, "herdr.panes"), JSON.stringify({ result: { panes: [] } }))
        },
      )
      expect(r.code).toBe(0)
      expect(existsSync(peerHandle(r.home))).toBe(false)
      expect(r.rosterLog ?? []).toEqual([])
    },
  )

  test("a close ssh cannot carry is refused, and this machine's row stays as it is", async () => {
    const r = await spawn(
      ["close", NAME],
      [],
      { ...farPath, FAKE_SSH_FAIL: "1" },
      undefined,
      undefined,
      started,
    )
    expect(r.code).not.toBe(0)
    expect(r.err).toContain("Connection refused")
    expect(placing(r).filter((c) => c[1] === "close")).toEqual([])
    expect(r.rosterLog).toBeUndefined()
    expect(existsSync(peerHandle(r.home))).toBe(true)
  })

  test("read prints the peer's pane, by the peer's spawn.sh read", async () => {
    const r = await spawn(
      ["read", NAME],
      [],
      { ...farPath, FAKE_PANE_TEXT: "worker on bravo, idle" },
      undefined,
      undefined,
      started,
    )
    expect(r.code).toBe(0)
    expect(r.out).toBe("worker on bravo, idle\n")
    expect(sshCalls(r.home)[0]?.at(-1)).toContain(`${TRUSTED[0]}/scripts/spawn.sh read ${NAME}`)
  })
})
