// PreToolUse hook: refuses a web image build on the Mac while the live dashboard's Postgres runs in the same Docker VM without 8 GB in all and 6 GiB free, since a tester's web build on 21 Oct took the VM past its memory and its out-of-memory killer took every Postgres in it, the dashboard's included.
import { join, posix } from "node:path"

import { dataDirOf } from "../../packages/env/src/data-dir"
import {
  DOCKERS,
  type DockerBuild,
  dockerBuild,
  portlessCompose,
  positionals,
  COMPOSE_SERVICE_TAKES,
} from "./docker-build"
import { input } from "./input"
import { fromFactory } from "./role"
import {
  type Command,
  type Env,
  knownVariables,
  lex,
  marked,
  type Parsed,
  places,
  PRINTERS,
  program,
  run,
  type Visit,
  type Word,
} from "./shell"

// docker inspect and the meminfo read after it share this deadline, inside the guards hook's 13 s deadline, so its own reason comes first, and a Docker VM wedged by memory is the case this hook is for; a second later the read gives up even on pipes the killed process left open.
export const INSPECT_TIMEOUT_MS = 8_000
// A web app's Dockerfile, /web/<app>/Dockerfile at the end of the absolute path the hook resolves, read case-blind as macOS's disk reads it.
const WEB_DOCKERFILE = /\/web\/[^/]+\/Dockerfile$/i
// docker build's long options that take the next word as their value (docker buildx build --help, and the legacy builder's), so its one positional, the context, is read past them.
const IMAGE_TAKES = new Set([
  "--add-host",
  "--allow",
  "--annotation",
  "--attest",
  "--build-arg",
  "--build-context",
  "--builder",
  "--cache-from",
  "--cache-to",
  "--call",
  "--cgroup-parent",
  "--cpu-period",
  "--cpu-quota",
  "--cpu-shares",
  "--cpuset-cpus",
  "--cpuset-mems",
  "--file",
  "--iidfile",
  "--isolation",
  "--label",
  "--memory",
  "--memory-swap",
  "--metadata-file",
  "--network",
  "--no-cache-filter",
  "--output",
  "--platform",
  "--policy",
  "--progress",
  "--provenance",
  "--resource",
  "--sbom",
  "--secret",
  "--security-opt",
  "--shm-size",
  "--ssh",
  "--tag",
  "--target",
  "--ulimit",
])
// docker build's short options that take a value: in a cluster (-qf x) the rest of the cluster after one, else the next word.
const SHORT_TAKES = new Set(["c", "f", "m", "o", "t"])
// A remote build context as the Docker CLI tells one: a <scheme>:// URL, git@ or a github.com/ path, whose Dockerfile lives where the hook cannot read.
const REMOTE = /^(?:[a-z][a-z0-9+.-]*:\/\/|git@|github\.com\/)/i
// A web app's compose service: web, or web-<app>.
const WEB_SERVICE = /^web(?:-.+)?$/
const API_HERE = "The api image still builds here (docker compose build api)."
const BOX_ROUTE = `Build the web image on the box instead: commit, then from the checkout run bash ~/.playground/ops/runner-host/ci.sh web HEAD, which builds HEAD's tree there and never on the Mac. ${API_HERE}`
const NO_HOST_ROUTE = `No runner host is set (RUNNER_HOST, or the data folder's ops/runner-host/ip), so there is no box to build it on, and the live dashboard's Postgres stays up: set one up (a peer machine of your own user, by scripts/ops/README.md's runner-host section, then write its address to that ip file), or build the web image on a machine with no live dashboard running. ${API_HERE}`

// Whether a runner host is set, read as ci.sh's IP= line and its address check read it: RUNNER_HOST, else the data folder's ops/runner-host/ip with its trailing newlines stripped as $(cat) strips them, holding an IPv4 address.
async function hasRunnerHost(environment: Record<string, string | undefined>): Promise<boolean> {
  const ip =
    environment.RUNNER_HOST ||
    (
      await Bun.file(join(dataDirOf(environment), "ops", "runner-host", "ip"))
        .text()
        .catch(() => "")
    ).replace(/\n+$/, "")
  return /^[0-9]{1,3}(\.[0-9]{1,3}){3}$/.test(ip)
}

// compose build, or a compose up, create or run that builds a web app's missing image (every one without --no-build, since docker-compose.yml names no image), when it names no service, a web app's among them, or a service the hook cannot read; run's first word is its one service.
function composeBuild({ rest, sub }: DockerBuild): string | undefined {
  const words = positionals(rest, COMPOSE_SERVICE_TAKES)
  const services = sub === "run" ? words.slice(0, 1) : words
  if (services.length === 0) return `docker compose ${sub} of every service, web's among them`
  if (services.some((s) => marked(s.value)))
    return `docker compose ${sub} of a service it cannot read`
  const web = services.find((s) => WEB_SERVICE.test(s.value))
  if (web) return `docker compose ${sub} of the ${web.value} service`
}

