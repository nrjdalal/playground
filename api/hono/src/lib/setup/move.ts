import { chmodSync, rmSync } from "node:fs"
import { join } from "node:path"

import { dataDir } from "@packages/env/data-dir"

import { GuardError, locate } from "@/lib/sessions/guard"
import type { Run } from "@/lib/setup/container"
import { dumpWithCensus, proveDump, said } from "@/lib/setup/dump-proof"

// The move an install made before the loopback rule needs: its database container publishes on every interface, which the guard refuses, so the container is started again under its own name on 127.0.0.1 alone, on the same host port, with the old one's volumes, image, command, environment, labels and restart policy; the old one is left stopped under <name>-old, never removed, and set to stay stopped, so a Docker restart never starts both on the same data.

export class MoveError extends Error {}

const READY_TRIES = 30

type Json = Record<string, unknown>

const record = (value: unknown): Json =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : {}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item) => typeof item === "string") : []

export type Kept = {
  cmd: string[]
  containerPort: string
  env: string[]
  image: string
  labels: [string, string][]
  restart: string
}

// Pure: what the new container keeps from the old one's `docker inspect`, the container port being the one the host port maps to.
export const keptOf = (inspectStdout: string, port: number): Kept => {
  const container = record((JSON.parse(inspectStdout) as unknown[])[0])
  const config = record(container.Config)
  const policy = record(record(container.HostConfig).RestartPolicy)
  const ports = record(record(container.NetworkSettings).Ports)
  const containerPort =
    Object.entries(ports).find(
      ([, bindings]) =>
        Array.isArray(bindings) &&
        bindings.some((binding) => record(binding).HostPort === String(port)),
    )?.[0] ?? "5432/tcp"
  const name = typeof policy.Name === "string" && policy.Name ? policy.Name : "no"
  const retries = Number(policy.MaximumRetryCount) || 0
  return {
    cmd: strings(config.Cmd),
    containerPort: containerPort.replace(/\/tcp$/, ""),
    env: strings(config.Env),
    image: typeof container.Image === "string" ? container.Image : "",
    labels: Object.entries(record(config.Labels))
      .filter((entry): entry is [string, string] => typeof entry[1] === "string")
      .sort(([a], [b]) => a.localeCompare(b)),
    restart: name === "on-failure" && retries > 0 ? `${name}:${retries}` : name,
  }
}

// Pure: argv that starts the moved container under name, on 127.0.0.1 alone and the same host port, with the volumes of name-old.
export const loopbackArgv = (name: string, port: number, kept: Kept): string[] => [
  "run",
  "-d",
  "--name",
  name,
  "-p",
  `127.0.0.1:${port}:${kept.containerPort}`,
  "--volumes-from",
  `${name}-old`,
  "--restart",
  kept.restart,
  ...kept.env.flatMap((line) => ["-e", line]),
  ...kept.labels.flatMap(([key, value]) => ["--label", `${key}=${value}`]),
  kept.image,
  ...kept.cmd,
]

// Pure: the one command that removes the old container once the moved one holds the data; its -v leaves every volume the moved one still mounts.
export const removeLine = (name: string): string => `docker rm -v ${name}-old`

