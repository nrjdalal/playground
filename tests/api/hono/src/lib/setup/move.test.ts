import { describe, expect, test } from "bun:test"
import { randomUUID } from "node:crypto"
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { tmpdir as systemTmp } from "node:os"
import { join } from "node:path"

import { type Docker, GuardError, locate } from "../../../../../../api/hono/src/lib/sessions/guard"
import type { Run } from "../../../../../../api/hono/src/lib/setup/container"
import {
  MoveError,
  moveIfExposed,
  moveToLoopback,
} from "../../../../../../api/hono/src/lib/setup/move"

const PORT = 55432
const NAME = "playground-db-Ab12"
const SECRET = randomUUID()
const URL = `postgres://postgres:${SECRET}@localhost:${PORT}/postgres`

type Box = {
  cmd: string[]
  env: string[]
  hostIp: string
  id: string
  image: string
  labels: Record<string, string>
  restart: string
  running: boolean
  volumesFrom?: string
}

// content is what the stubbed `docker cp` writes to the host's dump file, live what the dump's own snapshot holds, restored what the throwaway container holds after the restore, freeKb the disk Docker has left.
type Dump = {
  content?: string
  freeKb?: number
  live?: string[]
  restored?: string[]
}

const HELD = [
  "table drizzle.__drizzle_migrations",
  "table public.inbox_item",
  "table public.session",
  'table public."user"',
  "rows public.inbox_item 300",
  "rows public.session 40",
  'rows public."user" 5',
]
const DUMP_BYTES = 2 * 1024 ** 3

