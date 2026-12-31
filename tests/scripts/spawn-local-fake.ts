import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { hostname } from "node:os"

import { launchAfterRm, lw, script, spawn, type Spawned } from "./spawn-fake"

// The local model's fakes for the spawn-local*.test.ts files, split so the shards spread them.
export const ID = "a7e37f18-1fa1-4cb2-a26e-4ff414fd4b27"
export const command = launchAfterRm
export const pinOf = (r: Spawned, name: string) =>
  readFileSync(lw(r.home, "backends", name), "utf8").toString()

// The model switch's state as it writes it (local-model/state.ts): this machine's servers by model folder, each with its port and the sessions it takes at once.
export const HERE = hostname().split(".")[0]!
export const sized = (maxSessions: number, machine = HERE, port = 8000) => ({
  machines: {
    [machine]: {
      servers: {
        "qwen4-35b-a3b-nvfp4-redhat": {
          busyAt: null,
          container: "local-vllm",
          maxSessions,
          port,
          share: 1,
          startedAt: "2026-11-17T06:00:00Z",
        },
      },
    },
  },
})
export const modelState =
  (state: object | string = sized(6)) =>
  (home: string) => {
    mkdirSync(lw(home, "models"), { recursive: true })
    writeFileSync(
      lw(home, "models", "state.json"),
      typeof state === "string" ? state : JSON.stringify(state),
    )
  }
export const local = (
  args: string[],
  extra: Record<string, string> = {},
  setup: (home: string) => void = modelState(),
  pin?: { name: string; backend: string },
) => spawn(args, [], extra, script, pin, setup)
