import { afterAll, describe, expect, test } from "bun:test"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { check, INSPECT_TIMEOUT_MS } from "../../../scripts/hooks/no-mac-web-build"

const root = join(import.meta.dir, "..", "..", "..")
const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { force: true, recursive: true })
})

// A Docker VM's memory in kB, as /proc/meminfo reads it: an 8 GiB OrbStack VM (MemTotal measured) and the 3.1 GB VM of 21 Oct.
const ROOMY = { available: 6_291_456, total: 8_195_176 }
const SMALL = { available: 2_000_000, total: 3_027_000 }

type Memory = typeof ROOMY | "error" | "garbled" | "hung" | "no-available"

// A scratch config folder with the dashboard supervisor's dashboard-db (`missing`, `unreadable` or the text to write), a runner host (`ip`, the data folder's ip file's text, and `runnerHost`, RUNNER_HOST, each left out when unset) and a stub docker whose inspect answers as `answer` says and whose exec prints the VM's meminfo as `memory` says, logging each call.
const dashboard = (
  answer: "error" | "gone" | "hung" | "running" | "stopped",
  db: string = "playground-dashboard-db",
  host: { ip?: string; runnerHost?: string } = { ip: "203.0.113.7\n" },
  memory: Memory = SMALL,
) => {
  const dir = mkdtempSync(join(tmpdir(), "no-mac-web-build-"))
  dirs.push(dir)
  const state = join(dir, "config", "playground", "ops", "dashboard")
  mkdirSync(state, { recursive: true })
  if (db === "unreadable") mkdirSync(join(state, "dashboard-db"))
  else if (db !== "missing") writeFileSync(join(state, "dashboard-db"), db === "" ? "" : `${db}\n`)
  const bin = join(dir, "bin")
  mkdirSync(bin)
  const reply = {
    error: 'echo "Cannot connect to the Docker daemon at unix:///var/run/docker.sock" >&2; exit 1',
    gone: 'echo "Error: No such object: ${@: -1}" >&2; exit 1',
    hung: "sleep 20",
    running: "echo true",
    stopped: "echo false",
  }[answer]
  const meminfo =
    typeof memory === "object"
      ? `printf 'MemTotal:       %s kB\\nMemFree:        1000 kB\\nMemAvailable:   %s kB\\n' ${memory.total} ${memory.available}`
      : {
          error: 'echo "Error response from daemon: container is not running" >&2; exit 1',
          garbled: "echo 'MemTotal: lots'; echo 'MemAvailable: some'",
          hung: "sleep 20",
          "no-available": "printf 'MemTotal:       8195176 kB\\nMemFree:        7000000 kB\\n'",
        }[memory]
  writeFileSync(
    join(bin, "docker"),
    `#!/bin/bash\necho "$*" >> "${dir}/calls"\nif [ "$1" = exec ]; then ${meminfo}; exit; fi\n${reply}\n`,
  )
  chmodSync(join(bin, "docker"), 0o755)
  const data = join(dir, "config", "playground")
  if (host.ip !== undefined) {
    mkdirSync(join(data, "ops", "runner-host"), { recursive: true })
    writeFileSync(join(data, "ops", "runner-host", "ip"), host.ip)
  }
  const environment = {
    CLAUDE_CONFIG_DIR: join(dir, "config"),
    PLAYGROUND_DATA_DIR: data,
    HOME: dir,
    PATH: `${bin}:/usr/bin:/bin`,
    ...(host.runnerHost === undefined ? {} : { RUNNER_HOST: host.runnerHost }),
  }
  const bash = (command: string) =>
    check(
      JSON.stringify({
        cwd: root,
        hook_event_name: "PreToolUse",
        tool_input: { command },
        tool_name: "Bash",
      }),
      environment,
    )
  const calls = () =>
    existsSync(join(dir, "calls")) ? readFileSync(join(dir, "calls"), "utf8") : ""
  return { bash, calls }
}

