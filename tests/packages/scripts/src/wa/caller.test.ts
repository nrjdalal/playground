import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { serve, socketPath } from "../../../../../packages/scripts/src/ops-wa/server"
import { notDispatcher, notReader } from "../../../../../packages/scripts/src/wa/caller"

const CLI = join(import.meta.dir, "../../../../../packages/scripts/src/wa/cli.ts")
const ID = "11111111-1111-4111-8111-111111111111"
const REFUSED = "--group is for the dispatcher's session alone"
const READERS = "the list of groups is for Ops' and the dispatcher's sessions alone"
const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { force: true, recursive: true })
})

// A data folder whose roster seats Alpha and Beta as the two dispatchers and Gamma as Ops beside a worker, and a config folder whose registry names the session of pid 300.
const machine = (name: string) => {
  const data = mkdtempSync("/tmp/wa-caller-")
  dirs.push(data)
  const config = join(data, "config")
  mkdirSync(join(config, "sessions"), { recursive: true })
  mkdirSync(join(data, "whatsapp"), { mode: 0o700 })
  writeFileSync(
    join(config, "sessions", "300.json"),
    JSON.stringify({ name, pid: 300, sessionId: ID }),
  )
  writeFileSync(
    join(data, "roster.json"),
    JSON.stringify({
      agents: [
        { kind: "dispatcher", name: "alpha", role: "dispatcher", status: "working" },
        { kind: "dispatcher", name: "beta", role: "dispatcher", slot: 2, status: "working" },
        { kind: "ops", name: "gamma", role: "ops", status: "working" },
        { kind: "worker", name: "a1b2c3-worker", role: "worker", status: "working" },
      ],
    }),
  )
  const procs = (pid: number) =>
    ({
      100: { comm: "/bin/zsh", env: {}, ppid: 300 },
      300: { comm: "/opt/claude", env: { CLAUDE_CONFIG_DIR: config }, ppid: 1 },
    })[pid]
  return { config, data, procs }
}

describe("who may use --group (PG-4810)", () => {
  test("the session in the dispatcher's seat passes", async () => {
    const m = machine("alpha")
    expect(await notDispatcher(m.data, 100, m.procs)).toBeUndefined()
  })

  test("the session in the second dispatcher's seat passes", async () => {
    const m = machine("beta")
    expect(await notDispatcher(m.data, 100, m.procs)).toBeUndefined()
  })

  test("any other session is refused, Ops' too", async () => {
    for (const name of ["a1b2c3-worker", "gamma"]) {
      const m = machine(name)
      expect(await notDispatcher(m.data, 100, m.procs)).toBe(REFUSED)
    }
  })

  test("Ops and the dispatchers alone list the groups, each by the registry's name (PG-4833)", async () => {
    for (const name of ["alpha", "beta", "gamma"]) {
      const m = machine(name)
      expect(await notReader(m.data, 100, m.procs)).toBeUndefined()
      expect(await notReader(m.data, 100, () => undefined)).toBe(READERS)
    }
    const m = machine("a1b2c3-worker")
    expect(await notReader(m.data, 100, m.procs)).toBe(READERS)
  })

  test("a call with no Claude process above it, or one the registry does not name, is refused", async () => {
    const m = machine("alpha")
    expect(await notDispatcher(m.data, 100, () => undefined)).toBe(REFUSED)
    rmSync(join(m.config, "sessions", "300.json"))
    expect(await notDispatcher(m.data, 100, m.procs)).toBe(REFUSED)
  })

  test.each(["dispatcher", "dispatcher-2"])(
    "with no live entry in a seat, or no roster, %s is refused",
    async (name) => {
      const m = machine(name)
      writeFileSync(join(m.data, "roster.json"), '{"agents":[]}')
      expect(await notDispatcher(m.data, 100, m.procs)).toBe(REFUSED)
      rmSync(join(m.data, "roster.json"))
      expect(await notDispatcher(m.data, 100, m.procs)).toBe(REFUSED)
    },
  )
})

