import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { end, linkAt, look } from "../../../../../packages/scripts/src/ops-model-tunnel/link"
import type { Held } from "../../../../../packages/scripts/src/ops-model-tunnel/tunnel"

const started: { kill: () => void }[] = []

// a harmless process of the test's own, ended by its own handle
const idle = () => {
  const child = Bun.spawn(["sleep", "30"], { stderr: "ignore", stdin: "ignore", stdout: "ignore" })
  started.push(child)
  return child
}

const heldOf = async (pid: number): Promise<Held> => {
  const seen = await look(pid)
  return { argv: seen!.command.split(" "), pid, started: seen!.started }
}

afterEach(() => {
  for (const child of started.splice(0)) child.kill()
})

describe("the ssh link's real reads and signals (PG-4225)", () => {
  test("look reads the same stamp and command twice, and the command is the process's own", async () => {
    const child = idle()
    const first = await look(child.pid)
    const second = await look(child.pid)
    expect(first).toEqual(second)
    expect(first!.command).toBe("sleep 30")
    expect(first!.started).toMatch(/^\w{3} \w{3} [ \d]\d \d\d:\d\d:\d\d \d{4}$/)
  })

  test("look reads the stamp in UTC whatever zone the job runs in", async () => {
    const child = idle()
    const was = process.env.TZ
    process.env.TZ = "Asia/Tokyo"
    const tokyo = await look(child.pid)
    process.env.TZ = "UTC"
    const utc = await look(child.pid)
    if (was === undefined) delete process.env.TZ
    else process.env.TZ = was
    expect(tokyo!.started).toBe(utc!.started)
  })

  test("look reads no process for a pid that has ended", async () => {
    const child = idle()
    child.kill()
    await child.exited
    expect(await look(child.pid)).toBeNull()
  })

  test("a written record reads back, and clear removes it", async () => {
    const child = idle()
    const link = linkAt(join(mkdtempSync(join(tmpdir(), "link-")), "ops", "held.json"))
    expect(await link.read()).toBeNull()
    const held = await heldOf(child.pid)
    await link.write(held)
    expect(await link.read()).toEqual(held)
    await link.clear()
    expect(await link.read()).toBeNull()
  })

  test("follow resolves once the followed process ends", async () => {
    const child = idle()
    const link = linkAt(join(mkdtempSync(join(tmpdir(), "link-")), "held.json"))
    const followed = link.follow(await heldOf(child.pid))
    let settled = false
    void followed.exited.then(() => (settled = true))
    await Bun.sleep(1200)
    expect(settled).toBe(false)
    child.kill()
    expect(await followed.exited).toBe(255)
  })

  test("end stops a proven process and waits for it to go", async () => {
    const child = idle()
    await end(await heldOf(child.pid))
    expect(await look(child.pid)).toBeNull()
  })

  test("end leaves a process alone when its stamp or command is not the record's", async () => {
    const child = idle()
    const held = await heldOf(child.pid)
    await end({ ...held, started: "Mon Jan  1 00:00:00 2001" })
    await end({ ...held, argv: ["sleep", "31"] })
    expect(await look(child.pid)).not.toBeNull()
  })

  test("end of a process that is gone does nothing and does not throw", async () => {
    const child = idle()
    const held = await heldOf(child.pid)
    child.kill()
    await child.exited
    await end(held)
  })
})
