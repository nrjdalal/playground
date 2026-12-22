// Docker for the move's tests: a small machine in memory, holding one Postgres container the move dumps, proves and moves.
import { randomUUID } from "node:crypto"
import { readdirSync, writeFileSync } from "node:fs"

import { type Docker, GuardError } from "../../../../../../api/hono/src/lib/sessions/guard"
import type { Run } from "../../../../../../api/hono/src/lib/setup/container"

export const PORT = 55432
export const NAME = "playground-dashboard-db-Ab12"
export const SECRET = randomUUID()
export const URL = `postgres://postgres:${SECRET}@localhost:${PORT}/postgres`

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
export type Dump = {
  content?: string
  freeKb?: number
  live?: string[]
  restored?: string[]
}

export const HELD = [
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
export const fakeDocker = (hostIp: string, fail: Record<string, number> = {}, dump: Dump = {}) => {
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

export const noWait = async () => {}

export const isDump = (args: string[]): boolean =>
  args[0] === "exec" && args[2] === "sh" && args.some((arg) => arg.includes("pg_dump -Fc"))

// the throwaway container a move started to restore its dump into
export const PROOF = new RegExp(`^${NAME}-proof-[0-9a-f]{8}$`)

export const writes = (calls: string[][]) =>
  calls.filter(([verb]) => !["inspect", "ps", "exec"].includes(verb!))

// the container's copy of the dump was removed
export const cleared = (calls: string[][]) =>
  calls.some(
    ([verb, , sub, flag, path]) =>
      verb === "exec" && sub === "rm" && flag === "-f" && /^\/tmp\/pg_dump_/.test(path ?? ""),
  )

export const dumpIn = (dir: string): string =>
  readdirSync(dir).find((name) => name.startsWith("pg_dump_")) ?? ""