// docker build's words as the Docker CLI reads them: the Dockerfile the last -f or --file names (-f x, -fx, -f=x, a cluster such as -qf x, --file=x), an empty one naming none, and the positionals, the context among them, past each option's value.
function buildWords(args: Word[]): { contexts: Word[]; file?: Word } {
  const named = (value?: Word) => (value?.value ? value : undefined)
  let file: Word | undefined
  const contexts: Word[] = []
  for (let k = 0; k < args.length; k++) {
    const word = args[k]
    const v = word.value
    if (v.startsWith("--")) {
      if (v.startsWith("--file=")) file = named({ ...word, value: v.slice("--file=".length) })
      else if (IMAGE_TAKES.has(v)) {
        k++
        if (v === "--file") file = named(args[k])
      }
    } else if (v.startsWith("-") && v !== "-") {
      for (let i = 1; i < v.length; i++) {
        if (!SHORT_TAKES.has(v[i])) continue
        const rest = v.slice(i + 1)
        const value = rest ? { ...word, value: rest.replace(/^=/, "") } : args[++k]
        if (v[i] === "f") file = named(value)
        break
      }
    } else contexts.push(word)
  }
  return { contexts, file }
}

// docker build, buildx build, builder build or image build with a web app's Dockerfile, its -f path or else its context's default Dockerfile, read from each folder the shell may be in, or one the hook cannot read: a Dockerfile or context on stdin, a remote context, an unread path, or a relative one in an unread folder.
function imageBuild(args: Word[], folders: (string | undefined)[]): string | undefined {
  const { contexts, file } = buildWords(args)
  if (file?.value === "-" || (!file && contexts.some((c) => c.value === "-")))
    return "docker build with its Dockerfile on stdin, which it cannot read"
  if (contexts.some((c) => c.value === "-"))
    return "docker build with its context on stdin, which it cannot read"
  const remote = contexts.find((c) => REMOTE.test(c.value))
  if (remote) return `docker build of a remote context, ${remote.value}, which it cannot read`
  // a glob or brace word may name any path, as a part the reader cannot read may
  const unread = (w: Word) => marked(w.value) || Boolean(w.glob)
  if (file && unread(file)) return "docker build -f a Dockerfile it cannot read"
  if (contexts.some(unread)) return "docker build of a context it cannot read"
  // the contexts whose default Dockerfile the build reads, none when -f names one
  const defaults = file ? [] : contexts
  const named = file ? `docker build -f ${file.value}` : ""
  for (const path of file ? [file.value] : defaults.map((c) => posix.join(c.value, "Dockerfile"))) {
    for (const folder of posix.isAbsolute(path) ? [undefined] : folders) {
      if (!posix.isAbsolute(path) && folder === undefined)
        return `${named || `docker build ${defaults[0].value}`} in a folder it cannot read`
      if (WEB_DOCKERFILE.test(posix.resolve(folder ?? "/", path)))
        return (
          named || `docker build ${posix.dirname(path)}, whose default Dockerfile is a web app's`
        )
    }
  }
}

// What web image build a docker or docker-compose call runs, if any, from the folders the shell may be in; a bake is one, since it reads its targets from a file the hook does not, but for its --print and --list, which build nothing.
function webBuild(
  args: Word[],
  compose: boolean,
  folders: (string | undefined)[],
): string | undefined {
  const build = dockerBuild(args, compose)
  if (build?.kind === "compose") return composeBuild(build)
  if (build?.kind === "image") return imageBuild(build.rest, folders)
  if (build?.kind === "bake" && !build.rest.some((a) => /^--(?:print$|list(?:=|$))/.test(a.value)))
    return "docker buildx bake, whose targets it cannot read"
}

// The Docker VM's room a web build needs beside the dashboard's Postgres: an 8 GiB VM's kernel keeps part of it (8,391,860,224 bytes measured on OrbStack), so the total is 8 GB and not 8 GiB.
const MIN_TOTAL = 8e9
const MIN_FREE = 6 * 2 ** 30
const ROOM = "8 GB in all (an 8 GiB VM's kernel keeps part, so 8 GB and not 8 GiB) and 6 GiB free"

// Runs one docker call, killed at `ms`; undefined when it gives no answer by then, a second later even on pipes the killed process left open.
async function ask(
  docker: string,
  args: string[],
  environment: Record<string, string | undefined>,
  ms: number,
): Promise<[string, string, number] | undefined> {
  const p = Bun.spawn([docker, ...args], {
    env: { HOME: environment.HOME, PATH: environment.PATH },
    stderr: "pipe",
    stdout: "pipe",
    timeout: ms,
  })
  const answer = await Promise.race([
    Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]),
    new Promise<undefined>((done) => setTimeout(() => done(undefined), ms + 1000).unref()),
  ])
  return answer && !p.signalCode ? answer : undefined
}

