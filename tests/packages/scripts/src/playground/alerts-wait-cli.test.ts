import { afterAll, afterEach, describe, expect, test } from "bun:test"
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { alive } from "../../../../../packages/scripts/src/playground/probe"
import { waiterPidPath } from "../../../../../packages/scripts/src/stuck-alert"

const root = mkdtempSync(join(tmpdir(), "alerts-wait-cli-"))
afterAll(() => rmSync(root, { force: true, recursive: true }))
import { scratchEnv } from "../../../../scratch-env"

const cli = join(import.meta.dir, "../../../../../packages/scripts/src/playground/cli.ts")

const children: ReturnType<typeof Bun.spawn>[] = []
afterEach(() => {
  for (const child of children.splice(0)) child.kill()
})

const run = (data: string, ...words: string[]) => {
  const child = Bun.spawn([process.execPath, "--no-env-file", cli, "alerts-wait", ...words], {
    env: scratchEnv(root, { PLAYGROUND_DATA_DIR: data }),
    stderr: "pipe",
    stdout: "pipe",
  })
  children.push(child)
  return child
}

const line = (to: string, text: string) =>
  `${JSON.stringify({ at: new Date().toISOString().replace(/\.\d+Z$/, "Z"), job: "tick", text, to })}\n`

describe("the playground alerts-wait command with --quiet (PG-4173)", () => {
  test("a pattern that matches a due-ship line is refused, naming the line, and nothing waits", async () => {
    const child = run(join(root, "a"), "probe-ops", "--quiet", "is due to ship")
    expect(await child.exited).toBe(2)
    const err = await new Response(child.stderr).text()
    expect(err).toContain("would silence a line a manager must act on")
    expect(err).toContain("is due to ship")
  })

  test("a quiet line goes to the batch log and the command waits on, then a must-wake line prints", async () => {
    const data = join(root, "b")
    const outbox = join(data, "ops", "outbox")
    mkdirSync(outbox, { recursive: true })
    appendFileSync(join(outbox, "ops-tick.jsonl"), "")
    mkdirSync(join(outbox, "alerts-wait"), { recursive: true })
    writeFileSync(join(outbox, "alerts-wait", "probe-ops"), "{}")
    const child = run(data, "probe-ops", "--quiet", "carried")
    appendFileSync(join(outbox, "ops-tick.jsonl"), line("probe-ops", "a cleanup carried"))
    appendFileSync(
      join(outbox, "ops-tick.jsonl"),
      line("probe-ops", "#7 is due to ship: 3 merges; ship it by the release skill"),
    )
    expect(await child.exited).toBe(0)
    const out = await new Response(child.stdout).text()
    expect(out).toContain("#7 is due to ship")
    expect(out).not.toContain("carried")
    expect(readFileSync(join(data, "ops", "log", "alerts-quiet.log"), "utf8")).toContain(
      "a cleanup carried",
    )
  }, 15_000)
})