describe("a web image build on the Mac is refused while the live dashboard's Postgres runs in a VM without the room", () => {
  test.each([
    ["compose build with no service", "docker compose build"],
    ["compose build --no-cache", "docker compose build --no-cache"],
    ["compose build web", "docker compose build web"],
    ["docker in capitals", "DOCKER compose build web"],
    ["web among the services", "docker compose build --no-cache api web"],
    [
      "compose build past a project option, which names no service",
      "docker compose build --profile p",
    ],
    ["compose build past -f, which names no service", "docker compose build -f a.yml"],
    ["compose options before build", "docker compose -f docker-compose.yml -p x build web"],
    ["compose up --build", "docker compose up --build"],
    ["compose up, which builds a missing image", "docker compose up"],
    ["portless's compose up through bunx (#1083)", "bunx portless compose up -d"],
    ["compose up -d web", "docker compose up -d web"],
    ["compose create", "docker compose create"],
    ["compose run web", "docker compose run --rm -e X=1 web sh"],
    ["docker-compose", "docker-compose build web"],
    ["docker build -f", "docker build -f web/next/Dockerfile --secret id=dotenv,src=.env ."],
    ["docker build --file=./", "docker build --file=./web/next/Dockerfile ."],
    [
      "an absolute Dockerfile path",
      "docker build -f /x/dispatcher/web/next/Dockerfile /x/dispatcher",
    ],
    ["docker buildx build", "docker buildx build -f web/next/Dockerfile ."],
    ["docker image build", "docker image build -fweb/next/Dockerfile ."],
    ["after cd &&", "cd /tmp && docker compose build web"],
    ["through bash -c", "bash -c 'docker compose build web'"],
    ["through run-slot", "~/.playground/ops/run-slot.sh w -- docker compose build web"],
    ["through env", "env NODE_ENV=production docker compose build"],
    ["a service it cannot read", "docker compose build $SERVICE"],
    ["a Dockerfile it cannot read", "docker build -f $(cat which) ."],
    [
      "web/start's image through run-slot, as a session ran it",
      'S=/Users/me/.playground/scratch/kqzh8x-worker; ~/.playground/ops/run-slot.sh kqzh8x-worker -- docker build -f web/start/Dockerfile --secret id=dotenv,src=.env -t zs-987-start-smoke . > $S/b-docker-start.log 2>&1; echo "docker build exit $?"',
    ],
    ["web/vite's Dockerfile", "docker build -f web/vite/Dockerfile ."],
    ["web/start's Dockerfile after ./", "docker build -f ./web/start/Dockerfile ."],
    ["web/start's Dockerfile as --file=", "docker build --file=web/start/Dockerfile ."],
    ["web/start's Dockerfile attached to -f", "docker buildx build -fweb/start/Dockerfile ."],
    ["compose build web-start", "docker compose build web-start"],
    ["compose up of web-vite", "docker compose up -d web-vite"],
    ["compose run web-start", "docker compose run --rm web-start sh"],
    ["-f= with the Dockerfile attached", "docker build -f=web/next/Dockerfile ."],
    ["a doubled slash", "docker build -f web//next/Dockerfile ."],
    ["a ./ inside the path", "docker build -f web/next/./Dockerfile ."],
    ["./ before and inside the path", "docker build -f ./web/./next/Dockerfile ."],
    ["a .. inside the path", "docker build -f web/next/../next/Dockerfile ."],
    ["a lowercase dockerfile, on a case-blind disk", "docker build -f web/next/dockerfile ."],
    ["an uppercase folder, on a case-blind disk", "docker build -f WEB/next/Dockerfile ."],
    ["the default Dockerfile of a web app's context", "docker build web/next"],
    [
      "the default Dockerfile past the build's options",
      "docker build -t x --target runner web/start/",
    ],
    [
      "a Dockerfile relative to a web app's folder",
      "cd web/next && docker build -f Dockerfile ../..",
    ],
    ["a default Dockerfile from a web app's folder", "cd web/next && docker build ."],
    ["buildx bake, whose targets it cannot read", "docker buildx bake web"],
    ["docker bake", "docker bake"],
    [
      "a doubled -f, whose last one wins",
      "docker build -f api/hono/Dockerfile -f web/next/Dockerfile .",
    ],
    ["a short-flag cluster ending in f", "docker build -qf web/next/Dockerfile ."],
    ["a short-flag cluster with the Dockerfile attached", "docker build -qfweb/next/Dockerfile ."],
    ["a context it cannot read beside a relative -f", 'docker build -f Dockerfile "$U"'],
    [
      "a remote context in a variable beside a relative -f",
      'U=https://github.com/o/r.git#main:web/next; docker build -f Dockerfile "$U"',
    ],
    ["a context it cannot read beside the api's -f", 'docker build -f api/hono/Dockerfile "$X"'],
    ["a glob in the Dockerfile's name", "docker build -f web/next/Doc*file ."],
    [
      "a trailing empty -f, which Docker reads as none",
      "docker build -f web/next/Dockerfile -f '' web/next",
    ],
    ["a trailing empty --file=", "docker build -f web/next/Dockerfile --file= web/next"],
    ["a trailing empty -f=", "docker build -f web/next/Dockerfile -f= web/next"],
    ["an empty -f alone", "docker build -f '' web/next"],
    ["an empty --file= alone", "docker build --file= web/next"],
    ["a glob in the Dockerfile's folder", "docker build -f w*/next/Dockerfile ."],
    ["a glob context", "docker build w*/next"],
    ["a brace context", "docker build {web/next,x}"],
    ["a context on stdin beside -f", "docker build -f Dockerfile - < ctx.tar"],
    ["a git URL context", "docker build https://github.com/o/r.git#main:web/next"],
    ["a git URL context with no ref", "docker build https://github.com/o/r.git#:web/next"],
    ["a github.com context", "docker build github.com/o/r#main:web/next"],
    [
      "a remote context beside -f",
      "docker build -f Dockerfile https://github.com/o/r.git#main:web/next",
    ],
    ["-f - with the Dockerfile on stdin", "docker build -f - . < web/next/Dockerfile"],
    ["a context of - with the Dockerfile on stdin", "docker build - < web/next/Dockerfile"],
    [
      "a relative Dockerfile in a folder it cannot read",
      'cd "$(cat dir)" && docker build -f Dockerfile .',
    ],
  ])("%s", async (_, command) => {
    const { bash, calls } = dashboard("running")
    const reason = await bash(command)
    expect(reason).toContain("no-mac-web-build hook refuses")
    expect(reason).toContain("playground-dashboard-db")
    expect(reason).toContain("ci.sh web HEAD")
    expect(calls()).toBe(
      "inspect -f {{.State.Running}} playground-dashboard-db\nexec playground-dashboard-db cat /proc/meminfo\n",
    )
  })
})