const floor2 = (n: number) => (Math.floor(n * 100) / 100).toFixed(2)

// The Docker VM's MemTotal and MemAvailable, read from /proc/meminfo inside the running dashboard container, which shows the VM's own and starts no container: a reason to refuse when the VM lacks the room or the hook cannot tell, undefined when it has it.
async function lacksRoom(
  what: string,
  name: string,
  docker: string,
  environment: Record<string, string | undefined>,
  ms: number,
  route: () => Promise<string>,
): Promise<string | undefined> {
  const cannot = async (why: string) =>
    `no-mac-web-build hook refuses ${what}: the live dashboard's Postgres (${name}) runs in this Mac's Docker VM, and ${why}, so it cannot tell whether the VM has room for a web image build beside it, ${ROOM}. ${await route()}`
  const answer =
    ms > 0 ? await ask(docker, ["exec", name, "cat", "/proc/meminfo"], environment, ms) : undefined
  if (!answer)
    return cannot(
      `docker exec ${name} cat /proc/meminfo gave no answer within the ${INSPECT_TIMEOUT_MS / 1000}s it shares with docker inspect`,
    )
  const [out, err, code] = answer
  if (code !== 0)
    return cannot(
      `docker exec ${name} cat /proc/meminfo answered ${(err || out).trim().slice(0, 200) || `exit ${code}`}`,
    )
  const kb = (key: string) =>
    Number(new RegExp(`^${key}:\\s+(\\d+) kB$`, "m").exec(out)?.[1] ?? NaN) * 1024
  const total = kb("MemTotal")
  const free = kb("MemAvailable")
  if (!Number.isFinite(total) || !Number.isFinite(free))
    return cannot(`/proc/meminfo held no MemTotal and MemAvailable in kB`)
  if (total >= MIN_TOTAL && free >= MIN_FREE) return
  return `no-mac-web-build hook refuses ${what}: the live dashboard's Postgres (${name}) runs in this Mac's Docker VM, which has ${floor2(total / 1e9)} GB in all and ${floor2(free / 2 ** 30)} GiB free, and a web image build runs beside it only with ${ROOM}, since it peaks at about 4 GB over baseline and past the VM's memory its out-of-memory killer takes the dashboard's database. ${await route()}`
}

// The live dashboard's Postgres, as the dashboard supervisor last wrote its name to dashboard-db: a reason to refuse when it runs in a VM without the room or when the hook cannot tell, undefined when the named container is stopped or gone or the VM has the room.
async function dashboardRuns(
  what: string,
  environment: Record<string, string | undefined>,
  many: boolean,
): Promise<string | undefined> {
  const route = async () => ((await hasRunnerHost(environment)) ? BOX_ROUTE : NO_HOST_ROUTE)
  const cannot = async (why: string) =>
    `no-mac-web-build hook refuses ${what}: ${why}, so it cannot tell whether the live dashboard's Postgres runs in this Mac's Docker VM, where a web image build's memory takes the VM's out-of-memory killer to the dashboard's database. ${await route()}`
  let name: string
  try {
    name = (
      await Bun.file(join(dataDirOf(environment), "ops", "dashboard", "dashboard-db")).text()
    ).trim()
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT")
      return cannot("there is no dashboard-db in the dashboard supervisor's state folder")
    return cannot(`dashboard-db could not be read (${error})`)
  }
  if (!name)
    return cannot(
      "dashboard-db names no container, which the supervisor writes both when the dashboard has none and when its lookup failed",
    )
  const docker = Bun.which("docker", { PATH: environment.PATH ?? "" })
  if (!docker) return cannot("there is no docker on PATH to ask")
  const start = Date.now()
  const answer = await ask(
    docker,
    ["inspect", "-f", "{{.State.Running}}", name],
    environment,
    INSPECT_TIMEOUT_MS,
  )
  if (!answer)
    return cannot(`docker inspect ${name} gave no answer in ${INSPECT_TIMEOUT_MS / 1000}s`)
  const [out, err, code] = answer
  if (code === 0 && out.trim() === "false") return
  if (code !== 0 && /no such (?:object|container)/i.test(err)) return
  if (code === 0 && out.trim() === "true" && many)
    return `no-mac-web-build hook refuses ${what}: the live dashboard's Postgres (${name}) runs in this Mac's Docker VM, and this call may start more than one web image build, while the room it reads (${ROOM}) covers one. ${await route()}`
  if (code === 0 && out.trim() === "true")
    return lacksRoom(
      what,
      name,
      docker,
      environment,
      INSPECT_TIMEOUT_MS - (Date.now() - start),
      route,
    )
  return cannot(
    `docker inspect ${name} answered ${(err || out).trim().slice(0, 200) || `exit ${code}`}`,
  )
}