// Docker as a small machine: containers by name, each with its binding, config and restart policy; `fail` names a verb that fails once its count of calls reaches it.
const fakeDocker = (hostIp: string, fail: Record<string, number> = {}, dump: Dump = {}) => {
  const boxes = new Map<string, Box>([
    [
      NAME,
      {
        cmd: ["postgres", "-c", "max_connections=200"],
        env: [`POSTGRES_PASSWORD=${SECRET}`, "PGDATA=/var/lib/postgresql/data"],
        hostIp,
        id: "old0id",
        image: "sha256:abc",
        labels: { "made.by": "first-run" },
        restart: "unless-stopped",
        running: true,
      },
    ],
  ])
  const calls: string[][] = []
  const removed: string[] = []
  const seen: Record<string, number> = {}
  const ok = (stdout = "") => ({ code: 0, stderr: "", stdout })
  const no = (stderr: string) => ({ code: 1, stderr, stdout: "" })
  const inspectOf = (name: string, box: Box) => ({
    Config: { Cmd: box.cmd, Env: box.env, Image: "postgres:alpine", Labels: box.labels },
    HostConfig: { RestartPolicy: { MaximumRetryCount: 0, Name: box.restart } },
    Id: box.id,
    Image: box.image,
    Name: `/${name}`,
    NetworkSettings: { Ports: { "5432/tcp": [{ HostIp: box.hostIp, HostPort: String(PORT) }] } },
  })
  const find = (key: string) =>
    [...boxes.entries()].find(([name, box]) => name === key || box.id === key)
  const exec = (args: string[]) => {
    const verb = args[0]
    seen[verb] = (seen[verb] ?? 0) + 1
    if (fail[verb] !== undefined && seen[verb] >= fail[verb]) return no(`${verb} broke`)
    const at = find(args.at(-1)!)
    if (verb === "rm" && at) removed.push(at[0])
    if (verb === "ps")
      return ok(
        [...boxes.values()]
          .filter((b) => b.running)
          .map((b) => b.id)
          .join("\n"),
      )
    if (verb === "inspect") {
      const found = args.slice(1).map(find)
      if (found.some((entry) => !entry)) return no(`Error: No such object: ${args[1]}`)
      return ok(JSON.stringify(found.map((entry) => inspectOf(entry![0], entry![1]))))
    }
    if (verb === "stop" && at) at[1].running = false
    else if (verb === "start" && at) at[1].running = true
    else if (verb === "update" && at) at[1].restart = args[2]
    else if (verb === "rename" && find(args[1]!)) {
      const [name, box] = find(args[1]!)!
      boxes.delete(name)
      boxes.set(args[2]!, box)
    } else if (verb === "rm" && at) boxes.delete(at[0])
    else if (verb === "exec") {
      const sub = isDump(args) ? "pg_dump" : args[2] === "sh" ? "census" : args[2]!
      seen[sub] = (seen[sub] ?? 0) + 1
      if (fail[sub] !== undefined && seen[sub] >= fail[sub]) return no(`${sub} broke`)
      if (!find(args[1]!)?.[1].running) return no("not running")
      if (sub === "pg_dump")
        return ok(["dumped", `size ${DUMP_BYTES}`, ...(dump.live ?? HELD)].join("\n"))
      // the live database takes a write after the dump, so a count read from it later than the snapshot differs
      if (sub === "census")
        return ok(
          (args[1] === NAME
            ? HELD.map((line) => line.replace("session 40", "session 41"))
            : (dump.restored ?? HELD)
          ).join("\n"),
        )
      if (sub === "df")
        return ok(
          `Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/vda1 99999999 1 ${dump.freeKb ?? 90_000_000} 1% /var/lib/postgresql\n`,
        )
      return ok()
    } else if (verb === "cp") {
      const [from, to] = args.slice(1) as [string, string]
      const name = (from.startsWith("/") ? to : from).split(":")[0]!
      if (!find(name)) return no(`Error: No such container: ${name}`)
      if (!from.startsWith("/")) writeFileSync(to, dump.content ?? "")
      return ok()
    } else if (verb === "run") {
      const flag = (name: string) => args.flatMap((arg, i) => (arg === name ? [args[i + 1]!] : []))
      const image = args.findIndex((arg) => arg.startsWith("sha256:"))
      boxes.set(flag("--name")[0]!, {
        cmd: args.slice(image + 1),
        env: flag("-e"),
        hostIp: flag("-p")[0]?.split(":")[0] ?? "",
        id: "new0id",
        image: args[image]!,
        labels: Object.fromEntries(flag("--label").map((label) => label.split("="))),
        restart: flag("--restart")[0] ?? "no",
        running: true,
        volumesFrom: flag("--volumes-from")[0],
      })
    } else if (!at) return no(`Error: No such container: ${args.at(-1)}`)
    return ok()
  }
  const run: Run = async (args) => {
    calls.push(args)
    return exec(args)
  }
  // the guard's own reader, on the same machine, uncounted
  const sync: Docker = (args) => {
    const out = exec(args)
    if (out.code !== 0) throw new GuardError("docker-down", out.stderr)
    return out.stdout
  }
  return { boxes, calls, removed, run, sync }
}

const noWait = async () => {}

const isDump = (args: string[]): boolean =>
  args[0] === "exec" && args[2] === "sh" && args.some((arg) => arg.includes("pg_dump -Fc"))

// the throwaway container a move started to restore its dump into
const PROOF = new RegExp(`^${NAME}-proof-[0-9a-f]{8}$`)

const writes = (calls: string[][]) =>
  calls.filter(([verb]) => !["inspect", "ps", "exec"].includes(verb!))

// the container's copy of the dump was removed
const cleared = (calls: string[][]) =>
  calls.some(
    ([verb, , sub, flag, path]) =>
      verb === "exec" && sub === "rm" && flag === "-f" && /^\/tmp\/pg_dump_/.test(path ?? ""),
  )

const dumpIn = (dir: string): string =>
  readdirSync(dir).find((name) => name.startsWith("pg_dump_")) ?? ""