describe("playground wa --group", () => {
  // the command as a session runs it: under a process named claude, which the registry names
  const run = async (
    name: string,
    args: (data: string) => string[],
    answer?: "dies" | "refuses" | "two",
  ) => {
    const { config, data } = machine(name)
    const asked: unknown[] = []
    const none = undefined
    const server = serve(
      socketPath(data),
      async (body) => {
        asked.push({ body })
        return "sent"
      },
      none,
      none,
      none,
      none,
      async (path) => {
        asked.push({ photo: path })
        return "set"
      },
      none,
      {
        delete: async (id, group) => {
          asked.push({ groupDelete: id, ...(group && { group }) })
          if (answer === "dies") server.stop(true)
          return "asked WhatsApp"
        },
        edit: async (id, words, group) => {
          asked.push({ groupEdit: id, words, ...(group && { group }) })
          return "asked WhatsApp"
        },
        list: async () => {
          asked.push("list")
          return "ada-team  4 members\nno name yet  3 members"
        },
        photo: async (path, group) => {
          asked.push({ groupPhoto: path, ...(group && { group }) })
          return "sent to the group"
        },
        text: async (text, group, extra) => {
          asked.push({ groupText: text, ...(group && { group }), ...extra })
          // ops-wa dies with the call in hand
          if (answer === "dies") server.stop(true)
          if (answer === "refuses") throw new Error("ops-wa sees no group")
          return { ids: answer === "two" ? ["m1", "m2"] : ["m1"], said: "sent to the group" }
        },
      },
    )
    const claude = join(data, "claude")
    symlinkSync(process.execPath, claude)
    writeFileSync(join(data, "body.md"), "hello\n")
    writeFileSync(
      join(data, "session.ts"),
      `import { writeFileSync } from "node:fs"
writeFileSync(${JSON.stringify(config)} + "/sessions/" + process.pid + ".json", JSON.stringify({ name: ${JSON.stringify(name)}, pid: process.pid, sessionId: ${JSON.stringify(ID)} }))
const child = Bun.spawn([${JSON.stringify(process.execPath)}, "--no-env-file", ${JSON.stringify(CLI)}, ...process.argv.slice(2)], { stderr: "inherit", stdout: "inherit" })
process.exit(await child.exited)
`,
    )
    rmSync(join(config, "sessions", "300.json"))
    try {
      const child = Bun.spawn([claude, "--no-env-file", join(data, "session.ts"), ...args(data)], {
        env: { ...process.env, CLAUDE_CONFIG_DIR: config, PLAYGROUND_DATA_DIR: data },
        stderr: "pipe",
        stdout: "pipe",
      })
      const [out, err, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ])
      return { asked, code, data, out: (out + err).trim() }
    } finally {
      server.stop(true)
    }
  }
  const text = (data: string) => ["send", "--group", join(data, "body.md")]

  test("the dispatcher's text goes to the group alone, never as the owner's reply", async () => {
    expect(await run("alpha", text)).toMatchObject({
      asked: [{ groupText: "hello" }],
      code: 0,
      out: "wa send: sent to the group (id m1)",
    })
  })

  test("a post that went as two messages gives both ids, so each can be deleted (PG-4843)", async () => {
    expect((await run("alpha", text, "two")).out).toBe("wa send: sent to the group (ids m1, m2)")
  })

  test("an ops-wa that dies with the text in hand: the command says that it may have gone", async () => {
    const ran = await run("alpha", text, "dies")
    expect(ran).toMatchObject({ asked: [{ groupText: "hello" }], code: 1 })
    expect(ran.out).toBe(
      "wa send: ops-wa closed the socket without an answer, so it may have gone: look at the group",
    )
  })

  test("a plain refusal of ops-wa's is given as it is, with exit code 1", async () => {
    expect(await run("alpha", text, "refuses")).toMatchObject({
      code: 1,
      out: "wa send: ops-wa sees no group",
    })
  })

  test("an empty file sends nothing", async () => {
    const ran = await run("alpha", (data) => {
      writeFileSync(join(data, "body.md"), " \n")
      return text(data)
    })
    expect(ran).toMatchObject({ asked: [], code: 1, out: "wa send: an empty body" })
  })

  test("the dispatcher's picture goes to the group alone, never to ops-wa's own number", async () => {
    const ran = await run("alpha", (data) => ["photo", join(data, "body.md"), "--group"])
    expect(ran).toMatchObject({ code: 0, out: "wa photo: sent to the group" })
    expect(ran.asked).toEqual([{ groupPhoto: join(ran.data, "body.md") }])
  })

  test("another session's text and picture are refused, and ops-wa hears of neither", async () => {
    for (const args of [text, (data: string) => ["photo", "--group", join(data, "body.md")]]) {
      const ran = await run("a1b2c3-worker", args)
      expect(ran).toMatchObject({ asked: [], code: 1 })
      expect(ran.out).toContain(REFUSED)
    }
  })

  test("the word after --group names the group, for a text and a picture (PG-4833)", async () => {
    const named = await run("alpha", (data) => [
      "send",
      "--group",
      "ada-team",
      join(data, "body.md"),
    ])
    expect(named).toMatchObject({ asked: [{ group: "ada-team", groupText: "hello" }], code: 0 })
    const ran = await run("alpha", (data) => [
      "photo",
      join(data, "body.md"),
      "--group",
      "ada-team",
    ])
    expect(ran.asked).toEqual([{ group: "ada-team", groupPhoto: join(ran.data, "body.md") }])
  })

  test("a quote goes with the group's text (PG-4808)", async () => {
    const at = (name: string) => (data: string) => join(data, name)
    const body = at("body.md")
    for (const [args, asked] of [
      [
        (data: string) => ["--group", "ada-team", "--quote", "in1", body(data)],
        () => ({ group: "ada-team", groupText: "hello", quote: "in1" }),
      ],
      [
        (data: string) => ["--quote", "in1", body(data), "--group"],
        () => ({ groupText: "hello", quote: "in1" }),
      ],
    ] as const) {
      const ran = await run("alpha", (data) => ["send", ...args(data)])
      expect(ran).toMatchObject({ asked: [asked()], code: 0 })
    }
  })

  test("an empty text file sends no file without its caption (PG-4808)", async () => {
    const ran = await run("alpha", (data) => {
      const empty = join(data, "empty.md")
      writeFileSync(empty, " \n")
      return ["send", "--group", "ada-team", "--file", join(data, "body.md"), empty]
    })
    expect(ran).toMatchObject({ asked: [], code: 1 })
    expect(ran.out).toBe("wa send: an empty body")
  })

  test("a quote with no id or no text, a quote beside a file and a picture with one ask nothing (PG-4808)", async () => {
    for (const args of [
      (data: string) => ["send", "--group", "ada-team", join(data, "body.md"), "--quote"],
      () => ["send", "--group", "ada-team", "--quote", "in1"],
      (data: string) => ["send", "--group", "ada-team", "--quote", "", join(data, "body.md")],
      (data: string) => ["send", "--group", "ada-team", "--quote", "in 1", join(data, "body.md")],
      (data: string) => [
        "send",
        "--group",
        "ada-team",
        "--quote",
        "in1",
        "--file",
        join(data, "body.md"),
        join(data, "body.md"),
      ],
      (data: string) => ["photo", join(data, "body.md"), "--group", "--quote", "in1"],
    ]) {
      const ran = await run("alpha", args)
      expect(ran).toMatchObject({ asked: [], code: 2 })
    }
  })

  test("--file sends a file to the group, with the text as its caption or with none (PG-4837)", async () => {
    const at = (data: string) => join(data, "body.md")
    for (const [args, asked] of [
      [(data: string) => ["--group", "ada-team", "--file", at(data), at(data)], "hello"],
      [(data: string) => [at(data), "--file", at(data), "--group", "ada-team"], "hello"],
      [(data: string) => ["--group", "ada-team", "--file", at(data)], ""],
    ] as const) {
      const ran = await run("alpha", (data) => ["send", ...args(data)])
      expect(ran.asked).toEqual([{ file: at(ran.data), group: "ada-team", groupText: asked }])
      expect(ran.code).toBe(0)
    }
    const other = await run("a1b2c3-worker", (data) => ["send", "--group", "--file", at(data)])
    expect(other).toMatchObject({ asked: [], code: 1 })
  })

  test("--file with no path or no such file, twice, or beside a picture asks nothing (PG-4837)", async () => {
    const at = (data: string) => join(data, "body.md")
    for (const args of [
      (data: string) => ["send", "--group", "ada-team", at(data), "--file"],
      (data: string) => ["send", "--group", "ada-team", "--file", "/tmp/no-such.pdf", at(data)],
      (data: string) => ["send", "--group", "ada-team", "--file", at(data), "--file", at(data)],
      (data: string) => ["photo", at(data), "--group", "ada-team", "--file", at(data)],
      (data: string) => ["send", "--group", "ada-team", "--file", at(data), ""],
      (data: string) => ["send", "--group", "", "--file", at(data)],
      (data: string) => ["send", "--group", "ada-team", "--file", "", at(data)],
      (data: string) => ["send", "--file", "--group", "ada-team", at(data)],
    ])
      expect(await run("alpha", args)).toMatchObject({ asked: [], code: 2 })
  })

  test("--delete asks for one post of the group by its id, for the dispatcher alone (PG-4843)", async () => {
    for (const [args, asked] of [
      [["--group", "ada-team", "--delete", "m1"], { group: "ada-team", groupDelete: "m1" }],
      [["--delete", "m1", "--group"], { groupDelete: "m1" }],
    ] as const)
      expect(await run("alpha", () => ["send", ...args])).toMatchObject({
        asked: [asked],
        code: 0,
        out: "wa send: asked WhatsApp",
      })
    const other = await run("a1b2c3-worker", () => ["send", "--group", "--delete", "m1"])
    expect(other).toMatchObject({ asked: [], code: 1 })
    expect(other.out).toContain(REFUSED)
    const lost = await run("alpha", () => ["send", "--group", "--delete", "m1"], "dies")
    expect(lost).toMatchObject({ code: 1 })
    expect(lost.out).toContain("so it may have gone: look at the group")
  })

  test("--delete with no id, a bad one, a text, a quote, a file or a picture beside it asks nothing (PG-4843)", async () => {
    const at = (data: string) => join(data, "body.md")
    for (const args of [
      () => ["send", "--group", "ada-team", "--delete"],
      () => ["send", "--group", "ada-team", "--delete", ""],
      () => ["send", "--group", "ada-team", "--delete", "m 1"],
      () => ["send", "--delete", "--group", "ada-team"],
      () => ["send", "--group", "ada-team", "--delete", "m1", "--delete", "m2"],
      (data: string) => ["send", "--group", "ada-team", "--delete", "m1", at(data)],
      () => ["send", "--group", "ada-team", "--delete", "m1", "--quote", "in1"],
      (data: string) => ["send", "--group", "ada-team", "--delete", "m1", "--file", at(data)],
      (data: string) => ["photo", at(data), "--group", "ada-team", "--delete", "m1"],
    ])
      expect(await run("alpha", args)).toMatchObject({ asked: [], code: 2 })
  })

  test("--edit gives one post of the group the file's words, for the dispatcher alone (PG-4843)", async () => {
    const at = (data: string) => join(data, "body.md")
    for (const [args, asked] of [
      [
        (data: string) => ["--group", "ada-team", "--edit", "m1", at(data)],
        { group: "ada-team", groupEdit: "m1", words: "hello" },
      ],
      [
        (data: string) => [at(data), "--edit", "m1", "--group"],
        { groupEdit: "m1", words: "hello" },
      ],
    ] as const)
      expect(await run("alpha", (data) => ["send", ...args(data)])).toMatchObject({
        asked: [asked],
        code: 0,
        out: "wa send: asked WhatsApp",
      })
    const edit = (data: string) => ["send", "--group", "--edit", "m1", at(data)]
    expect(await run("a1b2c3-worker", edit)).toMatchObject({ asked: [], code: 1 })
  })

  test("--edit with no id, a bad one or no text, or with a quote, a file, a delete or a picture, asks nothing (PG-4843)", async () => {
    const at = (data: string) => join(data, "body.md")
    for (const args of [
      (data: string) => ["send", "--group", "ada-team", at(data), "--edit"],
      (data: string) => ["send", "--group", "ada-team", "--edit", "m 1", at(data)],
      () => ["send", "--group", "ada-team", "--edit", "m1"],
      (data: string) => ["send", "--group", "ada-team", "--edit", "m1", "--quote", "in1", at(data)],
      (data: string) => ["send", "--group", "--edit", "m1", "--file", at(data), at(data)],
      () => ["send", "--group", "ada-team", "--edit", "m1", "--delete", "m1"],
      (data: string) => ["photo", at(data), "--group", "ada-team", "--edit", "m1"],
    ])
      expect(await run("alpha", args)).toMatchObject({ asked: [], code: 2 })
  })

  test("Ops reads the groups and posts in none, and a worker does neither (PG-4833)", async () => {
    const list = () => ["groups"]
    expect(await run("gamma", list)).toMatchObject({
      asked: ["list"],
      code: 0,
      out: "ada-team  4 members\nno name yet  3 members",
    })
    expect(await run("gamma", text)).toMatchObject({ asked: [], code: 1 })
    expect(await run("a1b2c3-worker", list)).toMatchObject({
      asked: [],
      code: 1,
      out: `wa groups: ${READERS}`,
    })
    expect(await run("gamma", () => ["groups", "all"])).toMatchObject({ asked: [], code: 2 })
  })

  test.each([["--to", "alert"], ["--location", "1,2"], ["--status"], ["--group"], ["two-names"]])(
    "takes one file and nothing beside it: %s %s",
    async (...extra) => {
      const ran = await run("alpha", (data) => [...text(data), ...extra.map(String)])
      expect(ran).toMatchObject({ asked: [], code: 2 })
      expect(ran.out).toContain("need the owner's yes first; in any other group each text does")
    },
  )
})

