import { constants, homedir } from "node:os"
import { join } from "node:path"

import { localModelSettings, readPolicyOrDefaults } from "@packages/settings"

import { peerEnvText } from "../local-model/live"
import { addEntries } from "../machine-record/record"
import { engineData } from "../ops-job/job"
import { beat } from "../ops-tick/tick"
import { linkAt } from "./link"
import { JOB, keep, leaves } from "./tunnel"

const data = engineData(JOB)

const stop = new AbortController()
let signal: NodeJS.Signals | undefined
for (const name of ["SIGHUP", "SIGINT", "SIGTERM"] as const)
  process.on(name, () => {
    signal ??= name
    stop.abort()
  })
const startedAt = new Date()

const link = linkAt(join(data, "ops", `${JOB}.ssh.json`))
await keep({
  data,
  envText: () => peerEnvText(),
  every: (ms, tick) => {
    const timer = setInterval(tick, ms)
    return () => clearInterval(timer)
  },
  home: process.env.HOME || homedir(),
  leave: () => leaves(data, signal),
  link,
  machine: () => {
    const read = readPolicyOrDefaults(data)
    return read.refusal === undefined
      ? localModelSettings.get(read.settings, "localModels.machine")
      : ""
  },
  record: async (entries) => void (await addEntries(data, entries)),
  signal: stop.signal,
  spawn: (argv) => {
    const child = Bun.spawn(argv, {
      detached: true,
      stderr: "pipe",
      stdin: "ignore",
      stdout: "ignore",
    })
    return {
      exited: child.exited,
      kill: () => child.kill(),
      pid: child.pid,
      stderr: new Response(child.stderr).text(),
    }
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