describe("moveIfExposed", () => {
  test("moves an exposed database onto 127.0.0.1 on the same port, keeping its volumes, image, command, environment, labels and restart policy", async () => {
    const dumpDir = mkdtempSync(join(systemTmp(), "move-dump-"))
    const docker = fakeDocker("0.0.0.0")
    const lines = await moveIfExposed(
      URL,
      docker.run,
      (url) => locate(url, docker.sync),
      noWait,
      dumpDir,
    )
    const moved = docker.boxes.get(NAME)!
    expect(moved).toMatchObject({
      cmd: ["postgres", "-c", "max_connections=200"],
      env: [`POSTGRES_PASSWORD=${SECRET}`, "PGDATA=/var/lib/postgresql/data"],
      hostIp: "127.0.0.1",
      image: "sha256:abc",
      labels: { "made.by": "first-run" },
      restart: "unless-stopped",
      running: true,
      volumesFrom: `${NAME}-old`,
    })
    expect(docker.calls).toContainEqual([
      "run",
      "-d",
      "--name",
      NAME,
      "-p",
      `127.0.0.1:${PORT}:5432`,
      "--volumes-from",
      `${NAME}-old`,
      "--restart",
      "unless-stopped",
      "-e",
      `POSTGRES_PASSWORD=${SECRET}`,
      "-e",
      "PGDATA=/var/lib/postgresql/data",
      "--label",
      "made.by=first-run",
      "sha256:abc",
      "postgres",
      "-c",
      "max_connections=200",
    ])
    // the old one is stopped, kept, and stays stopped after a Docker restart
    expect(docker.boxes.get(`${NAME}-old`)).toMatchObject({ restart: "no", running: false })
    // only the proof's own throwaway is ever removed
    expect(docker.removed).toEqual([expect.stringMatching(PROOF)])
    const dumpName = dumpIn(dumpDir)
    expect(dumpName).toBeTruthy()
    expect(lines[0]).toBe(
      `Moved the database ${NAME} onto 127.0.0.1:${PORT} alone, keeping its data`,
    )
    expect(lines.some((line) => line.includes(dumpName))).toBe(true)
    expect(lines.at(-1)).toBe(
      `${NAME}-old is stopped and kept; once the Dashboard reads its data, remove it with: docker rm -v ${NAME}-old`,
    )
    expect(lines.join("\n")).not.toContain(SECRET)
  })

  test("the follower's guard passes after the move, naming the moved container on loopback alone", async () => {
    const docker = fakeDocker("0.0.0.0")
    const dumpDir = mkdtempSync(join(systemTmp(), "move-dump-"))
    expect(() => locate(URL, docker.sync)).toThrow(/beyond loopback/)
    await moveIfExposed(URL, docker.run, (url) => locate(url, docker.sync), noWait, dumpDir)
    expect(locate(URL, docker.sync).owner).toMatchObject({ addresses: ["127.0.0.1"], name: NAME })
  })

  test("leaves a database on loopback alone with no Docker write", async () => {
    const docker = fakeDocker("127.0.0.1")
    const dumpDir = mkdtempSync(join(systemTmp(), "move-dump-"))
    expect(
      await moveIfExposed(URL, docker.run, (url) => locate(url, docker.sync), noWait, dumpDir),
    ).toEqual([])
    expect(writes(docker.calls)).toEqual([])
  })

  test("runs once: a second run finds the moved database on loopback and writes nothing", async () => {
    const docker = fakeDocker("::")
    const dumpDir = mkdtempSync(join(systemTmp(), "move-dump-"))
    await moveIfExposed(URL, docker.run, (url) => locate(url, docker.sync), noWait, dumpDir)
    const before = docker.calls.length
    expect(
      await moveIfExposed(URL, docker.run, (url) => locate(url, docker.sync), noWait, dumpDir),
    ).toEqual([])
    expect(writes(docker.calls.slice(before))).toEqual([])
  })

  test("a container already on loopback takes no dump before the move", async () => {
    const docker = fakeDocker("127.0.0.1")
    const dumpDir = mkdtempSync(join(systemTmp(), "move-dump-"))
    expect(
      await moveIfExposed(URL, docker.run, (url) => locate(url, docker.sync), noWait, dumpDir),
    ).toEqual([])
    expect(docker.calls.some(isDump)).toBe(false)
  })

  test("an exposed database dumps before the stop, the dump file mode 600 and the note naming its path", async () => {
    const dumpDir = mkdtempSync(join(systemTmp(), "move-dump-"))
    const docker = fakeDocker("0.0.0.0", {}, { content: "PGDUMP-DATA" })
    const lines = await moveIfExposed(
      URL,
      docker.run,
      (url) => locate(url, docker.sync),
      noWait,
      dumpDir,
    )
    const dumpIdx = docker.calls.findIndex(isDump)
    const stopIdx = docker.calls.findIndex(([verb]) => verb === "stop")
    // the dump runs before the stop, read from the stub's call order
    expect(dumpIdx).toBeGreaterThanOrEqual(0)
    expect(dumpIdx).toBeLessThan(stopIdx)
    const name = dumpIn(dumpDir)
    expect(name).toBeTruthy()
    // the dump file is mode 600, named with the UTC time, and holds what the copy wrote
    expect(statSync(join(dumpDir, name)).mode & 0o777).toBe(0o600)
    expect(readFileSync(join(dumpDir, name), "utf8")).toBe("PGDUMP-DATA")
    expect(/pg_dump_\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}/.test(name)).toBe(true)
    // the move's note names the dump's path, which the roll's line carries
    expect(lines.some((line) => line.includes(name))).toBe(true)
  })

  test("a database the URL names with another user and database dumps those, not the default postgres", async () => {
    const dumpDir = mkdtempSync(join(systemTmp(), "move-dump-"))
    const docker = fakeDocker("0.0.0.0")
    await moveIfExposed(
      `postgres://admin:${SECRET}@localhost:${PORT}/shop`,
      docker.run,
      (url) => locate(url, docker.sync),
      noWait,
      dumpDir,
    )
    const dumpCall = docker.calls.find(isDump)
    // the dump carries the URL's user and database, not the "postgres" fallback
    expect(dumpCall).toBeDefined()
    expect(dumpCall).toContain("admin")
    expect(dumpCall).toContain("shop")
  })

  test("a percent-encoded user decodes to the dump's user, not the encoded form", async () => {
    const dumpDir = mkdtempSync(join(systemTmp(), "move-dump-"))
    const docker = fakeDocker("0.0.0.0")
    await moveIfExposed(
      `postgres://a%40b:${SECRET}@localhost:${PORT}/shop`,
      docker.run,
      (url) => locate(url, docker.sync),
      noWait,
      dumpDir,
    )
    // the decodeURIComponent strips the %40, so the dump's user is a@b, never the encoded a%40b
    const dumpCall = docker.calls.find(isDump)
    expect(dumpCall).toBeDefined()
    expect(dumpCall).toContain("a@b")
    expect(dumpCall).not.toContain("a%40b")
  })
})