describe("a refusal names the Dockerfile or service it read", () => {
  test.each([
    ["docker build -f web/start/Dockerfile .", "docker build -f web/start/Dockerfile"],
    ["docker build --file=./web/vite/Dockerfile .", "docker build -f ./web/vite/Dockerfile"],
    ["docker build -f web/next/Dockerfile .", "docker build -f web/next/Dockerfile"],
    ["docker build -f $(cat which) .", "docker build -f a Dockerfile it cannot read"],
    ["docker compose build web-start", "docker compose build of the web-start service"],
    ["docker compose up -d api web", "docker compose up of the web service"],
    ["docker compose build", "docker compose build of every service, web's among them"],
    ["docker compose build $SERVICE", "docker compose build of a service it cannot read"],
    ["docker build -f=web/next/Dockerfile .", "docker build -f web/next/Dockerfile"],
    ["docker build web/next", "docker build web/next, whose default Dockerfile is a web app's"],
    ["docker buildx bake web", "docker buildx bake, whose targets it cannot read"],
    ["docker build -f - .", "docker build with its Dockerfile on stdin, which it cannot read"],
    ["docker build -", "docker build with its Dockerfile on stdin, which it cannot read"],
    [
      "docker build -f Dockerfile - < ctx.tar",
      "docker build with its context on stdin, which it cannot read",
    ],
    [
      "docker build github.com/o/r#main:web/next",
      "docker build of a remote context, github.com/o/r#main:web/next, which it cannot read",
    ],
    [
      'cd "$(cat dir)" && docker build -f Dockerfile .',
      "docker build -f Dockerfile in a folder it cannot read",
    ],
  ])("%s", async (command, what) => {
    expect(await dashboard("running").bash(command)).toStartWith(
      `no-mac-web-build hook refuses ${what}: `,
    )
  })
})