describe("a waiter ends with the session that started it (PG-4194)", () => {
  // A stand-in session: it starts the command in a shell of its own, as a session's background task runs, and ends once its stdin closes.
  const SESSION = `Bun.spawn(["sh", "-c", process.env.COMMAND], { detached: true, stderr: "ignore", stdin: "ignore", stdout: "ignore" }); await Bun.stdin.text(); process.exit(0)`
  const start = async (
    at: string,
    shell: (command: string) => string,
    { name = "probe-ops", outFile = "out" } = {},
  ) => {
    const data = join(root, at)
    const outbox = join(data, "ops", "outbox")
    const queue = join(outbox, "ops-tick.jsonl")
    const out = join(data, outFile)
    mkdirSync(outbox, { recursive: true })
    appendFileSync(queue, "")
    // the installed command is a link named playground to cli.ts, whose first line finds bun on PATH
    const bin = join(data, "bin")
    mkdirSync(bin, { recursive: true })
    if (!existsSync(join(bin, "playground"))) symlinkSync(cli, join(bin, "playground"))
    const command = `playground alerts-wait ${name} > "${out}"`
    const pidFile = waiterPidPath(outbox, name)
    const held = () => (existsSync(pidFile) ? readFileSync(pidFile, "utf8") : "")
    const before = held()
    const session = Bun.spawn([process.execPath, "--no-env-file", "-e", SESSION], {
      env: {
        ...scratchEnv(root, { PLAYGROUND_DATA_DIR: data }),
        COMMAND: shell(command),
        PATH: [bin, dirname(process.execPath), process.env.PATH].join(":"),
      },
      stdin: "pipe",
    })
    children.push(session)
    while (!held() || held() === before) await Bun.sleep(5)
    const pid = Number(held())
    const gone = async (turns = 50) => {
      for (let i = 0; i < turns && alive(pid); i++) await Bun.sleep(100)
      return !alive(pid)
    }
    return {
      data,
      end: async () => {
        await session.stdin.end()
        await session.exited
      },
      gone,
      out,
      pid,
      pidFile,
      queue,
      // a waiter still up takes this line, prints it and exits, so no test leaves one behind
      stop: async () => {
        appendFileSync(queue, line(name, "the test is over"))
        await gone()
      },
    }
  }

  for (const [at, how, shell] of [
    [
      "wrapped",
      "whose shell outlives the session",
      (c: string) => `${c}; code=$?; cd "$PLAYGROUND_DATA_DIR"; echo $code > part; mv part code`,
    ],
    ["direct", "that runs straight under the session", (c: string) => `exec ${c}`],
  ] as const)
    test(`one ${how} exits with nothing printed, its pid file gone`, async () => {
      const waiter = await start(at, shell)
      try {
        await waiter.end()
        expect(await waiter.gone()).toBe(true)
        expect(existsSync(waiter.pidFile)).toBe(false)
        expect(readFileSync(waiter.out, "utf8")).toBe("")
        if (at === "wrapped") {
          const code = join(waiter.data, "code")
          // the shell writes it after the waiter has gone
          while (!existsSync(code)) await Bun.sleep(5)
          expect(readFileSync(code, "utf8").trim()).toBe("3")
        }
      } finally {
        await waiter.stop()
      }
    }, 20_000)

  test("one whose shell ends while the session stays takes no line, since nobody reads it", async () => {
    const waiter = await start(
      "shell-gone",
      (c) => `${c} & until [ -e "$PLAYGROUND_DATA_DIR/go" ]; do sleep 0.1; done`,
    )
    try {
      writeFileSync(join(waiter.data, "go"), "")
      expect(await waiter.gone()).toBe(true)
      expect(readFileSync(waiter.out, "utf8")).toBe("")
    } finally {
      await waiter.stop()
      await waiter.end()
    }
  }, 20_000)

  test("a closed checker's watch goes though the checker is back under its name, whose own watch stays and prints the next line", async () => {
    const name = "probe-reviewer"
    const shell = (c: string) => `${c}; true`
    const old = await start("resumed", shell, { name, outFile: "old" })
    const back = await start("resumed", shell, { name, outFile: "back" })
    try {
      await old.end()
      expect(await old.gone()).toBe(true)
      expect(readFileSync(back.pidFile, "utf8")).toBe(String(back.pid))
      expect(await back.gone(5)).toBe(false)
      appendFileSync(back.queue, line(name, "round 2 is up"))
      expect(await back.gone()).toBe(true)
      expect(readFileSync(back.out, "utf8")).toContain("round 2 is up")
      expect(readFileSync(old.out, "utf8")).toBe("")
    } finally {
      await old.stop()
      await back.stop()
      await old.end()
      await back.end()
    }
  }, 20_000)

  test("one whose session stays waits on, and prints the next line", async () => {
    const waiter = await start("stays", (c) => `${c}; true`)
    try {
      expect(await waiter.gone(25)).toBe(false)
      appendFileSync(waiter.queue, line("probe-ops", "x-worker is stuck"))
      expect(await waiter.gone()).toBe(true)
      expect(readFileSync(waiter.out, "utf8")).toContain("x-worker is stuck")
    } finally {
      await waiter.stop()
      await waiter.end()
    }
  }, 20_000)
})