// Moves name onto 127.0.0.1:port, healthy before it returns, and returns the lines that say so; a failure puts the old container back as it was, started, and throws why.
export async function moveToLoopback(
  name: string,
  port: number,
  docker: Run,
  wait: (ms: number) => Promise<void> = Bun.sleep,
  dumpDir: string = dataDir(),
  dumpUser: string = "postgres",
  dumpDb: string = "postgres",
  proofLimitMs?: number,
): Promise<string[]> {
  const old = `${name}-old`
  if ((await docker(["inspect", old])).code === 0) {
    throw new MoveError(`${old} already exists, so ${name} cannot move aside; ${name} is untouched`)
  }
  const inspected = await docker(["inspect", name])
  if (inspected.code !== 0) throw new MoveError(`docker inspect ${name} failed: ${said(inspected)}`)
  const kept = keptOf(inspected.stdout, port)
  // The live database is dumped into the data folder before the container stops, through the same docker Run: dump inside the container (a 265 MB binary is not read through stdout), set it to 600 there so the copy lands at 600, copy it out, and clear the container's copy, on a failure too. The copy is then proved to restore (dump-proof.ts). A failure stops here and names the step, the container left running and the unproved dump removed.
  const filename = `pg_dump_${new Date().toISOString().replace(/[:.]/g, "-")}.dump`
  const dumpPath = join(dumpDir, filename)
  const insidePath = join("/tmp", filename)
  const refuse = async (step: string, result: { code: number; stderr: string }) => {
    await docker(["exec", name, "rm", "-f", insidePath])
    rmSync(dumpPath, { force: true })
    return new MoveError(`${step} failed: ${said(result)}, so ${name} is left running, untouched`)
  }
  const dumped = await dumpWithCensus(docker, name, dumpUser, dumpDb, insidePath)
  if (dumped.code !== 0) throw await refuse(`the dump of ${name}`, dumped)
  const locked = await docker(["exec", name, "chmod", "600", insidePath])
  if (locked.code !== 0) throw await refuse(`setting the dump of ${name} to 600`, locked)
  const copied = await docker(["cp", `${name}:${insidePath}`, dumpPath])
  if (copied.code !== 0) throw await refuse(`copying the dump of ${name}`, copied)
  chmodSync(dumpPath, 0o600)
  await docker(["exec", name, "rm", "-f", insidePath])
  const { leftover, refused } = await proveDump({
    docker,
    dumpPath,
    image: kept.image,
    limitMs: proofLimitMs,
    live: dumped.stdout,
    name,
    wait,
  })
  if (refused) {
    const error = await refuse(`proving the dump of ${name}`, { code: 1, stderr: refused })
    // the remove line first, since the roll keeps the first 300 characters
    throw leftover ? new MoveError(`${leftover}; ${error.message}`) : error
  }
  const stopped = await docker(["stop", name])
  if (stopped.code !== 0) throw new MoveError(`docker stop ${name} failed: ${said(stopped)}`)
  let renamed = false
  let started = false
  try {
    const step = async (args: string[]) => {
      const result = await docker(args)
      if (result.code !== 0) throw new Error(`docker ${args[0]} failed: ${said(result)}`)
    }
    await step(["update", "--restart", "no", name])
    await step(["rename", name, old])
    renamed = true
    started = true
    await step(loopbackArgv(name, port, kept))
    let ready = false
    for (let tries = 0; tries < READY_TRIES && !ready; tries++) {
      if (tries > 0) await wait(1_000)
      ready = (await docker(["exec", name, "pg_isready"])).code === 0
    }
    if (!ready)
      throw new Error(`Postgres in the moved ${name} did not answer in ${READY_TRIES} seconds`)
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error)
    const back = [
      ...(started ? [["rm", "-f", name]] : []),
      ...(renamed ? [["rename", old, name]] : []),
      ["update", "--restart", kept.restart, name],
      ["start", name],
    ]
    for (const args of back) {
      const result = await docker(args)
      if (result.code !== 0 && args[0] !== "rm") {
        throw new MoveError(
          `the move failed (${why}), and putting ${name} back failed too: docker ${args[0]} ${said(result)}`,
        )
      }
    }
    throw new MoveError(`the move failed (${why}); ${name} is started again as it was`)
  }
  return [
    `Moved the database ${name} onto 127.0.0.1:${port} alone, keeping its data`,
    `its dump, proved to restore, is ${dumpPath}`,
    ...(leftover ? [leftover] : []),
    `${old} is stopped and kept; once the Dashboard reads its data, remove it with: ${removeLine(name)}`,
  ]
}

// The move for the container the guard names exposed for url, run once: a container already on loopback alone, or one the guard refuses for any other reason, is left alone with no lines.
export async function moveIfExposed(
  url: string,
  docker: Run,
  find: (url: string) => unknown = locate,
  wait?: (ms: number) => Promise<void>,
  dumpDir: string = dataDir(),
): Promise<string[]> {
  try {
    find(url)
    return []
  } catch (error) {
    if (!(error instanceof GuardError) || error.failure !== "exposed" || !error.located) return []
    const { owner, target } = error.located
    const parsed = new URL(url)
    // the user and the database from the URL, "postgres" when the URL names none (a first-run's `postgres://postgres@localhost` has a user, an empty pathname has neither); the values are percent-encoded in the URL, so decodeURIComponent strips any %20, %40 or % before pg_dump sees them
    const dumpUser = decodeURIComponent(parsed.username) || "postgres"
    const dumpDb = decodeURIComponent(parsed.pathname.replace(/^\//, "")) || "postgres"
    return moveToLoopback(owner.name, target.port, docker, wait, dumpDir, dumpUser, dumpDb)
  }
}