describe("every other build runs, and asks Docker nothing", () => {
  test.each([
    ["the api image alone", "docker compose build --no-cache api"],
    ["the api image alone past a project option", "docker compose build --progress plain api"],
    ["the api Dockerfile", "docker build -f api/hono/Dockerfile ."],
    ["a Dockerfile under a web app's subfolder", "docker build -f web/start/docker/Dockerfile ."],
    [
      "a Dockerfile of another folder named like a web app",
      "docker build -f webapp/start/Dockerfile .",
    ],
    ["a compose service named like web", "docker compose build website"],
    ["web/start's help", "docker build -f web/start/Dockerfile --help"],
    ["a printed web/start build", "echo docker build -f web/start/Dockerfile ."],
    ["a web/start build over ssh", "ssh root@203.0.113.7 docker build -f web/start/Dockerfile ."],
    ["the api Dockerfile as -f=", "docker build -f=api/hono/Dockerfile ."],
    ["the default Dockerfile of the api's context", "docker build api/hono"],
    ["the repo root's default Dockerfile", "docker build ."],
    ["an image tagged like a web app", "docker build -t web/next:dev -f api/hono/Dockerfile ."],
    ["a tag like a web app with the default Dockerfile", "docker build --tag web/next ."],
    ["an option's value under a web app", "docker build --iidfile web/next/id api/hono"],
    [
      "a Dockerfile relative to the api's folder",
      "cd api/hono && docker build -f Dockerfile ../..",
    ],
    ["bake's help", "docker buildx bake --help"],
    ["bake's --print, which builds nothing", "docker buildx bake --print"],
    ["bake's --list, which builds nothing", "docker buildx bake --list targets"],
    ["bake's --list=, which builds nothing", "docker buildx bake --list=variables"],
    [
      "the api Dockerfile through a path that is not normalized",
      "docker build -f ./api/../api/hono/Dockerfile .",
    ],
    ["the api Dockerfile in another case", "docker build -f API/hono/dockerfile ."],
    [
      "the api Dockerfile with the api's folder as context",
      "docker build -f api/hono/Dockerfile api/hono",
    ],
    ["a glob in an option's value", "docker build --build-arg A=w* -f api/hono/Dockerfile ."],
    ["an empty -f with the api's folder as context", "docker build -f '' api/hono"],
    ["a quoted star in the tag", "docker build -t 'w*' -f api/hono/Dockerfile ."],
    [
      "a doubled -f whose last one is the api's",
      "docker build -f web/next/Dockerfile -f api/hono/Dockerfile .",
    ],
    [
      "a short-flag cluster ending in f, naming the api's",
      "docker build -qf api/hono/Dockerfile .",
    ],
    [
      "a short-flag cluster ending in t, tagged like a web app",
      "docker build -qt web/next -f api/hono/Dockerfile .",
    ],
    [
      "a Dockerfile named like a web one in a deeper folder",
      "docker build -f web/next/sub/Dockerfile .",
    ],
    ["a build sent to the box", "bash ~/.playground/ops/runner-host/ci.sh web HEAD"],
    ["a build over ssh", "ssh root@203.0.113.7 docker compose build web"],
    ["up with --no-build", "docker compose up -d --no-build web"],
    ["up of the api alone", "docker compose up -d api"],
    ["run of the api, web only in its command", "docker compose run --rm api echo web"],
    ["another docker call", "docker ps"],
    ["compose build's help", "docker compose build --help"],
    ["a printed command", "echo docker compose build web"],
    ["a commit message", "git commit -m 'docker compose build web'"],
  ])("%s", async (_, command) => {
    const { bash, calls } = dashboard("running")
    expect(await bash(command)).toBeUndefined()
    expect(calls()).toBe("")
  })
})

