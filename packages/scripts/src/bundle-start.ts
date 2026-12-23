// Starts the API's built bundle as its Docker image does, bundle/ alone and no git: build @api/hono, then `bun packages/scripts/src/bundle-start.ts`.
import { closeSync, cpSync, mkdirSync, openSync, symlinkSync } from "node:fs"
import { join } from "node:path"

import { makeScratch, removeScratch } from "@packages/safe-delete"

const ROOT = join(import.meta.dir, "../../..")

// Made-up values the API needs to start; port 1 answers nothing, so no database is reached
const MADE_UP = {
  BETTER_AUTH_SECRET: crypto.randomUUID(),
  NODE_ENV: "production",
  POSTGRES_URL: "postgres://none:none@127.0.0.1:1/none",
}

const freePort = (): number => {
  const probe = Bun.serve({ fetch: () => new Response(), hostname: "127.0.0.1", port: 0 })
  const port = probe.port!
  void probe.stop(true)
  return port
}

const tail = async (log: string): Promise<string> =>
  (await Bun.file(log).text())
    .split("\n")
    .slice(-40)
    .map((line) => line.slice(0, 300))
    .join("\n")

// null once the bundle answers /api/health, else why not with the end of its output
export async function bundleStarts(bundle: string, limitMs = 30_000): Promise<string | null> {
  const dir = makeScratch("bundle-start-")
  try {
    // two folders deep, so the bundle's ../../.env lookup stays inside the scratch folder
    const app = join(dir, "api/hono")
    const bin = join(dir, "bin")
    const home = join(dir, "home")
    const log = join(dir, "output.log")
    cpSync(bundle, join(app, "bundle"), { recursive: true })
    mkdirSync(bin)
    mkdirSync(home)
    symlinkSync(process.execPath, join(bin, "bun"))
    const port = freePort()
    const url = `http://127.0.0.1:${port}`
    const out = openSync(log, "w")
    const server = Bun.spawn([process.execPath, "--no-install", "bundle/index.mjs"], {
      cwd: app,
      env: {
        ...MADE_UP,
        HOME: home,
        HONO_APP_URL: url,
        HONO_HOSTNAME: "127.0.0.1",
        HONO_PORT: String(port),
        HONO_TRUSTED_ORIGINS: url,
        PATH: bin,
        TMPDIR: dir,
      },
      stderr: out,
      stdout: out,
    })
    try {
      const deadline = Date.now() + limitMs
      while (Date.now() < deadline) {
        if (server.exitCode !== null || server.signalCode !== null)
          return `the bundle exited ${server.exitCode ?? server.signalCode}\n${await tail(log)}`
        const signal = AbortSignal.timeout(Math.max(1, deadline - Date.now()))
        const answered = await fetch(`${url}/api/health`, { signal }).then(
          (response) => response.ok,
          () => false,
        )
        if (answered) return null
        await Bun.sleep(100)
      }
      return `no answer from /api/health in ${limitMs} ms\n${await tail(log)}`
    } finally {
      server.kill("SIGKILL")
      await server.exited
      closeSync(out)
    }
  } finally {
    removeScratch(dir)
  }
}

if (import.meta.main) {
  const fault = await bundleStarts(join(ROOT, "api/hono/bundle"))
  if (fault) console.error(`bundle-start: ${fault}`)
  else console.log("bundle-start: the API's bundle starts and answers /api/health")
  process.exit(fault ? 1 : 0)
}
