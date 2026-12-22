import { join } from "node:path"

import { localModelSettings, readPolicyOrDefaults } from "@packages/settings"

import { dataDir } from "../../../env/src/data-dir"
import { modelHeld } from "../leases/cli"
import { FILE } from "../leases/table"
import type { Speed } from "../local-model/speed"
import {
  type ModelServer,
  modelServers,
  PORTS,
  statePath,
  thisMachine,
  TUNNEL_OFFSET,
} from "../local-model/state"

// K's measured limit, 6 sessions at once (the 2026-11-17 test's row K with MTP), for a machine the model switch has not sized.
export const LOCAL_SESSION_CAP = 6

// The ports a local start takes (spawn.sh's --server): this machine's own server, on the first of PORTS by default, and each port the peer's ops-model-tunnel forwards here, at TUNNEL_OFFSET more.
export const HERE_PORT = PORTS[0]
export const TUNNEL_PORTS: number[] = PORTS.map((port) => port + TUNNEL_OFFSET)

// Pure: the port this machine's own server listens on, the first of PORTS the state names a server on, else the first of PORTS.
export const herePort = (servers: Record<string, ModelServer>): number =>
  PORTS.find((port) => Object.values(servers).some((server) => server?.port === port)) ?? HERE_PORT

// The peer serves 4 requests at once beside its other checks, so a session through the tunnel starts low.
export const TUNNEL_SESSION_CAP = 2

// A speed reading older than this counts as a window with no samples, since the beat that wrote it has stopped.
export const SPEED_FRESH_MINUTES = 15

export type LocalGate = {
  cap: number
  from: string
  maxFirstTokenSeconds: number
  minTps: number
  speed: Speed | null
}

// Pure: what the local gate reads for the server on <port>: the most sessions it takes at once and where that figure came from, a state that names no such server falling back to K's limit, and its speed while fresh; a tunnel port takes the peer's low cap, with no speed, since this machine's state sizes none of the peer's servers.
export const gateOf = (
  servers: Record<string, ModelServer>,
  port: number,
  floors: Pick<LocalGate, "maxFirstTokenSeconds" | "minTps">,
  now: Date,
): LocalGate => {
  if (TUNNEL_PORTS.includes(port))
    return {
      cap: TUNNEL_SESSION_CAP,
      from: "the peer's limit, since it serves 4 requests at once beside its other checks",
      ...floors,
      speed: null,
    }
  const server = Object.values(servers).find((each) => each?.port === port)
  const cap = server?.maxSessions
  const sized = typeof cap === "number" && Number.isInteger(cap) && cap > 0
  const at = Date.parse(server?.speed?.at ?? "")
  const fresh = Number.isFinite(at) && now.getTime() - at < SPEED_FRESH_MINUTES * 60_000
  return {
    cap: sized ? cap : LOCAL_SESSION_CAP,
    from: sized
      ? "models/state.json"
      : `K's limit, as models/state.json sizes no server on ${port} here`,
    ...floors,
    speed: fresh ? server!.speed! : null,
  }
}

// spawn.sh's local gate: `bun local-cap.ts <port>` prints gateOf's reading as one JSON line, with the port the start takes (on this machine's, the one herePort reads from the state), the pins whose live sessions its cap counts and the words that name its server, or exits 1 naming a port no local start takes, or a state file or settings that do not read.
if (import.meta.main) {
  const port = Number(process.argv[2])
  if (!Number.isInteger(port)) {
    console.error("usage: local-cap.ts <port>")
    process.exit(2)
  }
  if (port !== HERE_PORT && !TUNNEL_PORTS.includes(port)) {
    console.error(
      `--server ${port} is no local model's port: it takes ${HERE_PORT}, this machine's own model, or ${TUNNEL_PORTS.join(" or ")}, the peer's through ops-model-tunnel`,
    )
    process.exit(1)
  }
  const data = dataDir()
  let servers: Record<string, ModelServer>
  try {
    servers = await modelServers(data, thisMachine())
  } catch {
    console.error(
      `it cannot read ${statePath(data)} (does not read), so it cannot tell how many sessions the local model serves`,
    )
    process.exit(1)
  }
  const read = readPolicyOrDefaults(data)
  if (read.refusal !== undefined) {
    console.error(read.refusal)
    process.exit(1)
  }
  const floors = {
    maxFirstTokenSeconds: localModelSettings.get(read.settings, "localModels.maxFirstTokenSeconds"),
    minTps: localModelSettings.get(read.settings, "localModels.minTps"),
  }
  const here = port === HERE_PORT
  const at = here ? herePort(servers) : port
  // the pins whose live sessions this port's cap counts: its own, and on this machine's port the tunnel's too while an eval night's model lease holds the peer, since spawn.sh resumes those here then (PG-3921, PG-4095)
  const pins = [here ? "claude-code local" : `claude-code local ${port}`]
  if (here && (await modelHeld(join(data, "ops", FILE), () => {})))
    pins.push(...TUNNEL_PORTS.map((each) => `claude-code local ${each}`))
  console.log(
    JSON.stringify({
      ...gateOf(servers, at, floors, new Date()),
      pins,
      port: at,
      where: here ? "here" : `at http://127.0.0.1:${port}`,
    }),
  )
}