describe("with no runner host set, the dashboard's container decides, and a refusal names the routes that exist", () => {
  test.each([
    ["no RUNNER_HOST and no ip file, the container stopped", "stopped" as const, {}],
    ["no RUNNER_HOST and no ip file, the container gone", "gone" as const, {}],
    [
      "an ip file holding no address, the container stopped",
      "stopped" as const,
      { ip: "not-an-address\n" },
    ],
  ])("%s: the build runs", async (_, answer, host) => {
    const { bash, calls } = dashboard(answer, "playground-dashboard-db", host)
    expect(await bash("docker compose build web")).toBeUndefined()
    expect(calls()).toBe("inspect -f {{.State.Running}} playground-dashboard-db\n")
  })

  test.each([
    [
      "runs",
      "running" as const,
      "playground-dashboard-db",
      "the live dashboard's Postgres (playground-dashboard-db) runs in this Mac's Docker VM",
    ],
    ["is missing", "stopped" as const, "missing", "there is no dashboard-db"],
    ["is unreadable", "stopped" as const, "unreadable", "dashboard-db could not be read"],
    [
      "Docker cannot answer for",
      "error" as const,
      "playground-dashboard-db",
      "Cannot connect to the Docker daemon",
    ],
  ])("a dashboard Postgres that %s refuses, naming no ci.sh route", async (_, answer, db, why) => {
    const reason = await dashboard(answer, db, {}).bash("docker compose build web")
    expect(reason).toContain(
      "no-mac-web-build hook refuses docker compose build of the web service",
    )
    expect(reason).toContain(why)
    expect(reason).toContain(
      "No runner host is set (RUNNER_HOST, or the data folder's ops/runner-host/ip), so there is no box to build it on, and the live dashboard's Postgres stays up: set one up (a peer machine of your own user, by scripts/ops/README.md's runner-host section, then write its address to that ip file), or build the web image on a machine with no live dashboard running.",
    )
    expect(reason).toContain("The api image still builds here (docker compose build api).")
    expect(reason).not.toContain("ci.sh")
  })

  test("a RUNNER_HOST ending in a newline is no host, as ci.sh reads it", async () => {
    const { bash } = dashboard("running", "playground-dashboard-db", {
      runnerHost: "203.0.113.7\n",
    })
    expect(await bash("docker compose build web")).toContain("No runner host is set")
  })

  test.each([
    ["the ip file holds an address", { ip: "203.0.113.7\n" }],
    ["RUNNER_HOST is set", { runnerHost: "203.0.113.7" }],
  ])("when %s, the refusal stays as it was", async (_, host) => {
    const { bash, calls } = dashboard("running", "playground-dashboard-db", host)
    expect(await bash("docker compose build web")).toBe(
      "no-mac-web-build hook refuses docker compose build of the web service: the live dashboard's Postgres (playground-dashboard-db) runs in this Mac's Docker VM, which has 3.09 GB in all and 1.90 GiB free, and a web image build runs beside it only with 8 GB in all (an 8 GiB VM's kernel keeps part, so 8 GB and not 8 GiB) and 6 GiB free, since it peaks at about 4 GB over baseline and past the VM's memory its out-of-memory killer takes the dashboard's database. Build the web image on the box instead: commit, then from the checkout run bash ~/.playground/ops/runner-host/ci.sh web HEAD, which builds HEAD's tree there and never on the Mac. The api image still builds here (docker compose build api).",
    )
    expect(calls()).toBe(
      "inspect -f {{.State.Running}} playground-dashboard-db\nexec playground-dashboard-db cat /proc/meminfo\n",
    )
  })
})