test("ops-wa refuses a file whose name, group or caption is empty or no text (PG-4837)", async () => {
  const { requestGroup } = await import("../../../../../packages/scripts/src/ops-wa/server")
  const { data } = machine("alpha")
  const asked: unknown[] = []
  const post = async (...given: unknown[]) => (asked.push(given), { ids: [], said: "sent" })
  const no = undefined
  const gone = async (...given: unknown[]) => (asked.push(given), "asked")
  const groups = {
    delete: gone,
    edit: gone,
    list: async () => "",
    photo: async () => "",
    text: post,
  }
  const server = serve(socketPath(data), async () => "", no, no, no, no, no, no, groups)
  const good = { file: "/made/up.pdf", name: "ada-team", text: "hello" }
  try {
    for (const bad of [
      { file: "" },
      { file: 5 },
      { quote: "" },
      { quote: 5 },
      { name: "" },
      { name: 5 },
      { text: 5 },
    ])
      expect(
        await requestGroup(socketPath(data), { groupSend: { ...good, ...bad } as typeof good }),
      ).toEqual({ refusal: "an empty body" })
    expect(asked).toEqual([])
    await requestGroup(socketPath(data), { groupSend: good })
    expect(asked).toEqual([["hello", "ada-team", { file: "/made/up.pdf" }]])
    // a delete or an edit with no id, an empty or wrong name or no words asks nothing (PG-4843)
    const edit = { id: "m1", name: "ada-team", text: "hello" }
    for (const bad of [{ id: "" }, { id: 5 }, { name: "" }, { name: 5 }]) {
      const groupDelete = { id: "m1", name: "ada-team", ...bad } as { id: string }
      expect(await requestGroup(socketPath(data), { groupDelete })).toEqual({
        refusal: "an empty body",
      })
      const groupEdit = { ...edit, ...bad } as typeof edit
      expect(await requestGroup(socketPath(data), { groupEdit })).toEqual({
        refusal: "an empty body",
      })
    }
    for (const text of ["", " ", 5])
      expect(
        await requestGroup(socketPath(data), { groupEdit: { ...edit, text } as typeof edit }),
      ).toEqual({ refusal: "an empty body" })
    expect(asked).toHaveLength(1)
  } finally {
    server.stop(true)
  }
})

test("an ops-wa that does not know --group yet sends nothing", async () => {
  const { requestGroup } = await import("../../../../../packages/scripts/src/ops-wa/server")
  const { data } = machine("alpha")
  const asked: string[] = []
  const server = serve(socketPath(data), async (body) => (asked.push(body), "sent"))
  try {
    expect(await requestGroup(socketPath(data), { groupText: "hello" })).toEqual({
      refusal: "an empty body",
    })
    expect(
      await requestGroup(socketPath(data), { groupSend: { quote: "in1", text: "hello" } }),
    ).toEqual({ refusal: "an empty body" })
    // a name makes the value an object, which an ops-wa that knows one group alone refuses too
    const named = { groupText: { name: "ada-team", value: "hello" } }
    expect(await requestGroup(socketPath(data), named)).toEqual({ refusal: "an empty body" })
    expect(await requestGroup(socketPath(data), { groupDelete: { id: "m1" } })).toEqual({
      refusal: "an empty body",
    })
    expect(
      await requestGroup(socketPath(data), { groupEdit: { id: "m1", text: "hello" } }),
    ).toEqual({ refusal: "an empty body" })
    expect(asked).toEqual([])
  } finally {
    server.stop(true)
  }
})