describe("moveToLoopback", () => {
  test("a failed start puts the old container back as it was, started, and says why with no secret", async () => {
    const dumpDir = mkdtempSync(join(systemTmp(), "move-dump-"))
    const docker = fakeDocker("0.0.0.0", { run: 2 })
    const failure = await moveToLoopback(NAME, PORT, docker.run, noWait, dumpDir).catch(
      (error) => error,
    )
    expect(failure).toBeInstanceOf(MoveError)
    expect(failure.message).toBe(
      `the move failed (docker run failed: run broke); ${NAME} is started again as it was`,
    )
    expect(failure.message).not.toContain(SECRET)
    expect([...docker.boxes.keys()]).toEqual([NAME])
    expect(docker.boxes.get(NAME)).toMatchObject({
      hostIp: "0.0.0.0",
      id: "old0id",
      restart: "unless-stopped",
      running: true,
    })
  })

  test("a moved database that never answers is removed and the old one put back", async () => {
    const dumpDir = mkdtempSync(join(systemTmp(), "move-dump-"))
    const docker = fakeDocker("0.0.0.0", { pg_isready: 2 })
    const failure = await moveToLoopback(NAME, PORT, docker.run, noWait, dumpDir).catch(
      (error) => error,
    )
    expect(failure.message).toContain(`${NAME} is started again as it was`)
    expect(docker.boxes.get(NAME)).toMatchObject({ id: "old0id", running: true })
    expect(docker.boxes.has(`${NAME}-old`)).toBe(false)
  })

  test("refuses with nothing touched while a container already holds the -old name", async () => {
    const docker = fakeDocker("0.0.0.0")
    docker.boxes.set(`${NAME}-old`, { ...docker.boxes.get(NAME)!, id: "older", running: false })
    const dumpDir = mkdtempSync(join(systemTmp(), "move-dump-"))
    await expect(moveToLoopback(NAME, PORT, docker.run, noWait, dumpDir)).rejects.toThrow(
      `${NAME}-old already exists`,
    )
    expect(writes(docker.calls)).toEqual([])
  })

  test("a failed dump refuses the move and leaves the old container running", async () => {
    const dumpDir = mkdtempSync(join(systemTmp(), "move-dump-"))
    const docker = fakeDocker("0.0.0.0", { pg_dump: 1 })
    const failure = await moveToLoopback(NAME, PORT, docker.run, noWait, dumpDir).catch(
      (error) => error,
    )
    expect(failure).toBeInstanceOf(MoveError)
    expect(failure.message).toBe(
      `the dump of ${NAME} failed: pg_dump broke, so ${NAME} is left running, untouched`,
    )
    // the dump runs before the stop, so a failed dump leaves the container untouched
    expect(docker.calls.some(([verb]) => verb === "stop")).toBe(false)
    expect(docker.boxes.get(NAME)).toMatchObject({ running: true })
    expect(docker.boxes.has(`${NAME}-old`)).toBe(false)
  })

  test("a failed copy of the dump refuses the move and leaves the old container running", async () => {
    const dumpDir = mkdtempSync(join(systemTmp(), "move-dump-"))
    const docker = fakeDocker("0.0.0.0", { cp: 1 })
    const failure = await moveToLoopback(NAME, PORT, docker.run, noWait, dumpDir).catch(
      (error) => error,
    )
    expect(failure).toBeInstanceOf(MoveError)
    expect(failure.message).toBe(
      `copying the dump of ${NAME} failed: cp broke, so ${NAME} is left running, untouched`,
    )
    expect(docker.calls.some(([verb]) => verb === "stop")).toBe(false)
    expect(docker.boxes.get(NAME)).toMatchObject({ running: true })
    expect(dumpIn(dumpDir)).toBe("")
    expect(cleared(docker.calls)).toBe(true)
  })

  test("a dump that fails part way is cleared from the container, and a failed chmod refuses too", async () => {
    for (const verb of ["pg_dump", "chmod"]) {
      const dumpDir = mkdtempSync(join(systemTmp(), "move-dump-"))
      const docker = fakeDocker("0.0.0.0", { [verb]: 1 })
      const failure = await moveToLoopback(NAME, PORT, docker.run, noWait, dumpDir).catch(
        (error) => error,
      )
      expect(failure).toBeInstanceOf(MoveError)
      expect(failure.message).toContain(`${verb} broke, so ${NAME} is left running, untouched`)
      expect(cleared(docker.calls)).toBe(true)
      expect(docker.calls.some(([call]) => call === "stop" || call === "cp")).toBe(false)
    }
  })

  test("the dump is set to 600 inside the container before the copy, so it never lands readable by others", async () => {
    const dumpDir = mkdtempSync(join(systemTmp(), "move-dump-"))
    const docker = fakeDocker("0.0.0.0")
    await moveToLoopback(NAME, PORT, docker.run, noWait, dumpDir)
    const chmodIdx = docker.calls.findIndex(
      ([verb, , sub, mode]) => verb === "exec" && sub === "chmod" && mode === "600",
    )
    const cpIdx = docker.calls.findIndex(([verb]) => verb === "cp")
    expect(chmodIdx).toBeGreaterThanOrEqual(0)
    expect(chmodIdx).toBeLessThan(cpIdx)
    expect(docker.calls[chmodIdx]!.at(-1)).toBe(docker.calls[cpIdx]![1]!.split(":")[1])
  })

  test("a dump's error over several lines reaches the note as one line, its error first", async () => {
    const dumpDir = mkdtempSync(join(systemTmp(), "move-dump-"))
    const docker = fakeDocker("0.0.0.0")
    const run: Run = async (args) =>
      isDump(args)
        ? {
            code: 1,
            stderr:
              "pg_dump: error: query failed: ERROR:  permission denied for table t\npg_dump: detail: Query was: LOCK TABLE public.t IN ACCESS SHARE MODE\n",
            stdout: "",
          }
        : docker.run(args)
    const failure = await moveToLoopback(NAME, PORT, run, noWait, dumpDir).catch((error) => error)
    expect(failure.message).not.toContain("\n")
    expect(failure.message).toBe(
      `the dump of ${NAME} failed: pg_dump: error: query failed: ERROR:  permission denied for table t; pg_dump: detail: Query was: LOCK TABLE public.t IN ACCESS SHARE MODE, so ${NAME} is left running, untouched`,
    )
  })

  test("names the dump's path in its note", async () => {
    const dumpDir = mkdtempSync(join(systemTmp(), "move-dump-"))
    const docker = fakeDocker("0.0.0.0", {}, { content: "PGDUMP-DATA" })
    const lines = await moveToLoopback(NAME, PORT, docker.run, noWait, dumpDir)
    const name = dumpIn(dumpDir)
    expect(name).toBeTruthy()
    expect(lines.some((line) => line.includes(name))).toBe(true)
  })
})

