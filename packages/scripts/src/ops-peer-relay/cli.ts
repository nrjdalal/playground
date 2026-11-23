import { homedir, constants } from "node:os"
import { dirname, join } from "node:path"

import { peerEnvPath } from "../local-model/live"
import { engineData, REPO, sendAs } from "../ops-job/job"
import { beat } from "../ops-tick/tick"
import { envFile, JOB, keep } from "./relay"

const data = engineData(JOB)

// The far end runs from the far machine's main checkout, at this machine's main checkout's path, as spawn.sh --ssh assumes.
const common = Bun.spawnSync([
  "git",
  "-C",
  REPO,
  "rev-parse",
  "--path-format=absolute",
  "--git-common-dir",
])
const checkout = common.exitCode === 0 ? dirname(common.stdout.toString().trim()) : REPO

const stop = new AbortController()
let signal: NodeJS.Signals | undefined
for (const name of ["SIGHUP", "SIGINT", "SIGTERM"] as const)
  process.on(name, () => {
    signal ??= name
    stop.abort()
  })
const startedAt = new Date()
const tell = sendAs(JOB)
// a stop on a .env that does not read is the job's last stderr line, which ops-up reports
const failed = await keep({
  checkout,
  data,
  envText: envFile(peerEnvPath(REPO)),
  home: process.env.HOME || homedir(),
  notify: (text) => tell("ops", text),
  signal: stop.signal,
}).then(
  () => undefined,
  (error: Error) => error.message,
)
if (failed) console.error(`${JOB}: ${failed}`)
await beat(
  join(data, "ops", `${JOB}.json`),
  startedAt,
  new Date(),
  failed ? `stopped: ${failed}` : `loop exited: ${signal?.slice(3) ?? "stopped"}`,
  JOB,
)
process.exit(signal ? 128 + constants.signals[signal] : failed ? 1 : 0)
