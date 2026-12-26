import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { SCRIPT, machine, runSlot } from "./run-slot-fake"

export const FOUR = ["tests/a.test.ts", "tests/b.test.ts", "tests/c.test.ts", "tests/d.test.ts"]

// A machine whose run slot is held, so each run waits, 4 of 4 here, with a stub ci.sh that answers `load` with the host's "<load1> <cores>" at the start (a loaded host, so no run goes at its start), `places` with the file `places`'s line (exit 255 when absent) and logs `exec` and `places` calls apart, exiting `rc` for an exec.
export const world = (
  rc = 0,
  places: string | null = "0.50 20 3 4",
  env: Record<string, string> = {},
  opt: {
    cmd?: string[]
    during?: string
    firstRc?: number
    hard?: boolean
    load1?: number
    ops?: (ops: string) => void
  } = {},
) => {
  const m = machine({ cores: 4, idle: 30, load1: opt.load1 ?? 4 })
  if (opt.hard)
    writeFileSync(join(m.ops, "run-slot.hard-stop"), `${Math.floor(Date.now() / 1000) - 300}\n`)
  opt.ops?.(m.ops)
  m.hold("run-slot", 2, "medium")
  const host = join(m.ops, "runner-host")
  mkdirSync(host)
  writeFileSync(join(m.root, ".git"), "gitdir: x\n")
  mkdirSync(join(m.root, "scripts", "ops"), { recursive: true })
  writeFileSync(join(m.root, "scripts", "ops", "run-slot.sh"), "")
  if (places !== null) writeFileSync(join(host, "places"), `${places}\n`)
  writeFileSync(
    join(host, "ci.sh"),
    `#!/bin/bash\ncase "$1" in\n  load) echo "30.00 20"; exit 0 ;;\n  places) echo places >> ${join(host, "looks")}; ${opt.during ?? ""} cat ${join(host, "places")} 2> /dev/null || exit 255; exit 0 ;;\nesac\necho "$*" >> ${join(host, "calls")}\n${opt.firstRc === undefined ? "" : `[ "$(wc -l < ${join(host, "calls")})" -eq 1 ] && exit ${opt.firstRc}\n`}exit ${rc}\n`,
  )
  chmodSync(join(host, "ci.sh"), 0o755)
  writeFileSync(
    join(m.bin, "bun"),
    `#!/bin/bash\ncase "$1 $*" in */setting.ts*|*" --dry=json"*) exit 0 ;; */leases/cli.ts*) exec ${process.execPath} "$@" ;; esac\necho "$*" >> ${join(m.root, "mac")}\n`,
  )
  chmodSync(join(m.bin, "bun"), 0o755)
  const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : "")
  const start = (
    who: string,
    extra: Record<string, string> = {},
    script = SCRIPT,
    cmd?: string[],
  ) => {
    const p = runSlot(
      ["bash", script, who, "--", ...(cmd ?? opt.cmd ?? ["bun", "test", ...FOUR])],
      {
        cwd: m.root,
        env: m.env({
          RUN_SLOT_BOX_LOOK_AFTER: "0",
          RUN_SLOT_BOX_LOOK_NO: "1",
          RUN_SLOT_BOX_LOOK_YES: "30",
          RUN_SLOT_SIZE: "small",
          ...env,
          ...extra,
        }),
        stderr: "pipe",
        ops: m.ops,
      },
    )
    let err = ""
    void (async () => {
      for await (const chunk of p.stderr as ReadableStream<Uint8Array>)
        err += new TextDecoder().decode(chunk)
    })()
    return { p, stderr: () => err }
  }
  const until = async (done: () => boolean) => {
    for (let i = 0; i < 600 && !done(); i++) await Bun.sleep(100)
    return done()
  }
  return {
    calls: () => read(join(host, "calls")),
    host,
    looks: () => read(join(host, "looks")).split("\n").filter(Boolean).length,
    m,
    mac: () => read(join(m.root, "mac")),
    start,
    until,
  }
}