describe("the dump's proof", () => {
  const steps = (calls: string[][]) =>
    calls.map((args) => {
      const [verb, box, sub] = args
      if (isDump(args)) return "dump"
      if (verb === "run") return PROOF.test(args[args.indexOf("--name") + 1]!) ? "run proof" : "run"
      if (verb === "cp") return box!.startsWith("/") ? "copy in" : "copy out"
      if (verb === "exec") return `${PROOF.test(box!) ? "proof" : "live"} ${sub}`
      return PROOF.test(args.at(-1)!) ? `${verb} proof` : verb!
    })

  test("restores the copied dump into a throwaway container of the same image, with no port, before the stop", async () => {
    const dumpDir = mkdtempSync(join(systemTmp(), "move-dump-"))
    const docker = fakeDocker("0.0.0.0")
    await moveToLoopback(NAME, PORT, docker.run, noWait, dumpDir)
    expect(steps(docker.calls).slice(0, docker.calls.findIndex(([v]) => v === "stop") + 1)).toEqual(
      [
        "inspect",
        "inspect",
        "dump",
        "live chmod",
        "copy out",
        "live rm",
        "run proof",
        "proof pg_isready",
        "proof df",
        "copy in",
        "proof pg_restore",
        "proof sh",
        "rm proof",
        "stop",
      ],
    )
    const run = docker.calls.find(([verb]) => verb === "run")!
    const name = run[run.indexOf("--name") + 1]!
    expect(run.at(-1)).toBe("sha256:abc")
    expect(run).not.toContain("-p")
    expect(run).not.toContain("--volumes-from")
    expect(run.join(" ")).toMatch(/POSTGRES_PASSWORD=\S{20,}/)
    expect(run.join(" ")).not.toContain(SECRET)
    expect(docker.calls).toContainEqual(["rm", "-f", "-v", name])
    expect(docker.calls.find(([verb, , sub]) => verb === "exec" && sub === "pg_restore")).toContain(
      "--exit-on-error",
    )
  })

  test("a write the live database takes after the dump refuses nothing, since its counts are the dump's own snapshot", async () => {
    const dumpDir = mkdtempSync(join(systemTmp(), "move-dump-"))
    const docker = fakeDocker("0.0.0.0")
    const lines = await moveToLoopback(NAME, PORT, docker.run, noWait, dumpDir)
    expect(lines[0]).toContain(`Moved the database ${NAME}`)
    const script = docker.calls.find(isDump)![4]!
    expect(script).toContain("pg_export_snapshot()")
    expect(script).toContain("--snapshot=")
  })

  const full = {
    code: 1,
    stderr:
      'pg_restore: error: could not execute query: ERROR:  could not extend file "base/5/16384": No space left on device\nHINT:  Check free disk space.\n',
    stdout: "",
  }
  test.each<{
    dump?: Dump
    fail?: Record<string, number>
    limitMs?: number
    on?: (args: string[]) => ReturnType<Run> | undefined
    said: string
    way: string
  }>([
    { fail: { run: 1 }, said: "docker run: run broke", way: "the throwaway does not start" },
    {
      fail: { pg_isready: 1 },
      said: "Postgres in the throwaway container did not answer in 30 seconds",
      way: "the throwaway never answers",
    },
    { fail: { df: 1 }, said: "reading the free disk space: df broke", way: "the disk is unread" },
    {
      dump: { freeKb: 1024 ** 2 },
      said: "the restore needs 3.0 GB of free disk space, and Docker has 1.0 GB",
      way: "the disk has too little room",
    },
    { fail: { cp: 2 }, said: "copying it in: cp broke", way: "the copy into the throwaway fails" },
    { fail: { pg_restore: 1 }, said: "the restore: pg_restore broke", way: "the restore fails" },
    {
      on: (args) => (args[2] === "pg_restore" ? Promise.resolve(full) : undefined),
      said: "the restore: Docker's disk is full",
      way: "the disk fills during the restore",
    },
    { fail: { census: 1 }, said: "reading the restore: census broke", way: "the check fails" },
    {
      dump: { restored: HELD.filter((line) => !line.includes("inbox_item")) },
      said: "public.inbox_item is missing from the restore",
      way: "a table is missing",
    },
    {
      dump: { restored: [...HELD, "table public.stray"] },
      said: "public.stray is in the restore alone",
      way: "a table is extra",
    },
    {
      dump: { restored: HELD.map((line) => line.replace("session 40", "session 39")) },
      said: "public.session has 39 rows in the restore, not 40",
      way: "a count differs",
    },
    {
      limitMs: 20,
      on: (args) => (args[2] === "pg_restore" ? new Promise(() => {}) : undefined),
      said: "it took longer than its limit of 0.02 seconds",
      way: "the restore hangs",
    },
  ])(
    "refuses the move when $way, the live container untouched and the throwaway removed",
    async ({ dump, fail, limitMs, on, said }) => {
      const dumpDir = mkdtempSync(join(systemTmp(), "move-dump-"))
      const docker = fakeDocker("0.0.0.0", fail, dump)
      const before = structuredClone(docker.boxes.get(NAME)!)
      const run: Run = async (args) => {
        const answer = on?.(args)
        if (!answer) return docker.run(args)
        docker.calls.push(args)
        return answer
      }
      const failure = await moveToLoopback(
        NAME,
        PORT,
        run,
        noWait,
        dumpDir,
        "postgres",
        "postgres",
        limitMs,
      ).catch((error) => error)
      expect(failure).toBeInstanceOf(MoveError)
      expect(failure.message).toBe(
        `proving the dump of ${NAME} failed: ${said}, so ${NAME} is left running, untouched`,
      )
      // no call but a read, a dump step or the proof's own run, copy and removal
      const run1 = docker.calls.find(([verb]) => verb === "run")!
      const proof = run1[run1.indexOf("--name") + 1]!
      expect(proof).toMatch(PROOF)
      expect(new Set(writes(docker.calls).map(([verb]) => verb))).toEqual(
        new Set(["cp", "rm", "run"]),
      )
      expect(docker.calls.filter(([verb]) => verb === "rm")).toEqual([["rm", "-f", "-v", proof]])
      expect([...docker.boxes.entries()]).toEqual([[NAME, before]])
      // a dump that is not proved is no backup, and each roll would leave one more
      expect(dumpIn(dumpDir)).toBe("")
    },
  )

  test("a throwaway that cannot be removed is named with the line that removes it, on a pass and on a refusal", async () => {
    for (const restored of [HELD, HELD.slice(1)]) {
      const dumpDir = mkdtempSync(join(systemTmp(), "move-dump-"))
      const docker = fakeDocker("0.0.0.0", { rm: 1 }, { restored })
      const said = await moveToLoopback(NAME, PORT, docker.run, noWait, dumpDir).then(
        (lines) => lines.join("; "),
        (error) => error.message,
      )
      const proof = [...docker.boxes.keys()].find((name) => PROOF.test(name))!
      expect(said).toContain(`remove it with: docker rm -f -v ${proof}`)
      expect(said).not.toContain("\n")
    }
  })
})
