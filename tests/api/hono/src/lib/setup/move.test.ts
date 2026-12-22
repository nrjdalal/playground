import { describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, statSync } from "node:fs"
import { tmpdir as systemTmp } from "node:os"
import { join } from "node:path"

import { locate } from "../../../../../../api/hono/src/lib/sessions/guard"
import type { Run } from "../../../../../../api/hono/src/lib/setup/container"
import {
  MoveError,
  moveIfExposed,
  moveToLoopback,
} from "../../../../../../api/hono/src/lib/setup/move"
import {
  cleared,
  dumpIn,
  fakeDocker,
  isDump,
  NAME,
  noWait,
  PORT,
  PROOF,
  SECRET,
  URL,
  writes,
} from "./fake-docker"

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
