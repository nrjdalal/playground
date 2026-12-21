import { constants } from "node:os"
import { join } from "node:path"

import { portlessDir } from "../../../../api/hono/src/lib/dev/proxy"
import { engineData, REPO } from "../ops-job/job"
import { beat } from "../ops-tick/tick"
import { dashboardCheckout, liveBranch } from "../playground/probe"
import { configOf, dashboardEnvText, JOB, keep, portsOf } from "./tunnel"

const data = engineData(JOB)

const stop = new AbortController()
let signal: NodeJS.Signals | undefined
for (const name of ["SIGHUP", "SIGINT", "SIGTERM"] as const)
  process.on(name, () => {
    signal ??= name
    stop.abort()
  })
const startedAt = new Date()
await keep({
  alias: async (argv) => {
    const child = Bun.spawn(argv, { stderr: "pipe", stdin: "ignore", stdout: "ignore" })
    const [text, code] = await Promise.all([new Response(child.stderr).text(), child.exited])
    return code === 0
      ? null
      : (text.trim().split(/\r?\n/).pop() || `ssh ended ${code}`).slice(0, 200)
  },
  config: async () => configOf(await dashboardEnvText(REPO, dashboardCheckout), process.env),
  data,
  routes: async () =>
    portsOf(
      await Bun.file(join(portlessDir(), "routes.json"))
        .text()
        .catch(() => null),
      liveBranch(),
    ),
  signal: stop.signal,
  spawn: (argv, line) => {
    const child = Bun.spawn(argv, { stderr: "pipe", stdin: "ignore", stdout: "ignore" })
    void (async () => {
      let rest = ""
      for await (const chunk of child.stderr.pipeThrough(new TextDecoderStream())) {
        const lines = (rest + chunk).split(/\r?\n/)
        rest = lines.pop()!
        lines.forEach(line)
      }
      if (rest) line(rest)
    })()
    return { exited: child.exited, kill: () => child.kill() }
  },
  ssh: Bun.which("ssh"),
  wait: (ms) =>
    new Promise<void>((done) => {
      const timer = setTimeout(done, ms)
      stop.signal.addEventListener("abort", () => (clearTimeout(timer), done()), { once: true })
    }),
})
await beat(
  join(data, "ops", `${JOB}.json`),
  startedAt,
  new Date(),
  `loop exited: ${signal?.slice(3) ?? "stopped"}`,
  JOB,
)
process.exit(signal ? 128 + constants.signals[signal] : 0)