describe("the dashboard's container decides", () => {
  test.each([
    ["not running", "stopped" as const],
    ["gone", "gone" as const],
  ])("a web build runs when dashboard-db names a container that is %s", async (_, answer) => {
    expect(await dashboard(answer).bash("docker compose build web")).toBeUndefined()
  })

  test.each([
    ["missing", "running" as const, "missing", "no dashboard-db"],
    ["empty", "stopped" as const, "", "dashboard-db names no container"],
    ["unreadable", "stopped" as const, "unreadable", "dashboard-db could not be read"],
    [
      "named but Docker errs",
      "error" as const,
      "playground-dashboard-db",
      "Cannot connect to the Docker daemon",
    ],
  ])(
    "a dashboard-db that is %s refuses, since the hook cannot tell",
    async (_, answer, db, why) => {
      const reason = await dashboard(answer, db).bash("docker compose build web")
      expect(reason).toContain("no-mac-web-build hook refuses")
      expect(reason).toContain(why)
      expect(reason).toContain("ci.sh web HEAD")
    },
  )

  test("with no docker on PATH it refuses, since it cannot ask", async () => {
    const dir = mkdtempSync(join(tmpdir(), "no-mac-web-build-"))
    dirs.push(dir)
    mkdirSync(join(dir, "playground", "ops", "dashboard"), { recursive: true })
    writeFileSync(
      join(dir, "playground", "ops", "dashboard", "dashboard-db"),
      "playground-dashboard-db\n",
    )
    const raw = JSON.stringify({
      cwd: root,
      tool_input: { command: "docker compose build web" },
      tool_name: "Bash",
    })
    const reason = await check(raw, {
      CLAUDE_CONFIG_DIR: dir,
      PLAYGROUND_DATA_DIR: join(dir, "playground"),
      HOME: dir,
      PATH: join(dir, "none"),
      RUNNER_HOST: "203.0.113.7",
    })
    expect(reason).toContain("no docker on PATH")
  })

  test.each([
    ["8 GiB with 6 GiB free", ROOMY],
    ["exactly 8 GB with 6 GiB free", { available: 6_291_456, total: 7_812_500 }],
  ])("while it runs, a web build runs when the VM has %s", async (_, memory) => {
    const { bash, calls } = dashboard("running", "playground-dashboard-db", undefined, memory)
    expect(await bash("docker compose build web")).toBeUndefined()
    expect(calls()).toBe(
      "inspect -f {{.State.Running}} playground-dashboard-db\nexec playground-dashboard-db cat /proc/meminfo\n",
    )
  })

  test.each([
    [
      "8 GiB with 5.9 GiB free",
      { available: 6_186_598, total: 8_195_176 },
      "8.39 GB in all and 5.89 GiB free",
    ],
    [
      "7.9 GB in all",
      { available: 6_291_456, total: 7_714_843 },
      "7.89 GB in all and 6.00 GiB free",
    ],
  ])(
    "while it runs, a web build is refused when the VM has %s, naming both figures and both thresholds",
    async (_, memory, figures) => {
      const reason = await dashboard("running", "playground-dashboard-db", undefined, memory).bash(
        "docker compose build web",
      )
      expect(reason).toContain(`which has ${figures}`)
      expect(reason).toContain("only with 8 GB in all")
      expect(reason).toContain("and 6 GiB free")
      expect(reason).toContain("ci.sh web HEAD")
    },
  )

  test.each([
    ["through run-slot", "~/.playground/ops/run-slot.sh w -- docker compose build web"],
    ["through env", "env NODE_ENV=production docker compose build web"],
    ["through bash -c", "bash -c 'docker compose build web'"],
    ["backgrounded alone", "docker compose build web &"],
    ["beside an api build", "docker compose build api && docker compose build web"],
  ])("while it runs, one web build %s runs when the VM has the room", async (_, command) => {
    const { bash, calls } = dashboard("running", "playground-dashboard-db", undefined, ROOMY)
    expect(await bash(command)).toBeUndefined()
    expect(calls()).toBe(
      "inspect -f {{.State.Running}} playground-dashboard-db\nexec playground-dashboard-db cat /proc/meminfo\n",
    )
  })

  test.each([
    [
      "two builds backgrounded side by side",
      "docker compose build web & docker build -f web/next/Dockerfile .",
    ],
    ["the same build twice at once", "docker compose build web & docker compose build web"],
    ["two builds one after the other", "docker compose build web; docker compose build web"],
    ["a loop that backgrounds one", "for i in 1 2; do docker compose build web & done"],
    ["a while loop", "while true; do docker compose build web; done"],
    ["a function called twice", "f() { docker compose build web; }; f; f"],
  ])(
    "while it runs, a call that may start more than one web build is refused though the VM has the room: %s",
    async (_, command) => {
      const { bash, calls } = dashboard("running", "playground-dashboard-db", undefined, ROOMY)
      const reason = await bash(command)
      expect(reason).toContain("this call may start more than one web image build")
      expect(reason).toContain("covers one")
      expect(reason).toContain("ci.sh web HEAD")
      expect(calls()).not.toContain("exec")
    },
  )

  test.each([
    ["stopped", "stopped" as const],
    ["gone", "gone" as const],
  ])(
    "a call with two web builds still runs when the dashboard's container is %s",
    async (_, answer) => {
      expect(
        await dashboard(answer).bash("docker compose build web & docker compose build web"),
      ).toBeUndefined()
    },
  )

  test.each([
    ["exits non-zero", "error" as const, "container is not running"],
    ["reads no number", "garbled" as const, "no MemTotal and MemAvailable"],
    ["has no MemAvailable line", "no-available" as const, "no MemTotal and MemAvailable"],
  ])(
    "while it runs, a meminfo read that %s refuses, since the hook cannot tell the VM's room",
    async (_, memory, why) => {
      const reason = await dashboard("running", "playground-dashboard-db", undefined, memory).bash(
        "docker compose build web",
      )
      expect(reason).toContain("so it cannot tell whether the VM has room")
      expect(reason).toContain(why)
      expect(reason).toContain("ci.sh web HEAD")
    },
  )

  // The timeout of guards, which runs the hook on Bash, in each settings file Claude Code reads, in ms.
  const registered = ["scripts/factory-settings.json", ".claude/settings.json"].map((settings) => {
    const { hooks } = JSON.parse(readFileSync(join(root, settings), "utf8")) as {
      hooks: { PreToolUse: { hooks: { command: string; timeout: number }[] }[] }
    }
    const timeout =
      hooks.PreToolUse.flatMap((e) => e.hooks).find((h) =>
        h.command.includes("scripts/hooks/bundled/guards.js"),
      )?.timeout ?? NaN
    return [settings, timeout * 1000] as const
  })

  test.each(registered)(
    "%s registers a timeout past the inspect's, with room to answer",
    (_, ms) => {
      expect(ms).toBeGreaterThan(INSPECT_TIMEOUT_MS + 4000)
    },
  )

  // The stub's sleep outlives the killed bash and holds its pipes, so this reaches the read's backstop too; a hook that waited on them would run past this test's time, the hook's registered timeout.
  test(
    "a Docker that never answers refuses inside the hook's registered timeout",
    async () => {
      const reason = await dashboard("hung").bash("docker compose build web")
      expect(reason).toContain(`gave no answer in ${INSPECT_TIMEOUT_MS / 1000}s`)
      expect(reason).toContain("ci.sh web HEAD")
    },
    Math.min(...registered.map(([, ms]) => ms)),
  )

  test(
    "a meminfo read that never answers refuses inside the hook's registered timeout",
    async () => {
      const reason = await dashboard("running", "playground-dashboard-db", undefined, "hung").bash(
        "docker compose build web",
      )
      expect(reason).toContain(
        `gave no answer within the ${INSPECT_TIMEOUT_MS / 1000}s it shares with docker inspect`,
      )
      expect(reason).toContain("so it cannot tell whether the VM has room")
    },
    Math.min(...registered.map(([, ms]) => ms)),
  )
})