// Judges each web build a command runs through `judge`, which gets the build's description and the command.
const visitWith = (
  judge: (what: string, cmd: Command, env: Env) => Promise<string | undefined>,
): Visit => {
  // the build each command was judged by, since examine reads a run-slot.sh call again as the command it runs
  const judged = new WeakMap<Command, string>()
  return async (cmd, parsed, env) => {
    // each folder the shell may be in, and none named after a cd the reader could not read, whose folder may be any
    const folders = [
      ...places(env).map((e) => e.cwd),
      ...(env.cwdUnread || env.cwdAnywhere ? [undefined] : []),
    ]
    const what = webBuildOf(parsed, folders)
    if (!what || judged.get(cmd) === what) return
    judged.set(cmd, what)
    return judge(what, cmd, env)
  }
}

// The web build a command runs, if any: docker or docker-compose by name, a portless compose, a program word the hook cannot read, or docker named inside another program's words; a printer or ssh runs none.
function webBuildOf(
  { args, first, name }: Parsed,
  folders: (string | undefined)[],
): string | undefined {
  if (DOCKERS.has(name)) return webBuild(args, name === "docker-compose", folders)
  const compose = portlessCompose(name, args)
  if (compose) return webBuild(compose, true, folders)
  if (first && (first.unknown || marked(first.value)) && webBuild(args, false, folders))
    return webBuild(args, false, folders)
  if (PRINTERS.has(name) || name === "ssh") return
  const nested = args.findIndex(
    (a, j) =>
      DOCKERS.has(program(a.value)) &&
      webBuild(args.slice(j + 1), program(a.value) === "docker-compose", folders),
  )
  if (nested !== -1)
    return webBuild(
      args.slice(nested + 1),
      program(args[nested].value) === "docker-compose",
      folders,
    )
}

const BARE = (command: string) => command.replace(/[\\'"]/g, "")

// A bake, build or compose named anywhere, since compose up, create and run build a missing image too.
const BUILDS = /bake|build|compose/

// The cheap first look: quotes gone so bu'ild still counts; $'...' can spell any word, so it always counts.
const candidate = (command: string): boolean => command.includes("$'") || BUILDS.test(BARE(command))

const buildCall = (command: string): boolean =>
  /\bdocker/i.test(BARE(command)) && BUILDS.test(BARE(command))

async function inspect(raw: string, environment: Record<string, string | undefined>) {
  let payload: unknown
  try {
    payload = JSON.parse(raw)
  } catch {
    payload = undefined
  }
  if (typeof payload !== "object" || payload === null)
    return buildCall(raw)
      ? "no-mac-web-build hook could not parse its input, which reads as a docker build, so it refuses the call."
      : undefined
  const { cwd, tool_input: toolInput, tool_name: tool } = payload as Record<string, unknown>
  if (tool !== "Bash") return
  const command = (toolInput as { command?: unknown } | null)?.command
  if (typeof command !== "string" || !candidate(command)) return
  const directory = typeof cwd === "string" ? cwd : undefined
  const fresh = (): Env => ({
    cwd: directory,
    cwdSure: directory,
    files: new Map(),
    known: knownVariables(command, environment, directory),
    process: environment,
    vars: new Map(),
  })
  // A first walk counts the web builds the call may start, one a loop or a repeated call may run counting as two, since the room read covers one build.
  const builds = new Set<Command>()
  let repeated = false
  const first = fresh()
  await run(
    lex(command, first.known),
    first,
    visitWith(async (_what, cmd) => {
      builds.add(cmd.bareOf ?? cmd)
      repeated ||= Boolean(cmd.repeated)
      return undefined
    }),
  )
  const many = builds.size > 1 || repeated
  const env = fresh()
  return run(
    lex(command, env.known),
    env,
    visitWith((what, _cmd, e) => dashboardRuns(what, e.process, many)),
  )
}

// Fails closed only on a call that reads as a docker build: an error on any other call lets it run, so a parser bug cannot block every Bash command.
export async function check(
  raw: string,
  environment: Record<string, string | undefined> = process.env,
): Promise<string | undefined> {
  try {
    return await inspect(raw, environment)
  } catch (error) {
    let command = raw
    try {
      const parsed = JSON.parse(raw) as { tool_input?: { command?: unknown } }
      if (typeof parsed.tool_input?.command === "string") command = parsed.tool_input.command
    } catch {}
    if (!buildCall(command)) return
    return `no-mac-web-build hook could not read this call (${error}), which reads as a docker build, so it refuses it. Split it into plain commands and run them again.`
  }
}

if (import.meta.main) {
  const raw = await input("no-mac-web-build", "guard")
  const reason = (await fromFactory(raw)) ? await check(raw) : undefined
  if (reason) {
    console.error(reason)
    process.exit(2)
  }
}
